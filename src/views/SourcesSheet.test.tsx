// Host Sources: the list and its empty state, editing a saved source without
// touching its token, a connection check that saves nothing, a new source
// that stays unsaved through a preview, Save Anyway after a failed check,
// stopping a check, forgetting with or without the hosts, and the phone's
// page with Back.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, api } from "../lib/api";
import type { Batch, Source } from "../lib/discovery";
import { applyLanguageSetting } from "../lib/i18n";
import { useLock } from "../lib/lock";
import { useStore } from "../lib/store";
import { HostSources, SourcesSheet } from "./SourcesSheet";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const INFO = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
} as AppInfo;

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const pve: Source = {
  id: "s-pve",
  name: "Lab cluster",
  provider: "proxmox",
  location: "https://pve.example.test:8006",
  username: "root",
  profile: "",
  privateIp: false,
  periodic: true,
  hasToken: true,
  tokenId: "root@pam!elti",
  hosts: 12,
  lastCheck: { at: NOW - 5 * 60_000, hosts: 14, error: null },
};
const hetzner: Source = {
  id: "s-hz",
  name: "Hetzner production",
  provider: "hetzner",
  location: "",
  username: "deploy",
  profile: "",
  privateIp: true,
  periodic: false,
  hasToken: true,
  hosts: 1,
  lastCheck: { at: NOW - 60_000, hosts: null, error: "discoveryAuth", args: {} },
};
const inventory: Source = {
  id: "s-ans",
  name: "Staging inventory",
  provider: "ansible",
  location: "/Users/test/ansible/staging/hosts.yml",
  username: "ansible",
  profile: "",
  privateIp: false,
  periodic: false,
  hasToken: false,
  hosts: 0,
  lastCheck: null,
};

const candidate = { key: "qemu:100", name: "web-03", address: "10.0.4.23", username: "root", port: 22, group: "pve", tags: [] };
const batch: Batch = { nonce: "n-1", preview: { rows: [{ host: candidate, status: "new" }], vanished: [] } };

const row = (name: string) => within(screen.getByRole("listitem", { name }));
const press = (name: string | RegExp, scope: ReturnType<typeof within> = screen) => fireEvent.click(scope.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

let list: ReturnType<typeof vi.spyOn>;
let save: ReturnType<typeof vi.spyOn>;
let update: ReturnType<typeof vi.spyOn>;
let check: ReturnType<typeof vi.spyOn>;
let cancel: ReturnType<typeof vi.spyOn>;
let previewSaved: ReturnType<typeof vi.spyOn>;
let previewDraft: ReturnType<typeof vi.spyOn>;
let apply: ReturnType<typeof vi.spyOn>;
let forget: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  window.innerWidth = 1280;
  useStore.setState({ info: INFO, hostSources: null });
  useLock.setState({ lock: null });
  list = vi.spyOn(api, "discoverySources").mockResolvedValue([pve, hetzner, inventory]);
  save = vi.spyOn(api, "sourceSave").mockResolvedValue(undefined);
  update = vi.spyOn(api, "sourceUpdate").mockResolvedValue(undefined);
  check = vi.spyOn(api, "sourceCheck").mockResolvedValue({ hosts: 3 });
  cancel = vi.spyOn(api, "sourceCheckCancel").mockResolvedValue(undefined);
  previewSaved = vi.spyOn(api, "sourcePreview").mockResolvedValue(batch);
  previewDraft = vi.spyOn(api, "sourcePreviewDraft").mockResolvedValue(batch);
  apply = vi.spyOn(api, "sourceApply").mockResolvedValue(undefined);
  forget = vi.spyOn(api, "sourceForget").mockResolvedValue(undefined);
  vi.spyOn(api, "awsProfiles").mockResolvedValue(["default", "production"]);
  vi.spyOn(api, "vault").mockResolvedValue(useStore.getState().vault);
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  vi.restoreAllMocks();
});

async function openSheet(request = {}) {
  const close = vi.fn();
  const view = render(<SourcesSheet request={request} close={close} />);
  await act(async () => {});
  return { close, ...view };
}

/** The form of a new Hetzner source, filled in. */
async function newHetzner() {
  list.mockResolvedValue([]);
  const view = await openSheet();
  press("Add Source");
  fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "hetzner" } });
  type("Name", "New project");
  type("Read-only token", "typed-token");
  return view;
}

