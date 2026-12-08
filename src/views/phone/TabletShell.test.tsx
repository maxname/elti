// The main window on a tablet (iOS and Android, 660 pt and wider): the phone's
// sections in a column on the left, the sessions beside it under a strip of
// their tabs. Turning it or taking it into Split View goes to the phone's one
// column and back with every session open and none drawn again.
// On a stand-in core, with the sections' own pages stood in for.

import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../../App";
import { type AppInfo, DEFAULT_SETTINGS, type Vault, type VaultLock } from "../../lib/api";
import { applyLanguageSetting } from "../../lib/i18n";
import { useLock } from "../../lib/lock";
import { HOME, type Tab, newPane, singlePaneTab, useStore } from "../../lib/store";
import { PHONE, TABLET_SIDEWAYS, TABLET_UPRIGHT, resetWindowWidth, setWindowWidth } from "../../test/viewport";

// Android's back button, pressed by the test.
const backButton = vi.hoisted(() => ({ press: null as null | (() => void) }));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: (handler: () => void) => {
    backButton.press = handler;
    return Promise.resolve({ unregister: () => (backButton.press = null) });
  },
}));
// A session's screen closes its connection when it is drawn again: the stand-in counts how often each is.
const drawn = vi.hoisted(() => ({ mounts: {} as Record<string, number>, unmounts: {} as Record<string, number> }));
vi.mock("./PhoneTerminal", async () => {
  const { useEffect } = await import("react");
  return {
    PhoneTerminal: ({ tab, tablet }: { tab: { id: string }; tablet?: boolean }) => {
      useEffect(() => {
        drawn.mounts[tab.id] = (drawn.mounts[tab.id] ?? 0) + 1;
        return () => void (drawn.unmounts[tab.id] = (drawn.unmounts[tab.id] ?? 0) + 1);
      }, [tab.id]);
      return <p>terminal {tab.id} {tablet ? "in panes" : "one at a time"}</p>;
    },
  };
});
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
const EMPTY: Vault = { groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] };

let answers: Record<string, unknown>;
let asked: string[];

const initial = useStore.getState();

beforeEach(() => {
  // An iPad on its side.
  setWindowWidth(TABLET_SIDEWAYS);
  drawn.mounts = {};
  drawn.unmounts = {};
  localStorage.removeItem("elti.sidebar");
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
  useStore.setState({ ...initial, sidebarOpen: true, info: null, vault: EMPTY, tabs: [], activeTab: HOME, section: "hosts", notice: null });
});

afterEach(() => {
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
  resetWindowWidth();
});

const sections = () => within(screen.getByRole("tablist", { name: "Sections" }));
const strip = () => within(screen.getByRole("tablist", { name: "Open Sessions" }));
const shell = () => document.querySelector<HTMLElement>("[data-shell]")!;
const session = (id: string, title: string): Tab => singlePaneTab({ ...newPane(id, null, null), hostId: `h-${id}`, title });

