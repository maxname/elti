// A terminal tab split into panes: one session per pane, the keyboard in one
// of them, typing sent to several, and each pane's trouble kept to itself.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome, tabLabel } from "../components/chrome";
import { type AppInfo, type Host, type TerminalMessage, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { panesMoving } from "../lib/paneMotion";
import { type TerminalTab, focusedPane, useStore } from "../lib/store";
import { askTerminal } from "../lib/terminalRequests";
import { TerminalView } from "./TerminalView";

// The screens are xterm.js, which jsdom cannot draw: stand-ins keep what
// each is asked, and what it hands on as typed. The core answers at once,
// save for hosts told to keep connecting.

interface FakeScreen {
  element: HTMLElement | null;
  data: ((data: string) => void) | null;
  focused: boolean;
  written: string[];
}

const fake = vi.hoisted(() => ({ screens: [] as FakeScreen[], fits: 0, osc: [] as ((data: string) => boolean)[] }));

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
    modes = { bracketedPasteMode: false };
    element: HTMLElement | null = null;
    data: ((data: string) => void) | null = null;
    focused = false;
    written: string[] = [];
    constructor() {
      fake.screens.push(this);
    }
    loadAddon() {}
    open(element: HTMLElement) {
      this.element = element;
    }
    focus() {
      for (const other of fake.screens) other.focused = false;
      this.focused = true;
    }
    write(data: string | Uint8Array) {
      this.written.push(typeof data === "string" ? data : new TextDecoder().decode(data));
    }
    clear() {}
    // As xterm.js does: a paste is handed on like typing.
    paste(text: string) {
      this.data?.(text);
    }
    dispose() {}
    clearSelection() {}
    hasSelection() {
      return false;
    }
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
    parser = {
      registerOscHandler(code: number, handler: (data: string) => boolean) {
        // OSC 7 in `osc`, the order the tests read them in; every code in `oscs`.
        if (code === 7) fake.osc.push(handler);
        (fake as { oscs?: Record<number, (data: string) => boolean> }).oscs ??= {};
        (fake as { oscs?: Record<number, (data: string) => boolean> }).oscs![code] = handler;
        return { dispose() {} };
      },
    };
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {
      fake.fits += 1;
    }
  },
}));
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
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

function host(id: string, label: string, address: string, port: number, color: string): Host {
  return {
    id,
    label,
    address,
    port,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  };
}

const WEB1 = host("web1", "web-01", "10.0.4.21", 22, "green");
const WEB2 = host("web2", "web-02", "10.0.4.22", 22, "green");
const DB = host("db", "db-primary", "10.0.4.12", 5022, "blue");

/** Hosts whose connection is still being made. */
let connecting: Set<string>;
/** The channel each host's session talks over. */
let channels: Map<string, { onmessage(message: TerminalMessage): void }>;
let writes: [string, string][];

const tick = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const tab = () => useStore.getState().tabs.find((t) => t.kind === "terminal") as TerminalTab | undefined;
const pane = (name: string) => screen.getByRole("region", { name });
const screenIn = (name: string) => fake.screens.find((s) => s.element && pane(name).contains(s.element))!;
const idOf = (name: string) => tab()!.panes.find((p) => p.title === name)!.id;

/** Types into a pane's screen: a key goes down, and xterm.js hands on what it typed. */
function type(name: string, text: string) {
  const target = screenIn(name);
  fireEvent.keyDown(target.element!, { key: text });
  target.data!(text);
}

function Live() {
  const now = useStore((s) => s.tabs.find((t) => t.kind === "terminal")) as TerminalTab | undefined;
  return now ? <TerminalView tab={now} active /> : <p>No tab</p>;
}

