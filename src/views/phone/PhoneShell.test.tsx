// The main window chooses the phone shell on iOS and Android and in a window
// as narrow as a phone: the sections in a bar at the bottom, a session on the
// whole screen with Back, Settings as a section, and the lock screen over it.
// On a stand-in core, with the sections' own views stood in for.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../../App";
import { type AppInfo, DEFAULT_SETTINGS, type Vault, type VaultLock } from "../../lib/api";
import { applyLanguageSetting } from "../../lib/i18n";
import { useLock } from "../../lib/lock";
import { HOME, newPane, singlePaneTab, useStore } from "../../lib/store";

vi.mock("../TerminalView", () => ({ TerminalView: ({ tab }: { tab: { id: string } }) => <p>terminal {tab.id}</p> }));
vi.mock("../FilesView", () => ({ FilesView: ({ tab }: { tab: { id: string } }) => <p>files {tab.id}</p> }));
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
      environments: !ios,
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
  it("is what an iPhone gets: Hosts, Snippets and Settings, no Environments, and no tab strip", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    expect(
      sections()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Hosts", "Snippets", "Settings"]);
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    // Nor the desktop's sidebar.
    expect(screen.queryByText("Known Hosts")).toBeNull();
    expect(document.querySelector('[data-shell="phone"]')).not.toBeNull();
  });

  it("has Environments on Android, which has a shell", async () => {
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

  it("shows the section chosen, and Settings one pane at a time", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    fireEvent.click(sections().getByRole("tab", { name: "Snippets" }));
    expect(screen.getByText("the snippets")).toBeInTheDocument();
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(screen.getByText("general settings")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Vault" }));
    expect(screen.getByText("vault settings")).toBeInTheDocument();
    // The vault's other sections, until the phone's own screens place them.
    fireEvent.click(screen.getByRole("tab", { name: "Keys" }));
    expect(screen.getByText("the keys")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Port Forwarding" }));
    expect(screen.getByText("the rules")).toBeInTheDocument();
  });

  it("goes to Settings when asked from elsewhere", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    await act(() => emit("show-settings"));
    expect(sections().getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  });

  it("puts a session on the whole screen, with Back to the sections, and keeps it open behind them", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const tab = singlePaneTab({ ...newPane("t-web", null, null), hostId: "h-web", title: "web-01" });
    act(() => useStore.setState({ tabs: [tab], activeTab: tab.id }));
    expect(screen.getByText("terminal t-web")).toBeVisible();
    // The sections give the screen to the session.
    expect(screen.queryByRole("tablist", { name: "Sections" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(useStore.getState().activeTab).toBe(HOME);
    expect(sections().getByRole("tab", { name: "Hosts" })).toBeInTheDocument();
    // Still open, out of sight, and a tap away.
    expect(useStore.getState().tabs).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "1 session" }));
    expect(useStore.getState().activeTab).toBe("t-web");
  });

  it("is under the lock screen while the vault is locked", async () => {
    answers.vault_lock_status = LOCKED;
    render(<App />);
    expect(await screen.findByRole("heading", { name: "The vault is locked" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Unlock/ })).toBeInTheDocument();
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
