// The terminal's context menu on a stand-in screen: a right click opens it,
// and each action goes the way its key goes — copying what is selected,
// pasting through the web view's own paste (and so through the question
// before several lines), the find bar, clearing, selecting everything.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { PASTE_WAIT_MS } from "../components/terminal/keys";
import { type AppInfo, DEFAULT_SETTINGS, type Host, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { type TerminalTab, useStore } from "../lib/store";
import { TerminalView } from "./TerminalView";

interface FakeScreen {
  element: HTMLElement | null;
  data: ((data: string) => void) | null;
  focused: number;
}

const fake = vi.hoisted(() => ({
  screens: [] as FakeScreen[],
  selection: "",
  selectedAll: 0,
  cleared: 0,
  mouse: "none",
  bracketed: true,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
  Channel: class {
    onmessage: (message: unknown) => void = () => {};
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    get modes() {
      return { bracketedPasteMode: fake.bracketed, mouseTrackingMode: fake.mouse, applicationCursorKeysMode: false };
    }
    element: HTMLElement | null = null;
    data: ((data: string) => void) | null = null;
    focused = 0;
    constructor() {
      fake.screens.push(this);
    }
    loadAddon() {}
    open(element: HTMLElement) {
      this.element = element;
    }
    focus() {
      this.focused++;
    }
    write() {}
    clear() {
      fake.cleared++;
    }
    paste(text: string) {
      this.data?.(text);
    }
    dispose() {}
    clearSelection() {
      fake.selection = "";
    }
    selectAll() {
      fake.selectedAll++;
      fake.selection = "everything";
    }
    hasSelection() {
      return fake.selection !== "";
    }
    getSelection() {
      return fake.selection;
    }
    registerMarker() {
      return { line: 0, dispose() {} };
    }
    buffer = { active: { type: "normal", baseY: 0, cursorY: 0, getLine: () => ({ translateToString: () => "" }) } };
    attachCustomKeyEventHandler() {}
    onData(handler: (data: string) => void) {
      this.data = handler;
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    onSelectionChange() {
      return { dispose() {} };
    }
    onBell() {
      return { dispose() {} };
    }
    onTitleChange() {
      return { dispose() {} };
    }
    parser = { registerOscHandler: () => ({ dispose() {} }) };
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {
      return { dispose() {} };
    }
    findNext() {}
    findPrevious() {}
    clearDecorations() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} } }));

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "linux", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/home/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const DB = {
  id: "db",
  label: "db-primary",
  address: "10.0.4.12",
  port: 22,
  username: "deploy",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: "blue",
  agentAccess: false,
  lastConnectedAt: null,
  updatedAt: 0,
} as Host;

let writes: string[];
let writeText: ReturnType<typeof vi.fn>;
let readText: ReturnType<typeof vi.fn>;

const tick = (ms = 20) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const theScreen = () => fake.screens.at(-1)!;
const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const item = (name: string) => screen.getByRole("menuitem", { name });
/** A right click on the screen. */
const rightClick = (init: MouseEventInit = {}) => fireEvent.contextMenu(theScreen().element!, { clientX: 300, clientY: 200, ...init });

function Live() {
  const now = useStore((s) => s.tabs.find((t) => t.kind === "terminal")) as TerminalTab | undefined;
  return now ? <TerminalView tab={now} active /> : null;
}

async function openOn(host: Host | null) {
  useStore.getState().openTerminal(host);
  render(
    <WindowChrome mac={false}>
      <Live />
      <div id="overlay" />
    </WindowChrome>,
  );
  await tick();
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  fake.screens = [];
  fake.selection = "";
  fake.selectedAll = 0;
  fake.cleared = 0;
  fake.mouse = "none";
  fake.bracketed = true;
  writes = [];
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(api, "terminalOpenSsh").mockResolvedValue("s-db");
  vi.spyOn(api, "terminalWrite").mockImplementation(async (_id, data) => {
    writes.push(data);
  });
  vi.spyOn(api, "terminalClose").mockResolvedValue(undefined);
  vi.spyOn(api, "terminalResize").mockResolvedValue(undefined);
  writeText = vi.fn().mockResolvedValue(undefined);
  readText = vi.fn().mockResolvedValue("uptime");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText, readText } });
  const vault = useStore.getState().vault;
  useStore.setState({ info: INFO, tabs: [], notice: null, settings: DEFAULT_SETTINGS, vault: { ...vault, hosts: [DB], snippets: [] } });
});

