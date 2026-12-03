// What a terminal can look like: the faces and the sets of colours offered in
// Settings. The settings keep only the keys; an unknown key means the first.

import type { ITheme } from "@xterm/xterm";

export interface TerminalFont {
  label: string;
  /** The CSS font family list xterm.js draws with. */
  family: string;
  /** Where the face is there to use; everywhere when absent. */
  os?: string[];
}

export const TERMINAL_FONTS: Record<string, TerminalFont> = {
  // Bundled with the app, so it is the same everywhere.
  "jetbrains-mono": {
    label: "JetBrains Mono",
    family: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Menlo, monospace',
  },
  menlo: { label: "Menlo", family: "Menlo, monospace", os: ["macos"] },
  "cascadia-mono": { label: "Cascadia Mono", family: '"Cascadia Mono", Consolas, monospace', os: ["windows"] },
  consolas: { label: "Consolas", family: "Consolas, monospace", os: ["windows"] },
  "dejavu-sans-mono": { label: "DejaVu Sans Mono", family: '"DejaVu Sans Mono", monospace', os: ["linux"] },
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
  /**
   * The pane's own ground. `null` lets the window's sanded ground show
   * through the terminal's dark veil, as everywhere else in Elti.
   */
  ground: string | null;
  /** What the sample in Settings is drawn on. */
  swatch: string;
  theme: ITheme;
}

// The cursor and the selection are the app's accent in every set: they are
// where the eye goes, and the accent is kept for that.
const SHARED: ITheme = {
  background: "rgba(0, 0, 0, 0)",
  cursor: "#E8703C",
  selectionBackground: "rgba(232, 112, 60, 0.36)",
  selectionInactiveBackground: "rgba(255, 255, 255, 0.14)",
  // The strip along the right edge where find marks its matches: a hairline.
  overviewRulerBorder: "rgba(255, 255, 255, 0.07)",
};

export const TERMINAL_COLOURS: Record<string, TerminalColours> = {
  ember: {
    label: "Ember",
    ground: null,
    swatch: "#141217",
    theme: {
      ...SHARED,
      foreground: "#E6DEE4",
      cursorAccent: "#16131A",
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
    ground: "#1A1F29",
    swatch: "#1A1F29",
    theme: {
      ...SHARED,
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
    ground: "#141A14",
    swatch: "#141A14",
    theme: {
      ...SHARED,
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
};

export function terminalColours(key: string): TerminalColours {
  return TERMINAL_COLOURS[key] ?? TERMINAL_COLOURS.ember;
}
