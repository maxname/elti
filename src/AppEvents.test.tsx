// The main window's keys, what the menu bar and its item ask of it, the
// tunnels that start with Elti, and the lock screen: on a stand-in core,
// with the tabs' own views stood in for (they are tested on their own).

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { type AppInfo, DEFAULT_SETTINGS, type ForwardStatus, type Host, type PortForward, type Vault, type VaultLock } from "./lib/api";
import { runCommand } from "./lib/commands";
import { applyLanguageSetting } from "./lib/i18n";
import { useLock } from "./lib/lock";
import { HOME, useStore } from "./lib/store";

vi.mock("./views/TerminalView", () => ({
  TerminalView: ({ tab }: { tab: { id: string } }) => <p>terminal {tab.id}</p>,
}));
vi.mock("./views/FilesView", () => ({
  FilesView: ({ tab }: { tab: { id: string } }) => <p>files {tab.id}</p>,
}));

const MAC: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};
const LINUX: AppInfo = { ...MAC, capabilities: { ...MAC.capabilities, os: "linux" } };

const UNLOCKED = { locked: false, since: 0, how: "opened", unlockWith: "system", touchId: false } as VaultLock;
const LOCKED = { locked: true, since: Date.now(), how: "manual", unlockWith: "password", touchId: false } as VaultLock;

function host(id: string, label: string): Host {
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
  };
}

function rule(id: string, startOnLaunch: boolean): PortForward {
  return {
    id,
    label: id,
    hostId: "h-web",
    kind: "local",
    bindAddress: "127.0.0.1",
    bindPort: 5432,
    destHost: "localhost",
    destPort: 5432,
    startOnLaunch,
    updatedAt: 0,
  };
}

const WEB = host("h-web", "web-01");
const DB = host("h-db", "db-primary");
const VAULT: Vault = { groups: [], hosts: [WEB, DB], keys: [], snippets: [], forwards: [], knownHosts: [] };

let answers: Record<string, unknown>;
let sent: { cmd: string; args: Record<string, unknown> }[];
const commands = () => sent.map((s) => s.cmd);

beforeEach(() => {
  applyLanguageSetting("en");
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= ((query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
  sent = [];
  answers = {
    app_info: MAC,
    settings_get: DEFAULT_SETTINGS,
    vault_lock_status: UNLOCKED,
    vault_snapshot: VAULT,
    forward_statuses: {},
    ssh_config_preview: () => {
      throw { code: "sshConfigMissing", args: {}, message: "missing" };
    },
  };
  mockWindows("main");
  mockIPC(
    (cmd, args) => {
      sent.push({ cmd, args: args as Record<string, unknown> });
      const answer = answers[cmd];
      if (typeof answer === "function") return (answer as (a: unknown) => unknown)(args);
      return answer ?? null;
    },
    { shouldMockEvents: true },
  );
  useStore.setState({ info: null, vault: VAULT, tabs: [], activeTab: HOME, section: "hosts", notice: null, paletteOpen: false, closing: null });
  // The tabs of one test are not the last time of the next.
  localStorage.removeItem("elti.lastTabs");
});

afterEach(() => {
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
});

async function start() {
  render(<App />);
  await waitFor(() => expect(commands()).toContain("forward_statuses"));
  await act(async () => {});
}

/** Two terminal tabs on web-01 and db-primary, the second in front. */
function twoTabs() {
  act(() => {
    useStore.getState().openTerminal(WEB);
    useStore.getState().openTerminal(DB);
  });
  return useStore.getState().tabs.map((t) => t.id);
}

const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: code, ...init });
const front = () => useStore.getState().activeTab;

