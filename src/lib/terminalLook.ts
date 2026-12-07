// What a terminal can look like: the faces and the sets of colours offered in
// Settings. The settings keep only the keys; an unknown key means the first.
// Colours of terminals are data, not interface tokens: xterm.js draws on a
// canvas and needs them as they are (src/styles.test.ts lets this file be).

import type { ISearchOptions } from "@xterm/addon-search";
import type { ITheme } from "@xterm/xterm";

import type { Palette } from "./themeFiles";
import type { Settings } from "./api";
import type { Scheme } from "./theme";

export interface TerminalFont {
  label: string;
  /** The CSS font family list xterm.js draws with. */
  family: string;
  /** Where the face is there to use; everywhere when absent. */
  os?: string[];
}

/**
 * Chinese characters in the output (and in a Chinese interface's prompts) fall
 * through to a CJK face that has them, in their Simplified forms.
 */
const CJK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans Mono CJK SC", "Noto Sans CJK SC"';

export const TERMINAL_FONTS: Record<string, TerminalFont> = {
  // Bundled with the app, so it is the same everywhere.
  "jetbrains-mono": {
    label: "JetBrains Mono",
    family: `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Menlo, ${CJK}, monospace`,
  },
  menlo: { label: "Menlo", family: `Menlo, ${CJK}, monospace`, os: ["macos"] },
  "cascadia-mono": { label: "Cascadia Mono", family: `"Cascadia Mono", Consolas, ${CJK}, monospace`, os: ["windows"] },
  consolas: { label: "Consolas", family: `Consolas, ${CJK}, monospace`, os: ["windows"] },
  "dejavu-sans-mono": { label: "DejaVu Sans Mono", family: `"DejaVu Sans Mono", ${CJK}, monospace`, os: ["linux"] },
};

/** The faces offered on `os`. */
export function fontsFor(os: string | undefined): [string, TerminalFont][] {
  return Object.entries(TERMINAL_FONTS).filter(([, font]) => !font.os || (os !== undefined && font.os.includes(os)));
}

export function terminalFont(key: string): TerminalFont {
  return TERMINAL_FONTS[key] ?? TERMINAL_FONTS["jetbrains-mono"];
}

export interface TerminalColours {
  label: string;
  /** The appearance the set is made for: its own ground is dark or light. */
  scheme: Scheme;
  /**
   * In a window of its own scheme, the set is drawn through the window's
   * terminal veil, on the sanded ground as everywhere else in Elti. Without
   * it, or in a window of the other scheme, it brings its own `ground`.
   */
  veil: boolean;
  /** The pane's own ground, opaque. */
  ground: string;
  /** What the tile in Settings is drawn on. */
  swatch: string;
  theme: ITheme;
}

// The cursor and the selection are the app's accent in every set: they are
// where the eye goes, and the accent is kept for that. xterm.js paints no
// background of its own: the pane under it does (`terminalGround`).
const ON_DARK: ITheme = {
  background: "rgba(0, 0, 0, 0)",
  cursor: "#E8703C",
  cursorAccent: "#16131A",
  selectionBackground: "rgba(232, 112, 60, 0.36)",
  selectionInactiveBackground: "rgba(255, 255, 255, 0.14)",
  // The strip along the right edge where find marks its matches: a hairline.
  overviewRulerBorder: "rgba(255, 255, 255, 0.07)",
};

const LIGHT_ACTIVE_MATCH = "#F6C7AF";

const ON_LIGHT: ITheme = {
  ...ON_DARK,
  // The search addon selects the active match. Both renderers blend translucent
  // selection colours against xterm's transparent background (black).
  selectionBackground: "#F5D0C2",
  selectionInactiveBackground: LIGHT_ACTIVE_MATCH,
  overviewRulerBorder: "rgba(0, 0, 0, 0.067)",
};

