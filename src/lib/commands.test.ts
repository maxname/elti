import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const opener = vi.hoisted(() => ({ openUrl: vi.fn(async (_url: string) => undefined) }));
vi.mock("@tauri-apps/plugin-opener", () => opener);

import en from "../locales/en.json";
import { DEFAULT_SETTINGS, type MenuEntry, api } from "./api";
import { COMMANDS, COMMAND_PREFIX, DOCS_URL, ISSUES_URL, commandOf, menuSpec, onAllTabs, paletteCommands, press, runCommand, useCommands } from "./commands";
import { t } from "./i18n";
import { useLock } from "./lock";
import { SHORTCUTS, type ShortcutId, chordsOf } from "./shortcuts";
import { HOME, type Tab, useStore } from "./store";
import { onTerminalRequest } from "./terminalRequests";

// node:fs by a computed name, as in shortcuts.test.ts: the app's types know no Node.
const { readFileSync, writeFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
  readFileSync: (path: string, encoding: "utf8") => string;
  writeFileSync: (path: string, text: string) => void;
};
const { env } = (await import(/* @vite-ignore */ ["node", "process"].join(":"))) as { env: Record<string, string | undefined> };
/** What the shell's own test reads (src-tauri/src/menu_commands.rs): the menus as this code makes them, in English. */
const FIXTURE = "src-tauri/src/menu_commands.fixture.json";
const MENU = "src-tauri/src/menu.rs";

const info = (os: string) => ({ version: "0", capabilities: { os, localTerminal: true, sshAgent: true, sshConfigImport: true }, home: "/h", vaultError: null, systemLanguages: ["en"] });
const terminal = { id: "t1", kind: "terminal", focus: "p1", panes: [{ id: "p1", status: "open", hostId: null }], layout: { pane: "p1" } } as unknown as Tab;
const files = { id: "f1", kind: "files" } as unknown as Tab;

const items = (entries: MenuEntry[]) => entries.flatMap((entry) => (entry.kind === "item" ? [entry] : []));
const keysDown: KeyboardEvent[] = [];
const noteKey = (event: KeyboardEvent) => keysDown.push(event);

beforeEach(() => {
  opener.openUrl.mockClear();
  keysDown.length = 0;
  window.addEventListener("keydown", noteKey);
  useStore.setState({ info: info("macos") as never, settings: DEFAULT_SETTINGS, tabs: [terminal, files], activeTab: "t1", paletteOpen: false, notice: null });
  useLock.setState({ lock: null });
  useCommands.setState({ shortcutsOpen: false });
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
  vi.spyOn(api, "windowFullScreen").mockResolvedValue(undefined);
});

afterEach(() => {
  window.removeEventListener("keydown", noteKey);
  document.body.innerHTML = "";
});

