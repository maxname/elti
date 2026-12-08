import { describe, expect, it } from "vitest";

import { MATCH_APPEARANCE, TERMINAL_COLOURS, findDecorations, terminalColours, terminalGround } from "./terminalLook";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// What the window's terminal veil comes out as at the bottom of the ground,
// the darker end (src/styles.css): black 42 % on #121017, white 82 % on #E5E2E9.
const VEIL = { dark: "#0B090D", light: "#FAF9FB" };

describe("terminal colours", () => {
  it("include Paper, for the light appearance", () => {
    const paper = TERMINAL_COLOURS.paper;
    expect(paper.label).toBe("Paper");
    expect(paper.scheme).toBe("light");
    // As drawn in LightTerminal.dc.html and on the tile in SettingsTerminal.dc.html.
    expect(paper.theme.foreground).toBe("#2A2630");
    expect(paper.theme.green).toBe("#1B8347");
    expect(paper.theme.blue).toBe("#2B5CC2");
    expect(paper.theme.brightBlack).toBe("#746E7A");
    expect(paper.swatch).toBe("#F5F3F7");
  });

  it("show the window's terminal veil only in a window of their own scheme", () => {
    const ember = TERMINAL_COLOURS.ember;
    const paper = TERMINAL_COLOURS.paper;
    expect(terminalGround(ember, "dark")).toBeNull();
    expect(terminalGround(paper, "light")).toBeNull();
    // In the other scheme they bring their own ground, so the text stays readable.
    expect(terminalGround(ember, "light")).toBe(ember.ground);
    expect(terminalGround(paper, "dark")).toBe(paper.ground);
    // Sets with their own colour always have it.
    for (const scheme of ["dark", "light"] as const) {
      expect(terminalGround(TERMINAL_COLOURS.slate, scheme)).toBe("#1A1F29");
      expect(terminalGround(TERMINAL_COLOURS.moss, scheme)).toBe("#141A14");
    }
  });

  it.each(Object.entries(TERMINAL_COLOURS))("%s writes its text at 4.5:1 or more on every ground it gets", (_, colours) => {
    const grounds = (["dark", "light"] as const).map((scheme) => terminalGround(colours, scheme) ?? VEIL[colours.scheme]);
    const t = colours.theme;
    // Black, white and bright white are the far ends of the scale and may sit
    // close to a ground of their own end, as in any terminal; the rest is text.
    const inks = {
      foreground: t.foreground,
      red: t.red,
      green: t.green,
      yellow: t.yellow,
      blue: t.blue,
      magenta: t.magenta,
      cyan: t.cyan,
      brightBlack: t.brightBlack,
      brightRed: t.brightRed,
      brightGreen: t.brightGreen,
      brightYellow: t.brightYellow,
      brightBlue: t.brightBlue,
      brightMagenta: t.brightMagenta,
      brightCyan: t.brightCyan,
    };
    const low = Object.entries(inks).flatMap(([name, ink]) =>
      grounds.filter((ground) => contrast(ink!, ground) < 4.5).map((ground) => `${name} ${ink} on ${ground}: ${contrast(ink!, ground).toFixed(2)}`),
    );
    expect(low).toEqual([]);
  });

  it("mark found text in tints of their own scheme", () => {
    expect(findDecorations(TERMINAL_COLOURS.paper)?.matchBackground).toBe("#F1E1B6");
    expect(findDecorations(TERMINAL_COLOURS.ember)?.matchBackground).toBe("#55472D");
    expect(findDecorations(TERMINAL_COLOURS.slate)).toBe(findDecorations(TERMINAL_COLOURS.ember));
    // The words under a match stay readable.
    const paper = TERMINAL_COLOURS.paper;
    const marks = findDecorations(paper)!;
    expect(contrast(paper.theme.foreground!, marks.matchBackground!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(paper.theme.foreground!, marks.activeMatchBackground!)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the active match readable when xterm draws its selection over the light decoration", () => {
    const paper = TERMINAL_COLOURS.paper;
    const { foreground, selectionBackground, selectionInactiveBackground } = paper.theme;
    expect(selectionInactiveBackground).toBe(findDecorations(paper)?.activeMatchBackground);
    for (const colour of [selectionBackground, selectionInactiveBackground]) {
      expect(colour).toMatch(/^#[0-9A-F]{6}$/i);
      expect(contrast(foreground!, colour!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("follow the appearance by default: Ember on dark, Paper on light", () => {
    expect(terminalColours(MATCH_APPEARANCE, "dark")).toBe(TERMINAL_COLOURS.ember);
    expect(terminalColours(MATCH_APPEARANCE, "light")).toBe(TERMINAL_COLOURS.paper);
    // Each drawn through the window's own terminal veil, as in Terminal and LightTerminal.
    expect(terminalGround(terminalColours(MATCH_APPEARANCE, "dark"), "dark")).toBeNull();
    expect(terminalGround(terminalColours(MATCH_APPEARANCE, "light"), "light")).toBeNull();
    // A key this version does not know (from a later one) follows the appearance too.
    expect(terminalColours("sepia", "light")).toBe(TERMINAL_COLOURS.paper);
    expect(terminalColours("", "dark")).toBe(TERMINAL_COLOURS.ember);
    // A name every object inherits, from a file edited by hand, is no set either.
    for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(terminalColours(key, "light")).toBe(TERMINAL_COLOURS.paper);
    }
  });

  it("keep a chosen set in both appearances", () => {
    for (const key of Object.keys(TERMINAL_COLOURS)) {
      expect(terminalColours(key, "dark")).toBe(TERMINAL_COLOURS[key]);
      expect(terminalColours(key, "light")).toBe(TERMINAL_COLOURS[key]);
    }
    expect(Object.hasOwn(TERMINAL_COLOURS, MATCH_APPEARANCE)).toBe(false);
  });
});
