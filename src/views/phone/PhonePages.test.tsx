// The phone's pages (PhoneHosts.dc.html, PhoneTerminal.dc.html,
// PhoneEnvAndroid.dc.html, PhoneEnvIOS.dc.html): hosts in their groups with what is connected, a
// session with the key row over the keyboard, the phone's shell with what it
// can do, the containers on the saved hosts, and the vault's lists as pages of Settings.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScreenControl } from "../../components/terminal/Screen";
import { type AppInfo, type EnvironmentList, type Host, type Snippet, type SshKey, type Vault, api } from "../../lib/api";
import { goBack } from "../../lib/back";
import { ACCOUNT } from "../../lib/features";
import { applyLanguageSetting } from "../../lib/i18n";
import { lockLine } from "../../lib/lock";
import { HOME, newPane, singlePaneTab, useStore } from "../../lib/store";
import { SAVED_HOSTS, hostsList, pveList, vmList } from "../../test/environments";
import { KeysView } from "../KeysView";
import { PhoneEnvironments } from "./PhoneEnvironments";
import { PhoneHosts, hostGroups } from "./PhoneHosts";
import { unlockWay } from "./PhoneLock";
import { PhoneSettings } from "./PhoneSettings";
import { PhoneSnippets, shownSnippets } from "./PhoneSnippets";
import { PhoneTerminal } from "./PhoneTerminal";
import { PhonePageContext } from "./parts";
import { PHONE, resetWindowWidth, setWindowWidth } from "../../test/viewport";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

/** The screen stood in for: what the row and the keyboard send arrives here. */
const screenControl = { sent: [] as string[], applicationCursor: false };
let typed: ((data: string) => void) | undefined;
vi.mock("../../components/terminal/SessionPane", () => ({
  SessionPane: ({ control, onTyped }: { control: RefObject<ScreenControl | null>; onTyped(data: string): void }) => {
    control.current = {
      send: (text: string) => screenControl.sent.push(text),
      focus: () => undefined,
      find: () => true,
      stopFinding: () => undefined,
      paste: () => undefined,
      clear: () => undefined,
      copy: () => undefined,
      pasteClipboard: () => undefined,
      selectAll: () => undefined,
      hasSelection: false,
      mouseTracking: false,
      open: true,
      bracketed: false,
      get applicationCursor() {
        return screenControl.applicationCursor;
      },
    };
    typed = onTyped;
    return <div data-testid="screen" />;
  },
}));

function host(label: string, patch: Partial<Host> = {}): Host {
  return {
    id: `h-${label}`,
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

const GROUPS = [
  { id: "g-prod", name: "Production", updatedAt: 0 },
  { id: "g-stage", name: "Staging", updatedAt: 0 },
];
const HOSTS = [host("web-prod-1", { groupId: "g-prod" }), host("db-prod", { groupId: "g-prod" }), host("pi", {}), host("web-stage", { groupId: "g-stage", tags: ["blue"] })];
const EMPTY: Vault = { groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] };

function info(os: string): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, mobile: true, localTerminal: os !== "ios", environments: os !== "ios", sshAgent: false, sshConfigImport: false, cli: false, backgroundSessions: os !== "ios" },
    home: "/data/user/0/sh.elti.app",
    vaultError: null,
    systemLanguages: ["en"],
  };
}

const initial = useStore.getState();

beforeEach(() => {
  setWindowWidth(PHONE);
  applyLanguageSetting("en");
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  screenControl.sent = [];
  screenControl.applicationCursor = false;
  useStore.setState({ ...initial, info: info("android"), vault: { ...EMPTY, groups: GROUPS, hosts: HOSTS }, tabs: [], activeTab: HOME });
});

afterEach(() => {
  resetWindowWidth();
  cleanup();
  document.getElementById("overlay")?.remove();
  vi.restoreAllMocks();
  applyLanguageSetting("system");
});

