// Every key Elti answers to, in one place: the app matches keys and shows
// them from here, and the site (site/, the Keyboard shortcuts page) lists
// them from here. What each one does is said in `shortcuts` of the
// catalogue (src/locales), by the same id.
//
// A Mac has the menu bar carry some of them: there the web view never sees
// the key. The Elti and Shell menus are the shell's own (src-tauri/src/menu.rs),
// and `menu` holds the accelerator they are built with
// (src/lib/shortcuts.test.ts holds the two together). View and Help are made
// from the commands of src/lib/commands.ts, each with the first Mac chord of
// its shortcut here (`accelerator` below), so those have nothing to keep in step.
// Elsewhere Ctrl alone belongs to the shell, so most of the app's own keys
// take Ctrl+Shift.
//
// This file imports nothing and uses only plain TypeScript, so that the
// site's build and its scripts (Node, types stripped) can read it as it is.

/** Held keys and the key pressed: any one of `keys`, matched by `KeyboardEvent.code` (or `key`). */
export interface Chord {
  /** `KeyboardEvent.code` values ("KeyK", "Digit1", "ArrowUp", "Enter"), any one of them; "Click" for a click. */
  readonly keys: readonly string[];
  readonly meta?: boolean;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}

export type ShortcutGroup = "everywhere" | "lists" | "files" | "terminal" | "palette" | "snippets";