/** The tab of the mockup, drawn: web-01 above web-02 on the left, db-primary on the right, the keyboard in web-01. */
async function renderMockup() {
  const store = useStore.getState();
  store.openTerminal(WEB1);
  const first = tab()!.id;
  store.splitPane(first, "right", DB);
  store.focusPane(first);
  store.splitPane(first, "down", WEB2);
  store.focusPane(first);
  const view = render(
    <WindowChrome mac>
      <Live />
      {/* Sheets are drawn here. */}
      <div id="overlay" />
    </WindowChrome>,
  );
  await tick();
  return view;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  fake.screens = [];
  fake.fits = 0;
  connecting = new Set();
  channels = new Map();
  writes = [];
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(api, "terminalOpenSsh").mockImplementation((hostId, _cols, _rows, events) => {
    channels.set(hostId, events as unknown as { onmessage(message: TerminalMessage): void });
    return connecting.has(hostId) ? new Promise(() => {}) : Promise.resolve(`s-${hostId}`);
  });
  vi.spyOn(api, "terminalWrite").mockImplementation(async (id, data) => {
    writes.push([id, data]);
  });
  vi.spyOn(api, "terminalClose").mockResolvedValue(undefined);
  vi.spyOn(api, "terminalResize").mockResolvedValue(undefined);
  vi.spyOn(api, "connectCancel").mockResolvedValue(undefined);
  const vault = useStore.getState().vault;
  useStore.setState({ info: INFO, tabs: [], vault: { ...vault, hosts: [WEB1, WEB2, DB], snippets: [] } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a split terminal: the screen of the mockup", () => {
  it("says whose it is in the title, and the tab names every host", async () => {
    const { container } = await renderMockup();
    const title = container.querySelector("header")!;
    expect(within(title).getByRole("heading")).toHaveTextContent("web-01");
    expect(title).toHaveTextContent("3 panes");
    expect(tabLabel(tab()!)).toBe("web-01, web-02, db-primary");
  });

  it("gives each pane a header: the mark, the name, the address and a close button", async () => {
    await renderMockup();
    for (const [name, address] of [
      ["web-01", "deploy@10.0.4.21"],
      ["web-02", "deploy@10.0.4.22"],
      ["db-primary", "deploy@10.0.4.12:5022"],
    ]) {
      expect(within(pane(name)).getByText(address)).toHaveClass("font-mono");
      expect(within(pane(name)).getByRole("button", { name: `Close the ${name} pane` })).toBeInTheDocument();
    }
    // The pane with the keyboard has the raised header.
    expect(pane("web-01").firstElementChild).toHaveClass("pane-head-focused");
    expect(pane("db-primary").firstElementChild).not.toHaveClass("pane-head-focused");
  });

  it("parts the panes with the hard line, and keeps every screen when the tab splits again", async () => {
    await renderMockup();
    const box = (name: string) => pane(name).parentElement!;
    expect(box("web-01")).not.toHaveClass("border-l", "border-t");
    expect(box("web-02")).toHaveClass("border-t");
    expect(box("db-primary")).toHaveClass("border-l");
    const before = fake.screens.length;
    act(() => useStore.getState().splitPane(idOf("db-primary"), "down", WEB2));
    await tick();
    expect(fake.screens).toHaveLength(before + 1);
    expect(api.terminalClose).not.toHaveBeenCalled();
  });

  it("counts the sessions connected in the status bar, with the pane with the keyboard and its size", async () => {
    const { container } = await renderMockup();
    const bar = container.querySelector("footer")!;
    expect(bar).toHaveTextContent("3 sessions connected");
    expect(bar).toHaveTextContent("web-01");
    expect(bar).toHaveTextContent("80 × 24");
    expect(bar).toHaveTextContent("UTF-8");
  });

  it("says so in Russian too", async () => {
    await i18n.changeLanguage("ru");
    const { container } = await renderMockup();
    expect(container.querySelector("header")).toHaveTextContent("3 панели");
    expect(container.querySelector("footer")).toHaveTextContent("Подключены 3 сеанса");
  });
});

describe("a split terminal: the keyboard", () => {
  it("is in one pane at a time; a click or a key moves it at once", async () => {
    await renderMockup();
    await tick();
    expect(screenIn("web-01").focused).toBe(true);

    fireEvent.keyDown(window, { key: "ArrowRight", code: "ArrowRight", metaKey: true, altKey: true });
    expect(focusedPane(tab()!).title).toBe("db-primary");
    await tick();
    expect(screenIn("db-primary").focused).toBe(true);

    fireEvent.mouseDown(pane("web-02"));
    expect(focusedPane(tab()!).title).toBe("web-02");
    fireEvent.keyDown(window, { key: "]", code: "BracketRight", metaKey: true });
    expect(focusedPane(tab()!).title).toBe("db-primary");
  });

  it("splits on the same host with ⌘D, and asks which host from the button", async () => {
    await renderMockup();
    fireEvent.keyDown(window, { key: "d", code: "KeyD", metaKey: true });
    expect(tab()!.panes.map((p) => p.title)).toEqual(["web-01", "db-primary", "web-02", "web-01"]);
    expect(focusedPane(tab()!).title).toBe("web-01");
    expect(focusedPane(tab()!).id).not.toBe(tab()!.id);

    fireEvent.click(screen.getByRole("button", { name: "Split down" }));
    const sheet = screen.getByRole("dialog", { name: "Split Down" });
    expect(within(sheet).getByRole("combobox", { name: "Session on" })).toHaveValue("web1");
    fireEvent.change(within(sheet).getByRole("combobox", { name: "Session on" }), { target: { value: "db" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /Open/ }));
    expect(focusedPane(tab()!).title).toBe("db-primary");
    expect(tab()!.panes).toHaveLength(5);
  });

  it("sends a snippet from the palette into the pane with the keyboard", async () => {
    await renderMockup();
    act(() => useStore.getState().focusPane(idOf("db-primary")));
    act(() => askTerminal({ tabId: tab()!.id, kind: "type", script: "uptime", run: true }));
    expect(writes).toEqual([["s-db", "uptime\r"]]);
  });
});

describe("a split terminal: typing sent to several panes", () => {
  it("goes to the panes chosen that are connected, and says where in the status bar", async () => {
    connecting.add("web2");
    const { container } = await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    expect(screen.getByRole("button", { name: "Send typing to several panes" })).toHaveAttribute("aria-pressed", "true");
    // web-02 is still connecting: it is in the group, but nothing reaches it.
    expect(container.querySelector("footer")).toHaveTextContent("Typing goes to web-01 and db-primary");

    type("web-01", "ls\r");
    expect(writes).toEqual([
      ["s-web1", "ls\r"],
      ["s-db", "ls\r"],
    ]);
    await tick();

    // db-primary leaves the group: typing there goes there alone, typing in web-01 no longer reaches it.
    fireEvent.click(within(pane("db-primary")).getByRole("button", { name: "Receives your typing" }));
    expect(within(pane("db-primary")).getByRole("button", { name: "Receives your typing" })).toHaveAttribute("aria-pressed", "false");
    writes = [];
    type("web-01", "w");
    await tick();
    type("db-primary", "q");
    expect(writes).toEqual([
      ["s-web1", "w"],
      ["s-db", "q"],
    ]);
  });

  it("never sends on what a screen answers the shell by itself", async () => {
    await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    await tick();
    // Where the cursor is, asked by the shell in web-01: not a keystroke.
    screenIn("web-01").data!("\x1b[12;1R");
    expect(writes).toEqual([["s-web1", "\x1b[12;1R"]]);
  });

  it("keeps to the screen an answer parsed right after a key, before the key's mark lapses", async () => {
    await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    await tick();
    const web1 = screenIn("web-01");
    fireEvent.keyDown(web1.element!, { key: "Enter" });
    web1.data!("\r");
    web1.data!("\x1b[?1;2c");
    // One request at a time per session: the answer follows the key into web-01.
    await tick();
    expect(writes).toEqual([
      ["s-web1", "\r"],
      ["s-web2", "\r"],
      ["s-db", "\r"],
      ["s-web1", "\x1b[?1;2c"],
    ]);
  });

  it("turns off when the last pane leaves the group", async () => {
    await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    for (const name of ["web-01", "web-02", "db-primary"]) {
      fireEvent.click(within(pane(name)).getByRole("button", { name: "Receives your typing" }));
    }
    expect(tab()!.broadcast).toBeNull();
    expect(screen.getByRole("button", { name: "Send typing to several panes" })).toHaveAttribute("aria-pressed", "false");
  });

  it("stops from the status bar", async () => {
    const { container } = await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    fireEvent.click(within(container.querySelector("footer")!).getByRole("button", { name: "Stop" }));
    expect(tab()!.broadcast).toBeNull();
    expect(container.querySelector("footer")).not.toHaveTextContent("Typing goes to");
    expect(within(pane("web-01")).queryByRole("button", { name: "Receives your typing" })).toBeNull();
  });

  it("asks once before several lines go into every pane, and pastes into each the way it takes them", async () => {
    await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    fireEvent.click(within(pane("web-02")).getByRole("button", { name: "Receives your typing" }));
    fireEvent.paste(screenIn("web-01").element!, { clipboardData: { getData: () => "make\nmake install\n" } });
    const sheets = screen.getAllByRole("dialog");
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toHaveTextContent("Paste 2 lines into web-01 and db-primary?");
    expect(writes).toEqual([]);

    fireEvent.click(within(sheets[0]).getByRole("button", { name: /Paste 2 Lines/ }));
    expect(writes).toEqual([
      ["s-web1", "make\nmake install\n"],
      ["s-db", "make\nmake install\n"],
    ]);
  });

  it("pastes one line into each pane once", async () => {
    await renderMockup();
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    fireEvent.paste(screenIn("web-02").element!, { clipboardData: { getData: () => "pwd" } });
    expect(writes).toEqual([
      ["s-web1", "pwd"],
      ["s-web2", "pwd"],
      ["s-db", "pwd"],
    ]);
  });
});

describe("a split terminal: one pane's trouble", () => {
  it("shows a lost connection in that pane alone", async () => {
    const { container } = await renderMockup();
    act(() => channels.get("db")!.onmessage({ type: "closed", exitCode: null, error: { code: "io", args: {}, message: "reset" } }));
    expect(within(pane("db-primary")).getByRole("status")).toHaveTextContent("Connection to db-primary lost");
    expect(within(pane("web-01")).queryByRole("status")).toBeNull();
    expect(within(pane("web-02")).queryByRole("status")).toBeNull();
    expect(container.querySelector("footer")).toHaveTextContent("2 of 3 sessions connected");
    expect(container.querySelector("footer .lamp")).toHaveClass("lamp-pulse");
  });

  it("cancels a pane still connecting, and only that one", async () => {
    connecting.add("web2");
    await renderMockup();
    fireEvent.click(within(pane("web-02")).getByRole("button", { name: "Cancel" }));
    await tick();
    expect(api.connectCancel).toHaveBeenCalledTimes(1);
    expect(api.terminalClose).not.toHaveBeenCalled();
    expect(tab()!.panes.map((p) => p.title)).toEqual(["web-01", "db-primary"]);
  });

  it("closes a pane whose shell was left, and the tab with its last pane", async () => {
    await renderMockup();
    act(() => channels.get("web2")!.onmessage({ type: "closed", exitCode: 0, error: null }));
    expect(screen.queryByRole("region", { name: "web-02" })).toBeNull();
    expect(tab()!.panes).toHaveLength(2);

    // Its session is open: closing it asks first (Settings › General › Closing), and No leaves it be.
    fireEvent.click(screen.getByRole("button", { name: "Close the db-primary pane" }));
    expect(useStore.getState().closing).toEqual({ kind: "pane", paneId: idOf("db-primary") });
    act(() => useStore.getState().settleClose(false));
    expect(tab()!.panes).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Close the db-primary pane" }));
    act(() => useStore.getState().settleClose(true));
    await tick();
    expect(api.terminalClose).toHaveBeenCalledWith("s-db");
    // One pane left: no header, and the title says where it is again.
    expect(screen.queryByRole("button", { name: "Close the web-01 pane" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send typing to several panes" })).toBeNull();

    act(() => channels.get("web1")!.onmessage({ type: "closed", exitCode: 0, error: null }));
    expect(useStore.getState().tabs).toEqual([]);
    expect(screen.getByText("No tab")).toBeInTheDocument();
  });
});

describe("a split terminal: the lines between panes", () => {
  // The tab's room is 1000 × 600 px; `resized()` tells the screens their box changed, as every frame of a drag does.
  let observers: (() => void)[] = [];
  const resized = () => {
    for (const callback of observers) callback();
  };
  beforeEach(() => {
    observers = [];
    window.ResizeObserver = class {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON() {},
    } as DOMRect);
  });

  const column = () => screen.getByRole("separator", { name: "Between web-01, web-02 and db-primary" });
  const row = () => screen.getByRole("separator", { name: "Between web-01 and web-02" });
  const sizes = () => (tab()!.layout as { sizes?: number[] }).sizes?.map((size) => Math.round(size * 1000) / 1000);
  const boxOf = (name: string) => pane(name).parentElement!;

  it("draws one for each split, at the mockup's proportions, said in Russian too", async () => {
    await renderMockup();
    expect(column()).toHaveAttribute("aria-orientation", "vertical");
    expect(column()).toHaveAttribute("aria-valuenow", "45");
    expect(column()).toHaveAttribute("tabindex", "0");
    expect(row()).toHaveAttribute("aria-orientation", "horizontal");
    expect(row()).toHaveAttribute("aria-valuenow", "50");
    expect(boxOf("db-primary").style.left).toBe("45%");
    await act(() => i18n.changeLanguage("ru"));
    expect(screen.getByRole("separator", { name: "Между web-01 и web-02" })).toBeInTheDocument();
  });

  it("moves under the pointer; the screens hold their size and fit once, when it is let go", async () => {
    await renderMockup();
    await tick();
    const before = fake.fits;
    fireEvent.pointerDown(column(), { button: 0, pointerId: 1, clientX: 450, clientY: 300 });
    fireEvent.pointerMove(column(), { pointerId: 1, clientX: 600, clientY: 300 });
    resized();
    fireEvent.pointerMove(column(), { pointerId: 1, clientX: 700, clientY: 300 });
    resized();
    await tick();
    // The panes follow; the tab keeps its layout until the line is let go, and nothing fits yet.
    expect(boxOf("db-primary").style.left).toBe("70%");
    expect(column()).toHaveAttribute("data-dragging", "true");
    expect(sizes()).toEqual([0.45, 0.55]);
    expect(fake.fits).toBe(before);

    fireEvent.pointerUp(column(), { pointerId: 1, clientX: 700, clientY: 300 });
    await tick();
    expect(sizes()).toEqual([0.7, 0.3]);
    expect(column()).not.toHaveAttribute("data-dragging");
    // One fit for each of the three screens.
    expect(fake.fits).toBe(before + 3);
    // The keyboard stayed in the terminal it was in.
    expect(screenIn("web-01").focused).toBe(true);
  });

  it("ends where it is let go, even off the line", async () => {
    await renderMockup();
    fireEvent.pointerDown(column(), { button: 0, pointerId: 1, clientX: 450, clientY: 300 });
    fireEvent.pointerMove(column(), { pointerId: 1, clientX: 600, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 900, clientY: 300 });
    expect(sizes()).toEqual([0.6, 0.4]);
    expect(column()).not.toHaveAttribute("data-dragging");
    expect(panesMoving()).toBe(false);
  });

  it("lets the screens go when the line being dragged goes with a pane", async () => {
    await renderMockup();
    await tick();
    const before = fake.fits;
    fireEvent.pointerDown(row(), { button: 0, pointerId: 1, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(row(), { pointerId: 1, clientX: 100, clientY: 400 });
    expect(panesMoving()).toBe(true);
    act(() => useStore.getState().closePane(idOf("web-02")));
    await tick();
    expect(panesMoving()).toBe(false);
    expect(fake.fits).toBeGreaterThan(before);
    // The tab keeps its layout; nothing of the drag is left over.
    expect(sizes()).toEqual([0.45, 0.55]);
    expect(boxOf("web-01").style.height).toBe("100%");
  });

  it("leaves every pane at least its least", async () => {
    await renderMockup();
    fireEvent.pointerDown(column(), { button: 0, pointerId: 1, clientX: 450, clientY: 300 });
    fireEvent.pointerMove(column(), { pointerId: 1, clientX: 5, clientY: 300 });
    fireEvent.pointerUp(column(), { pointerId: 1, clientX: 5, clientY: 300 });
    expect(sizes()).toEqual([0.16, 0.84]);
    fireEvent.pointerDown(row(), { button: 0, pointerId: 2, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(row(), { pointerId: 2, clientX: 100, clientY: 599 });
    fireEvent.pointerUp(row(), { pointerId: 2, clientX: 100, clientY: 599 });
    expect((tab()!.layout as { parts: { sizes?: number[] }[] }).parts[0].sizes![1]).toBeCloseTo(96 / 600);
  });

  it("moves with the arrow keys once it has the keyboard, and the screens fit once the keys rest", async () => {
    await renderMockup();
    await tick();
    const before = fake.fits;
    column().focus();
    fireEvent.keyDown(column(), { key: "ArrowRight" });
    fireEvent.keyDown(column(), { key: "ArrowRight" });
    fireEvent.keyDown(column(), { key: "ArrowRight", shiftKey: true });
    // 16 + 16 + 64 px of 1000.
    expect(sizes()).toEqual([0.546, 0.454]);
    resized();
    await tick();
    expect(fake.fits).toBe(before);
    await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    expect(fake.fits).toBe(before + 3);

    fireEvent.keyDown(column(), { key: "Home" });
    expect(sizes()).toEqual([0.16, 0.84]);
    fireEvent.keyDown(row(), { key: "ArrowDown" });
    expect((tab()!.layout as { parts: { sizes?: number[] }[] }).parts[0].sizes![0]).toBeCloseTo(0.5 + 16 / 600);
    // The keys go to the line, not to the terminal or the panes.
    expect(focusedPane(tab()!).title).toBe("web-01");
    expect(writes).toEqual([]);
  });

  it("shares the room out equally again on a double click or Enter", async () => {
    await renderMockup();
    fireEvent.doubleClick(column());
    expect(sizes()).toBeUndefined();
    expect(column()).toHaveAttribute("aria-valuenow", "50");
    fireEvent.keyDown(column(), { key: "ArrowLeft" });
    expect(sizes()).toEqual([0.484, 0.516]);
    fireEvent.keyDown(column(), { key: "Enter" });
    expect(sizes()).toBeUndefined();
  });

  it("keeps the shares for the tab: a pane that closes gives its room to the others", async () => {
    await renderMockup();
    fireEvent.pointerDown(column(), { button: 0, pointerId: 1, clientX: 450, clientY: 300 });
    fireEvent.pointerMove(column(), { pointerId: 1, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(column(), { pointerId: 1, clientX: 300, clientY: 300 });
    act(() => useStore.getState().focusPane(idOf("db-primary")));
    expect(sizes()).toEqual([0.3, 0.7]);
    fireEvent.click(screen.getByRole("button", { name: "Close the web-02 pane" }));
    act(() => useStore.getState().settleClose(true));
    expect(sizes()).toEqual([0.3, 0.7]);
    expect(boxOf("db-primary").style.left).toBe("30%");
    expect(screen.getAllByRole("separator")).toHaveLength(1);
  });
});