describe("the list of sources", () => {
  it("says what there is to add when there is none, and Add Source opens the form", async () => {
    list.mockResolvedValue([]);
    await openSheet();
    expect(screen.getByRole("heading", { name: "No Sources Yet" })).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    press("Add Source");
    expect(screen.getByRole("dialog", { name: "New Source" })).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("shows each source's name, provider, place, imported hosts and how its last check ended", async () => {
    await openSheet();
    const lab = row("Lab cluster");
    expect(lab.getByText("Proxmox VE")).toBeInTheDocument();
    expect(lab.getByText("https://pve.example.test:8006")).toBeInTheDocument();
    expect(lab.getByText("12 hosts imported")).toBeInTheDocument();
    expect(lab.getByText("14 hosts visible")).toBeInTheDocument();
    expect(lab.getByText("· 5 min ago")).toBeInTheDocument();

    // A failed check: the reason in words, not its code.
    const cloud = row("Hetzner production");
    expect(cloud.getByText("api.hetzner.cloud")).toBeInTheDocument();
    expect(cloud.getByText("1 host imported")).toBeInTheDocument();
    expect(cloud.getByText(/did not accept the token/)).toBeInTheDocument();
    expect(cloud.queryByText(/discoveryAuth/)).toBeNull();

    // An inventory is where its file is; one never checked says so.
    const staging = row("Staging inventory");
    expect(staging.getByText("/Users/test/ansible/staging/hosts.yml")).toBeInTheDocument();
    expect(staging.getByText("Not checked yet")).toBeInTheDocument();
    for (const name of ["Edit", "Check", "Preview changes", "Forget…"]) expect(staging.getByRole("button", { name })).toBeEnabled();
  });

  it("says why the list could not be read", async () => {
    list.mockRejectedValue({ code: "locked", args: {}, message: "the vault is locked" });
    await openSheet();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("picks out the source it was opened on", async () => {
    await openSheet({ source: "s-hz" });
    expect(screen.getByRole("listitem", { name: "Hetzner production" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("listitem", { name: "Lab cluster" })).not.toHaveAttribute("aria-current");
  });

  it("goes on to a source's changes when opened for them, and imports what is chosen", async () => {
    await openSheet({ source: "s-pve", review: true });
    expect(previewSaved).toHaveBeenCalledWith("s-pve", expect.any(String));
    expect(await screen.findByRole("dialog", { name: "Changes in Lab cluster" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /web-03 · root@10.0.4.23:22 · New/ })).toBeChecked();
    await act(async () => press(/^Import/));
    expect(apply).toHaveBeenCalledWith("s-pve", "n-1", ["qemu:100"], []);
    expect(save).not.toHaveBeenCalled();
    // Back at the list afterwards.
    expect(screen.getByRole("dialog", { name: "Host Sources" })).toBeInTheDocument();
  });

  it("checks a saved source from its row without saving anything, and shows how it ended", async () => {
    await openSheet();
    await act(async () => press("Check", row("Staging inventory")));
    expect(check).toHaveBeenCalledWith(expect.any(String), "s-ans", null);
    expect(save).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    // The list is read again for the result the core noted.
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("shows a row's failed check at once, in words", async () => {
    check.mockRejectedValue({ code: "discoveryFileMissing", args: {}, message: "the inventory file was not found" });
    // The list read again has not caught up yet.
    await openSheet();
    list.mockReturnValue(new Promise(() => {}));
    await act(async () => press("Check", row("Staging inventory")));
    expect(row("Staging inventory").getByText(/inventory file was not found/i)).toBeInTheDocument();
  });

  it("stops a row's check, and what it answers afterwards is not shown", async () => {
    let answer!: (value: { hosts: number }) => void;
    check.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await openSheet();
    await act(async () => press("Check", row("Staging inventory")));
    expect(row("Staging inventory").getByText("Checking the connection…")).toBeInTheDocument();
    // One look at a time: the other rows wait.
    expect(row("Lab cluster").getByRole("button", { name: "Check" })).toBeDisabled();
    const attempt = check.mock.calls[0][0];
    press("Stop", row("Staging inventory"));
    expect(cancel).toHaveBeenCalledWith(attempt);
    await act(async () => answer({ hosts: 99 }));
    expect(screen.queryByText("99 hosts visible")).toBeNull();
    expect(row("Staging inventory").getByText("Not checked yet")).toBeInTheDocument();
    expect(row("Lab cluster").getByRole("button", { name: "Check" })).toBeEnabled();
  });

  it("forgets a source keeping its hosts, or with them, and by default does neither", async () => {
    await openSheet();
    press("Forget…", row("Lab cluster"));
    const question = within(screen.getByRole("dialog", { name: "Forget “Lab cluster”?" }));
    expect(question.getByText(/12 hosts were imported/)).toBeInTheDocument();
    // Return is Cancel.
    expect(question.getByRole("button", { name: /Cancel/ })).toHaveAttribute("type", "submit");
    await act(async () => press("Forget, Keep Hosts", question));
    expect(forget).toHaveBeenCalledWith("s-pve", false);

    press("Forget…", row("Lab cluster"));
    await act(async () => press("Forget and Delete Hosts", within(screen.getByRole("dialog", { name: /^Forget/ }))));
    expect(forget).toHaveBeenLastCalledWith("s-pve", true);

    // A source that brought no hosts has nothing to keep or delete.
    press("Forget…", row("Staging inventory"));
    const plain = within(screen.getByRole("dialog", { name: /^Forget/ }));
    expect(plain.queryByRole("button", { name: "Forget and Delete Hosts" })).toBeNull();
    await act(async () => press(/Cancel/, plain));
    expect(forget).toHaveBeenCalledTimes(2);
  });
});

describe("editing a saved source", () => {
  it("shows its fields, with the token empty and the provider fixed", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    expect(screen.getByRole("dialog", { name: "Edit Lab cluster" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Lab cluster");
    expect(screen.getByLabelText("HTTPS endpoint")).toHaveValue("https://pve.example.test:8006");
    expect(screen.getByLabelText("SSH user")).toHaveValue("root");
    // Which token is saved is shown; its secret is not.
    expect(screen.getByLabelText("Token ID")).toHaveValue("root@pam!elti");
    const token = screen.getByLabelText("Secret");
    expect(token).toHaveValue("");
    expect(token).toHaveAttribute("placeholder", "Leave empty to keep the saved token");
    expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
    expect(screen.getByLabelText(/Check every 15 minutes/)).toBeChecked();
    // Nothing changed yet: nothing to save.
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
  });

  it("saves a new name and user without sending a token, and without asking the source", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("Name", "  Lab cluster 2  ");
    type("SSH user", "deploy");
    fireEvent.click(screen.getByLabelText(/Check every 15 minutes/));
    await act(async () => press(/^Save/));
    expect(update).toHaveBeenCalledTimes(1);
    const [id, edit] = update.mock.calls[0];
    expect(id).toBe("s-pve");
    expect(edit).toEqual({ name: "Lab cluster 2", location: "https://pve.example.test:8006", username: "deploy", profile: "", privateIp: false, periodic: false });
    expect("token" in edit).toBe(false);
    expect(save).not.toHaveBeenCalled();
    // Neither the name nor the user changes whether the source answers: it was not asked.
    expect(check).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Host Sources" })).toBeInTheDocument();
  });

  it("saves a rename alone straight away", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("Name", "Renamed");
    await act(async () => press(/^Save/));
    expect(check).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith("s-pve", expect.objectContaining({ name: "Renamed" }));
    expect("token" in update.mock.calls[0][1]).toBe(false);
  });

  it("does not send or keep the saved token for a new address until told it may", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("HTTPS endpoint", "https://pve2.example.test:8006");
    expect(screen.getByText(/hosts already imported stay with this source/)).toBeInTheDocument();
    // The token field is empty and the address is another one: say so, and wait for a word.
    const notice = within(screen.getByRole("group", { name: /The address changed/ }));
    const allow = notice.getByRole("checkbox", { name: "Send the saved token to https://pve2.example.test:8006" });
    expect(allow).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
    fireEvent.submit(screen.getByRole("dialog", { name: "Edit Lab cluster" }));
    await act(async () => {});
    expect(check).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();

    fireEvent.click(allow);
    await act(async () => press("Check Connection"));
    // The form's token is still empty; the flag is what lets the core use the saved one.
    expect(check).toHaveBeenLastCalledWith(expect.any(String), "s-pve", expect.objectContaining({ location: "https://pve2.example.test:8006", token: "" }), true);
    await act(async () => press(/^Save/));
    expect(check).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith("s-pve", expect.objectContaining({ location: "https://pve2.example.test:8006", sendSavedToken: true }));
    expect("token" in update.mock.calls[0][1]).toBe(false);
  });

  it("asks again when the address changes after the word was given", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("HTTPS endpoint", "https://pve2.example.test:8006");
    fireEvent.click(screen.getByRole("checkbox", { name: /^Send the saved token to/ }));
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeEnabled();
    type("HTTPS endpoint", "https://pve3.example.test:8006");
    expect(screen.getByRole("checkbox", { name: "Send the saved token to https://pve3.example.test:8006" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeDisabled();
    // Back at the saved address there is nothing to ask.
    type("HTTPS endpoint", "https://pve.example.test:8006");
    expect(screen.queryByRole("group", { name: /The address changed/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeEnabled();
  });

  it("needs no word when a new token is typed for the new address", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("HTTPS endpoint", "https://pve2.example.test:8006");
    type("Secret", "user@pam!elti=new");
    expect(screen.queryByRole("group", { name: /The address changed/ })).toBeNull();
    await act(async () => press(/^Save/));
    expect(check).toHaveBeenCalledWith(expect.any(String), "s-pve", expect.objectContaining({ token: "user@pam!elti=new" }), false);
    const edit = update.mock.calls[0][1];
    expect(edit).toEqual(expect.objectContaining({ location: "https://pve2.example.test:8006", token: "user@pam!elti=new" }));
    expect("sendSavedToken" in edit).toBe(false);
  });

  it("takes the same address written another way for the same address", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("HTTPS endpoint", "https://PVE.example.test:8006/");
    expect(screen.queryByRole("group", { name: /The address changed/ })).toBeNull();
    await act(async () => press("Check Connection"));
    expect(check).toHaveBeenCalledWith(expect.any(String), "s-pve", expect.objectContaining({ token: "" }), false);
  });

  it("sends a token only when a new one is typed", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("Secret", "user@pam!elti=new");
    await act(async () => press(/^Save/));
    expect(update).toHaveBeenCalledWith("s-pve", expect.objectContaining({ token: "user@pam!elti=new" }));
  });

  it("asks before dropping changes on Back, and keeps them when told to", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("Name", "Half typed");
    press(/^Back/);
    const question = within(screen.getByRole("dialog", { name: "Discard changes?" }));
    press(/Keep Editing/i, question);
    expect(screen.getByLabelText("Name")).toHaveValue("Half typed");
    press(/^Back/);
    press(/^Discard/, within(screen.getByRole("dialog", { name: "Discard changes?" })));
    expect(screen.getByRole("dialog", { name: "Host Sources" })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("says what a wrong field needs, and does not save it", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("HTTPS endpoint", "http://pve.example.test:8006");
    expect(screen.getByText("The address must start with https://.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeDisabled();
    type("HTTPS endpoint", "");
    expect(screen.getByText("Enter the address to continue.")).toBeInTheDocument();
    type("Name", "   ");
    expect(screen.getByText("Enter a name to continue.")).toBeInTheDocument();
  });

  it("copes with a very long name and address", async () => {
    const long = { ...pve, name: "n".repeat(128), location: `https://${"a".repeat(600)}.example.test:8006` };
    list.mockResolvedValue([long]);
    await openSheet();
    const item = row(long.name);
    expect(item.getByText(long.location)).toHaveAttribute("title", long.location);
    press("Edit", item);
    expect(screen.getByLabelText("Name")).toHaveValue(long.name);
    expect(screen.getByLabelText("Name")).toHaveAttribute("maxlength", "128");
  });
});

describe("checking a connection", () => {
  it("asks the form's source and says how many hosts it shows, saving nothing", async () => {
    await newHetzner();
    await act(async () => press("Check Connection"));
    expect(check).toHaveBeenCalledWith(expect.any(String), null, expect.objectContaining({ name: "New project", provider: "hetzner", token: "typed-token" }), false);
    expect(screen.getByText("3 hosts visible")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(previewDraft).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    // Still the form: the source is saved only by Save.
    expect(screen.getByRole("dialog", { name: "New Source" })).toBeInTheDocument();
  });

  it("says one host as one", async () => {
    check.mockResolvedValue({ hosts: 1 });
    await newHetzner();
    await act(async () => press("Check Connection"));
    expect(screen.getByText("1 host visible")).toBeInTheDocument();
  });

  it("says why it failed, and the answer goes when the fields it was for change", async () => {
    check.mockRejectedValue({ code: "discoveryTls", args: {}, message: "the source's TLS certificate is not trusted" });
    await newHetzner();
    await act(async () => press("Check Connection"));
    expect(screen.getByRole("alert")).toHaveTextContent(/TLS certificate is not trusted/);
    // A check asked for by hand does not turn Save into Save Anyway.
    expect(screen.getByRole("button", { name: /^Save/ })).not.toHaveTextContent("Anyway");
    type("Read-only token", "another-token");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("can be stopped, and what it answers afterwards is not shown", async () => {
    let answer!: (value: { hosts: number }) => void;
    check.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await newHetzner();
    await act(async () => press("Check Connection"));
    expect(screen.getByText("Checking the connection…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
    const attempt = check.mock.calls[0][0];
    press("Stop");
    expect(cancel).toHaveBeenCalledWith(attempt);
    expect(screen.queryByText("Checking the connection…")).toBeNull();
    await act(async () => answer({ hosts: 7 }));
    expect(screen.queryByText("7 hosts visible")).toBeNull();
    expect(save).not.toHaveBeenCalled();
    // And it can be started again.
    check.mockResolvedValue({ hosts: 2 });
    await act(async () => press("Check Connection"));
    expect(screen.getByText("2 hosts visible")).toBeInTheDocument();
  });

  it("is stopped when the sheet closes under it", async () => {
    check.mockReturnValue(new Promise(() => {}));
    const { unmount } = await newHetzner();
    await act(async () => press("Check Connection"));
    const attempt = check.mock.calls[0][0];
    expect(cancel).not.toHaveBeenCalled();
    unmount();
    expect(cancel).toHaveBeenCalledWith(attempt);
  });
});

describe("a new source", () => {
  it("is saved by Save once its check has passed", async () => {
    await newHetzner();
    await act(async () => press(/^Save/));
    expect(check).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "New project", provider: "hetzner", token: "typed-token", username: "root" }));
    expect(screen.getByRole("dialog", { name: "Host Sources" })).toBeInTheDocument();
  });

  it("is not checked twice when it was just checked by hand", async () => {
    await newHetzner();
    await act(async () => press("Check Connection"));
    await act(async () => press(/^Save/));
    expect(check).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("is not saved when the check fails, until Save Anyway", async () => {
    check.mockRejectedValue({ code: "discoveryAuth", args: {}, message: "the source did not accept the token or credentials" });
    await newHetzner();
    await act(async () => press(/^Save/));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/did not accept the token/);
    expect(screen.getByText(/save the source as it is/)).toBeInTheDocument();
    await act(async () => press(/^Save Anyway/));
    expect(check).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "New project", token: "typed-token" }));
  });

  it("is checked again, not saved anyway, once the token that failed is corrected", async () => {
    check.mockRejectedValueOnce({ code: "discoveryAuth", args: {}, message: "refused" });
    await newHetzner();
    await act(async () => press(/^Save/));
    expect(screen.getByRole("button", { name: /^Save Anyway/ })).toBeInTheDocument();
    type("Read-only token", "right-token");
    expect(screen.queryByRole("button", { name: /^Save Anyway/ })).toBeNull();
    await act(async () => press(/^Save/));
    expect(check).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ token: "right-token" }));
  });

  it("is not saved when the check it started is stopped", async () => {
    check.mockReturnValue(new Promise(() => {}));
    await newHetzner();
    await act(async () => press(/^Save/));
    press("Stop");
    await act(async () => {});
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled();
  });

  it("stays unsaved through Preview changes, and is saved with the import", async () => {
    await newHetzner();
    await act(async () => press("Preview changes"));
    expect(previewDraft).toHaveBeenCalledWith(expect.objectContaining({ name: "New project", token: "typed-token" }), expect.any(String));
    expect(save).not.toHaveBeenCalled();
    expect(previewSaved).not.toHaveBeenCalled();
    expect(screen.getByText(/This source is not saved yet/)).toBeInTheDocument();

    // Back leaves it unsaved, with the form as it was.
    press(/^Back/);
    expect(screen.getByLabelText("Name")).toHaveValue("New project");
    expect(screen.getByLabelText("Read-only token")).toHaveValue("typed-token");
    expect(save).not.toHaveBeenCalled();

    await act(async () => press("Preview changes"));
    const id = previewDraft.mock.calls[0][0].id;
    await act(async () => press(/^Save Source and Import/));
    // The core saves the source it previewed together with its hosts.
    expect(apply).toHaveBeenCalledWith(id, "n-1", ["qemu:100"], []);
    expect(save).not.toHaveBeenCalled();
  });

  it("says why a preview failed and stays unsaved", async () => {
    previewDraft.mockRejectedValue({ code: "discoveryUnreachable", args: {}, message: "the source's address did not answer" });
    await newHetzner();
    await act(async () => press("Preview changes"));
    expect(screen.getByRole("alert")).toHaveTextContent(/did not answer/);
    expect(screen.getByRole("dialog", { name: "New Source" })).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("says when the source shows no hosts at all", async () => {
    previewDraft.mockResolvedValue({ nonce: "n-0", preview: { rows: [], vanished: [] } });
    await newHetzner();
    await act(async () => press("Preview changes"));
    expect(screen.getByText(/shows no hosts/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save Source and Import/ })).toBeDisabled();
  });

  it("asks for what its provider needs: a profile and regions for AWS, a file for Ansible", async () => {
    list.mockResolvedValue([]);
    await openSheet();
    press("Add Source");
    await act(async () => fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "aws" } }));
    expect(screen.getByLabelText("AWS profile")).toHaveValue("default");
    expect(screen.queryByLabelText("Read-only token")).toBeNull();
    type("Name", "Account");
    expect(screen.getByText("Enter at least one region to continue.")).toBeInTheDocument();
    type("Regions (comma-separated)", "eu-west-1");
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "ansible" } });
    expect(screen.getByLabelText("Inventory file")).toHaveValue("");
    expect(screen.getByText("Choose the inventory file to continue.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "proxmox" } });
    expect(screen.getByText("Enter the address to continue.")).toBeInTheDocument();
  });

  it("offers a phone only the providers read over HTTPS", async () => {
    useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, os: "ios", mobile: true } } as AppInfo });
    list.mockResolvedValue([]);
    await openSheet();
    press("Add Source");
    const offered = within(screen.getByLabelText("Provider")).getAllByRole("option").map((o) => o.textContent);
    expect(offered).toEqual(["Hetzner Cloud", "DigitalOcean", "Proxmox VE"]);
  });
});

/** The form of a new Proxmox VE source, with its name and address filled in. */
async function newProxmox() {
  list.mockResolvedValue([]);
  const view = await openSheet();
  press("Add Source");
  fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "proxmox" } });
  type("Name", "Lab");
  type("HTTPS endpoint", "https://pve.example.test:8006");
  return view;
}
const SECRET = "5f1c2a0e-9d7b-4c1e-8a55-0c2f6f1d3b9a";