describe("the keys of a Mac window", () => {
  it("opens and closes the palette with Cmd+K, but not over a sheet", async () => {
    await start();
    key("KeyK", { metaKey: true });
    expect(useStore.getState().paletteOpen).toBe(true);
    key("KeyK", { metaKey: true });
    expect(useStore.getState().paletteOpen).toBe(false);

    const sheet = document.createElement("div");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    document.body.append(sheet);
    key("KeyK", { metaKey: true });
    expect(useStore.getState().paletteOpen).toBe(false);
    sheet.remove();
  });

  it("goes to a tab by its number, and steps through them with Cmd+Shift+[ and ], round the ends", async () => {
    await start();
    const [web, db] = twoTabs();
    key("Digit1", { metaKey: true });
    expect(front()).toBe(HOME);
    key("Digit3", { metaKey: true });
    expect(front()).toBe(db);
    // There is no ninth tab: it stays.
    key("Digit9", { metaKey: true });
    expect(front()).toBe(db);
    key("BracketRight", { metaKey: true, shiftKey: true });
    expect(front()).toBe(HOME);
    key("BracketLeft", { metaKey: true, shiftKey: true });
    expect(front()).toBe(db);
    key("BracketLeft", { metaKey: true, shiftKey: true });
    expect(front()).toBe(web);
  });

  it("leaves new tabs and closing to the menu bar, and the lock to ⌃⌘L there", async () => {
    await start();
    twoTabs();
    key("KeyT", { metaKey: true });
    key("KeyW", { metaKey: true });
    key("KeyL", { ctrlKey: true, shiftKey: true });
    expect(useStore.getState().tabs).toHaveLength(2);
    expect(commands()).not.toContain("vault_lock");
  });

  it("opens a local terminal and closes the tab in front when the menu bar asks, and the window from the vault", async () => {
    await start();
    const focused = document.hasFocus;
    document.hasFocus = () => true;
    await act(() => emit("menu", "new-local-terminal"));
    expect(useStore.getState().tabs).toHaveLength(1);
    await act(() => emit("menu", "close-tab"));
    expect(useStore.getState().tabs).toHaveLength(0);
    await act(() => emit("menu", "close-tab"));
    expect(commands()).toContain("plugin:window|close");
    document.hasFocus = focused;
  });

  it("leaves Close Tab to the Settings window when that one is in front", async () => {
    await start();
    twoTabs();
    const focused = document.hasFocus;
    document.hasFocus = () => false;
    await act(() => emit("menu", "close-tab"));
    expect(useStore.getState().tabs).toHaveLength(2);
    document.hasFocus = focused;
  });
});

describe("the keys of a window without a menu bar", () => {
  beforeEach(() => {
    answers.app_info = LINUX;
  });

  it("opens the palette with Ctrl+Shift+P, since Ctrl+K belongs to the shell", async () => {
    await start();
    key("KeyK", { ctrlKey: true });
    expect(useStore.getState().paletteOpen).toBe(false);
    key("KeyP", { ctrlKey: true, shiftKey: true });
    expect(useStore.getState().paletteOpen).toBe(true);
  });

  it("opens a local terminal with Ctrl+Shift+T and closes the tab in front with Ctrl+Shift+W, then the window", async () => {
    await start();
    key("KeyT", { ctrlKey: true, shiftKey: true });
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(front()).toBe(useStore.getState().tabs[0].id);
    key("KeyW", { ctrlKey: true, shiftKey: true });
    expect(useStore.getState().tabs).toHaveLength(0);
    key("KeyW", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(commands()).toContain("plugin:window|close"));
  });

  it("opens no local terminal where there is none", async () => {
    answers.app_info = { ...LINUX, capabilities: { ...LINUX.capabilities, localTerminal: false } };
    await start();
    key("KeyT", { ctrlKey: true, shiftKey: true });
    await act(() => emit("menu", "new-local-terminal"));
    expect(useStore.getState().tabs).toHaveLength(0);
  });

  it("opens Settings with Ctrl+,", async () => {
    await start();
    key("Comma", { ctrlKey: true });
    await waitFor(() => expect(commands()).toContain("settings_open"));
  });

  it("locks the vault with Ctrl+Shift+L, and says so when it could not, with Try Again", async () => {
    let refuse = true;
    answers.vault_lock = () => {
      if (refuse) throw { code: "keyStoreFailed", args: { detail: "the keychain did not answer" }, message: "x" };
      return LOCKED;
    };
    await start();
    key("KeyL", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(useStore.getState().notice?.tone).toBe("error"));
    refuse = false;
    await act(async () => useStore.getState().notice!.action!.run());
    expect(commands().filter((c) => c === "vault_lock")).toHaveLength(2);
  });
});

