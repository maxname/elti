// The main window chooses the phone shell on iOS and Android and in a window
// as narrow as a phone: the sections in a bar at the bottom, a session on the
// whole screen, Settings as a list of pages, and the lock screen over it.
// On a stand-in core, with the sections' own pages stood in for.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../../App";
import { type AppInfo, DEFAULT_SETTINGS, type Vault, type VaultLock } from "../../lib/api";
import { applyLanguageSetting } from "../../lib/i18n";
import { useLock } from "../../lib/lock";
import { HOME, type Tab, newPane, singlePaneTab, useStore } from "../../lib/store";

vi.mock("./PhoneTerminal", () => ({ PhoneTerminal: ({ tab }: { tab: { id: string } }) => <p>terminal {tab.id}</p> }));
vi.mock("../FilesView", () => ({ FilesView: ({ tab, onBack }: { tab: { id: string }; onBack?(): void }) => <><p>files {tab.id}</p><button onClick={onBack}>Back to Session</button></> }));
vi.mock("./PhoneHosts", () => ({ PhoneHosts: () => <p>the hosts</p> }));
vi.mock("./PhoneEnvironments", () => ({ PhoneEnvironments: () => <p>the environments</p> }));
vi.mock("./PhoneSnippets", () => ({ PhoneSnippets: () => <p>the snippets</p> }));
// The desktop's own, for the window that is not a phone.
vi.mock("../TerminalView", () => ({ TerminalView: ({ tab }: { tab: { id: string } }) => <p>terminal {tab.id}</p> }));
vi.mock("../HostsView", () => ({ HostsView: () => <p>the hosts</p> }));
vi.mock("../EnvironmentsView", () => ({ EnvironmentsView: () => <p>the environments</p> }));
vi.mock("../SnippetsView", () => ({ SnippetsView: () => <p>the snippets</p>, PendingSnippetRun: () => null }));
vi.mock("../KeysView", () => ({ KeysView: () => <p>the keys</p> }));
vi.mock("../KnownHostsView", () => ({ KnownHostsView: () => <p>the known hosts</p> }));
vi.mock("../ForwardsView", () => ({ ForwardsView: () => <p>the rules</p> }));
vi.mock("../SettingsWindow", () => ({
  GeneralPane: () => <p>general settings</p>,
  TerminalPane: () => <p>terminal settings</p>,
  ConnectionsPane: () => <p>connection settings</p>,
  VaultPane: () => <p>vault settings</p>,
}));