export const TERMINAL_COLOURS: Record<string, TerminalColours> = {
  ember: {
    label: "Ember",
    scheme: "dark",
    veil: true,
    ground: "#141217",
    swatch: "#141217",
    theme: {
      ...ON_DARK,
      foreground: "#E6DEE4",
      black: "#1B1920",
      red: "#F47C8B",
      green: "#8BD49C",
      yellow: "#E8C36A",
      blue: "#82AAF5",
      magenta: "#C3A6F5",
      cyan: "#74CFC6",
      white: "#C9C3CC",
      brightBlack: "#9F94A0",
      brightRed: "#F9A0AB",
      brightGreen: "#A9E2B5",
      brightYellow: "#F0D48F",
      brightBlue: "#A5C2F8",
      brightMagenta: "#D6C1F8",
      brightCyan: "#9ADDD6",
      brightWhite: "#F1EFF4",
    },
  },
  slate: {
    label: "Slate",
    scheme: "dark",
    veil: false,
    ground: "#1A1F29",
    swatch: "#1A1F29",
    theme: {
      ...ON_DARK,
      foreground: "#D9DEE8",
      cursorAccent: "#1A1F29",
      black: "#232A36",
      red: "#D9707C",
      green: "#9CCB8E",
      yellow: "#E6C77A",
      blue: "#7FA6D9",
      magenta: "#B79AD9",
      cyan: "#7CC5CF",
      white: "#C3CAD6",
      brightBlack: "#8C97A8",
      brightRed: "#E8939C",
      brightGreen: "#B6DBAA",
      brightYellow: "#EFD69B",
      brightBlue: "#A0BEE6",
      brightMagenta: "#CDB6E6",
      brightCyan: "#9DD5DC",
      brightWhite: "#EEF1F6",
    },
  },
  moss: {
    label: "Moss",
    scheme: "dark",
    veil: false,
    ground: "#141A14",
    swatch: "#141A14",
    theme: {
      ...ON_DARK,
      foreground: "#DCE3D5",
      cursorAccent: "#141A14",
      black: "#1C241C",
      red: "#E08B7C",
      green: "#A9D58C",
      yellow: "#DCC66E",
      blue: "#86AEE6",
      magenta: "#C4A3D9",
      cyan: "#7FCDB8",
      white: "#C5CDBE",
      brightBlack: "#8E9A88",
      brightRed: "#EAA79B",
      brightGreen: "#BFE2A8",
      brightYellow: "#E7D58F",
      brightBlue: "#A6C4EE",
      brightMagenta: "#D6BDE6",
      brightCyan: "#A0DACA",
      brightWhite: "#EEF2EA",
    },
  },
  // For the light appearance (LightTerminal.dc.html): ink on paper. White and
  // bright white are greys that still show on it, for the programs that write
  // in them; as with black on the dark sets, they are the far end of the scale.
  paper: {
    label: "Paper",
    scheme: "light",
    veil: true,
    ground: "#FAF9FB",
    swatch: "#F5F3F7",
    theme: {
      ...ON_LIGHT,
      foreground: "#2A2630",
      black: "#2A2630",
      red: "#C93A50",
      green: "#1B8347",
      yellow: "#946A00",
      blue: "#2B5CC2",
      magenta: "#8A45B8",
      cyan: "#137E76",
      white: "#8C8794",
      brightBlack: "#746E7A",
      brightRed: "#B02A42",
      brightGreen: "#146B39",
      brightYellow: "#7E5A00",
      brightBlue: "#204AA3",
      brightMagenta: "#73359E",
      brightCyan: "#0F6B64",
      brightWhite: "#B9B5C0",
    },
  },
};

// Additional opaque grounds for users who do not want the window veil.
TERMINAL_COLOURS.midnight = {
  ...TERMINAL_COLOURS.slate, label: "Midnight", ground: "#080F20", swatch: "#080F20",
  theme: { ...TERMINAL_COLOURS.slate.theme, foreground: "#EEF3FF", blue: "#8AC6FF", cyan: "#82DDDF" },
};
TERMINAL_COLOURS.ivory = {
  ...TERMINAL_COLOURS.paper, label: "Ivory", veil: false, ground: "#FFFDF5", swatch: "#FFFDF5",
  theme: { ...TERMINAL_COLOURS.paper.theme, foreground: "#332A1C", red: "#9C313A", green: "#336632" },
};

