import { describe, expect, it } from "vitest";

import { FONT_SIZE_MAX, FONT_SIZE_MIN, steppedFontSize } from "./fontSize";

// node:fs by a computed name, as in csp.test.ts: the app's types know no Node.
const { readFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
  readFileSync: (path: URL, encoding: "utf8") => string;
};

// A name in a constant: Vite would make an asset address of a literal.
const CORE_SETTINGS = "../../crates/sshterm-core/src/settings.rs";

describe("the terminal's font size from the keyboard", () => {
  it("goes a point at a time", () => {
    expect(steppedFontSize(13, "bigger", 13)).toBe(14);
    expect(steppedFontSize(13, "smaller", 13)).toBe(12);
  });

  it("stops at the limits", () => {
    expect(steppedFontSize(FONT_SIZE_MAX, "bigger", 13)).toBe(FONT_SIZE_MAX);
    expect(steppedFontSize(FONT_SIZE_MIN, "smaller", 13)).toBe(FONT_SIZE_MIN);
    // A size from outside them (an old settings file) comes back within.
    expect(steppedFontSize(40, "bigger", 13)).toBe(FONT_SIZE_MAX);
    expect(steppedFontSize(2, "smaller", 13)).toBe(FONT_SIZE_MIN);
  });

  it("goes back to the usual size", () => {
    expect(steppedFontSize(22, "reset", 13)).toBe(13);
  });

  it("has the limits the core keeps", () => {
    const core = readFileSync(new URL(CORE_SETTINGS, import.meta.url), "utf8");
    expect(core).toContain(`t.font_size = t.font_size.clamp(${FONT_SIZE_MIN}, ${FONT_SIZE_MAX});`);
  });
});