afterEach(async () => {
  delete (document as { execCommand?: unknown }).execCommand;
  await tick();
  useStore.setState({ tabs: [], environments: null });
});

describe("the terminal's context menu", () => {
  it("opens on a right click, in place of the system's, with the keys beside the actions", async () => {
    await openOn(DB);
    expect(rightClick()).toBe(false);
    expect(screen.getByRole("menu", { name: "Terminal of db-primary" })).toBeInTheDocument();
    expect(items()).toEqual(["CopyCtrl+Shift+C", "PasteCtrl+Shift+V", "Select All", "Find…Ctrl+Shift+F", "ClearCtrl+Shift+K"]);
    // Nothing is selected: nothing to copy.
    expect(item("Copy")).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("copies what is selected, as Ctrl+Shift+C does", async () => {
    await openOn(DB);
    fake.selection = "ls -la";
    rightClick();
    expect(item("Copy")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(item("Copy"));
    expect(writeText).toHaveBeenCalledWith("ls -la");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("pastes through the web view's own paste: its paste event goes on to the screen, once", async () => {
    await openOn(DB);
    // A web view that pastes when asked (WebKitGTK): the paste event comes at once,
    // and is left to xterm.js like any paste of one line (true: not held back).
    let handedOn: boolean | null = null;
    const asked = vi.fn(() => {
      handedOn = fireEvent.paste(theScreen().element!, { clipboardData: { getData: () => "uptime" } });
      return true;
    });
    (document as { execCommand?: unknown }).execCommand = asked;
    rightClick();
    fireEvent.click(item("Paste"));
    expect(asked).toHaveBeenCalledWith("paste");
    expect(handedOn).toBe(true);
    // The keyboard is in the screen, where the paste lands.
    expect(theScreen().focused).toBeGreaterThan(0);
    await tick(PASTE_WAIT_MS + 60);
    // The clipboard is not read as well: the text is pasted once.
    expect(readText).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("reads the clipboard where the web view does not paste when asked, and asks before several lines", async () => {
    fake.bracketed = false;
    readText.mockResolvedValue("make\nmake install\n");
    (document as { execCommand?: unknown }).execCommand = vi.fn(() => false);
    await openOn(DB);
    rightClick();
    fireEvent.click(item("Paste"));
    await tick(PASTE_WAIT_MS + 60);
    expect(readText).toHaveBeenCalledTimes(1);
    // The same question as for any paste of several lines; nothing has reached the shell yet.
    expect(screen.getByRole("dialog")).toHaveTextContent("make install");
    expect(writes).toEqual([]);
  });

  it("says so when the clipboard cannot be read at all", async () => {
    readText.mockRejectedValue(new Error("denied"));
    await openOn(DB);
    rightClick();
    fireEvent.click(item("Paste"));
    await tick(PASTE_WAIT_MS + 60);
    expect(useStore.getState().notice?.tone).toBe("error");
    expect(writes).toEqual([]);
  });

  it("opens the find bar, clears the screen and selects everything", async () => {
    await openOn(DB);
    rightClick();
    fireEvent.click(item("Find…"));
    expect(screen.getByRole("textbox", { name: "Find in the output" })).toHaveFocus();

    rightClick();
    fireEvent.click(item("Clear"));
    expect(fake.cleared).toBe(1);

    rightClick();
    fireEvent.click(item("Select All"));
    expect(fake.selectedAll).toBe(1);
    // What was selected can now be copied.
    rightClick();
    fireEvent.click(item("Copy"));
    expect(writeText).toHaveBeenCalledWith("everything");
  });

  it("leaves the click to a program that asked for the mouse; Shift opens the menu all the same", async () => {
    await openOn(DB);
    fake.mouse = "vt200";
    // The system's menu stays away either way.
    expect(rightClick()).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    rightClick({ shiftKey: true });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("greys Paste while no shell is open", async () => {
    vi.mocked(api.terminalOpenSsh).mockReturnValue(new Promise(() => {}));
    await openOn(DB);
    // While connecting the screen is hidden under the steps; the menu is of the screen alone.
    rightClick();
    expect(item("Paste")).toHaveAttribute("aria-disabled", "true");
  });
});
