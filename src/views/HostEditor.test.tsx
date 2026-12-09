// The host editor: what a new host starts with, what it will not save, the
// password kept, set or removed, tags, a group made on the way, and the
// core's refusal said in the sheet.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, type Group, type Host, type HostInput, type SshKey, type Vault, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { HostEditor } from "./HostEditor";

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

function host(id: string, label: string, patch: Partial<Host> = {}): Host {
  return {
    id,
    label,
    address: `${label}.example.net`,
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
    ...patch,
  };
}

const KEY = { id: "k1", name: "deploy-ed25519" } as SshKey;
const PROD: Group = { id: "g1", name: "Production" } as Group;
const BASTION = host("h-bastion", "bastion");
const DB = host("h-db", "db-primary", { hasPassword: true, keyId: "k1", groupId: "g1", jumpHostId: "h-bastion", tags: ["postgres"], color: "blue" });

const vault = (patch: Partial<Vault> = {}): Vault => ({
  groups: [PROD],
  hosts: [BASTION, DB],
  keys: [KEY],
  snippets: [],
  forwards: [],
  knownHosts: [],
  ...patch,
});

let saved: HostInput[];
let onSaved: ReturnType<typeof vi.fn<(host: Host) => void>>;
let onDelete: ReturnType<typeof vi.fn<(host: Host) => void>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  localStorage.clear();
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  useStore.setState({ info: INFO, vault: vault(), settings: DEFAULT_SETTINGS, tabs: [] });
  saved = [];
  onSaved = vi.fn<(host: Host) => void>();
  onDelete = vi.fn<(host: Host) => void>();
  onClose = vi.fn<() => void>();
  vi.spyOn(api, "hostSave").mockImplementation(async (input) => {
    saved.push(input);
    return host(input.id ?? "h-new", input.label || input.address);
  });
  vi.spyOn(api, "vault").mockImplementation(async () => useStore.getState().vault);
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
});