export interface Shortcut {
  readonly group: ShortcutGroup;
  /** On a Mac; empty where there is none. The first is the one shown in the app. */
  readonly mac: readonly Chord[];
  /** On Windows and Linux; empty where there is none. */
  readonly other: readonly Chord[];
  /** On a Mac the menu bar carries it, with this accelerator (src-tauri/src/menu.rs). */
  readonly menu?: string;
  /** On Windows and Linux its keys are the shell's while a terminal has them (`isShellKey`): Elti acts on them only outside one. */
  readonly shellsInTerminal?: true;
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ["everywhere", "lists", "files", "terminal", "palette", "snippets"];

const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
const DIGITS = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"];

export const SHORTCUTS = {
  // ---- everywhere ----
  palette: { group: "everywhere", mac: [{ keys: ["KeyK"], meta: true }], other: [{ keys: ["KeyP"], ctrl: true, shift: true }] },
  settings: { group: "everywhere", mac: [{ keys: ["Comma"], meta: true }], other: [{ keys: ["Comma"], ctrl: true }], menu: "CmdOrCtrl+," },
  // The menu's own: elsewhere the window's close button quits.
  quit: { group: "everywhere", mac: [{ keys: ["KeyQ"], meta: true }], other: [], menu: "CmdOrCtrl+Q" },
  lockVault: {
    group: "everywhere",
    mac: [{ keys: ["KeyL"], meta: true, ctrl: true }],
    other: [{ keys: ["KeyL"], ctrl: true, shift: true }],
    menu: "Cmd+Ctrl+L",
  },
  newLocalTerminal: {
    group: "everywhere",
    mac: [{ keys: ["KeyT"], meta: true }],
    other: [{ keys: ["KeyT"], ctrl: true, shift: true }],
    menu: "CmdOrCtrl+T",
  },
  // Ctrl+Shift+E splits a terminal there, so Environments takes M.
  showEnvironments: {
    group: "everywhere",
    mac: [{ keys: ["KeyE"], meta: true, shift: true }],
    other: [{ keys: ["KeyM"], ctrl: true, shift: true }],
    menu: "CmdOrCtrl+Shift+E",
  },
  closeTab: { group: "everywhere", mac: [{ keys: ["KeyW"], meta: true }], other: [{ keys: ["KeyW"], ctrl: true, shift: true }], menu: "CmdOrCtrl+W" },
  goToTab: { group: "everywhere", mac: [{ keys: DIGITS, meta: true }], other: [{ keys: DIGITS, ctrl: true, shift: true }] },
  // Ctrl+Tab on every system, as in a browser; the bracket keys beside it, as in Terminal and iTerm.
  nextTab: {
    group: "everywhere",
    mac: [{ keys: ["BracketRight"], meta: true, shift: true }, { keys: ["Tab"], ctrl: true }],
    other: [{ keys: ["Tab"], ctrl: true }, { keys: ["BracketRight"], ctrl: true, shift: true }],
  },
  previousTab: {
    group: "everywhere",
    mac: [{ keys: ["BracketLeft"], meta: true, shift: true }, { keys: ["Tab"], ctrl: true, shift: true }],
    other: [{ keys: ["Tab"], ctrl: true, shift: true }, { keys: ["BracketLeft"], ctrl: true, shift: true }],
  },
  // As in Firefox, Chrome and GNOME Terminal; the same keys on a Mac, where ⇧⌘← selects text in a field.
  moveTabLeft: { group: "everywhere", mac: [{ keys: ["PageUp"], ctrl: true, shift: true }], other: [{ keys: ["PageUp"], ctrl: true, shift: true }] },
  moveTabRight: { group: "everywhere", mac: [{ keys: ["PageDown"], ctrl: true, shift: true }], other: [{ keys: ["PageDown"], ctrl: true, shift: true }] },
  searchList: { group: "everywhere", mac: [{ keys: ["KeyF"], meta: true }], other: [{ keys: ["KeyF"], ctrl: true }] },
  // The size of the whole interface (Settings › General). The keys of the terminal's text
  // (`fontBigger` and the two after it) with Shift: the plain ones stay the terminal's.
  zoomIn: { group: "everywhere", mac: [{ keys: ["Equal"], meta: true, shift: true }], other: [{ keys: ["Equal"], ctrl: true, shift: true }] },
  // Ctrl+Shift+− is Ctrl+_ on a US keyboard, the undo of readline, emacs and nano: in a terminal
  // it stays the shell's, and the interface is made smaller from the palette or Settings.
  zoomOut: { group: "everywhere", mac: [{ keys: ["Minus"], meta: true, shift: true }], other: [{ keys: ["Minus"], ctrl: true, shift: true }], shellsInTerminal: true },
  zoomReset: { group: "everywhere", mac: [{ keys: ["Digit0"], meta: true, shift: true }], other: [{ keys: ["Digit0"], ctrl: true, shift: true }] },
  closeSettings: { group: "everywhere", mac: [], other: [{ keys: ["KeyW"], ctrl: true }] },

  // ---- lists: hosts, snippets, keys, rules, known hosts ----
  listMove: { group: "lists", mac: [{ keys: ["ArrowUp", "ArrowDown", "Home", "End"] }], other: [{ keys: ["ArrowUp", "ArrowDown", "Home", "End"] }] },
  listOpen: { group: "lists", mac: [{ keys: ["Enter"] }], other: [{ keys: ["Enter"] }] },
  listDelete: { group: "lists", mac: [{ keys: ["Backspace", "Delete"] }], other: [{ keys: ["Backspace", "Delete"] }] },
  // The context menu of the selected row, as a right click opens it (src/lib/contextMenu.ts); a Mac's keyboard has no menu key.
  listMenu: { group: "lists", mac: [{ keys: ["F10"], shift: true }], other: [{ keys: ["F10"], shift: true }, { keys: ["ContextMenu"] }] },
  // Several hosts at once (src/lib/selection.ts); the other lists take one row.
  hostsSelectRange: { group: "lists", mac: [{ keys: ["ArrowUp", "ArrowDown", "Click"], shift: true }], other: [{ keys: ["ArrowUp", "ArrowDown", "Click"], shift: true }] },
  hostsToggle: { group: "lists", mac: [{ keys: ["Click"], meta: true }], other: [{ keys: ["Click"], ctrl: true }] },
  hostsSelectAll: { group: "lists", mac: [{ keys: ["KeyA"], meta: true }], other: [{ keys: ["KeyA"], ctrl: true }] },
  hostsSelectOne: { group: "lists", mac: [{ keys: ["Escape"] }], other: [{ keys: ["Escape"] }] },

  // ---- files ----
  filesOpen: {
    group: "files",
    mac: [{ keys: ["Enter"] }, { keys: ["ArrowDown"], meta: true }],
    other: [{ keys: ["Enter"] }, { keys: ["ArrowDown"], ctrl: true }],
  },
  filesUp: {
    group: "files",
    mac: [{ keys: ["Backspace"] }, { keys: ["ArrowUp"], meta: true }],
    other: [{ keys: ["Backspace"] }, { keys: ["ArrowUp"], ctrl: true }],
  },
  filesSelectRange: { group: "files", mac: [{ keys: ["ArrowUp", "ArrowDown", "Click"], shift: true }], other: [{ keys: ["ArrowUp", "ArrowDown", "Click"], shift: true }] },
  filesToggle: { group: "files", mac: [{ keys: ["Click"], meta: true }], other: [{ keys: ["Click"], ctrl: true }] },
  filesSelectAll: { group: "files", mac: [{ keys: ["KeyA"], meta: true }], other: [{ keys: ["KeyA"], ctrl: true }] },
  filesSelectNone: { group: "files", mac: [{ keys: ["Escape"] }], other: [{ keys: ["Escape"] }] },
  filesDelete: {
    group: "files",
    mac: [{ keys: ["Backspace"], meta: true }, { keys: ["Delete"] }],
    other: [{ keys: ["Delete"] }, { keys: ["Backspace"], ctrl: true }],
  },

  // ---- terminal ----
  splitRight: { group: "terminal", mac: [{ keys: ["KeyD"], meta: true }], other: [{ keys: ["KeyE"], ctrl: true, shift: true }] },
  splitDown: { group: "terminal", mac: [{ keys: ["KeyD"], meta: true, shift: true }], other: [{ keys: ["KeyO"], ctrl: true, shift: true }] },
  paneToward: { group: "terminal", mac: [{ keys: ARROWS, meta: true, alt: true }], other: [{ keys: ARROWS, ctrl: true, alt: true }] },
  nextPane: { group: "terminal", mac: [{ keys: ["BracketRight"], meta: true }], other: [] },
  previousPane: { group: "terminal", mac: [{ keys: ["BracketLeft"], meta: true }], other: [] },
  findInTerminal: { group: "terminal", mac: [{ keys: ["KeyF"], meta: true }], other: [{ keys: ["KeyF"], ctrl: true, shift: true }] },
  findNext: { group: "terminal", mac: [{ keys: ["KeyG"], meta: true }], other: [{ keys: ["F3"] }] },
  findPrevious: { group: "terminal", mac: [{ keys: ["KeyG"], meta: true, shift: true }], other: [{ keys: ["F3"], shift: true }] },
  clearTerminal: { group: "terminal", mac: [{ keys: ["KeyK"], meta: true, alt: true }], other: [{ keys: ["KeyK"], ctrl: true, shift: true }] },
  // On a Mac the Edit menu copies and pastes (its own items, src-tauri/src/menu.rs), and the
  // web view never sees the keys; elsewhere Ctrl+C is the shell's, so the terminal takes Ctrl+Shift.
  copySelection: { group: "terminal", mac: [{ keys: ["KeyC"], meta: true }], other: [{ keys: ["KeyC"], ctrl: true, shift: true }] },
  pasteClipboard: { group: "terminal", mac: [{ keys: ["KeyV"], meta: true }], other: [{ keys: ["KeyV"], ctrl: true, shift: true }] },
  // The terminal's font size, the one of Settings › Terminal: the plus key as it is, without
  // Shift (as browsers and terminals take it). With Shift the same three keys size the whole
  // interface (`zoomIn` and the two after it).
  fontBigger: {
    group: "terminal",
    mac: [{ keys: ["Equal"], meta: true }, { keys: ["NumpadAdd"], meta: true }],
    other: [{ keys: ["Equal"], ctrl: true }, { keys: ["NumpadAdd"], ctrl: true }],
  },
  fontSmaller: {
    group: "terminal",
    mac: [{ keys: ["Minus"], meta: true }, { keys: ["NumpadSubtract"], meta: true }],
    other: [{ keys: ["Minus"], ctrl: true }, { keys: ["NumpadSubtract"], ctrl: true }],
  },
  fontReset: {
    group: "terminal",
    mac: [{ keys: ["Digit0"], meta: true }, { keys: ["Numpad0"], meta: true }],
    other: [{ keys: ["Digit0"], ctrl: true }, { keys: ["Numpad0"], ctrl: true }],
  },
  openLink: { group: "terminal", mac: [{ keys: ["Click"], meta: true }], other: [{ keys: ["Click"], ctrl: true }] },

  // ---- the command palette ----
  paletteMove: { group: "palette", mac: [{ keys: ["ArrowUp", "ArrowDown"] }], other: [{ keys: ["ArrowUp", "ArrowDown"] }] },
  paletteFirst: { group: "palette", mac: [{ keys: ["Enter"] }], other: [{ keys: ["Enter"] }] },
  paletteSecond: { group: "palette", mac: [{ keys: ["Enter"], meta: true }], other: [{ keys: ["Enter"], ctrl: true }] },
  paletteClose: { group: "palette", mac: [{ keys: ["Escape"] }], other: [{ keys: ["Escape"] }] },

  // ---- snippets ----
  snippetSave: { group: "snippets", mac: [{ keys: ["Enter"], meta: true }], other: [{ keys: ["Enter"], ctrl: true }] },
} as const satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof SHORTCUTS;

/** The keys as a keyboard event gives them; a mouse event has no `code` or `key`. */
export type KeyLike = Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & Partial<Pick<KeyboardEvent, "code" | "key">>;

function pressed(event: KeyLike, key: string): boolean {
  if (key === "Click") return event.code === undefined && event.key === undefined;
  if (event.code === key || event.key === key) return true;
  // A letter by what it types as well, on a layout that moves it.
  return key.startsWith("Key") && event.key?.toLowerCase() === key.slice(3).toLowerCase();
}

/** Whether the event is this chord: its key, and exactly the keys it holds. */
export function isChord(event: KeyLike, chord: Chord): boolean {
  return (
    !!event.metaKey === !!chord.meta &&
    !!event.ctrlKey === !!chord.ctrl &&
    !!event.altKey === !!chord.alt &&
    !!event.shiftKey === !!chord.shift &&
    chord.keys.some((key) => pressed(event, key))
  );
}

/** The chords of a shortcut on this platform. */
export function chordsOf(id: ShortcutId, mac: boolean): readonly Chord[] {
  const shortcut: Shortcut = SHORTCUTS[id];
  return mac ? shortcut.mac : shortcut.other;
}

/** Whether the event is the shortcut, on this platform. */
export function isShortcut(event: KeyLike, id: ShortcutId, mac: boolean): boolean {
  return chordsOf(id, mac).some((chord) => isChord(event, chord));
}

/**
 * Whether the keys are Ctrl+_ on Windows or Linux: the undo of readline, emacs and nano, which a
 * terminal sends on (0x1F). By what the key types on any layout, and by its place on a US
 * keyboard (Ctrl+Shift+−), where `zoomOut` has it. A Mac's shortcuts hold ⌘, which no shell is sent.
 */
export function isShellKey(event: KeyLike, mac: boolean): boolean {
  if (mac || !event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key === "_" || (event.shiftKey && event.code === "Minus");
}

/** The first of `ids` the event is, or null. */
export function whichShortcut<Id extends ShortcutId>(event: KeyLike, ids: readonly Id[], mac: boolean): Id | null {
  return ids.find((id) => isShortcut(event, id, mac)) ?? null;
}

const MAC_HELD: [keyof Chord, string][] = [
  ["ctrl", "⌃"],
  ["alt", "⌥"],
  ["shift", "⇧"],
  ["meta", "⌘"],
];
const OTHER_HELD: [keyof Chord, string][] = [
  ["ctrl", "Ctrl"],
  ["alt", "Alt"],
  ["shift", "Shift"],
  ["meta", "Win"],
];

const NAMED: Record<string, [mac: string, other: string]> = {
  Enter: ["Return", "Enter"],
  Escape: ["Esc", "Esc"],
  Backspace: ["⌫", "Backspace"],
  Delete: ["⌦", "Delete"],
  ArrowLeft: ["←", "←"],
  ArrowRight: ["→", "→"],
  ArrowUp: ["↑", "↑"],
  ArrowDown: ["↓", "↓"],
  Comma: [",", ","],
  BracketLeft: ["[", "["],
  BracketRight: ["]", "]"],
  Click: ["click", "click"],
  Tab: ["Tab", "Tab"],
  ContextMenu: ["Menu", "Menu"],
  PageUp: ["Page Up", "Page Up"],
  PageDown: ["Page Down", "Page Down"],
  // The plus key: = without Shift on most keyboards, written as every app writes it.
  Equal: ["+", "+"],
  Minus: ["−", "−"],
  NumpadAdd: ["Num +", "Num +"],
  NumpadSubtract: ["Num −", "Num −"],
  Numpad0: ["Num 0", "Num 0"],
};

/** How one key is written: "K", "1", "Return" on a Mac, "Enter" elsewhere. */
export function keyName(key: string, mac: boolean): string {
  const named = NAMED[key];
  if (named) return mac ? named[0] : named[1];
  if (/^(Key|Digit)./.test(key)) return key.slice(key.startsWith("Key") ? 3 : 5);
  return key;
}

/**
 * A chord as the keys to show, each on its own: ["⌃", "⌘", "L"], ["Ctrl",
 * "Shift", "P"]. Several keys read as a range ("1 … 9") when they are the
 * digits, or as a list ("↑ ↓ Home End") otherwise.
 */
export function chordKeys(chord: Chord, mac: boolean): string[] {
  const held = (mac ? MAC_HELD : OTHER_HELD).filter(([name]) => chord[name]).map(([, sign]) => sign);
  const digits = chord.keys.length === DIGITS.length && chord.keys.every((key, at) => key === DIGITS[at]);
  const keys = digits ? ["1 … 9"] : chord.keys.map((key) => keyName(key, mac));
  return [...held, ...keys];
}

/** A shortcut as the app shows it beside a control: "⌘K", "⌃⌘L", "Ctrl+Shift+P"; "⌘↵" for Return. */
export function shortcutText(id: ShortcutId, mac: boolean): string {
  const chord = chordsOf(id, mac)[0];
  if (!chord) return "";
  const keys = chordKeys(chord, mac).map((key) => (key === "Return" || (key === "Enter" && !mac) ? "↵" : key));
  return mac ? keys.join("") : keys.join("+");
}

/**
 * A chord as the macOS menu bar reads an accelerator: the held keys, then the
 * key by its code ("Cmd+Shift+KeyD", "Cmd+Alt+KeyK", "Cmd+Equal"). The shell
 * checks it the same way (src-tauri/src/menu_commands.rs).
 */
export function accelerator(chord: Chord): string {
  const held = ([["meta", "Cmd"], ["ctrl", "Ctrl"], ["alt", "Alt"], ["shift", "Shift"]] as const).filter(([name]) => chord[name]).map(([, word]) => word);
  return [...held, chord.keys[0]].join("+");
}

/** A shortcut as `aria-keyshortcuts` wants it: "Meta+K", "Control+Shift+P". */
export function ariaShortcut(id: ShortcutId, mac: boolean): string {
  const chord = chordsOf(id, mac)[0];
  if (!chord) return "";
  const held = (["ctrl", "alt", "shift", "meta"] as const).filter((name) => chord[name]).map((name) => (name === "ctrl" ? "Control" : name[0].toUpperCase() + name.slice(1)));
  const key = chord.keys[0];
  return [...held, /^(Key|Digit)./.test(key) ? keyName(key, false) : (NAMED[key]?.[1] ?? key)].join("+");
}

/** Format the chords declared on an icon button for its tooltip. */
export function ariaShortcutText(shortcuts: string, mac: boolean): string {
  const held = new Map((mac ? MAC_HELD : OTHER_HELD).map(([name, sign]) => [name === "ctrl" ? "control" : name, sign]));
  return shortcuts.trim().split(/\s+/).map((chord) => {
    const keys = chord.split("+").map((key) => held.get(key.toLowerCase()) ?? keyName(key, mac));
    return keys.join(mac ? "" : "+");
  }).join(" / ");
}
