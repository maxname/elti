// The colour tokens of src/styles.css, in both appearances: every colour on
// screen comes from them, and text drawn with them can be read.
//
// Contrast is worked out the way the page draws it: a veil is laid over the
// ground (or over the floating surface) and the ink is measured against what
// comes out, at both ends of the ground's gradient. Text needs 4.5:1 (WCAG AA);
// icons and other marks that carry meaning need 3:1.

import { describe, expect, it } from "vitest";

// Vite hands a stylesheet to a test as nothing; read the file instead. node:fs
// is imported by a computed name, as in csp.test.ts: the app's types know no Node.
const { readFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
  readFileSync: (path: URL, encoding: "utf8") => string;
};
// (A name in a variable: Vite would make a literal `new URL("…", import.meta.url)` an asset link.)
const STYLESHEET = "./styles.css";
const css = readFileSync(new URL(STYLESHEET, import.meta.url), "utf8");

// ---- reading the tokens ------------------------------------------------------

/** The declarations of the block that starts with `head`, e.g. `:root {`. */
function block(head: string): Map<string, string> {
  const start = css.indexOf(`${head} {`);
  if (start < 0) throw new Error(`no block ${head}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const body = css.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, "");
  const map = new Map<string, string>();
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map.set(name, value.trim());
  return map;
}

const TOKEN_BLOCKS = ["@theme", ":root", ':root[data-theme="light"]'] as const;
const dark = new Map([...block("@theme"), ...block(":root")]);
const light = new Map([...dark, ...block(':root[data-theme="light"]')]);
const SCHEMES = { dark, light } as const;

type Rgba = [number, number, number, number];

function resolve(tokens: Map<string, string>, value: string): string {
  return value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
    const found = tokens.get(name);
    if (found === undefined) throw new Error(`${name} is not defined`);
    return resolve(tokens, found);
  });
}

function parseColour(text: string): Rgba {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
  if (rgb) {
    const [r, g, b, a = 1] = rgb[1].split(",").map(Number);
    return [r, g, b, a];
  }
  throw new Error(`not a colour: ${text}`);
}

/** A token's colour, or both ends of a gradient token (`--bar`, `--ember`). */
function stops(scheme: keyof typeof SCHEMES, token: string): Rgba[] {
  const value = resolve(SCHEMES[scheme], SCHEMES[scheme].get(token) ?? `var(${token})`);
  const gradient = /^linear-gradient\((.*)\)$/.exec(value);
  if (!gradient) return [parseColour(value)];
  return gradient[1].split(/,(?![^(]*\))/).map(parseColour);
}

/** `top` laid over an opaque `under`, to whole 8-bit values as the screen shows it. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => Math.round(top[i] * a + under[i] * (1 - a))).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Every colour a surface can come out as: its layers (tokens, bottom first;
 * the first is opaque) laid one over another, each gradient at both ends.
 */
function surfaces(scheme: keyof typeof SCHEMES, layers: string[]): Rgba[] {
  let results: Rgba[] = [[0, 0, 0, 1]];
  for (const layer of layers) results = results.flatMap((under) => stops(scheme, layer).map((top) => over(top, under)));
  return results;
}

// ---- the pairs ---------------------------------------------------------------

const GROUNDS = [["--color-base-top"], ["--color-base-bottom"]];
const onGround = (...veils: string[]) => GROUNDS.map((ground) => [...ground, ...veils]);

/** Where text is set: the ground and the veils on it, and the floating surfaces. */
const TEXT_SURFACES: Record<string, string[][]> = {
  ground: onGround(),
  panel: onGround("--color-panel"),
  "striped row": onGround("--color-alt"),
  "group row": onGround("--group"),
  "tab strip": onGround("--color-strip"),
  bar: onGround("--bar"),
  well: onGround("--color-well"),
  "segmented control": onGround("--seg-well"),
  terminal: onGround("--color-term"),
  sheet: [["--color-float"]],
  "field in a sheet": [["--color-float", "--color-well"]],
  "sheet footer": [["--color-float", "--sheet-foot"]],
};

/** A selected row: grey, or the ember tint where the keyboard is. Its secondary inks step up a grade. */
const SELECTED: Record<string, string[][]> = {
  "selected row": onGround("--color-idle"),
  "selected row, focused": onGround("--ember"),
};

function failures(scheme: keyof typeof SCHEMES, inks: string[], where: Record<string, string[][]>, least: number): string[] {
  const found: string[] = [];
  for (const ink of inks) {
    const [colour] = stops(scheme, ink);
    for (const [name, stacks] of Object.entries(where)) {
      for (const stack of stacks) {
        for (const surface of surfaces(scheme, stack)) {
          const ratio = contrast(colour, surface);
          if (ratio < least) found.push(`${ink} on ${name} (${stack.join(" + ")}): ${ratio.toFixed(2)}:1`);
        }
      }
    }
  }
  return found;
}

describe.each(["dark", "light"] as const)("the %s appearance", (scheme) => {
  it("sets every ink, the third included, at 4.5:1 or more wherever text goes", () => {
    expect(failures(scheme, ["--color-ink", "--color-ink2", "--color-ink3"], TEXT_SURFACES, 4.5)).toEqual([]);
  });

  it("keeps a selected row's inks, stepped up a grade, at 4.5:1", () => {
    expect(failures(scheme, ["--color-ink", "--color-ink2"], SELECTED, 4.5)).toEqual([]);
  });

  it("writes the states as words at 4.5:1", () => {
    const inks = ["--color-good", "--color-warn", "--color-bad"];
    const where = { ground: TEXT_SURFACES.ground, "striped row": TEXT_SURFACES["striped row"], bar: TEXT_SURFACES.bar, sheet: TEXT_SURFACES.sheet };
    expect(failures(scheme, inks, where, 4.5)).toEqual([]);
  });

  it("draws icons in the accent and the states, on a chosen item too, at 3:1", () => {
    const where = { ground: TEXT_SURFACES.ground, bar: TEXT_SURFACES.bar, sheet: TEXT_SURFACES.sheet, ...SELECTED, "pressed tab": onGround("--bar", "--color-pressed") };
    expect(failures(scheme, ["--color-accent-ink", "--color-good", "--color-warn", "--color-bad"], where, 3)).toEqual([]);
  });

  it("writes on the accent at 4.5:1", () => {
    const [ink] = stops(scheme, "--color-on-accent");
    for (const fill of stops(scheme, "--accent-fill")) expect(contrast(ink, fill)).toBeGreaterThanOrEqual(4.5);
  });

  it("tells the system which way the window is drawn", () => {
    const root = scheme === "dark" ? ":root {" : ':root[data-theme="light"] {';
    const body = css.slice(css.indexOf(root), css.indexOf("}", css.indexOf(root)));
    expect(body).toContain(`color-scheme: ${scheme};`);
  });
});

describe("the light appearance", () => {
  it("tells the same roles as the dark one", () => {
    // Every colour that differs by appearance has a light value: nothing dark is left on paper.
    const lightOnly = block(':root[data-theme="light"]');
    for (const name of lightOnly.keys()) expect(dark.has(name), `${name} has no dark value`).toBe(true);
    for (const name of ["--color-base-top", "--color-edge", "--color-ink3", "--color-well", "--color-term", "--bar", "--sunk", "--bezel", "--lamp-glow"]) {
      const ownValue = lightOnly.get(name) ?? (["--sunk", "--bezel"].includes(name) ? "derived" : undefined);
      expect(ownValue, `${name} is the dark one in the light appearance`).toBeDefined();
    }
  });

  it("uses the drawn edge and state colours, and lamps that do not glow", () => {
    expect(light.get("--color-edge")).toBe("#b9b5c0");
    expect([light.get("--color-lamp-good"), light.get("--color-lamp-warn"), light.get("--color-lamp-bad")]).toEqual(["#1f9a58", "#a87b12", "#cf3350"]);
    expect(light.get("--lamp-glow")).toBe("0px");
    expect(dark.get("--lamp-glow")).not.toBe("0px");
  });
});

// ---- colours only in the tokens ----------------------------------------------

const COLOUR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/;

/** The stylesheet without its token blocks. */
function outsideTokens(): string {
  let rest = css;
  for (const head of TOKEN_BLOCKS) {
    const start = rest.indexOf(`${head} {`);
    const end = rest.indexOf("}", start);
    rest = rest.slice(0, start) + rest.slice(end + 1);
  }
  return rest;
}

// Files whose colours are data rather than interface: host labels, and the
// terminal's sets, which xterm.js draws on a canvas.
const DATA_FILES = ["./lib/colors.ts", "./lib/terminalLook.ts"];

const SOURCES = import.meta.glob<string>(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test/**"], { query: "?raw", import: "default", eager: true });

/** Tailwind's own palette and black/white: off the token list, so they would draw nothing, or the wrong thing. */
const PALETTE_CLASS =
  /\b(?:bg|text|border(?:-[trblxy])?|ring|outline|fill|stroke|from|via|to|shadow|decoration|divide|accent|caret)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/;

describe("colours", () => {
  it("are written only in the token blocks of the stylesheet", () => {
    const lines = outsideTokens()
      .split("\n")
      .filter((line) => COLOUR_LITERAL.test(line.replace(/\/\*.*?\*\//g, "")));
    expect(lines).toEqual([]);
  });

  it("are never written straight into a component", () => {
    const sources = Object.entries(SOURCES).filter(([path]) => !DATA_FILES.includes(path));
    expect(sources.length).toBeGreaterThan(20);
    const found = sources.flatMap(([path, text]) =>
      text
        .split("\n")
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => COLOUR_LITERAL.test(line) || PALETTE_CLASS.test(line))
        .map(({ line, index }) => `${path}:${index + 1}: ${line.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it("name only tokens that are there", () => {
    // Custom properties a rule or a component sets for itself, and Tailwind's own;
    // the phone's safe areas and the height the keyboard leaves (`.phone`, src/lib/layout.ts);
    // how far a swiped row has gone and how wide its actions are (`.phone-swipe`, src/views/phone/parts.tsx).
    const local = new Set([
      "--lamp", "--i2", "--i3", "--tag-ring", "--btn-ring", "--under", "--row",
      "--phone-height", "--safe-top", "--safe-right", "--safe-bottom", "--safe-left",
      "--swipe", "--swipe-width",
      "--track-width", "--track-height", "--thumb-inset", "--thumb-on-inset", "--thumb-size", "--thumb-on-size",
    ]);
    const named = new Set<string>();
    for (const text of [css, ...Object.values(SOURCES)]) {
      for (const [, name] of text.matchAll(/var\((--[\w-]+)/g)) named.add(name);
      for (const [, name] of text.matchAll(/\(\s*(--[\w-]+)\s*\)/g)) named.add(name);
    }
    const missing = [...named].filter((name) => !local.has(name) && !name.startsWith("--tw-") && !dark.has(name) && !light.has(name));
    expect(missing).toEqual([]);
  });
});