describe("a Proxmox VE token", () => {
  it("is asked for as Proxmox VE shows it, with where to find it and what it looks like", async () => {
    await newProxmox();
    expect(screen.getByLabelText("Token ID")).toHaveAttribute("placeholder", "root@pam!elti");
    expect(screen.getByLabelText("Secret")).toHaveAttribute("type", "password");
    expect(screen.getByText(/Datacenter → Permissions → API Tokens.*user@realm!name.*user@realm!name=secret/)).toBeInTheDocument();
    // The user is the one of SSH, and says so.
    expect(screen.getByLabelText("SSH user")).toHaveValue("root");
    expect(screen.queryByLabelText("User")).toBeNull();
    expect(screen.queryByLabelText("Read-only token")).toBeNull();
  });

  it("says that only the secret was entered, and asks nothing with it", async () => {
    await newProxmox();
    type("Secret", SECRET);
    expect(screen.getByText(/The full token is needed, as user@realm!name=secret; only the secret was entered/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview changes" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("dialog", { name: "New Source" }));
    await act(async () => {});
    expect(check).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("says so directly when the Proxmox VE user was typed as the SSH user", async () => {
    await newProxmox();
    expect(screen.getByText(/Imported hosts will sign in as this user|hosts imported from this source/i)).toBeInTheDocument();
    type("SSH user", "user@pve");
    type("Secret", SECRET);
    expect(screen.getByText("user@pve looks like a Proxmox VE user. That belongs in the token ID (user@pve!name). Here goes the user Elti signs in to the guests as over SSH, such as root.")).toBeInTheDocument();
    // Put right, the note goes.
    type("Token ID", "user@pve!elti");
    type("SSH user", "root");
    expect(screen.queryByText(/looks like a Proxmox VE user/)).toBeNull();
    await act(async () => press("Check Connection"));
    expect(check).toHaveBeenCalledWith(expect.any(String), null, expect.objectContaining({ username: "root", token: `user@pve!elti=${SECRET}` }), false);
    // An SSH user of some other kind with an @ is left alone once the token has its own user.
    type("SSH user", "deploy@corp");
    expect(screen.queryByText(/looks like a Proxmox VE user/)).toBeNull();
  });

  it("takes a whole token pasted into either field apart, without the header's prefix and the line break", async () => {
    await newProxmox();
    type("Secret", `PVEAPIToken=user@pve!elti=${SECRET}\n`);
    expect(screen.getByLabelText("Token ID")).toHaveValue("user@pve!elti");
    expect(screen.getByLabelText("Secret")).toHaveValue(SECRET);
    type("Token ID", ` ops@pam!ci=another-secret `);
    expect(screen.getByLabelText("Token ID")).toHaveValue("ops@pam!ci");
    expect(screen.getByLabelText("Secret")).toHaveValue("another-secret");
    await act(async () => press(/^Save/));
    const sent = expect.objectContaining({ token: "ops@pam!ci=another-secret" });
    expect(check).toHaveBeenCalledWith(expect.any(String), null, sent, false);
    expect(save).toHaveBeenCalledWith(sent);
    // The form's own field for the ID is not sent.
    expect("tokenId" in save.mock.calls[0][0]).toBe(false);
  });

  it("says what an ID lacks: its token's name, its user, its secret", async () => {
    await newProxmox();
    type("Token ID", "user@pve");
    expect(screen.getByText(/The token has no name/)).toBeInTheDocument();
    type("Secret", SECRET);
    expect(screen.getByText(/The token has no name/)).toBeInTheDocument();
    type("Token ID", "user!elti");
    expect(screen.getByText(/must start with its user and realm/)).toBeInTheDocument();
    type("Secret", "");
    type("Token ID", "user@pve!elti");
    expect(screen.getByText("Enter the token’s secret to continue.")).toBeInTheDocument();
    type("Token ID", "");
    expect(screen.getByText("Enter the token ID to continue.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeDisabled();
    type("Token ID", "user@pve!elti");
    type("Secret", "with space");
    expect(screen.getByText(/with no spaces inside/)).toBeInTheDocument();
    type("Secret", SECRET);
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeEnabled();
  });

  it("keeps the saved token while only its ID is shown, and needs the secret of another one", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("Name", "Renamed");
    await act(async () => press(/^Save/));
    expect("token" in update.mock.calls[0][1]).toBe(false);

    press("Edit", row("Lab cluster"));
    type("Token ID", "ops@pam!ci");
    expect(screen.getByText("Enter the token’s secret to continue.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
    // A new secret alone belongs to the token that is saved.
    type("Token ID", "root@pam!elti");
    type("Secret", SECRET);
    await act(async () => press(/^Save/));
    expect(update).toHaveBeenLastCalledWith("s-pve", expect.objectContaining({ token: `root@pam!elti=${SECRET}` }));
  });

  it("lets a source saved with a token that is not one be renamed, and says what its check found", async () => {
    // Saved by a version that took any text for a token: there is no ID to show.
    list.mockResolvedValue([{ ...pve, tokenId: undefined }]);
    check.mockRejectedValue({ code: "discoveryTokenSecretOnly", args: {}, message: "only the secret was entered" });
    await openSheet();
    press("Edit", row("Lab cluster"));
    expect(screen.getByLabelText("Token ID")).toHaveValue("");
    await act(async () => press("Check Connection"));
    expect(screen.getByRole("alert")).toHaveTextContent(/only the secret was entered/);
    type("Name", "Renamed");
    await act(async () => press(/^Save/));
    expect(update).toHaveBeenCalledWith("s-pve", expect.objectContaining({ name: "Renamed" }));
    expect("token" in update.mock.calls[0][1]).toBe(false);
  });

  it("says what to look at when Proxmox VE refuses it", async () => {
    check.mockRejectedValue({ code: "discoveryProxmoxAuth", args: {}, message: "Proxmox VE did not accept the API token" });
    await newProxmox();
    type("Token ID", "user@pve!elti");
    type("Secret", SECRET);
    await act(async () => press("Check Connection"));
    const said = screen.getByRole("alert");
    expect(said).toHaveTextContent(/user@realm!name/);
    expect(said).toHaveTextContent(/expired/);
    expect(said).toHaveTextContent(/Privilege Separation/);
  });

  it("says where to look when the cluster shows no guest at all", async () => {
    check.mockResolvedValue({ hosts: 0 });
    await newProxmox();
    type("Token ID", "user@pve!elti");
    type("Secret", SECRET);
    await act(async () => press("Check Connection"));
    expect(screen.getByText("0 hosts visible")).toBeInTheDocument();
    expect(screen.getByText(/a token with Privilege Separation needs permissions of its own/)).toBeInTheDocument();
  });
});

describe("the other providers' fields", () => {
  it("say where each token comes from, and that an AWS profile is a name", async () => {
    await newHetzner();
    expect(screen.getByText(/Hetzner Console: Security → API Tokens/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Token ID")).toBeNull();
    expect(screen.getByLabelText("SSH user")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "digitalOcean" } });
    expect(screen.getByText(/droplet:read.*dop_v1_/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "aws" } });
    expect(screen.getByText(/profile in ~\/.aws\/config, not an access key/)).toBeInTheDocument();
    expect(screen.getByLabelText("SSH user")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "tailscale" } });
    expect(screen.getByLabelText("SSH user")).toBeInTheDocument();
    // A name with an @ is no Proxmox VE user anywhere else.
    type("SSH user", "root@pam");
    expect(screen.queryByText(/looks like a Proxmox VE user/)).toBeNull();
  });
});

describe("guests a source could not show", () => {
  const agent = { reason: "agent" as const, count: 1, names: ["windows"] };
  const many = { reason: "noAddress" as const, count: 12, names: ["a", "b", "c", "d", "e"] };

  it("are counted and named beside the result of a check, which is still a good one", async () => {
    check.mockResolvedValue({ hosts: 3, skipped: [agent, many] });
    await newProxmox();
    type("Token ID", "user@pve!elti");
    type("Secret", SECRET);
    await act(async () => press("Check Connection"));
    expect(screen.getByText("3 hosts visible")).toBeInTheDocument();
    expect(screen.getByText("The guest agent of 1 virtual machine does not answer: windows.")).toBeInTheDocument();
    // A long list: the first few, and how many more.
    expect(screen.getByText("12 guests have no address: a, b, c, d, e and 7 more.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    // It can be saved as it is: nothing failed.
    await act(async () => press(/^Save/));
    expect(check).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalled();
  });

  it("are shown in the list from the last check, and at once after a row's check", async () => {
    list.mockResolvedValue([{ ...pve, lastCheck: { at: NOW - 60_000, hosts: 14, error: null, skipped: [agent] } }, hetzner]);
    await openSheet();
    const lab = row("Lab cluster");
    expect(lab.getByText("14 hosts visible")).toBeInTheDocument();
    expect(lab.getByText("The guest agent of 1 virtual machine does not answer: windows.")).toBeInTheDocument();
    // A source whose check failed has no guests to name.
    expect(row("Hetzner production").queryByText(/guest/)).toBeNull();

    check.mockResolvedValue({ hosts: 13, skipped: [{ reason: "denied", count: 2, names: ["private", "vault"] }, { reason: "timeout", count: 1, names: ["slow"] }] });
    list.mockReturnValue(new Promise(() => {}));
    await act(async () => press("Check", lab));
    expect(lab.getByText("13 hosts visible")).toBeInTheDocument();
    expect(lab.getByText("The token may not read 2 guests: private, vault.")).toBeInTheDocument();
    expect(lab.getByText("1 guest did not answer in time: slow.")).toBeInTheDocument();
    expect(lab.queryByText(/guest agent/)).toBeNull();
  });

  it("are named in a preview, with the word that their hosts stay", async () => {
    previewSaved.mockResolvedValue({ ...batch, skipped: [agent, { reason: "unavailable", count: 1, names: ["odd"] }] });
    await openSheet();
    await act(async () => press("Preview changes", row("Lab cluster")));
    expect(screen.getByRole("dialog", { name: "Changes in Lab cluster" })).toBeInTheDocument();
    expect(screen.getByText("The guest agent of 1 virtual machine does not answer: windows.")).toBeInTheDocument();
    expect(screen.getByText("The address of 1 guest could not be read: odd.")).toBeInTheDocument();
    expect(screen.getByText(/Hosts already imported from them stay and are not treated as missing/)).toBeInTheDocument();
    // The skipped guest's host is not offered for deletion: only what the core calls missing is.
    expect(screen.queryByRole("checkbox", { name: /Delete missing host/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /web-03/ })).toBeChecked();
  });

  it("are still named when nothing else is shown, and a reason this version does not know reads as unread", async () => {
    previewSaved.mockResolvedValue({ nonce: "n-2", preview: { rows: [], vanished: [] }, skipped: [{ reason: "quorum" as never, count: 3, names: ["x".repeat(64) + "…", "y"] }] });
    await openSheet();
    await act(async () => press("Preview changes", row("Lab cluster")));
    expect(screen.getByText(/shows no hosts/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`^The addresses of 3 guests could not be read: ${"x".repeat(64)}…, y and 1 more\\.$`))).toBeInTheDocument();
  });

  it("are said in Russian with the right number", async () => {
    applyLanguageSetting("ru");
    list.mockResolvedValue([
      { ...pve, lastCheck: { at: NOW - 60_000, hosts: 14, error: null, skipped: [agent, { reason: "agent", count: 0, names: [] }] } },
      { ...hetzner, lastCheck: { at: NOW, hosts: 1, error: null, skipped: [{ reason: "timeout", count: 3, names: ["a", "b", "c"] }, { reason: "noAddress", count: 25, names: ["a", "b", "c", "d", "e"] }] } },
    ]);
    await openSheet();
    expect(screen.getByText("У 1 виртуальной машины не отвечает гостевой агент: windows.")).toBeInTheDocument();
    expect(screen.getByText("3 гостя не ответили вовремя: a, b, c.")).toBeInTheDocument();
    expect(screen.getByText("У 25 гостей нет адреса: a, b, c, d, e и ещё 20.")).toBeInTheDocument();
    press("Изменить", row("Lab cluster"));
    expect(screen.getByLabelText("Пользователь SSH")).toHaveValue("root");
    expect(screen.getByLabelText("ID токена")).toHaveValue("root@pam!elti");
    expect(screen.getByLabelText("Секрет")).toBeInTheDocument();
  });
});

describe("on a narrow screen", () => {
  beforeEach(() => {
    window.innerWidth = 390;
  });

  it("gives the list the whole page, and a source a page of its own with Back", async () => {
    await openSheet();
    // The list: no Back, its own Done and Add Source.
    expect(screen.getByRole("list", { name: "Host Sources" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
    press("Edit", row("Lab cluster"));
    expect(screen.queryByRole("list", { name: "Host Sources" })).toBeNull();
    // One Back, at the top of the page; the bottom keeps the actions.
    const back = screen.getAllByRole("button", { name: /^Back/ });
    expect(back).toHaveLength(1);
    expect(back[0]).toHaveClass("phone-back");
    expect(screen.getByRole("button", { name: "Check Connection" })).toBeInTheDocument();
    fireEvent.click(back[0]);
    expect(screen.getByRole("list", { name: "Host Sources" })).toBeInTheDocument();
  });

  it("asks before Back drops what was typed", async () => {
    await openSheet();
    press("Edit", row("Lab cluster"));
    type("Name", "Half typed");
    press(/^Back/);
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeInTheDocument();
  });
});

describe("opened from the store", () => {
  it("is there while the store says so, and closes with Done", async () => {
    render(<HostSources />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => useStore.getState().openHostSources());
    expect(screen.getByRole("dialog", { name: "Host Sources" })).toBeInTheDocument();
    press(/^Done/);
    await waitFor(() => expect(useStore.getState().hostSources).toBeNull());
  });

  it("closes when the vault locks", async () => {
    render(<HostSources />);
    await act(async () => useStore.getState().openHostSources({ source: "s-pve" }));
    expect(screen.getByRole("dialog", { name: "Host Sources" })).toBeInTheDocument();
    await act(async () => useLock.setState({ lock: { locked: true } as never }));
    expect(useStore.getState().hostSources).toBeNull();
  });
});