const ansiKeys = ["black","red","green","yellow","blue","magenta","cyan","white","brightBlack","brightRed","brightGreen","brightYellow","brightBlue","brightMagenta","brightCyan","brightWhite"];
export function importedColours(palette: Palette): TerminalColours {
  const rgb=[1,3,5].map(i=>parseInt(palette.background.slice(i,i+2),16));
  const light = rgb[0]*0.2126 + rgb[1]*0.7152 + rgb[2]*0.0722 > 140;
  return {label:palette.name,ground:palette.background,swatch:palette.background,scheme:light?"light":"dark",veil:false,theme:{...(light?ON_LIGHT:ON_DARK),foreground:palette.foreground,cursor:palette.cursor??palette.foreground,cursorAccent:palette.background,...(palette.selection?{selectionBackground:palette.selection}:{}),...Object.fromEntries(ansiKeys.map((key,i)=>[key,palette.ansi[i]]))}};
}
export function chosenTheme(look:Settings["terminal"],host?:string|null,profile?:string|null):string {
  const target=host?`host:${host}`:profile?`profile:${profile}`:"";
  return look.themeOverrides?.[target] ?? look.colours;
}

/**
 * The setting that follows the appearance: Ember on dark, Paper on light
 * (LightTerminal.dc.html). The default; any other key is a set chosen, kept
 * in both appearances.
 */
export const MATCH_APPEARANCE = "match";

/** The set that follows the appearance, for each scheme. */
export const MATCHING: Record<Scheme, string> = { dark: "ember", light: "paper" };

/**
 * The set a terminal is drawn in for the setting `key` in a window that is
 * `scheme`. A key this version does not know follows the appearance, as the
 * default does.
 */
export function terminalColours(key: string, scheme: Scheme, library?: Record<string,Palette>): TerminalColours {
  if(library && key.startsWith("custom:") && Object.hasOwn(library,key))return importedColours(library[key]);
  return isTerminalColours(key) ? TERMINAL_COLOURS[key] : TERMINAL_COLOURS[MATCHING[scheme]];
}

/** Whether `key` names a set (not "match", and not a name the object only inherits, such as "constructor"). */
export function isTerminalColours(key: string): boolean {
  return Object.hasOwn(TERMINAL_COLOURS, key);
}

/**
 * What a terminal in `colours` is drawn on in a window that is `scheme`:
 * `null` lets the window's terminal veil show; otherwise an opaque colour.
 */
export function terminalGround(colours: TerminalColours, scheme: Scheme): string | null {
  return colours.veil && colours.scheme === scheme ? null : colours.ground;
}

// Find tints its matches sand and the current one with the ember of a
// selected row, ringed in the accent. The addon wants opaque colours: these
// are the tints as they come out over each scheme's ground.
const FIND_ON_DARK: ISearchOptions["decorations"] = {
  matchBackground: "#55472D",
  matchOverviewRuler: "#E9C063",
  activeMatchBackground: "#8A3F22",
  activeMatchBorder: "#E8703C",
  activeMatchColorOverviewRuler: "#E8703C",
};

const FIND_ON_LIGHT: ISearchOptions["decorations"] = {
  matchBackground: "#F1E1B6",
  matchOverviewRuler: "#A87B12",
  activeMatchBackground: LIGHT_ACTIVE_MATCH,
  activeMatchBorder: "#E8703C",
  activeMatchColorOverviewRuler: "#E8703C",
};

/** How find marks its matches in a terminal drawn in `colours`. */
export function findDecorations(colours: TerminalColours): ISearchOptions["decorations"] {
  return colours.scheme === "light" ? FIND_ON_LIGHT : FIND_ON_DARK;
}