describe("the commands of the View and Help menus", () => {
  it("each have a name in the catalogue, and the catalogue names no other", () => {
    const words = en.commands as Record<string, unknown>;
    for (const command of COMMANDS) expect({ id: command.id, text: typeof words[command.id] }).toEqual({ id: command.id, text: "string" });
    expect(Object.keys(words).filter((id) => id !== "menu" && id !== "toggleFullScreen" && !COMMANDS.some((command) => command.id === id))).toEqual([]);
  });

  it("take their keys from the shortcuts, each its own", () => {
    const taken = COMMANDS.flatMap((command) => (command.shortcut ? [command.shortcut] : []));
    expect(new Set(taken).size).toBe(taken.length);
    for (const id of taken) expect(SHORTCUTS).toHaveProperty(id);
    // Every one with keys has them on a Mac, where the menu shows them.
    for (const id of taken) expect({ id, chords: chordsOf(id, true).length > 0 }).toEqual({ id, chords: true });
  });

  it("are the menus the shell's test reads", () => {
    const spec = `${JSON.stringify(menuSpec(t), null, 2)}\n`;
    // `UPDATE_MENU_FIXTURE=1 pnpm test src/lib/commands.test.ts` writes it anew after a change to the commands.
    if (env.UPDATE_MENU_FIXTURE) writeFileSync(FIXTURE, spec);
    // A Windows checkout ends the lines its own way.
    expect(readFileSync(FIXTURE, "utf8").replace(/\r\n/g, "\n")).toBe(spec);
  });

  it("make a View menu with every command and its Mac keys", () => {
    const { view, help } = menuSpec(t);
    expect(view.title).toBe("View");
    expect(help.title).toBe("Help");
    const shown = Object.fromEntries(items(view.items).map((item) => [item.id, [item.label, item.accelerator]]));
    expect(shown).toEqual({
      "cmd:splitRight": ["Split Right", "Cmd+KeyD"],
      "cmd:splitDown": ["Split Down", "Cmd+Shift+KeyD"],
      "cmd:nextTab": ["Show Next Tab", "Cmd+Shift+BracketRight"],
      "cmd:previousTab": ["Show Previous Tab", "Cmd+Shift+BracketLeft"],
      "cmd:allTabs": ["Show All Tabs", undefined],
      "cmd:find": ["Find…", "Cmd+KeyF"],
      "cmd:clearTerminal": ["Clear Terminal", "Cmd+Alt+KeyK"],
      "cmd:palette": ["Command Palette…", "Cmd+KeyK"],
      "cmd:fontBigger": ["Bigger Terminal Text", "Cmd+Equal"],
      "cmd:fontSmaller": ["Smaller Terminal Text", "Cmd+Minus"],
      "cmd:fontReset": ["Default Terminal Text Size", "Cmd+Digit0"],
      "cmd:zoomIn": ["Zoom In", "Cmd+Shift+Equal"],
      "cmd:zoomOut": ["Zoom Out", "Cmd+Shift+Minus"],
      "cmd:zoomReset": ["Actual Size", "Cmd+Shift+Digit0"],
    });
    // Full screen is the system's own item, last, after a line.
    expect(view.items.slice(-2)).toEqual([{ kind: "separator" }, { kind: "fullScreen", label: "Enter Full Screen" }]);
    expect(view.items[0].kind).toBe("item");
    expect(help.items).toEqual([
      { kind: "item", id: "cmd:shortcuts", label: "Keyboard Shortcuts" },
      { kind: "separator" },
      { kind: "item", id: "cmd:docs", label: "Elti Documentation" },
      { kind: "item", id: "cmd:reportIssue", label: "Report an Issue…" },
    ]);
  });

  it("take no key the shell's own menus have", () => {
    const menu = readFileSync(MENU, "utf8");
    const own = [...menu.matchAll(/\.accelerator\("([^"]+)"\)/g)].map((m) => m[1]);
    const asOurs = (keys: string) => keys.replace("CmdOrCtrl", "Cmd").replace(/\+([A-Z])$/, "+Key$1").replace(/\+,$/, "+Comma");
    const { view, help } = menuSpec(t);
    const ours = items([...view.items, ...help.items]).flatMap((item) => (item.accelerator ? [item.accelerator] : []));
    expect(new Set(ours).size).toBe(ours.length);
    expect(own.length).toBeGreaterThan(4);
    for (const keys of own) expect(ours).not.toContain(asOurs(keys));
  });

  it("are told from the shell's own menu items by their ids", () => {
    expect(commandOf("cmd:zoomIn")?.id).toBe("zoomIn");
    expect(commandOf(`${COMMAND_PREFIX}nothing`)).toBeNull();
    for (const own of ["quit", "close-tab", "new-local-terminal", "settings", "tray:open", "zoomIn", ""]) expect(commandOf(own)).toBeNull();
  });
});

describe("a command", () => {
  it("presses the keys of its shortcut for the page, where the view in front listens", () => {
    runCommand("splitRight");
    expect(keysDown).toHaveLength(1);
    expect(keysDown[0]).toMatchObject({ code: "KeyD", key: "d", metaKey: true, shiftKey: false, ctrlKey: false, altKey: false });
    runCommand("splitDown");
    expect(keysDown[1]).toMatchObject({ code: "KeyD", metaKey: true, shiftKey: true });
    // Elsewhere, the keys of that system.
    useStore.setState({ info: info("linux") as never });
    runCommand("splitRight");
    expect(keysDown[2]).toMatchObject({ code: "KeyE", ctrlKey: true, shiftKey: true, metaKey: false });
  });

  it("finds in the terminal in front, or in the list in front", () => {
    useStore.setState({ info: info("linux") as never });
    runCommand("find");
    expect(keysDown[0]).toMatchObject({ code: "KeyF", ctrlKey: true, shiftKey: true });
    useStore.setState({ activeTab: HOME });
    runCommand("find");
    expect(keysDown[1]).toMatchObject({ code: "KeyF", ctrlKey: true, shiftKey: false });
  });

  it("keeps a key nobody took out of the terminal screen, which would hand it to the shell", () => {
    document.body.innerHTML = '<div id="pane"><div class="xterm"><textarea></textarea></div></div><input id="field">';
    const screen = document.querySelector("textarea") as HTMLTextAreaElement;
    const inScreen = vi.fn();
    const onPane = vi.fn();
    screen.addEventListener("keydown", inScreen);
    document.querySelector(".xterm")?.addEventListener("keydown", inScreen);
    document.getElementById("pane")?.addEventListener("keydown", onPane);
    screen.focus();
    press("splitRight", false);
    expect(inScreen).not.toHaveBeenCalled();
    expect(onPane).toHaveBeenCalledTimes(1);
    expect(keysDown).toHaveLength(1);
    // A field gets the key itself: its own handlers may want it.
    const field = document.getElementById("field") as HTMLInputElement;
    const inField = vi.fn();
    field.addEventListener("keydown", inField);
    field.focus();
    press("searchList", false);
    expect(inField).toHaveBeenCalledTimes(1);
  });

  it("goes between the tabs and asks for the list of them", () => {
    runCommand("nextTab");
    expect(useStore.getState().activeTab).toBe("f1");
    runCommand("previousTab");
    expect(useStore.getState().activeTab).toBe("t1");
    const asked = vi.fn();
    const stop = onAllTabs(asked);
    runCommand("allTabs");
    expect(asked).toHaveBeenCalledTimes(1);
    stop();
    runCommand("allTabs");
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("clears the terminal in front, and nothing when none is", () => {
    const requests: unknown[] = [];
    const stop = onTerminalRequest((request) => requests.push(request));
    runCommand("clearTerminal");
    expect(requests).toEqual([{ tabId: "t1", kind: "clear" }]);
    useStore.setState({ activeTab: "f1" });
    runCommand("clearTerminal");
    expect(requests).toHaveLength(1);
    stop();
  });

  it("opens and closes the palette, but not over a sheet", () => {
    runCommand("palette");
    expect(useStore.getState().paletteOpen).toBe(true);
    runCommand("palette");
    expect(useStore.getState().paletteOpen).toBe(false);
    document.body.innerHTML = '<form role="dialog" aria-modal="true"></form>';
    runCommand("palette");
    expect(useStore.getState().paletteOpen).toBe(false);
  });

  it("sizes the terminal's text and the whole interface apart", () => {
    runCommand("fontBigger");
    runCommand("fontBigger");
    runCommand("zoomOut");
    expect(useStore.getState().settings.terminal.fontSize).toBe(15);
    expect(useStore.getState().settings.general.uiScale).toBe(95);
    runCommand("fontReset");
    runCommand("zoomReset");
    expect(useStore.getState().settings.terminal.fontSize).toBe(13);
    expect(useStore.getState().settings.general.uiScale).toBe(100);
    runCommand("zoomIn");
    expect(useStore.getState().settings.general.uiScale).toBe(105);
  });

  it("shows the shortcuts, the docs and where to report an issue", () => {
    runCommand("shortcuts");
    expect(useCommands.getState().shortcutsOpen).toBe(true);
    runCommand("docs");
    expect(opener.openUrl).toHaveBeenLastCalledWith(DOCS_URL);
    runCommand("reportIssue");
    expect(opener.openUrl).toHaveBeenLastCalledWith(ISSUES_URL);
    expect(DOCS_URL).toBe("https://elti.sh/docs/");
    expect(ISSUES_URL).toMatch(/^https:\/\/github\.com\/maxname\/elti\/issues/);
  });

  it("says so when a link could not be opened", async () => {
    opener.openUrl.mockRejectedValueOnce(new Error("no browser"));
    runCommand("docs");
    await vi.waitFor(() => expect(useStore.getState().notice).toMatchObject({ tone: "error", text: "No browser." }));
  });

  it("puts the window on the whole screen", () => {
    runCommand("fullScreen");
    expect(api.windowFullScreen).toHaveBeenCalledTimes(1);
  });

  it("does only what shows nothing of the vault while it is locked", () => {
    useLock.setState({ lock: { locked: true } as never });
    for (const id of ["splitRight", "nextTab", "allTabs", "find", "clearTerminal", "palette", "fontBigger", "shortcuts"] as const) expect({ id, done: runCommand(id) }).toEqual({ id, done: false });
    expect(keysDown).toHaveLength(0);
    expect(useStore.getState().paletteOpen).toBe(false);
    expect(useCommands.getState().shortcutsOpen).toBe(false);
    expect(runCommand("zoomIn")).toBe(true);
    expect(useStore.getState().settings.general.uiScale).toBe(105);
    expect(runCommand("docs")).toBe(true);
    expect(runCommand("fullScreen")).toBe(true);
  });

  it("is done by the Settings window only when it is one of its own", () => {
    for (const id of ["splitRight", "nextTab", "allTabs", "find", "palette", "fontBigger", "fullScreen"] as const) expect({ id, done: runCommand(id, "settings") }).toEqual({ id, done: false });
    expect(useStore.getState().activeTab).toBe("t1");
    expect(api.windowFullScreen).not.toHaveBeenCalled();
    expect(runCommand("zoomIn", "settings")).toBe(true);
    expect(runCommand("shortcuts", "settings")).toBe(true);
    expect(runCommand("reportIssue", "settings")).toBe(true);
    expect(useStore.getState().settings.general.uiScale).toBe(105);
  });
});

describe("the palette", () => {
  const ids = (os: string, terminalInFront: boolean) => paletteCommands(t, os, terminalInFront).map((command) => command.id);

  it("offers the commands of the menus on every system, with the keys of that system", () => {
    const linux = paletteCommands(t, "linux", true);
    expect(linux.map((command) => command.id)).toEqual(["splitRight", "splitDown", "nextTab", "previousTab", "allTabs", "find", "fontBigger", "fontSmaller", "fontReset", "zoomIn", "zoomOut", "zoomReset", "fullScreen", "shortcuts", "docs", "reportIssue"]);
    const keys = Object.fromEntries(linux.map((command) => [command.id, command.keys]));
    expect(keys).toMatchObject({ splitRight: "Ctrl+Shift+E", nextTab: "Ctrl+Tab", find: "Ctrl+Shift+F", fontBigger: "Ctrl++", zoomIn: "Ctrl+Shift++", zoomReset: "Ctrl+Shift+0", allTabs: "", docs: "" });
    expect(paletteCommands(t, "macos", true).find((command) => command.id === "zoomOut")?.keys).toBe("⇧⌘−");
    expect(linux.find((command) => command.id === "fullScreen")?.title).toBe("Enter or Leave Full Screen");
  });

  it("leaves out what needs a terminal when none is in front", () => {
    expect(ids("windows", false)).toEqual(["nextTab", "previousTab", "allTabs", "find", "zoomIn", "zoomOut", "zoomReset", "fullScreen", "shortcuts", "docs", "reportIssue"]);
  });

  it("offers a phone only what a phone can do", () => {
    expect(ids("ios", true)).toEqual(["find", "docs", "reportIssue"]);
    expect(ids("android", false)).toEqual(["find", "docs", "reportIssue"]);
  });

  it("runs a command once it has gone and the keyboard is back", () => {
    vi.useFakeTimers();
    try {
      const zoom = paletteCommands(t, "linux", true).find((command) => command.id === "zoomIn");
      zoom?.run();
      expect(useStore.getState().settings.general.uiScale).toBe(100);
      vi.runAllTimers();
      expect(useStore.getState().settings.general.uiScale).toBe(105);
    } finally {
      vi.useRealTimers();
    }
  });

  it("has a shortcut for every key the commands show", () => {
    for (const command of COMMANDS) if (command.shortcut) expect(Object.keys(SHORTCUTS) as ShortcutId[]).toContain(command.shortcut);
  });
});
