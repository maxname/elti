// The commands of the View and Help menus, in one table: the macOS menu bar
// is built from it (the main window hands `menuSpec` to the shell, which
// keeps no list of its own, src-tauri/src/menu_commands.rs), and the command
// palette offers the same ones, which is where Windows and Linux, without a
// menu bar, find them. A command's keys are those of its shortcut in
// src/lib/shortcuts.ts, nowhere else.
//
// On a Mac the menu bar takes the keys of its items before the web view sees
// them, and sends back the id of the item: `runCommand` then does what the
// key did. Where what a key does lives in the view in front and depends on
// it (splitting the pane with the keyboard, finding in a terminal or in a
// list), the command presses the key again for the page (`press`), so that
// there is one piece of code behind the key, the menu and the palette.

import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";

import { type MenuEntry, type MenuSpec, api } from "./api";
import { isLocked } from "./lock";
import { isPhone } from "./platform";
import { type ShortcutId, accelerator, chordsOf, shortcutText } from "./shortcuts";
import { focusedPane, notifyError, useStore } from "./store";
import { stepFontSize, stepTab } from "./tabKeys";
import { askTerminal } from "./terminalRequests";
import { stepUiScale } from "./uiScale";

export const DOCS_URL = "https://elti.sh/docs/";
export const ISSUES_URL = "https://github.com/maxname/elti/issues/new/choose";

export type CommandId =
  | "splitRight"
  | "splitDown"
  | "nextTab"
  | "previousTab"
  | "allTabs"
  | "find"
  | "clearTerminal"
  | "palette"
  | "fontBigger"
  | "fontSmaller"
  | "fontReset"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "fullScreen"
  | "shortcuts"
  | "docs"
  | "reportIssue";

/** Where a command can do anything: in a terminal tab, on a computer, or anywhere. */
type Needs = "terminal" | "desktop";

export interface Command {
  readonly id: CommandId;
  readonly menu: "view" | "help";
  /** The shortcut whose keys run it (the first Mac chord is the menu's accelerator). */
  readonly shortcut?: ShortcutId;
  readonly needs?: Needs;
  /** A line above it in the menu. */
  readonly divided?: boolean;
  /** The system's own menu item on a Mac (Enter Full Screen); a command of ours in the palette. */
  readonly system?: boolean;
  /** Left out of the palette: it is the palette, or the palette has it already. */
  readonly notInPalette?: boolean;
  /** Done by the Settings window too, when it is the one in front. */
  readonly inSettings?: boolean;
  /** Done with the vault locked too: it shows nothing of the vault. */
  readonly whenLocked?: boolean;
}

/** In the order of the menus. What each is called is `commands.<id>` of the catalogue. */
export const COMMANDS: readonly Command[] = [
  { id: "splitRight", menu: "view", shortcut: "splitRight", needs: "terminal" },
  { id: "splitDown", menu: "view", shortcut: "splitDown", needs: "terminal" },
  { id: "nextTab", menu: "view", shortcut: "nextTab", needs: "desktop", divided: true },
  { id: "previousTab", menu: "view", shortcut: "previousTab", needs: "desktop" },
  { id: "allTabs", menu: "view", needs: "desktop" },
  { id: "find", menu: "view", shortcut: "findInTerminal", divided: true },
  // The palette has had Clear the Terminal from the start.
  { id: "clearTerminal", menu: "view", shortcut: "clearTerminal", needs: "terminal", notInPalette: true },
  { id: "palette", menu: "view", shortcut: "palette", notInPalette: true },
  { id: "fontBigger", menu: "view", shortcut: "fontBigger", needs: "terminal", divided: true },
  { id: "fontSmaller", menu: "view", shortcut: "fontSmaller", needs: "terminal" },
  { id: "fontReset", menu: "view", shortcut: "fontReset", needs: "terminal" },
  { id: "zoomIn", menu: "view", shortcut: "zoomIn", needs: "desktop", divided: true, inSettings: true, whenLocked: true },
  { id: "zoomOut", menu: "view", shortcut: "zoomOut", needs: "desktop", inSettings: true, whenLocked: true },
  { id: "zoomReset", menu: "view", shortcut: "zoomReset", needs: "desktop", inSettings: true, whenLocked: true },
  { id: "fullScreen", menu: "view", needs: "desktop", divided: true, system: true, whenLocked: true },
  { id: "shortcuts", menu: "help", needs: "desktop", inSettings: true },
  { id: "docs", menu: "help", divided: true, inSettings: true, whenLocked: true },
  { id: "reportIssue", menu: "help", inSettings: true, whenLocked: true },
];

/** Menu item ids of the commands start with this (`PREFIX` in src-tauri/src/menu_commands.rs). */
export const COMMAND_PREFIX = "cmd:";

/** The command a menu item's id names, or null: the shell's own items have other ids. */
export function commandOf(menuId: string): Command | null {
  if (!menuId.startsWith(COMMAND_PREFIX)) return null;
  return COMMANDS.find((command) => command.id === menuId.slice(COMMAND_PREFIX.length)) ?? null;
}

/** The catalogue's keys this module reads, for a `t` of any window. */
type CommandKey = `commands.${CommandId}` | "commands.menu.view" | "commands.menu.help" | "commands.toggleFullScreen";
type Translate = (key: CommandKey) => string;

