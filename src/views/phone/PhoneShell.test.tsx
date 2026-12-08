// The main window chooses the phone shell on iOS and Android and in a window
// as narrow as a phone: the sections in a bar at the bottom, a session on the
// whole screen, Settings as a list of pages, and the lock screen over it.
// On a stand-in core, with the sections' own pages stood in for.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../../App";
import { type AppInfo, type CoreError, DEFAULT_SETTINGS, type Vault, type VaultLock } from "../../lib/api";
import { applyLanguageSetting } from "../../lib/i18n";
import { useLock } from "../../lib/lock";
import { HOME, type Tab, newPane, showInKnownHosts, singlePaneTab, useStore } from "../../lib/store";
import { PHONE, resetWindowWidth, setWindowWidth } from "../../test/viewport";

// Android's back button, pressed by the test.
const backButton = vi.hoisted(() => ({ press: null as null | (() => void) }));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: (handler: () => void) => {
    backButton.press = handler;
    return Promise.resolve({ unregister: () => (backButton.press = null) });
  },
}));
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
let asked: string[];

const initial = useStore.getState();

beforeEach(() => {
  // An iPhone upright; a tablet's two columns are in TabletShell.test.tsx.
  setWindowWidth(PHONE);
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
  asked = [];
  mockIPC(
    (cmd) => {
      asked.push(cmd);
      return answers[cmd] ?? null;
    },
    { shouldMockEvents: true },
  );
  useStore.setState({ ...initial, info: null, vault: EMPTY, tabs: [], activeTab: HOME, section: "hosts", notice: null });
});

afterEach(() => {
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
  resetWindowWidth();
});

const sections = () => within(screen.getByRole("tablist", { name: "Sections" }));