describe("hosts on a phone", () => {
  it("are in their groups in the vault's order, loose ones last, groups with no match left out", () => {
    const vault = { groups: GROUPS, hosts: HOSTS };
    expect(hostGroups(vault, "", "Ungrouped").map((g) => [g.name, g.hosts.map((h) => h.label)])).toEqual([
      ["Production", ["web-prod-1", "db-prod"]],
      ["Staging", ["web-stage"]],
      ["Ungrouped", ["pi"]],
    ]);
    // By name, address, user or tag.
    expect(hostGroups(vault, " WEB ", "Ungrouped").map((g) => g.name)).toEqual(["Production", "Staging"]);
    expect(hostGroups(vault, "blue", "Ungrouped").map((g) => g.hosts.map((h) => h.label))).toEqual([["web-stage"]]);
  });

  it("show each group with its count and which host is connected", () => {
    const pane = { ...newPane("p-web", HOSTS[0], null), status: "open" as const };
    useStore.setState({ tabs: [singlePaneTab(pane)] });
    render(<PhoneHosts />);
    expect(screen.getByRole("heading", { name: "Hosts" })).toBeInTheDocument();
    const prod = within(screen.getByRole("group", { name: "Production" }));
    expect(prod.getByText("2")).toBeInTheDocument();
    const row = prod.getByRole("button", { name: "Connect to web-prod-1" });
    expect(within(row).getByText("Connected")).toBeInTheDocument();
    expect(within(row).getByText("deploy@web-prod-1.example.net")).toBeInTheDocument();
  });

  it("connect on a tap, or go back to the session already open", () => {
    const openTerminal = vi.fn();
    useStore.setState({ openTerminal });
    render(<PhoneHosts />);
    fireEvent.click(screen.getByRole("button", { name: "Connect to db-prod" }));
    expect(openTerminal).toHaveBeenCalledWith(HOSTS[1]);

    const pane = { ...newPane("p-web", HOSTS[0], null), status: "open" as const };
    act(() => useStore.setState({ tabs: [singlePaneTab(pane)], activeTab: HOME }));
    fireEvent.click(screen.getByRole("button", { name: "Connect to web-prod-1" }));
    expect(useStore.getState().activeTab).toBe("p-web");
    expect(openTerminal).toHaveBeenCalledTimes(1);
  });

  it("bring up a host's actions as a sheet on a long press, and the tap that ends it connects nowhere", () => {
    vi.useFakeTimers();
    const openTerminal = vi.fn();
    const openFiles = vi.fn();
    useStore.setState({ openTerminal, openFiles });
    render(<PhoneHosts />);
    const row = screen.getByRole("button", { name: "Connect to db-prod" });
    fireEvent.pointerDown(row, { clientX: 100, clientY: 200, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(600));
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    vi.useRealTimers();
    expect(openTerminal).not.toHaveBeenCalled();

    const sheet = screen.getByRole("menu", { name: "db-prod" });
    expect(sheet).toHaveClass("menu-sheet");
    expect(within(sheet).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Connect", "Open Files", "Edit…", "Duplicate", "Copy Address", "Delete…", "Cancel"]);
    fireEvent.click(within(sheet).getByRole("menuitem", { name: "Open Files" }));
    expect(openFiles).toHaveBeenCalledWith(HOSTS[1]);
    expect(screen.queryByRole("menu")).toBeNull();

    // Cancel does nothing; a tap afterwards connects as before.
    vi.useFakeTimers();
    fireEvent.pointerDown(row, { pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(600));
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
    expect(openTerminal).not.toHaveBeenCalled();
    fireEvent.click(row);
    expect(openTerminal).toHaveBeenCalledWith(HOSTS[1]);

    // The system's Back closes the sheet, as Cancel does.
    openTerminal.mockClear();
    vi.useFakeTimers();
    fireEvent.pointerDown(row, { pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(600));
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    vi.useRealTimers();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    act(() => void expect(goBack()).toBe(true));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it("say what a connected host's monitor measured in a line of its own under the name and the state, as wide as the row", async () => {
    vi.spyOn(api, "hostMonitor").mockResolvedValue({ load: 0.42, memoryPercent: 63, disk: { mount: "/var", percent: 93 }, uptimeSeconds: 827356 });
    const pane = { ...newPane("p-web", HOSTS[0], null), status: "open" as const };
    useStore.setState({ tabs: [singlePaneTab(pane)] });
    render(<PhoneHosts />);
    const disk = await screen.findByText(/Disk 93/);
    const row = screen.getByRole("button", { name: "Connect to web-prod-1" });
    const line = disk.closest("[title]")!;
    expect(row).toContainElement(line as HTMLElement);
    // Not in the narrow column beside "Connected", where it broke a word at a time.
    expect(line.closest(".phone-row-detail")).toBeNull();
    const top = within(row).getByText("Connected").closest(".phone-row-title, .flex.items-center.gap-3");
    expect(top).not.toContainElement(line as HTMLElement);
    expect(disk).toHaveClass("whitespace-nowrap", "text-warn");
    // A host with no session open has no such line.
    expect(within(screen.getByRole("button", { name: "Connect to db-prod" })).queryByText(/Disk/)).toBeNull();
  });

  it("narrow to the search", () => {
    render(<PhoneHosts />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search hosts" }), { target: { value: "nothing" } });
    expect(screen.getByText("No host matches “nothing”.")).toBeInTheDocument();
  });
});

describe("snippets on a phone", () => {
  it("are by name, and narrowed by name or script", () => {
    const s = (name: string, script: string) => ({ id: name, name, script }) as Snippet;
    const all = [s("tail logs", "journalctl -f"), s("disk", "df -h"), s("Backup", "restic backup")];
    expect(shownSnippets(all, "").map((x) => x.name)).toEqual(["Backup", "disk", "tail logs"]);
    expect(shownSnippets(all, "DF").map((x) => x.name)).toEqual(["disk"]);
  });

  it("opens the editor from the row's separate info button", () => {
    const snippet = { id: "s1", name: "Disk", script: "df -h", askBeforeRunning: false } as Snippet;
    useStore.setState(({ vault }) => ({ vault: { ...vault, snippets: [snippet] } }));
    render(<PhoneSnippets />);

    const edit = screen.getByRole("button", { name: "Edit Disk" });
    expect(edit.querySelector(".lucide-info")).toBeInTheDocument();
    fireEvent.click(edit);
    const editor = screen.getByRole("dialog", { name: "Edit Disk" });
    expect(within(editor).getByDisplayValue("df -h")).toBeInTheDocument();

    fireEvent.click(within(editor).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /details.*Disk/i })).toBeInTheDocument();
  });
});

describe("a session on a phone", () => {
  function renderSession() {
    const pane = { ...newPane("p-web", HOSTS[0], null), status: "open" as const };
    const tab = singlePaneTab(pane);
    useStore.setState({ tabs: [tab], activeTab: tab.id });
    render(<PhoneTerminal tab={tab} active />);
    return within(screen.getByRole("toolbar", { name: "Keys the keyboard lacks" }));
  }

  it("has Back to Hosts, the host's name and how it is connected", () => {
    renderSession();
    expect(screen.getByText("web-prod-1")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
    fireEvent.click(screen.getByRole("button", { name: "Back to Hosts" }));
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("sends Esc, Tab and the arrows from the row, in the form the program asked for", () => {
    const row = renderSession();
    fireEvent.click(row.getByRole("button", { name: "esc" }));
    fireEvent.click(row.getByRole("button", { name: "tab" }));
    fireEvent.click(row.getByRole("button", { name: "Up" }));
    screenControl.applicationCursor = true;
    fireEvent.click(row.getByRole("button", { name: "Left" }));
    expect(screenControl.sent).toEqual(["\x1b", "\t", "\x1b[A", "\x1bOD"]);
  });

  it("holds Ctrl for the next key on a tap, and until tapped again on two", () => {
    const row = renderSession();
    const ctrl = row.getByRole("button", { name: "ctrl" });
    fireEvent.click(ctrl);
    expect(ctrl).toHaveAttribute("aria-pressed", "true");
    act(() => typed?.("c"));
    expect(screenControl.sent).toEqual(["\x03"]);
    expect(ctrl).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(ctrl);
    fireEvent.click(ctrl);
    const locked = row.getByRole("button", { name: "ctrl, locked" });
    act(() => typed?.("d"));
    act(() => typed?.("l"));
    expect(screenControl.sent).toEqual(["\x03", "\x04", "\x0c"]);
    expect(locked).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(locked);
    expect(row.getByRole("button", { name: "ctrl" })).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the keyboard up: a key of the row does not take the focus", () => {
    const row = renderSession();
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    row.getByRole("button", { name: "esc" }).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("opens the snippets to type one in", () => {
    renderSession();
    fireEvent.click(screen.getByRole("button", { name: "Show snippets" }));
    expect(screen.getByRole("dialog", { name: "Snippets" })).toBeInTheDocument();
  });
});

describe("environments on Android", () => {
  it("have the phone's shell with what it can and cannot do, and a tap opens it", async () => {
    const list: EnvironmentList = {
      profiles: [
        {
          id: "sh",
          name: "sh",
          program: "/system/bin/sh",
          args: "",
          cwd: "",
          env: [],
          group: "local",
          foundKey: "android-sh",
          foundBy: null,
          foundName: null,
          version: null,
          hidden: false,
          missing: false,
          inMenu: true,
          firstChoice: true,
          lastOpenedAt: null,
          hiddenWhy: null,
          wsl: null,
        },
      ],
      defaultProfile: "sh",
      checkedAt: 0,
      loginMissing: null,
    } as unknown as EnvironmentList;
    vi.spyOn(api, "environments").mockResolvedValue(list);
    const openEnvironment = vi.fn();
    useStore.setState({ environments: list, openEnvironment });
    render(<PhoneEnvironments />);
    const phone = within(screen.getByRole("group", { name: "This phone" }));
    expect(phone.getByText(/su, apt and sudo are not/)).toBeInTheDocument();
    fireEvent.click(phone.getByRole("button", { name: "Open sh" }));
    expect(openEnvironment).toHaveBeenCalledWith("sh");
    // A found profile is hidden, not deleted: a swipe to the left shows Edit and Hide, and a long press the rest.
    const row = phone.getByRole("button", { name: "Open sh" }).closest<HTMLElement>(".phone-swipe")!;
    expect([...row.querySelectorAll(".phone-swipe-action")].map((button) => button.textContent)).toEqual(["Edit", "Hide"]);
    const hide = vi.spyOn(api, "profileHide").mockResolvedValue(undefined as never);
    fireEvent.click(within(row).getByRole("button", { name: "sh: Hide" }));
    expect(hide).toHaveBeenCalledWith("sh", "android-sh", true);
    vi.useFakeTimers();
    fireEvent.pointerDown(row.querySelector(".phone-row")!, { clientX: 100, clientY: 200, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(600));
    fireEvent.pointerUp(row.querySelector(".phone-row")!);
    fireEvent.click(row.querySelector(".phone-row")!);
    vi.useRealTimers();
    // No Split Right on a phone: a session there is a page.
    expect(within(screen.getByRole("menu", { name: "sh" })).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open", "Edit…", "Hide", "Cancel"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
    // Its details on a page of their own, with Back.
    fireEvent.click(phone.getByRole("button", { name: "Details of sh" }));
    expect(screen.getByRole("button", { name: "Back to Environments" })).toBeInTheDocument();
  });

  it("lists the containers on the saved hosts on an iPhone, and looks on a host when asked (PhoneEnvIOS.dc.html)", () => {
    // An iPhone: no shell of its own, nor engines; the hosts' containers and one's own profile.
    const all = hostsList();
    const list: EnvironmentList = {
      ...all,
      profiles: all.profiles.filter((p) => p.group === "custom" || p.engine?.startsWith("ssh:")),
      engines: all.engines.filter((e) => e.host),
    };
    vi.spyOn(api, "environments").mockResolvedValue(list);
    const look = vi.spyOn(api, "containerLookHost").mockResolvedValue();
    const openEnvironment = vi.fn();
    useStore.setState({
      environments: list,
      openEnvironment,
      info: info("ios"),
      vault: { ...EMPTY, hosts: SAVED_HOSTS.map((h) => host(h.label, { id: h.id, color: h.color })) },
    });
    render(<PhoneEnvironments />);
    expect(screen.getByText(/iOS lets no app start a shell/)).toBeInTheDocument();
    // A host's group with its engine, its containers with how they are.
    const staging = within(screen.getByRole("group", { name: "staging-api" }));
    expect(staging.getByText("Docker")).toBeInTheDocument();
    expect(staging.getByText("ghcr.io/acme/api:1.42", { exact: false })).toBeInTheDocument();
    expect(staging.getAllByText("Running")).toHaveLength(2);
    fireEvent.click(staging.getByRole("button", { name: "Open api" }));
    expect(openEnvironment).toHaveBeenCalledWith("s-api");
    // An engine that refused: why, and Try Again.
    const db = within(screen.getByRole("group", { name: "db-primary" }));
    expect(db.getByText("Podman")).toBeInTheDocument();
    fireEvent.click(db.getByRole("button", { name: "Try Again" }));
    expect(look).toHaveBeenLastCalledWith("h-db");
    // A host not looked at yet: a row that looks.
    const nas = within(screen.getByRole("group", { name: "nas" }));
    fireEvent.click(nas.getByRole("button", { name: /Look for Containers/ }));
    expect(look).toHaveBeenLastCalledWith("h-nas");
    // Neither engine there: said, with Look Again.
    const pi = within(screen.getByRole("group", { name: "pi-hole" }));
    expect(pi.getByText(/No Docker, Podman or Proxmox is installed/)).toBeInTheDocument();
    expect(pi.getByRole("button", { name: "Look Again" })).toBeInTheDocument();
    // One's own profile last.
    const groups = screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups.at(-1)).toBe("Custom");
    // A container's details on a page of their own.
    fireEvent.click(staging.getByRole("button", { name: "Details of nginx" }));
    expect(screen.getByRole("button", { name: "Back to Environments" })).toBeInTheDocument();
  });
});

describe("Proxmox LXC on a phone", () => {
  it("lists a host's containers with their address and state, and does to one what its engine offers", async () => {
    const all = pveList();
    const list: EnvironmentList = { ...all, profiles: all.profiles.filter((p) => p.group === "container") };
    vi.spyOn(api, "environments").mockResolvedValue(list);
    const action = vi.spyOn(api, "containerAction").mockResolvedValue();
    useStore.setState({ environments: list, openEnvironment: vi.fn(), info: info("ios"), vault: { ...EMPTY, hosts: [host("pve", { id: "h-pve" })] } });
    render(<PhoneEnvironments />);
    const pve = within(screen.getByRole("group", { name: "pve" }));
    // By the product's name, never the program's.
    expect(pve.getByText("Proxmox LXC")).toBeInTheDocument();
    expect(pve.getByText(/debian · 10\.0\.0\.11/)).toBeInTheDocument();
    expect(pve.getByRole("img", { name: "Locked (backup)" })).toBeInTheDocument();
    expect(pve.getByText("Stopped")).toBeInTheDocument();
    // A long press: what can be done to it, among the rest.
    const row = pve.getByRole("button", { name: "Open web" }).closest<HTMLElement>(".phone-swipe")!;
    vi.useFakeTimers();
    fireEvent.pointerDown(row.querySelector(".phone-row")!, { clientX: 100, clientY: 200, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(600));
    fireEvent.pointerUp(row.querySelector(".phone-row")!);
    fireEvent.click(row.querySelector(".phone-row")!);
    vi.useRealTimers();
    const items = within(screen.getByRole("menu", { name: "web" })).getAllByRole("menuitem").map((item) => item.textContent);
    expect(items.slice(0, 5)).toEqual(["Open", "Start", "Shut Down", "Restart", "Force Stop…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Shut Down" }));
    await act(async () => {});
    expect(action).toHaveBeenCalledWith("ct-web", "shutdown");
    // Stopping by force asks first, from the details too.
    fireEvent.click(pve.getByRole("button", { name: "Details of web" }));
    fireEvent.click(screen.getByRole("button", { name: "Force Stop…" }));
    const sheet = screen.getByRole("dialog", { name: "Stop web without shutting it down?" });
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(within(sheet).getByRole("button", { name: "Force Stop" }));
    await act(async () => {});
    expect(action).toHaveBeenLastCalledWith("ct-web", "forceStop");
  });
});

describe("Proxmox virtual machines on a phone", () => {
  it("lists a host's machines, opens one by its console, explains one that has none, and asks before a stop by force", async () => {
    const all = vmList();
    const list: EnvironmentList = { ...all, profiles: all.profiles.filter((p) => p.group === "container") };
    vi.spyOn(api, "environments").mockResolvedValue(list);
    const action = vi.spyOn(api, "containerAction").mockResolvedValue();
    const openEnvironment = vi.fn();
    useStore.setState({ environments: list, openEnvironment, info: info("ios"), vault: { ...EMPTY, hosts: [host("pve", { id: "h-pve" })] } });
    render(<PhoneEnvironments />);
    // Two groups under the one host: its containers, and its machines.
    const groups = screen.getAllByRole("group", { name: "pve" });
    expect(groups).toHaveLength(2);
    const vms = within(groups[1]);
    expect(vms.getByText("Proxmox VM")).toBeInTheDocument();
    expect(vms.getByText("Linux · 10.0.0.20")).toBeInTheDocument();
    expect(vms.getByText("Windows 11 · 10.0.0.21 · no console")).toBeInTheDocument();
    expect(vms.getByText("Paused")).toBeInTheDocument();
    fireEvent.click(vms.getByRole("button", { name: "Open ubuntu" }));
    expect(openEnvironment).toHaveBeenCalledWith("vm-ubuntu");
    // No serial port and no address: why, and how to get one; nothing opens.
    fireEvent.click(vms.getByRole("button", { name: "Open legacy" }));
    const none = within(screen.getByRole("dialog", { name: "legacy has no console to open" }));
    expect(none.getByText("qm set 202 -serial0 socket")).toBeInTheDocument();
    fireEvent.click(none.getByRole("button", { name: /Cancel/ }));
    // No port, but an address: over SSH through the node.
    fireEvent.click(vms.getByRole("button", { name: "Open win11" }));
    const ssh = within(screen.getByRole("dialog", { name: "Connect to win11 over SSH" }));
    fireEvent.click(ssh.getByRole("button", { name: /Cancel/ }));
    expect(openEnvironment).toHaveBeenCalledTimes(1);
    // The details: what a machine offers, and the question before a stop by force.
    fireEvent.click(vms.getByRole("button", { name: "Details of ubuntu" }));
    fireEvent.click(screen.getByRole("button", { name: "Suspend" }));
    await act(async () => {});
    expect(action).toHaveBeenCalledWith("vm-ubuntu", "suspend");
    fireEvent.click(screen.getByRole("button", { name: "Force Stop…" }));
    const sheet = screen.getByRole("dialog", { name: "Stop ubuntu without shutting it down?" });
    expect(within(sheet).getByText(/what the guest had not written to disk is lost/)).toBeInTheDocument();
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(within(sheet).getByRole("button", { name: "Force Stop" }));
    await act(async () => {});
    expect(action).toHaveBeenLastCalledWith("vm-ubuntu", "forceStop");
  });
});

describe("Settings on a phone", () => {
  it("is a list of pages, and the vault's lists come up as pages with Back", () => {
    const k = { id: "k1", name: "deploy-2026", publicKey: "ssh-ed25519 AAAA", algorithm: "ssh-ed25519", fingerprint: "SHA256:abcdefghijklmnop", hasPassphrase: false, updatedAt: 0, addedAt: 0, encrypted: false, bits: null, file: null } as SshKey;
    useStore.setState({ vault: { ...EMPTY, keys: [k] } });
    render(<PhoneSettings />);
    fireEvent.click(screen.getByRole("button", { name: /^Keys/ }));
    // Not the desktop's table and inspector: a list, with Back to Settings.
    expect(screen.getByRole("list", { name: "Keys" })).toBeInTheDocument();
    expect(screen.getByText("deploy-2026")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Settings" }));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
  });

  it("opens Host Sources from its row", () => {
    useStore.setState({ hostSources: null });
    render(<PhoneSettings />);
    fireEvent.click(screen.getByRole("button", { name: /^Host Sources/ }));
    expect(useStore.getState().hostSources).toEqual({});
    useStore.setState({ hostSources: null });
  });

  it("has no Account in a build without ELTI_ACCOUNT, as every release build is, even when asked to open on it", () => {
    expect(ACCOUNT).toBe(false);
    render(<PhoneSettings />);
    expect(screen.getByRole("button", { name: /^General/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Account/ })).toBeNull();
    cleanup();
    render(<PhoneSettings initial="account" />);
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Account/ })).toBeNull();
  });

  it("draws the desktop's views as they are outside a phone page", () => {
    render(
      <PhonePageContext.Provider value={null}>
        <KeysView />
      </PhonePageContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Back to Settings" })).toBeNull();
  });
});

describe("the lock on a phone", () => {
  const lock = { unlockWith: "system" as const, touchId: true };
  it("asks for Face ID on an iPhone, a fingerprint on Android, the passcode without either", () => {
    expect(unlockWay("ios", lock, true).key).toBe("phone.lock.unlockFaceId");
    expect(unlockWay("android", lock, true).key).toBe("phone.lock.unlockFingerprint");
    expect(unlockWay("android", { ...lock, touchId: false }, true).key).toBe("phone.lock.unlockPasscode");
    // Turned off in Settings.
    expect(unlockWay("ios", lock, false).key).toBe("phone.lock.unlockPasscode");
    expect(unlockWay("ios", { ...lock, unlockWith: "password" }, true).key).toBe("lock.screen.unlock");
  });

  it("names what the phone has, as the core says: Touch ID on an iPhone with a home button, face unlock on Android", () => {
    expect(unlockWay("ios", { ...lock, biometry: "touchId" }, true).key).toBe("lock.screen.unlockTouchId");
    expect(unlockWay("ios", { ...lock, biometry: "faceId" }, true).key).toBe("phone.lock.unlockFaceId");
    expect(unlockWay("android", { ...lock, biometry: "face" }, true).key).toBe("phone.lock.unlockFace");
    const at = Date.now();
    const unlocked = { locked: false, since: at, how: "touchId", unlockWith: "system", touchId: true, passwordSet: false, canLock: true, closedSessions: false } as const;
    expect(lockLine({ ...unlocked, biometry: "touchId" }, at, "ios")).toMatch(/^Unlocked with Touch ID/);
    expect(lockLine({ ...unlocked, biometry: "face" }, at, "android")).toMatch(/^Unlocked with Face Unlock/);
  });

  it("says in Settings how it was unlocked, in the phone's words", () => {
    const at = Date.now();
    const unlocked = { locked: false, since: at, how: "touchId", unlockWith: "system", touchId: true, passwordSet: false, canLock: true, closedSessions: false } as const;
    expect(lockLine(unlocked, at, "ios")).toMatch(/^Unlocked with Face ID/);
    expect(lockLine(unlocked, at, "android")).toMatch(/^Unlocked with a fingerprint/);
    expect(lockLine({ ...unlocked, how: "password" }, at, "android")).toMatch(/^Unlocked with the phone’s passcode/);
    expect(lockLine(unlocked, at, "macos")).toMatch(/^Unlocked with Touch ID/);
  });
});