/** The View and Help menus of the macOS menu bar, in the language of `t`. */
export function menuSpec(t: Translate): MenuSpec {
  const items = (menu: Command["menu"]): MenuEntry[] =>
    COMMANDS.filter((command) => command.menu === menu).flatMap((command, at) => {
      const label = t(`commands.${command.id}`);
      const chord = command.shortcut ? chordsOf(command.shortcut, true)[0] : undefined;
      const entry: MenuEntry = command.system ? { kind: "fullScreen", label } : chord ? { kind: "item", id: COMMAND_PREFIX + command.id, label, accelerator: accelerator(chord) } : { kind: "item", id: COMMAND_PREFIX + command.id, label };
      return command.divided && at > 0 ? [{ kind: "separator" }, entry] : [entry];
    });
  return { view: { title: t("commands.menu.view"), items: items("view") }, help: { title: t("commands.menu.help"), items: items("help") } };
}

interface CommandsState {
  /** The Keyboard Shortcuts window is up, in this window. */
  shortcutsOpen: boolean;
  setShortcutsOpen(open: boolean): void;
}

export const useCommands = create<CommandsState>((set) => ({
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
}));

const ALL_TABS = "elti:all-tabs";

/** Calls `listener` when the list of all tabs is asked for (the tab strip shows it); returns the way to stop. */
export function onAllTabs(listener: () => void): () => void {
  window.addEventListener(ALL_TABS, listener);
  return () => window.removeEventListener(ALL_TABS, listener);
}

function isMac(): boolean {
  return useStore.getState().info?.capabilities.os === "macos";
}

function frontIsTerminal(): boolean {
  const { tabs, activeTab } = useStore.getState();
  return tabs.find((tab) => tab.id === activeTab)?.kind === "terminal";
}

/**
 * Presses the first chord of `id` for the page, as if it came from the
 * keyboard: the view in front does what it does for the key. The key goes to
 * whatever has the keyboard, but never into a terminal screen itself, which
 * would hand a key nobody took to the shell.
 */
export function press(id: ShortcutId, mac: boolean = isMac()): void {
  const chord = chordsOf(id, mac)[0];
  if (!chord) return;
  const code = chord.keys[0];
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  const target = active.closest(".xterm")?.parentElement ?? active;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      code,
      key: code.startsWith("Key") ? code.slice(3).toLowerCase() : code.startsWith("Digit") ? code.slice(5) : code,
      metaKey: !!chord.meta,
      ctrlKey: !!chord.ctrl,
      altKey: !!chord.alt,
      shiftKey: !!chord.shift,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function open(url: string): void {
  void openUrl(url).catch((error) => notifyError(error, { tryAgain: () => open(url) }));
}

function clearFront(): void {
  const { tabs, activeTab } = useStore.getState();
  const front = tabs.find((tab) => tab.id === activeTab);
  if (front?.kind === "terminal" && focusedPane(front).status === "open") askTerminal({ tabId: front.id, kind: "clear" });
}

function togglePalette(): void {
  const store = useStore.getState();
  if (store.paletteOpen) store.setPaletteOpen(false);
  // Not over a sheet, as from the keyboard.
  else if (!document.querySelector('[role="dialog"][aria-modal]')) store.setPaletteOpen(true);
}

/**
 * Does the command, in the main window or (`where` "settings") the Settings
 * window, which does only what it can. With the vault locked only what shows
 * nothing of it is done. Returns whether anything was.
 */
export function runCommand(id: CommandId, where: "main" | "settings" = "main"): boolean {
  const command = COMMANDS.find((known) => known.id === id);
  if (!command) return false;
  if (where === "settings" && !command.inSettings) return false;
  if (isLocked() && !command.whenLocked) return false;
  switch (id) {
    case "splitRight":
    case "splitDown":
      press(id);
      break;
    case "nextTab":
      stepTab(1);
      break;
    case "previousTab":
      stepTab(-1);
      break;
    case "allTabs":
      window.dispatchEvent(new Event(ALL_TABS));
      break;
    // In a terminal its own find, over a list the list's field: on a Mac one key for both.
    case "find":
      press(frontIsTerminal() ? "findInTerminal" : "searchList");
      break;
    case "clearTerminal":
      clearFront();
      break;
    case "palette":
      togglePalette();
      break;
    case "fontBigger":
      stepFontSize("bigger");
      break;
    case "fontSmaller":
      stepFontSize("smaller");
      break;
    case "fontReset":
      stepFontSize("reset");
      break;
    case "zoomIn":
      stepUiScale("bigger");
      break;
    case "zoomOut":
      stepUiScale("smaller");
      break;
    case "zoomReset":
      stepUiScale("reset");
      break;
    case "fullScreen":
      void api.windowFullScreen().catch((error) => notifyError(error));
      break;
    case "shortcuts":
      useCommands.getState().setShortcutsOpen(true);
      break;
    case "docs":
      open(DOCS_URL);
      break;
    case "reportIssue":
      open(ISSUES_URL);
      break;
  }
  return true;
}

export interface PaletteCommand {
  id: CommandId;
  title: string;
  /** Its keys on this system, as the app writes them; "" where it has none. */
  keys: string;
  run(): void;
}

/**
 * The commands the palette offers now: those that can do something with the
 * tab in front, on this system. They run once the palette has gone and the
 * keyboard is back where it was, since some of them press a key there.
 */
export function paletteCommands(t: Translate, os: string | undefined, terminalInFront: boolean): PaletteCommand[] {
  const phone = isPhone(os);
  const mac = os === "macos";
  return COMMANDS.filter((command) => {
    if (command.notInPalette) return false;
    if (command.needs === "terminal") return terminalInFront && !phone;
    if (command.needs === "desktop") return !phone;
    return true;
  }).map((command) => ({
    id: command.id,
    title: t(command.id === "fullScreen" ? "commands.toggleFullScreen" : `commands.${command.id}`),
    keys: command.shortcut ? shortcutText(command.shortcut, mac) : "",
    run: () => void setTimeout(() => runCommand(command.id), 0),
  }));
}