function open(editing: Host | null = null, groupId: string | null = null) {
  render(<HostEditor host={editing} groupId={groupId} onSaved={onSaved} onDelete={onDelete} onClose={onClose} />);
  return screen.getByRole("dialog");
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const save = () => screen.getByRole("button", { name: /^Save(?! and Connect)/ });
const submit = () => act(async () => fireEvent.submit(screen.getByRole("dialog")));

const advanced = () => screen.getByRole("button", { name: /^Advanced/ });
function expandAdvanced() {
  if (advanced().getAttribute("aria-expanded") === "false") fireEvent.click(advanced());
}

describe("advanced host settings", () => {
  it("remembers whether the section was opened or closed across editors", () => {
    const props = { onSaved, onClose };
    let editor = render(<HostEditor {...props} host={null} />);
    expect(advanced()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Jump host")).toBeNull();
    expect(field("Key")).toBeVisible();
    expect(field("Group")).toBeVisible();

    fireEvent.click(advanced());
    editor.unmount();
    editor = render(<HostEditor {...props} host={DB} />);
    expect(advanced()).toHaveAttribute("aria-expanded", "true");
    expect(field("Jump host")).toBeVisible();

    fireEvent.click(advanced());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    editor.unmount();
    open();
    expect(advanced()).toHaveAttribute("aria-expanded", "false");
  });

  it("counts non-default settings on a saved host, including changes while editing", async () => {
    open(DB);
    expect(advanced()).toHaveAccessibleName("Advanced 3 non-default settings");
    expandAdvanced();
    fireEvent.change(field("Jump host"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("radio", { name: "Automatic" }));
    expect(advanced()).toHaveAccessibleName("Advanced 1 non-default setting");
    fireEvent.click(advanced());
    expect(advanced()).toHaveAccessibleName("Advanced 1 non-default setting");
    await submit();
    expect(saved[0]).toMatchObject({ jumpHostId: null, color: null, tags: ["postgres"] });
  });

  it("marks invalid socket paths and preserves the draft when the section is closed", async () => {
    open(BASTION);
    expandAdvanced();
    type("Agent socket", "relative/path");
    expect(field("Agent socket")).toHaveAccessibleDescription("Enter an absolute path to the agent socket.");
    expect(save()).toBeDisabled();
    fireEvent.click(advanced());
    expect(advanced()).toHaveAccessibleName(/Check settings/);
    await submit();
    expect(saved).toHaveLength(0);
    expect(advanced()).toHaveAttribute("aria-expanded", "true");
    expect(field("Agent socket")).toHaveValue("relative/path");
    type("Agent socket", "/tmp/custom-agent.sock");
    await submit();
    expect(saved[0]?.agentSocket).toBe("/tmp/custom-agent.sock");
  });
});

describe("a new host", () => {
  it("splits a typed destination on blur and leaves a custom label alone", () => {
    open();
    type("Label", "My host");
    type("Address", "ssh -p 2222 deploy@server.example.com");
    fireEvent.blur(field("Address"));
    expect(field("Address")).toHaveValue("server.example.com");
    expect(field("User")).toHaveValue("deploy");
    expect(field("Port")).toHaveValue("2222");
    expect(field("Label")).toHaveValue("My host");
  });

  it("splits a pasted destination without waiting for blur and saves without connecting", async () => {
    open();
    fireEvent.paste(field("Address"), { clipboardData: { getData: () => "deploy@[2001:db8::1]:2222" } });
    expect(field("Address")).toHaveValue("2001:db8::1");
    expect(field("Label")).toHaveAttribute("placeholder", "2001:db8::1");
    expect(field("User")).toHaveValue("deploy");
    expect(field("Port")).toHaveValue("2222");
    await act(async () => fireEvent.click(save()));
    expect(saved).toEqual([expect.objectContaining({ address: "2001:db8::1", port: 2222, username: "deploy" })]);
    expect(useStore.getState().tabs).toHaveLength(0);
  });

  it("submits a destination typed into Address and connects to the saved host", async () => {
    open();
    const primary = screen.getByRole("button", { name: /Save and Connect/ });
    expect(field("Address")).toHaveAccessibleDescription("Enter a host name or IP address.");
    expect(field("User")).toHaveAccessibleDescription("Enter the user name you sign in with.");
    expect(field("User")).not.toHaveAttribute("placeholder");
    expect(primary).toBeDisabled();
    expect(primary).toHaveAccessibleDescription(/To save, complete the form/);
    type("Address", "user@server.example.com:65536");
    expect(primary).toBeDisabled();
    expect(field("Address")).toHaveAccessibleDescription(/1 to 65535/);
    type("Address", "user@server.example.com:2222");
    expect(primary).toBeEnabled();
    await submit();
    expect(saved).toEqual([expect.objectContaining({ address: "server.example.com", port: 2222, username: "user" })]);
    expect(useStore.getState().tabs).toEqual([
      expect.objectContaining({ kind: "terminal", panes: [expect.objectContaining({ hostId: "h-new" })] }),
    ]);
  });

  it("starts with the user, port and key Settings give, and the address in focus", () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, newHost: { user: "admin", port: 2222, keyId: "k1" } } });
    open();
    expect(field("Address")).toHaveFocus();
    expect(field("User").value).toBe("admin");
    expect(field("Port").value).toBe("2222");
    expect(field("Key").value).toBe("k1");
    expandAdvanced();
    expect(screen.getByRole("radio", { name: "Automatic" })).toHaveAttribute("aria-checked", "true");
  });

  it("starts without a key when the key Settings name was deleted", () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, newHost: { user: "", port: 22, keyId: "gone" } } });
    open();
    expect(field("Key").value).toBe("");
  });

  it("starts in the group it was made from", () => {
    open(null, "g1");
    expect(field("Group").value).toBe("g1");
  });

  it("will not save without an address and a user", () => {
    open();
    expect(save()).toBeDisabled();
    type("Address", "10.0.4.30");
    expect(save()).toBeDisabled();
    type("User", "   ");
    expect(save()).toBeDisabled();
    type("User", "deploy");
    expect(save()).toBeEnabled();
  });

  it("refuses a port that is not one, and says what one is", async () => {
    open();
    type("Address", "10.0.4.30");
    type("User", "deploy");
    for (const wrong of ["0", "65536", "22a", "", "2.5", "-22"]) {
      type("Port", wrong);
      expect(field("Port")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("alert")).toHaveTextContent("A port is a number from 1 to 65535.");
      expect(save()).toBeDisabled();
    }
    await submit();
    expect(saved).toEqual([]);
    type("Port", "65535");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves what was filled in, keeps the password as it is when none is typed, and closes", async () => {
    open();
    type("Address", "10.0.4.30");
    type("User", "deploy");
    expandAdvanced();
    fireEvent.change(field("Jump host"), { target: { value: "h-bastion" } });
    fireEvent.click(screen.getByRole("radio", { name: "Teal" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Share this host with agents" }));
    await submit();
    expect(saved).toEqual([
      {
        id: undefined,
        label: "",
        address: "10.0.4.30",
        port: 22,
        username: "deploy",
        password: { action: "keep" },
        keyId: null,
        groupId: null,
        jumpHostId: "h-bastion",
        tags: [],
        color: "teal",
        agentAccess: true,
        forwardAgent: false,
        containersSudo: false,
        shellIntegration: true,
        journal: false,
        persistentSession: "off",
      },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "h-new" }));
  });

  it("sends a password typed, to be set", async () => {
    open();
    type("Address", "10.0.4.30");
    type("User", "deploy");
    type("Password", "hunter2");
    await submit();
    expect(saved[0].password).toEqual({ action: "set", value: "hunter2" });
  });

  it("says what signing in falls back on: the agent, or the server when there is none or it is off", () => {
    useStore.setState({ vault: vault({ keys: [] }) });
    const { unmount } = render(<HostEditor host={null} onSaved={onSaved} onDelete={onDelete} onClose={onClose} />);
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "No keys in the vault yet; add one under Keys. Without a key or a password, your SSH agent is asked.",
    );
    unmount();

    useStore.setState({ vault: vault(), settings: { ...DEFAULT_SETTINGS, connections: { ...DEFAULT_SETTINGS.connections, useAgent: false } } });
    expect(open()).toHaveTextContent("The key is tried first. With neither a key nor a password, the server is asked how else to sign in.");
  });

  it("saves nothing on Cancel or Escape, and asks before Escape drops what was typed", async () => {
    open();
    type("Address", "10.0.4.30");
    type("User", "deploy");
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "Escape" });
    const question = screen.getByRole("dialog", { name: "Discard changes?" });
    // Keep editing is the default: Return, or Escape again, keeps the form.
    expect(within(question).getByRole("button", { name: /Keep editing/ })).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Address")).toHaveValue("10.0.4.30");
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(saved).toEqual([]);
  });

  it("closes on Escape without asking when nothing was changed, or a change was undone", () => {
    open();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    type("Address", "10.0.4.30");
    type("Address", "");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
  });

  it("asks before dropping a change made without a text field: the colour", () => {
    open();
    expandAdvanced();
    fireEvent.click(screen.getAllByRole("radio")[1]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("saves once while the core is still answering", async () => {
    let answer: (h: Host) => void = () => {};
    vi.mocked(api.hostSave).mockImplementation((input) => {
      saved.push(input);
      return new Promise((resolve) => (answer = resolve));
    });
    open();
    type("Address", "10.0.4.30");
    type("User", "deploy");
    fireEvent.submit(screen.getByRole("dialog"));
    fireEvent.submit(screen.getByRole("dialog"));
    expect(saved).toHaveLength(1);
    expect(save()).toBeDisabled();
    await act(async () => answer(host("h-new", "10.0.4.30")));
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

describe("the core's refusal", () => {
  it("is said in the sheet, which stays open with what was typed, to save again", async () => {
    vi.mocked(api.hostSave).mockRejectedValueOnce({ code: "jumpLoop", args: {}, message: "loop" });
    open(DB);
    type("Address", "db.internal");
    await submit();
    expect(advanced()).toHaveAttribute("aria-expanded", "true");
    expect(field("Jump host")).toHaveAccessibleDescription(/jump hosts of this host form a loop/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/jump hosts of this host form a loop/i);
    expect(onClose).not.toHaveBeenCalled();
    expect(field("Address").value).toBe("db.internal");

    await submit();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("editing a host", () => {
  it("shows what it has, and does not offer the host as its own jump host", () => {
    const sheet = open(DB);
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Edit db-primary");
    // The keyboard goes to Address here too, not to the label.
    expect(field("Address")).toHaveFocus();
    expect(field("Label").value).toBe("db-primary");
    expandAdvanced();
    expect(field("Jump host").value).toBe("h-bastion");
    expect([...field("Jump host").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["None", "bastion"]);
    expect(field("Password")).toHaveAttribute("placeholder", "Saved. Type a new one to replace it");
    expect(screen.getByRole("radio", { name: "Blue" })).toHaveAttribute("aria-checked", "true");
  });

  it("removes the saved password when asked, and then takes no new one", async () => {
    open(DB);
    type("Password", "typed first");
    fireEvent.click(screen.getByRole("checkbox", { name: "Remove the saved password" }));
    expect(field("Password")).toBeDisabled();
    await submit();
    expect(saved[0]).toMatchObject({ id: "h-db", password: { action: "clear" } });
  });

  it("offers no removal for a host without a saved password", () => {
    open(BASTION);
    expect(screen.queryByRole("checkbox", { name: "Remove the saved password" })).toBeNull();
    expect(field("Password")).toHaveAttribute("placeholder", "Not set");
  });

  it("closes before asking about deleting the host", () => {
    open(DB);
    fireEvent.click(screen.getByRole("button", { name: "Delete Host…" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledWith(DB);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onDelete.mock.invocationCallOrder[0]);
  });

  it("offers no delete for a new host", () => {
    open();
    expect(screen.queryByRole("button", { name: "Delete Host…" })).toBeNull();
  });
});

describe.each(["ios", "android"] as const)("host editor on %s", (os) => {
  beforeEach(() => {
    useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, os } } });
  });

  it("opens an existing host with dialog focus and puts deletion after all form fields", () => {
    const dialog = open(DB);
    expect(dialog).toHaveFocus();
    expect(field("Address")).not.toHaveFocus();
    expandAdvanced();
    const colours = within(screen.getByRole("radiogroup", { name: "Colour" }));
    fireEvent.click(colours.getByRole("radio", { name: "Red" }));
    expect(colours.getByRole("radio", { name: "Red" })).toHaveAttribute("aria-checked", "true");

    const remove = screen.getByRole("button", { name: "Delete Host…" });
    expect(remove.closest(".host-form-rows")?.lastElementChild).toContainElement(remove);
    expect(save().closest(".sheet-foot")).not.toContainElement(remove);
    fireEvent.click(remove);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onDelete.mock.invocationCallOrder[0]);
    expect(onDelete).toHaveBeenCalledWith(DB);
  });

  it("focuses the address for a new host", () => {
    open();
    expect(field("Address")).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Delete Host…" })).toBeNull();
  });
});

describe("tags", () => {
  it("are added on Return, a comma or leaving the field, once each, and taken off the end with Backspace", async () => {
    open(DB);
    expandAdvanced();
    const tags = field("Tags");
    fireEvent.change(tags, { target: { value: "primary" } });
    fireEvent.keyDown(tags, { key: "Enter" });
    fireEvent.change(tags, { target: { value: "eu-west,," } });
    fireEvent.keyDown(tags, { key: "," });
    fireEvent.change(tags, { target: { value: "postgres" } });
    fireEvent.blur(tags);
    fireEvent.change(tags, { target: { value: "  " } });
    fireEvent.keyDown(tags, { key: "Enter" });
    expect(screen.getAllByRole("button", { name: /^Remove the tag/ }).map((b) => b.textContent)).toEqual(["postgres", "primary", "eu-west"]);

    fireEvent.change(tags, { target: { value: "" } });
    fireEvent.keyDown(tags, { key: "Backspace" });
    fireEvent.click(screen.getByRole("button", { name: "Remove the tag postgres" }));
    await submit();
    expect(saved[0].tags).toEqual(["primary"]);
  });

  it("keeps a tag still being typed when the host is saved", async () => {
    open(DB);
    expandAdvanced();
    fireEvent.change(field("Tags"), { target: { value: "replica" } });
    await submit();
    expect(saved[0].tags).toEqual(["postgres", "replica"]);
  });
});

describe("a new group made on the way", () => {
  function pickNewGroup() {
    fireEvent.change(field("Group"), { target: { value: "__new__" } });
    return screen.getByRole<HTMLInputElement>("textbox", { name: "Name of the new group" });
  }

  it("needs a name, is made first, and the host goes in it", async () => {
    const made = vi.spyOn(api, "groupSave").mockResolvedValue({ id: "g-new", name: "Staging" } as Group);
    open(BASTION);
    const name = pickNewGroup();
    expect(name).toHaveFocus();
    expect(save()).toBeDisabled();
    fireEvent.change(name, { target: { value: "  Staging " } });
    await submit();
    expect(made).toHaveBeenCalledWith({ name: "Staging" });
    expect(saved[0].groupId).toBe("g-new");
  });

  it("goes away when another group is picked", () => {
    open(BASTION);
    pickNewGroup();
    fireEvent.change(field("Group"), { target: { value: "g1" } });
    expect(screen.queryByRole("textbox", { name: "Name of the new group" })).toBeNull();
  });

  it("stops the save when the group is refused, and says why", async () => {
    vi.spyOn(api, "groupSave").mockRejectedValue({ code: "required", args: { field: "groupName" }, message: "required" });
    open(BASTION);
    fireEvent.change(pickNewGroup(), { target: { value: "Staging" } });
    await submit();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(saved).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("is not made twice when the host is refused after it", async () => {
    const made = vi.spyOn(api, "groupSave").mockResolvedValue({ id: "g-new", name: "Staging" } as Group);
    vi.mocked(api.hostSave).mockRejectedValueOnce({ code: "ownJumpHost", args: {}, message: "own" });
    open(BASTION);
    fireEvent.change(pickNewGroup(), { target: { value: "Staging" } });
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent(/its own jump host/i);
    await submit();
    expect(made).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.hostSave).mock.calls.at(-1)![0].groupId).toBe("g-new");
  });
});

describe("the host editor in Russian", () => {
  it("names the sheet and its port rule in Russian", () => {
    applyLanguageSetting("ru");
    const sheet = open();
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Новый хост");
    fireEvent.change(screen.getByLabelText("Порт"), { target: { value: "0" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Порт — это число от 1 до 65535.");
  });
});

describe("agent forwarding", () => {
  it("is off until turned on for the host, says what it lets the host do, and is saved", async () => {
    open(BASTION);
    expandAdvanced();
    const agent = screen.getByRole("group", { name: "SSH agent" });
    const forward = within(agent).getByRole("checkbox", { name: "Forward my SSH agent to this host" });
    expect(within(agent).getByLabelText("Agent socket")).toBeInTheDocument();
    expect(screen.getByText("AI agents")).toBeInTheDocument();
    expect(forward).not.toBeChecked();
    expect(screen.getByText(/Programs on bastion can then sign in to other servers with your keys/)).toBeInTheDocument();
    fireEvent.click(forward);
    await submit();
    expect(saved.at(-1)?.forwardAgent).toBe(true);
  });

  it("says when the settings turn it off for every host", () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, connections: { ...DEFAULT_SETTINGS.connections, agentForwarding: "never" } } });
    open({ ...BASTION, forwardAgent: true });
    expandAdvanced();
    expect(screen.getByRole("checkbox", { name: "Forward my SSH agent to this host" })).toBeChecked();
    expect(screen.getByText("Agent forwarding is off for every host in Settings, Connections.")).toBeInTheDocument();
  });
});

describe("sudo for containers", () => {
  it("is off until turned on for the host, says who it is for, and is saved", async () => {
    open(BASTION);
    expandAdvanced();
    const sudo = screen.getByRole("checkbox", { name: "Run docker, podman, pct and qm with sudo -n" });
    expect(sudo).not.toBeChecked();
    expect(screen.getByText(/For a user on bastion who is not in the docker group/)).toBeInTheDocument();
    fireEvent.click(sudo);
    await submit();
    expect(saved.at(-1)?.containersSudo).toBe(true);
  });

  it("shows what the host has", () => {
    open({ ...BASTION, containersSudo: true });
    expandAdvanced();
    expect(screen.getByRole("checkbox", { name: "Run docker, podman, pct and qm with sudo -n" })).toBeChecked();
  });
});

describe("the command journal", () => {
  it("is off until turned on for the host, says what it keeps and what never, and is saved", async () => {
    open(BASTION);
    expandAdvanced();
    const journal = screen.getByRole("checkbox", { name: "Keep a command journal" });
    expect(journal).not.toBeChecked();
    expect(screen.getByText(/Each command run on bastion is kept .* never what you type/)).toBeInTheDocument();
    fireEvent.click(journal);
    await submit();
    expect(saved.at(-1)?.journal).toBe(true);
  });

  it("shows what the host has, and says it needs shell integration where that is off", async () => {
    open({ ...BASTION, journal: true });
    expandAdvanced();
    expect(screen.getByRole("checkbox", { name: "Keep a command journal" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Shell integration" }));
    expect(screen.getByText(/The journal needs shell integration/)).toBeInTheDocument();
    await submit();
    expect(saved.at(-1)).toMatchObject({ journal: true, shellIntegration: false });
  });

  it("says so when the settings turn shell integration off for every host", () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, shellIntegration: false } } });
    open({ ...BASTION, journal: true });
    expandAdvanced();
    expect(screen.getByText(/The journal needs shell integration/)).toBeInTheDocument();
  });
});

describe("transport settings", () => {
  it("warns about Telnet and saves without SSH credentials", async () => {
    open();
    type("Protocol", "telnet");
    expect(screen.getByText(/Telnet is unencrypted/)).toBeInTheDocument();
    expect(screen.queryByLabelText("User")).toBeNull();
    type("Address", "router.example");
    await submit();
    expect(saved[0]).toMatchObject({ transport: { kind: "telnet" }, port: 23, username: "", keyId: null });
  });
  it("discovers devices and saves serial line options", async () => {
    vi.spyOn(api,"serialPorts").mockResolvedValue(["/dev/ttyUSB0"]);
    open();
    await act(async () => {type("Protocol", "serial");});
    expect(screen.getByLabelText("Device")).toHaveAttribute("list", "serial-ports");
    type("Device", "/dev/ttyUSB0");
    type("Baud rate", "9600");
    expandAdvanced();
    type("Parity", "even");type("Stop bits", "2");type("Flow control", "hardware");
    await submit();
    expect(saved[0]).toMatchObject({ address:"/dev/ttyUSB0", transport:{kind:"serial",baud:9600,parity:"even",stopBits:2,flow:"hardware"} });
  });
});

describe("the persistent session", () => {
  const choice = () => screen.getByLabelText<HTMLSelectElement>("Session");
  const tools = (found: { mosh: boolean; et: boolean; supported?: boolean }) =>
    vi.spyOn(api, "persistentTools").mockResolvedValue({ supported: true, ...found });

  it("is a plain shell until chosen, and says what each kind does on this host", async () => {
    tools({ mosh: true, et: true });
    open(BASTION);
    expandAdvanced();
    expect(choice().value).toBe("off");
    expect([...choice().options].map((o) => o.text)).toEqual(["Plain shell", "tmux", "screen", "Mosh", "Eternal Terminal"]);
    expect(screen.getByText(/A lost connection ends what runs in the shell/)).toBeInTheDocument();
    fireEvent.change(choice(), { target: { value: "tmux" } });
    expect(screen.getByText(/Each terminal on bastion opens a tmux session of its own \(elti, elti-2, …\)/)).toBeInTheDocument();
    fireEvent.change(choice(), { target: { value: "screen" } });
    expect(screen.getByText(/opens a screen session of its own/)).toBeInTheDocument();
    await submit();
    expect(saved.at(-1)?.persistentSession).toBe("screen");
  });

  it("is saved as off when turned off again, not left as it was", async () => {
    tools({ mosh: true, et: true });
    open({ ...BASTION, persistentSession: "tmux" });
    expandAdvanced();
    expect(choice().value).toBe("tmux");
    fireEvent.change(choice(), { target: { value: "off" } });
    await submit();
    expect(saved.at(-1)?.persistentSession).toBe("off");
  });

  it("says when this Mac has no mosh-client or et, and how to get it", async () => {
    tools({ mosh: false, et: false });
    open({ ...BASTION, persistentSession: "mosh" });
    expandAdvanced();
    expect(await screen.findByText("mosh-client is not installed on this Mac: install Mosh with Homebrew (brew install mosh) or from mosh.org.")).toBeInTheDocument();
    fireEvent.change(choice(), { target: { value: "eternalTerminal" } });
    expect(screen.getByText(/et is not installed on this Mac: install Eternal Terminal with Homebrew/)).toBeInTheDocument();
    expect(screen.getByText(/not with Elti’s keys/)).toBeInTheDocument();
  });

  it("says nothing is missing while it does not know, or when the client is there", async () => {
    tools({ mosh: true, et: true });
    open({ ...BASTION, persistentSession: "mosh" });
    expandAdvanced();
    await act(async () => {});
    expect(screen.queryByText(/is not installed/)).not.toBeInTheDocument();
  });

  it("says Mosh and ET cannot go through a jump host", async () => {
    tools({ mosh: true, et: true });
    open({ ...DB, persistentSession: "mosh" });
    expandAdvanced();
    expect(screen.getByText("Mosh cannot go through a jump host: it connects to the host directly.")).toBeInTheDocument();
  });

  it("does not offer Mosh or ET on a phone, but says why a host that has one does not open there", async () => {
    tools({ mosh: false, et: false, supported: false });
    useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, os: "ios" } } });
    open(BASTION);
    expandAdvanced();
    expect([...choice().options].map((o) => o.value)).toEqual(["off", "tmux", "screen"]);
    cleanup();
    open({ ...BASTION, persistentSession: "mosh" });
    expandAdvanced();
    expect([...choice().options].map((o) => o.value)).toEqual(["off", "tmux", "screen", "mosh"]);
    expect(screen.getByText("Mosh runs only in Elti on a computer: on this phone a terminal on this host does not open.")).toBeInTheDocument();
  });

  it("is not offered for Telnet, and saved as off there", async () => {
    tools({ mosh: true, et: true });
    open({ ...BASTION, persistentSession: "tmux" });
    expandAdvanced();
    type("Protocol", "telnet");
    expect(screen.queryByLabelText("Session")).toBeNull();
    await submit();
    expect(saved.at(-1)?.persistentSession).toBe("off");
  });

  it("is said in Russian", async () => {
    tools({ mosh: true, et: true });
    applyLanguageSetting("ru");
    open({ ...BASTION, persistentSession: "tmux" });
    fireEvent.click(screen.getByRole("button", { name: /^Дополнительно/ }));
    expect(screen.getByLabelText<HTMLSelectElement>("Сеанс").value).toBe("tmux");
    expect(screen.getByText(/Каждый терминал на bastion открывает свою сессию tmux/)).toBeInTheDocument();
  });
});