describe("the phone shell", () => {
  it("is what an iPhone gets: the five sections, Environments with the hosts' containers, and no tab strip", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    expect(
      sections()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Hosts", "Environments", "Snippets", "Forwarding", "Settings"]);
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
    ).toEqual(["Hosts", "Snippets", "Forwarding", "Settings"]);
  });

  it("has Environments on Android", async () => {
    answers.app_info = info("android");
    render(<App />);
    await screen.findByText("the hosts");
    expect(
      sections()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Hosts", "Environments", "Snippets", "Forwarding", "Settings"]);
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
    expect(screen.getByRole("button", { name: /^Known Hosts/ })).toBeInTheDocument();
  });

  it("has Port Forwarding as a section of the bar, and in Settings everything about the vault under Vault", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    fireEvent.click(sections().getByRole("tab", { name: "Forwarding" }));
    expect(screen.getByText("the rules")).toBeInTheDocument();
    expect(sections().getByRole("tab", { name: "Forwarding" })).toHaveAttribute("aria-selected", "true");
    expect(useStore.getState().section).toBe("forwards");

    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(screen.queryByText("the rules")).toBeNull();
    // Vault's rows come after its heading, the app's before it; no Port Forwarding among them.
    const list = screen.getByRole("list", { name: "Settings" });
    expect(
      [...list.children].map((child) => (child.getAttribute("role") === "presentation" ? `[${child.textContent}]` : child.querySelector(".phone-row-title")?.textContent)),
    ).toEqual(["[Elti]", "General", "Terminal", "Connections", "Message History", "[Vault]", "Vault", "Keys", "Known Hosts", "Host Sources", "Sync"]);
  });

  it("comes to the section asked for from elsewhere: Port Forwarding, and Known Hosts as its page of Settings", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    // The palette's Go to Port Forwarding, a rule saved from a pod.
    act(() => useStore.getState().setSection("forwards"));
    expect(screen.getByText("the rules")).toBeInTheDocument();
    expect(sections().getByRole("tab", { name: "Forwarding" })).toHaveAttribute("aria-selected", "true");

    // An error's Show in Known Hosts: the page of Settings, narrowed to the host.
    act(() => showInKnownHosts({ code: "hostKeyChanged", args: { host: "web-01" } } as unknown as CoreError));
    expect(sections().getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("the known hosts")).toBeInTheDocument();

    // Asked for again from the list of Settings: the store's section did not change, and it still comes.
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(screen.queryByText("the known hosts")).toBeNull();
    act(() => showInKnownHosts({ code: "hostKeyChanged", args: { host: "web-01" } } as unknown as CoreError));
    expect(screen.getByText("the known hosts")).toBeInTheDocument();

    // And back to a section by its tab; what was searched for does not follow.
    fireEvent.click(sections().getByRole("tab", { name: "Forwarding" }));
    expect(screen.getByText("the rules")).toBeInTheDocument();
    expect(useStore.getState().query).toBe("");
    // Settings from its tab is its list again, not the page it was sent to.
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByText("the known hosts")).toBeNull();
  });

  it("comes to a section asked for again while Settings is in front, though the store had it all along", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    fireEvent.click(sections().getByRole("tab", { name: "Forwarding" }));
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    expect(useStore.getState().section).toBe("forwards");
    act(() => useStore.getState().setSection("forwards"));
    expect(screen.getByText("the rules")).toBeInTheDocument();
    expect(sections().getByRole("tab", { name: "Forwarding" })).toHaveAttribute("aria-selected", "true");
  });

  it("goes back from Port Forwarding to Hosts with Android's Back, and a session opened from it comes back to it", async () => {
    answers.app_info = info("android");
    render(<App />);
    await screen.findByText("the hosts");
    await waitFor(() => expect(backButton.press).not.toBeNull());
    fireEvent.click(sections().getByRole("tab", { name: "Forwarding" }));
    const tab = singlePaneTab({ ...newPane("t-web", null, null), hostId: "h-web", title: "web-01" });
    act(() => useStore.setState({ tabs: [tab], activeTab: tab.id }));
    expect(screen.queryByRole("tablist", { name: "Sections" })).toBeNull();
    act(() => backButton.press?.());
    expect(sections().getByRole("tab", { name: "Forwarding" })).toHaveAttribute("aria-selected", "true");
    act(() => backButton.press?.());
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    expect(asked).not.toContain("phone_to_background");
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

  it("goes back with Android's Back: from a page to its list, to Hosts, and from there to the background", async () => {
    answers.app_info = info("android");
    render(<App />);
    await screen.findByText("the hosts");
    await waitFor(() => expect(backButton.press).not.toBeNull());
    const back = () => act(() => backButton.press?.());
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /^Vault/ }));
    expect(screen.getByText("vault settings")).toBeInTheDocument();
    back();
    expect(screen.queryByText("vault settings")).toBeNull();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    back();
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    expect(asked).not.toContain("phone_to_background");
    // Out of the way, not closed: a session would stay open.
    back();
    await waitFor(() => expect(asked).toContain("phone_to_background"));
  });

  it("goes back from a session to the sections, the session still open", async () => {
    answers.app_info = info("android");
    render(<App />);
    await screen.findByText("the hosts");
    await waitFor(() => expect(backButton.press).not.toBeNull());
    const tab = singlePaneTab({ ...newPane("t-web", null, null), hostId: "h-web", title: "web-01" });
    act(() => useStore.setState({ tabs: [tab], activeTab: tab.id }));
    act(() => backButton.press?.());
    expect(useStore.getState().activeTab).toBe(HOME);
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(asked).not.toContain("phone_to_background");
  });

  it("goes to the background from the lock screen", async () => {
    answers.app_info = info("android");
    answers.vault_lock_status = LOCKED;
    render(<App />);
    await screen.findByRole("button", { name: "Unlock with Fingerprint" });
    await waitFor(() => expect(backButton.press).not.toBeNull());
    act(() => backButton.press?.());
    await waitFor(() => expect(asked).toContain("phone_to_background"));
  });

  it("goes back on an iPhone with a swipe in from the left edge, and nowhere from Hosts", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const swipe = () => {
      const at = (x: number) => ({ identifier: 1, clientX: x, clientY: 400 });
      act(() => {
        fireEvent(window, Object.assign(new Event("touchstart"), { touches: [at(5)], changedTouches: [at(5)] }));
        fireEvent(window, Object.assign(new Event("touchend"), { touches: [], changedTouches: [at(150)] }));
      });
    };
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    swipe();
    expect(screen.queryByText("terminal settings")).toBeNull();
    swipe();
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    swipe();
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    expect(asked).not.toContain("phone_to_background");
    // Android's button is left to Android.
    expect(backButton.press).toBeNull();
  });

  it("is also what a desktop window as narrow as a phone gets", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    answers.app_info = info("macos");
    render(<App />);
    await screen.findByText("the hosts");
    expect(sections().getAllByRole("tab")).toHaveLength(5);
  });

  it("is not what a desktop window gets", async () => {
    resetWindowWidth();
    answers.app_info = info("macos");
    render(<App />);
    await screen.findByText("the hosts");
    expect(screen.queryByRole("tablist", { name: "Sections" })).toBeNull();
    expect(document.querySelector('[data-shell="phone"]')).toBeNull();
  });
});