describe("the menu bar item", () => {
  it("brings a tab forward, connects to a host, and shows the tunnels", async () => {
    await start();
    const [web] = twoTabs();
    await act(() => emit("tray", { action: "tab", id: web }));
    expect(front()).toBe(web);
    await act(() => emit("tray", { action: "connect", id: "h-db" }));
    expect(useStore.getState().tabs).toHaveLength(3);
    // A host deleted since is not connected to.
    await act(() => emit("tray", { action: "connect", id: "gone" }));
    expect(useStore.getState().tabs).toHaveLength(3);
    act(() => useStore.getState().activate(HOME));
    await act(() => emit("tray", { action: "forwards" }));
    expect(useStore.getState().section).toBe("forwards");
  });

  it("hears of the sessions that are open, named after their hosts, with their colour and when they opened", async () => {
    await start();
    const [web] = twoTabs();
    act(() => useStore.getState().updateTerminal(web, { status: "open", openedAt: 1_700_000_000_000 }));
    await waitFor(() =>
      expect(sent.filter((s) => s.cmd === "tray_update").at(-1)?.args.sessions).toEqual([
        { tabId: web, title: "web-01", color: expect.stringMatching(/./), since: 1_700_000_000_000 },
      ]),
    );
  });

  it("is the icon in the system tray on Windows, told the same", async () => {
    answers.app_info = { ...MAC, capabilities: { ...MAC.capabilities, os: "windows" } };
    await start();
    const [web] = twoTabs();
    act(() => useStore.getState().updateTerminal(web, { status: "open" }));
    await waitFor(() =>
      expect(sent.filter((s) => s.cmd === "tray_update").at(-1)?.args.sessions).toEqual([
        { tabId: web, title: "web-01", color: expect.stringMatching(/./), since: null },
      ]),
    );
  });

  it("keeps the Linux tray informed about open sessions", async () => {
    answers.app_info = LINUX;
    await start();
    const [web] = twoTabs();
    act(() => useStore.getState().updateTerminal(web, { status: "open" }));
    await waitFor(() => expect(sent.filter((s) => s.cmd === "tray_update").at(-1)?.args.sessions).toEqual([
      { tabId: web, title: "web-01", color: expect.stringMatching(/./), since: null },
    ]));
  });
});

describe("tunnels that start with Elti", () => {
  it("start one after another, skipping those already up, and one that fails does not stop the rest", async () => {
    answers.vault_snapshot = { ...VAULT, forwards: [rule("a", true), rule("b", false), rule("c", true), rule("d", true)] };
    answers.forward_statuses = { c: { state: "active" } as ForwardStatus };
    answers.forward_start = (args: { id: string }) => {
      if (args.id === "a") throw { code: "portInUse", args: { port: "5432" }, message: "in use" };
      return null;
    };
    await start();
    await waitFor(() => expect(sent.filter((s) => s.cmd === "forward_start").map((s) => s.args.id)).toEqual(["a", "d"]));
  });

  it("wait while the vault is locked, and start once it is unlocked", async () => {
    answers.vault_lock_status = LOCKED;
    answers.vault_snapshot = { ...VAULT, forwards: [rule("a", true)] };
    await start();
    expect(commands()).not.toContain("forward_start");
    await act(() => emit("vault-lock", UNLOCKED));
    await waitFor(() => expect(commands()).toContain("forward_start"));
  });
});