function info(os: string): AppInfo {
  const ios = os === "ios";
  const mobile = ios || os === "android";
  return {
    version: "0.0.0",
    capabilities: {
      os,
      mobile,
      localTerminal: !ios,
      environments: true,
      sshAgent: !mobile,
      sshConfigImport: !mobile,
      cli: !mobile,
      backgroundSessions: !ios,
    },
    home: "/data/user/0/sh.elti.app",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

const UNLOCKED = { locked: false, since: 0, how: "opened", unlockWith: "system", touchId: true } as VaultLock;
const LOCKED = { locked: true, since: Date.now(), how: "sleep", unlockWith: "system", touchId: true } as VaultLock;
const EMPTY: Vault = { groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] };

let answers: Record<string, unknown>;

const initial = useStore.getState();
const width = window.innerWidth;

beforeEach(() => {
  applyLanguageSetting("en");
  answers = {
    app_info: info("ios"),
    settings_get: DEFAULT_SETTINGS,
    vault_lock_status: UNLOCKED,
    vault_snapshot: EMPTY,
    forward_statuses: {},
    environments_list: { profiles: [], defaultProfile: null, checkedAt: 0, loginMissing: null },
  };
  mockWindows("main");
  mockIPC((cmd) => answers[cmd] ?? null, { shouldMockEvents: true });
  useStore.setState({ ...initial, info: null, vault: EMPTY, tabs: [], activeTab: HOME, section: "hosts", notice: null });
});

afterEach(() => {
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
});

const sections = () => within(screen.getByRole("tablist", { name: "Sections" }));

describe("the phone shell", () => {
  it("is what an iPhone gets: the four sections, Environments with the hosts' containers, and no tab strip", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    expect(
      sections()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Hosts", "Environments", "Snippets", "Settings"]);
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    // Nor the desktop's sidebar.
    expect(screen.queryByText("Known Hosts")).toBeNull();
    expect(document.querySelector('[data-shell="phone"]')).not.toBeNull();
  });

  it("has no Environments with a core from before them", async () => {
    answers.app_info = { ...info("ios"), capabilities: { ...info("ios").capabilities, environments: undefined } };
    render(<App />);
    await screen.findByText("the hosts");
    expect(
      sections()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Hosts", "Snippets", "Settings"]);
  });

  it("has Environments on Android", async () => {
    answers.app_info = info("android");
    render(<App />);
    await screen.findByText("the hosts");
    expect(
      sections()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Hosts", "Environments", "Snippets", "Settings"]);
    fireEvent.click(sections().getByRole("tab", { name: "Environments" }));
    expect(await screen.findByText("the environments")).toBeInTheDocument();
    expect(useStore.getState().section).toBe("environments");
  });

  it("shows the section chosen, and Settings as a list of pages, each with Back", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    fireEvent.click(sections().getByRole("tab", { name: "Snippets" }));
    expect(screen.getByText("the snippets")).toBeInTheDocument();
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Vault/ }));
    expect(screen.getByText("vault settings")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Settings" }));
    // The vault's other sections, which the desktop has in its sidebar.
    fireEvent.click(screen.getByRole("button", { name: /^Keys/ }));
    expect(screen.getByText("the keys")).toBeInTheDocument();
  });

  it("opens Settings on its list again when its tab is tapped on a page", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(screen.getByText("terminal settings")).toBeInTheDocument();
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(screen.queryByText("terminal settings")).toBeNull();
    expect(screen.getByRole("button", { name: /^Port Forwarding/ })).toBeInTheDocument();
  });

  it("goes to Settings when asked from elsewhere", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    await act(() => emit("show-settings"));
    expect(sections().getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  });

  it("puts a session on the whole screen, and keeps it open behind the sections, a tap away", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const tab = singlePaneTab({ ...newPane("t-web", null, null), hostId: "h-web", title: "web-01" });
    act(() => useStore.setState({ tabs: [tab], activeTab: tab.id }));
    expect(screen.getByText("terminal t-web")).toBeVisible();
    // The sections give the screen to the session.
    expect(screen.queryByRole("tablist", { name: "Sections" })).toBeNull();

    act(() => useStore.getState().activate(HOME));
    expect(sections().getByRole("tab", { name: "Hosts" })).toBeInTheDocument();
    // Still open, out of sight, and a tap away.
    expect(useStore.getState().tabs).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "1 session" }));
    expect(useStore.getState().activeTab).toBe("t-web");
  });

  it("lists the sessions left open when there are more than one, to go back to one or close it", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const web = singlePaneTab({ ...newPane("t-web", null, null), hostId: "h-web", title: "web-01" });
    const db = singlePaneTab({ ...newPane("t-db", null, null), hostId: "h-db", title: "db-01" });
    act(() => useStore.setState({ tabs: [web, db], activeTab: HOME }));
    fireEvent.click(screen.getByRole("button", { name: "2 sessions" }));
    const list = within(await screen.findByRole("list", { name: "Open Sessions" }));
    fireEvent.click(list.getByRole("button", { name: "Close web-01" }));
    expect(useStore.getState().tabs.map((tab) => tab.id)).toEqual(["t-db"]);
    fireEvent.click(list.getByText("db-01"));
    expect(useStore.getState().activeTab).toBe("t-db");
  });

  it("goes back from a host's files to the sections", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const tab: Tab = { id: "t-files", kind: "files", hostId: "h-web", title: "web-01", target: "web.example", color: null };
    act(() => useStore.setState({ tabs: [tab], activeTab: tab.id }));
    expect(screen.getByText("files t-files")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to Session" }));
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("returns from files to the terminal that opened them, with the files still mounted", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const terminal = singlePaneTab({ ...newPane("t-web", null, null), hostId: "h-web" });
    const files: Tab = { id: "t-files", kind: "files", hostId: "h-web", title: "web-01", target: "web.example", color: null, returnTo: terminal.id };
    act(() => useStore.setState({ tabs: [terminal, files], activeTab: files.id }));
    fireEvent.click(screen.getByRole("button", { name: "Back to Session" }));
    expect(useStore.getState().activeTab).toBe(terminal.id);
    expect(screen.getByText("terminal t-web")).toBeVisible();
    expect(screen.getByText("files t-files").closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("is under the lock screen while the vault is locked", async () => {
    answers.vault_lock_status = LOCKED;
    render(<App />);
    expect(await screen.findByRole("heading", { name: "The vault is locked" })).toBeInTheDocument();
    // An iPhone with Face ID set up, locked when Elti left the screen.
    expect(screen.getByRole("button", { name: "Unlock with Face ID" })).toBeInTheDocument();
    expect(screen.getByText(/when Elti left the screen/)).toBeInTheDocument();
  });

  it("asks for a fingerprint on Android, and for the passcode where none is set up", async () => {
    answers.app_info = info("android");
    answers.vault_lock_status = LOCKED;
    render(<App />);
    expect(await screen.findByRole("button", { name: "Unlock with Fingerprint" })).toBeInTheDocument();
    act(() => useLock.setState({ lock: { ...LOCKED, touchId: false } }));
    expect(screen.getByRole("button", { name: "Unlock with Passcode" })).toBeInTheDocument();
  });

  it("is also what a desktop window as narrow as a phone gets", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    answers.app_info = info("macos");
    render(<App />);
    await screen.findByText("the hosts");
    expect(sections().getAllByRole("tab")).toHaveLength(4);
  });

  it("is not what a desktop window gets", async () => {
    answers.app_info = info("macos");
    render(<App />);
    await screen.findByText("the hosts");
    expect(screen.queryByRole("tablist", { name: "Sections" })).toBeNull();
    expect(document.querySelector('[data-shell="phone"]')).toBeNull();
  });
});