describe("the tablet's two columns", () => {
  it("are what an iPad gets: the section on the left, the room for sessions on the right", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    expect(shell().dataset.shell).toBe("tablet");
    expect(sections().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Hosts", "Environments", "Snippets", "Forwarding", "Settings"]);
    // Nothing open yet: the room says what goes there.
    expect(screen.getByRole("heading", { name: "No session on screen" })).toBeInTheDocument();
    expect(strip().queryAllByRole("tab")).toHaveLength(0);
  });

  it("are what an Android tablet gets too, upright or on its side", async () => {
    answers.app_info = info("android");
    setWindowWidth(TABLET_UPRIGHT);
    render(<App />);
    await screen.findByText("the hosts");
    expect(shell().dataset.shell).toBe("tablet");
    act(() => setWindowWidth(TABLET_SIDEWAYS));
    expect(shell().dataset.shell).toBe("tablet");
  });

  it("keep the section in sight beside a session, and the sessions in a strip of tabs", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const web = session("t-web", "web-01");
    const db = session("t-db", "db-primary");
    act(() => useStore.setState({ tabs: [web, db], activeTab: db.id }));
    expect(screen.getByText("terminal t-db in panes")).toBeVisible();
    // The sections stay, and the phone's strip of "2 sessions" is not there.
    expect(screen.getByText("the hosts")).toBeVisible();
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "2 sessions" })).toBeNull();
    expect(strip().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["web-01", "db-primary"]);
    expect(strip().getByRole("tab", { name: "db-primary" })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(strip().getByRole("tab", { name: "web-01" }));
    expect(useStore.getState().activeTab).toBe("t-web");
    // Another section leaves the session where it is.
    fireEvent.click(sections().getByRole("tab", { name: "Snippets" }));
    expect(screen.getByText("the snippets")).toBeVisible();
    expect(useStore.getState().activeTab).toBe("t-web");
    expect(screen.getByText("terminal t-web in panes")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Close db-primary" }));
    expect(useStore.getState().tabs.map((tab) => tab.id)).toEqual(["t-web"]);
  });

  it("go to one column and back as the window narrows and widens, with no session drawn again", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const web = session("t-web", "web-01");
    const db = session("t-db", "db-primary");
    act(() => useStore.setState({ tabs: [web, db], activeTab: web.id }));
    fireEvent.click(sections().getByRole("tab", { name: "Snippets" }));
    expect(drawn.mounts).toEqual({ "t-web": 1, "t-db": 1 });

    // A third of the screen in Split View: the phone's shell, the session on the whole of it.
    act(() => setWindowWidth(PHONE));
    expect(shell().dataset.shell).toBe("phone");
    expect(screen.getByText("terminal t-web one at a time")).toBeVisible();
    expect(screen.queryByRole("tablist", { name: "Sections" })).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Open Sessions" })).toBeNull();
    // Back to the sections: the one chosen on the tablet, and the phone's strip of sessions.
    act(() => useStore.getState().activate(HOME));
    expect(sections().getByRole("tab", { name: "Snippets" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "2 sessions" })).toBeInTheDocument();

    // Upright, then the whole screen again.
    act(() => setWindowWidth(TABLET_UPRIGHT));
    expect(shell().dataset.shell).toBe("tablet");
    act(() => setWindowWidth(TABLET_SIDEWAYS));
    expect(strip().getAllByRole("tab")).toHaveLength(2);
    expect(sections().getByRole("tab", { name: "Snippets" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(strip().getByRole("tab", { name: "db-primary" }));
    expect(screen.getByText("terminal t-db in panes")).toBeVisible();

    // The same sessions throughout, each drawn once and never taken down.
    expect(useStore.getState().tabs).toEqual([web, db]);
    expect(drawn.mounts).toEqual({ "t-web": 1, "t-db": 1 });
    expect(drawn.unmounts).toEqual({});
  });

  it("put the column away and bring it back, the session untouched", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const web = session("t-web", "web-01");
    act(() => useStore.setState({ tabs: [web], activeTab: web.id }));
    const stage = document.querySelector<HTMLElement>(".phone-stage")!;
    expect(stage.dataset.side).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(stage.dataset.side).toBe("hidden");
    expect(screen.getByText("the hosts").closest("[inert]")).not.toBeNull();
    expect(screen.getByText("terminal t-web in panes")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(stage.dataset.side).toBeUndefined();
    expect(screen.getByText("the hosts").closest("[inert]")).toBeNull();
    expect(drawn.unmounts).toEqual({});
  });

  it("open a page of Settings in the room, the list still beside it, and give the room back", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const web = session("t-web", "web-01");
    act(() => useStore.setState({ tabs: [web], activeTab: web.id }));
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /^Vault/ }));
    // The page is in the room, over the session; the list keeps its place and marks the row.
    const page = screen.getByText("vault settings");
    expect(page.closest(".tablet-detail")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Vault/ }).closest('[aria-current="page"]')).not.toBeNull();
    // The session under it does not take the keyboard meanwhile, and stays open.
    expect(useStore.getState().activeTab).toBe(HOME);
    expect(drawn.unmounts).toEqual({});

    // Another page takes the first one's place.
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(screen.queryByText("vault settings")).toBeNull();
    expect(screen.getByText("terminal settings")).toBeInTheDocument();

    // Back: the session that was in front is in front again.
    fireEvent.click(screen.getByRole("button", { name: "Back to Settings" }));
    expect(screen.queryByText("terminal settings")).toBeNull();
    expect(useStore.getState().activeTab).toBe("t-web");

    // A tap on a session's tab puts the page away as well.
    fireEvent.click(screen.getByRole("button", { name: /^Vault/ }));
    expect(screen.getByText("vault settings")).toBeInTheDocument();
    fireEvent.click(strip().getByRole("tab", { name: "web-01" }));
    expect(screen.queryByText("vault settings")).toBeNull();
    expect(useStore.getState().activeTab).toBe("t-web");

    // And so does leaving Settings for another section.
    fireEvent.click(screen.getByRole("button", { name: /^Vault/ }));
    fireEvent.click(sections().getByRole("tab", { name: "Hosts" }));
    expect(screen.queryByText("vault settings")).toBeNull();
    expect(useStore.getState().activeTab).toBe("t-web");
  });

  it("keep a page of Settings open when the window narrows to a phone's, in the list's place there", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    fireEvent.click(sections().getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /^Vault/ }));
    act(() => setWindowWidth(PHONE));
    expect(screen.getByText("vault settings")).toBeInTheDocument();
    expect(screen.getByText("vault settings").closest(".tablet-detail")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Settings" }));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
  });

  it("leave a session in front at Android's Back, which goes to the first section and then out of the way", async () => {
    answers.app_info = info("android");
    render(<App />);
    await screen.findByText("the hosts");
    const web = session("t-web", "web-01");
    act(() => useStore.setState({ tabs: [web], activeTab: web.id }));
    fireEvent.click(sections().getByRole("tab", { name: "Snippets" }));
    act(() => backButton.press?.());
    expect(sections().getByRole("tab", { name: "Hosts" })).toHaveAttribute("aria-selected", "true");
    expect(useStore.getState().activeTab).toBe("t-web");
    expect(asked).not.toContain("phone_to_background");
    act(() => backButton.press?.());
    expect(asked).toContain("phone_to_background");
    expect(useStore.getState().tabs).toHaveLength(1);
  });

  it("hide the row of keys once a keyboard with keys is typed on, not for what an on-screen one sends", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    expect(shell().dataset.hardwareKeyboard).toBeUndefined();
    fireEvent.keyDown(window, { key: "Enter", code: "Enter" });
    fireEvent.keyDown(window, { key: "Unidentified", keyCode: 229 });
    expect(shell().dataset.hardwareKeyboard).toBeUndefined();
    fireEvent.keyDown(window, { key: "ArrowUp", code: "ArrowUp" });
    expect(shell().dataset.hardwareKeyboard).toBe("true");
    // A phone keeps its row whatever is typed on.
    act(() => setWindowWidth(PHONE));
    expect(shell().dataset.hardwareKeyboard).toBeUndefined();
  });

  it("hear an iPad keyboard's Command keys: the next tab, a tab closed", async () => {
    render(<App />);
    await screen.findByText("the hosts");
    const web = session("t-web", "web-01");
    const db = session("t-db", "db-primary");
    act(() => useStore.setState({ tabs: [web, db], activeTab: web.id }));
    // ⌘1 is the vault, as on a computer; the sessions follow it.
    fireEvent.keyDown(window, { key: "3", code: "Digit3", metaKey: true });
    expect(useStore.getState().activeTab).toBe("t-db");
    fireEvent.keyDown(window, { key: "w", code: "KeyW", metaKey: true });
    expect(useStore.getState().tabs.map((tab) => tab.id)).toEqual(["t-web"]);
  });
});