describe("the lock screen", () => {
  beforeEach(() => {
    answers.vault_lock_status = LOCKED;
  });

  it("hides the tabs and says why the vault is locked and what goes on", async () => {
    await start();
    expect(screen.getByRole("heading", { name: "The vault is locked" })).toBeInTheDocument();
    expect(screen.getByText(/^Locked .*Open sessions and tunnels keep running\.$/)).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("takes no shortcuts and opens nothing from the menus while locked", async () => {
    await start();
    key("KeyK", { metaKey: true });
    await act(() => emit("menu", "new-local-terminal"));
    await act(() => emit("tray", { action: "connect", id: "h-web" }));
    expect(useStore.getState().paletteOpen).toBe(false);
    expect(useStore.getState().tabs).toHaveLength(0);
  });

  it("closes the window on Close Tab, as there is no tab in sight", async () => {
    await start();
    const focused = document.hasFocus;
    document.hasFocus = () => true;
    await act(() => emit("menu", "close-tab"));
    expect(commands()).toContain("plugin:window|close");
    document.hasFocus = focused;
  });

  it("unlocks with the vault's password, says why one was refused, and clears it to type again", async () => {
    answers.vault_unlock = (args: { password: string }) => {
      if (args.password !== "right") throw { code: "unlockPasswordWrong", args: {}, message: "wrong" };
      return UNLOCKED;
    };
    await start();
    const unlock = screen.getByRole("button", { name: /^Unlock/ });
    expect(unlock).toBeDisabled();
    const password = screen.getByLabelText<HTMLInputElement>("Vault password");
    fireEvent.change(password, { target: { value: "wrong" } });
    await act(async () => fireEvent.click(unlock));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(password.value).toBe("");
    expect(password).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(password, { target: { value: "right" } });
    await act(async () => fireEvent.submit(password.closest("form")!));
    expect(sent.filter((s) => s.cmd === "vault_unlock").map((s) => s.args.password)).toEqual(["wrong", "right"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks the system on a Mac without a password of its own, and keeps quiet when its dialog is closed", async () => {
    answers.vault_lock_status = { ...LOCKED, unlockWith: "system", touchId: true };
    answers.vault_unlock = () => {
      throw { code: "cancelled", args: {}, message: "cancelled" };
    };
    await start();
    expect(screen.queryByLabelText("Vault password")).toBeNull();
    const unlock = screen.getByRole("button", { name: /Unlock with Touch ID/ });
    await act(async () => fireEvent.click(unlock));
    expect(sent.find((s) => s.cmd === "vault_unlock")?.args.password).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the sessions were closed when the settings do not keep them", async () => {
    answers.settings_get = { ...DEFAULT_SETTINGS, vault: { ...DEFAULT_SETTINGS.vault, keepSessions: false } };
    await start();
    expect(screen.getByText(/open sessions and tunnels were closed\.$/)).toBeInTheDocument();
  });
});

describe("events from other windows", () => {
  it("reads the vault and the tunnels again when the vault changed in Settings", async () => {
    await start();
    const before = commands().filter((c) => c === "vault_snapshot").length;
    await act(() => emit("vault-changed"));
    await waitFor(() => expect(commands().filter((c) => c === "vault_snapshot").length).toBe(before + 1));
  });

  it("takes settings changed in Settings", async () => {
    await start();
    await act(() => emit("settings-changed", { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, fontSize: 17 } }));
    expect(useStore.getState().settings.terminal.fontSize).toBe(17);
  });
});

describe("the tabs of last time", () => {
  /** Tabs kept as a window that quit would have left them: web-01 beside a local shell, and db-primary's files in front. */
  function keptTabs() {
    localStorage.setItem(
      "elti.lastTabs",
      JSON.stringify({
        version: 1,
        active: 1,
        tabs: [
          { kind: "terminal", layout: { split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [0.3, 0.7] }, panes: [{ id: "a", hostId: "h-web" }, { id: "b", hostId: null }], focus: "b" },
          { kind: "terminal", layout: { pane: "c" }, panes: [{ id: "c", hostId: "h-db" }], focus: "c" },
        ],
      }),
    );
  }
  const terminals = () => useStore.getState().tabs.flatMap((tab) => (tab.kind === "terminal" ? [tab] : []));

  it("come back at the start, split as they were, and are kept again as they change", async () => {
    keptTabs();
    await start();
    const [split, single] = terminals();
    expect(split.layout).toMatchObject({ split: "right", sizes: [0.3, 0.7] });
    expect(split.panes.map((pane) => pane.hostId)).toEqual(["h-web", null]);
    expect(front()).toBe(single.id);
    // Neither host has its key in Known Hosts: they wait for Connect; the local shell does not.
    expect(split.panes.map((pane) => pane.held ?? false)).toEqual([true, false]);

    act(() => useStore.getState().closeTab(single.id));
    const kept = JSON.parse(localStorage.getItem("elti.lastTabs")!);
    expect(kept.tabs).toHaveLength(1);
    // The neighbour came in front, as when any tab closes.
    expect(kept.active).toBe(0);
  });

  it("do not come back when the settings say to show the hosts", async () => {
    keptTabs();
    answers.settings_get = { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, reopenTabs: false } };
    await start();
    expect(useStore.getState().tabs).toEqual([]);
    expect(front()).toBe(HOME);
  });

  it("wait for the vault to be unlocked, as they need its hosts", async () => {
    keptTabs();
    answers.vault_lock_status = LOCKED;
    await start();
    expect(useStore.getState().tabs).toEqual([]);
    // Nothing is kept meanwhile over what is to come back.
    expect(JSON.parse(localStorage.getItem("elti.lastTabs")!).tabs).toHaveLength(2);
    await act(() => emit("vault-lock", UNLOCKED));
    await waitFor(() => expect(terminals()).toHaveLength(2));
  });
});

describe("closing and quitting while sessions are open", () => {
  it("asks before closing a tab whose session is open, in a sheet with Cancel first", async () => {
    await start();
    const [web] = twoTabs();
    act(() => useStore.getState().updateTerminal(web, { status: "open", opened: true }));
    act(() => useStore.getState().requestCloseTab(web));
    expect(screen.getByRole("dialog", { name: "Close “web-01”?" })).toBeInTheDocument();
    expect(screen.getByText("Its session is still running. Closing the tab ends it.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    expect(useStore.getState().tabs).toHaveLength(2);

    act(() => useStore.getState().requestCloseTab(web));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close Tab" })));
    expect(useStore.getState().tabs).toHaveLength(1);
  });

  it("quits at once from the menu with no session open, and asks with one", async () => {
    await start();
    await act(() => emit("menu", "quit"));
    expect(commands()).toContain("app_quit");

    sent = [];
    const [web] = twoTabs();
    act(() => useStore.getState().updateTerminal(web, { status: "open", opened: true }));
    await act(() => emit("menu", "quit"));
    expect(screen.getByRole("dialog", { name: "Quit Elti?" })).toBeInTheDocument();
    expect(commands()).not.toContain("app_quit");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Quit Elti" })));
    expect(commands()).toContain("app_quit");
  });

  it("asks even while the vault is locked", async () => {
    answers.vault_lock_status = LOCKED;
    await start();
    act(() => useStore.setState({ tabs: [], closing: null }));
    await act(() => emit("menu", "quit"));
    expect(commands()).toContain("app_quit");
  });
});


describe("the View and Help menus", () => {
  const menuSpecs = () => sent.filter((s) => s.cmd === "menu_commands").map((s) => s.args.spec as { view: { title: string; items: { id?: string; accelerator?: string }[] }; help: { title: string } });
  const scale = () => useStore.getState().settings.general.uiScale;

  beforeEach(() => {
    // The core keeps what it is given.
    answers.settings_set = (args: { settings: unknown }) => args.settings;
    act(() => useStore.getState().setSettings(DEFAULT_SETTINGS));
  });

  it("are handed to the shell on a Mac, with their keys, and again in another language", async () => {
    await start();
    const [first] = menuSpecs();
    expect(first.view.title).toBe("View");
    expect(first.help.title).toBe("Help");
    expect(first.view.items.find((item) => item.id === "cmd:splitRight")?.accelerator).toBe("Cmd+KeyD");
    expect(menuSpecs()).toHaveLength(1);
    act(() => void applyLanguageSetting("ru"));
    await waitFor(() => expect(menuSpecs().at(-1)?.view.title).toBe("Вид"));
    expect(menuSpecs().at(-1)?.help.title).toBe("Справка");
  });

  it("are not made where there is no menu bar", async () => {
    answers.app_info = LINUX;
    await start();
    expect(menuSpecs()).toEqual([]);
  });

  it("run their commands when the menu bar sends an item's id", async () => {
    await start();
    const [web, db] = twoTabs();
    await act(() => emit("menu", "cmd:previousTab"));
    expect(front()).toBe(web);
    await act(() => emit("menu", "cmd:nextTab"));
    expect(front()).toBe(db);
    await act(() => emit("menu", "cmd:palette"));
    expect(useStore.getState().paletteOpen).toBe(true);
    await act(() => emit("menu", "cmd:palette"));
    await act(() => emit("menu", "cmd:fontBigger"));
    expect(useStore.getState().settings.terminal.fontSize).toBe(14);
    await act(() => emit("menu", "cmd:zoomIn"));
    expect(scale()).toBe(105);
    // An id that is no command's does nothing.
    await act(() => emit("menu", "cmd:nothing"));
    expect(front()).toBe(db);
  });

  it("open the Keyboard Shortcuts window from Help, which Escape closes", async () => {
    await start();
    await act(() => emit("menu", "cmd:shortcuts"));
    const sheet = screen.getByRole("dialog", { name: "Keyboard Shortcuts" });
    expect(sheet).toBeInTheDocument();
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Keyboard Shortcuts" })).toBeNull());
  });

  it("size the interface from the keyboard: Shift with the keys of the terminal's text", async () => {
    answers.app_info = LINUX;
    await start();
    twoTabs();
    key("Equal", { ctrlKey: true, shiftKey: true });
    key("Equal", { ctrlKey: true, shiftKey: true });
    expect(scale()).toBe(110);
    expect(useStore.getState().settings.terminal.fontSize).toBe(13);
    key("Minus", { ctrlKey: true, shiftKey: true });
    expect(scale()).toBe(105);
    key("Equal", { ctrlKey: true });
    expect(useStore.getState().settings.terminal.fontSize).toBe(14);
    expect(scale()).toBe(105);
    key("Digit0", { ctrlKey: true, shiftKey: true });
    expect(scale()).toBe(100);
    expect(useStore.getState().settings.terminal.fontSize).toBe(14);
    await waitFor(() => expect(commands()).toContain("settings_set"));
  });

  describe("with Ctrl+Shift+− on Windows and Linux", () => {
    /** A terminal's screen as xterm.js builds it: the field that has the keys, in `.xterm`. */
    function terminalField() {
      const screen = document.createElement("div");
      screen.className = "xterm";
      const field = screen.appendChild(document.createElement("textarea"));
      document.body.appendChild(screen);
      const heard: KeyboardEvent[] = [];
      field.addEventListener("keydown", (event) => heard.push(event));
      return { field, heard, remove: () => screen.remove() };
    }
    const undo = { code: "Minus", key: "_", ctrlKey: true, shiftKey: true };

    it("leave the keys to the shell in a terminal, and make the interface smaller outside one", async () => {
      answers.app_info = LINUX;
      await start();
      const { field, heard, remove } = terminalField();
      // Not held back: the event goes on to xterm.js, which sends Ctrl+_ (0x1F).
      expect(fireEvent.keyDown(field, undo)).toBe(true);
      expect(heard).toHaveLength(1);
      expect(scale()).toBe(100);
      // Ctrl+_ where another layout has the underscore (a German one: Shift and the key beside the right Shift).
      expect(fireEvent.keyDown(field, { ...undo, code: "Slash" })).toBe(true);
      expect(heard).toHaveLength(2);
      expect(scale()).toBe(100);
      // The other two mean nothing to a shell, and work in a terminal too.
      fireEvent.keyDown(field, { code: "Equal", key: "+", ctrlKey: true, shiftKey: true });
      expect(scale()).toBe(105);
      expect(heard).toHaveLength(2);
      fireEvent.keyDown(field, { code: "Digit0", key: ")", ctrlKey: true, shiftKey: true });
      expect(scale()).toBe(100);
      // Outside a terminal the same keys are Elti's.
      expect(fireEvent.keyDown(document.body, undo)).toBe(false);
      expect(scale()).toBe(95);
      // From a terminal the palette's command does it.
      act(() => void runCommand("zoomOut"));
      expect(scale()).toBe(90);
      remove();
    });

    it("are not a Mac's: ⇧⌘− makes the interface smaller in a terminal too", async () => {
      await start();
      const { field, heard, remove } = terminalField();
      expect(fireEvent.keyDown(field, { code: "Minus", key: "_", metaKey: true, shiftKey: true })).toBe(false);
      expect(heard).toHaveLength(0);
      expect(scale()).toBe(95);
      remove();
    });
  });

  it("size the interface while the vault is locked, and do nothing else then", async () => {
    answers.vault_lock_status = LOCKED;
    await start();
    key("Equal", { metaKey: true, shiftKey: true });
    expect(scale()).toBe(105);
    await act(() => emit("menu", "cmd:zoomReset"));
    expect(scale()).toBe(100);
    await act(() => emit("menu", "cmd:palette"));
    await act(() => emit("menu", "cmd:shortcuts"));
    expect(useStore.getState().paletteOpen).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Keyboard Shortcuts" })).toBeNull();
  });
});
