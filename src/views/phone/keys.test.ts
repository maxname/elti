// The row above a phone's keyboard sends what a hardware keyboard would, and
// Ctrl and Alt stick: once for the next key, twice until tapped again.

import { describe, expect, it } from "vitest";

import { DEFAULT_KEYS, NO_MODIFIERS, configuredKeys, keyPages, afterKey, anyHeld, rowKeyText, tapModifier, typedText } from "./keys";

const ctrl = { ctrl: "once", alt: "off" } as const;
const alt = { ctrl: "off", alt: "once" } as const;
const both = { ctrl: "locked", alt: "once" } as const;

describe("Ctrl and Alt", () => {
  it("hold for the next key on a tap, until tapped again on a second, and let go on a third", () => {
    const once = tapModifier(NO_MODIFIERS, "ctrl");
    expect(once).toEqual({ ctrl: "once", alt: "off" });
    const locked = tapModifier(once, "ctrl");
    expect(locked).toEqual({ ctrl: "locked", alt: "off" });
    expect(tapModifier(locked, "ctrl")).toEqual(NO_MODIFIERS);
    // Each on its own.
    expect(tapModifier(once, "alt")).toEqual({ ctrl: "once", alt: "once" });
  });

  it("let go after a key when held for one, and stay when locked", () => {
    expect(afterKey(ctrl)).toEqual(NO_MODIFIERS);
    expect(afterKey(both)).toEqual({ ctrl: "locked", alt: "off" });
    expect(anyHeld(NO_MODIFIERS)).toBe(false);
    expect(anyHeld(alt)).toBe(true);
  });
});

describe("the keys of the row", () => {
  it("send Esc and Tab, with Alt before them as Meta", () => {
    expect(rowKeyText("esc", NO_MODIFIERS, false)).toBe("\x1b");
    expect(rowKeyText("tab", NO_MODIFIERS, false)).toBe("\t");
    expect(rowKeyText("esc", alt, false)).toBe("\x1b\x1b");
    expect(rowKeyText("tab", alt, false)).toBe("\x1b\t");
  });

  it("send the arrows in the form the program asked for", () => {
    expect(["up", "down", "right", "left"].map((key) => rowKeyText(key as "up", NO_MODIFIERS, false))).toEqual(["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D"]);
    // vim and less ask for the application form.
    expect(rowKeyText("up", NO_MODIFIERS, true)).toBe("\x1bOA");
  });

  it("send the arrows with Ctrl and Alt as xterm does", () => {
    expect(rowKeyText("left", ctrl, false)).toBe("\x1b[1;5D");
    expect(rowKeyText("right", alt, true)).toBe("\x1b[1;3C");
    expect(rowKeyText("up", both, false)).toBe("\x1b[1;7A");
  });
});

describe("typed text", () => {
  it("is sent as typed with nothing held", () => {
    expect(typedText("ls -la", NO_MODIFIERS)).toBe("ls -la");
  });

  it("becomes a control character with Ctrl: Ctrl+C, Ctrl+D, Ctrl+[", () => {
    expect(typedText("c", ctrl)).toBe("\x03");
    expect(typedText("D", ctrl)).toBe("\x04");
    expect(typedText("[", ctrl)).toBe("\x1b");
    expect(typedText(" ", ctrl)).toBe("\x00");
    expect(typedText("?", ctrl)).toBe("\x7f");
    // What has no control character goes as it is.
    expect(typedText("1", ctrl)).toBe("1");
  });

  it("takes a Russian letter by the key it is on, as a desktop terminal does", () => {
    // с is on C, ч on X, в on D, х on [.
    expect(typedText("с", ctrl)).toBe("\x03");
    expect(typedText("Ч", ctrl)).toBe("\x18");
    expect(typedText("в", ctrl)).toBe("\x04");
    expect(typedText("х", ctrl)).toBe("\x1b");
    // Without ctrl, a letter is a letter.
    expect(typedText("с", NO_MODIFIERS)).toBe("с");
    expect(typedText("ж", ctrl)).toBe("ж");
  });

  it("has ESC before it with Alt, and only its first character changes", () => {
    expect(typedText("b", alt)).toBe("\x1bb");
    expect(typedText("x", both)).toBe("\x1b\x18");
    // A keyboard may give a whole word at once.
    expect(typedText("cat", ctrl)).toBe("\x03at");
  });
});


describe("key pages", () => {
  it("keeps the normal keys and symbols on two pages at 390 pt and on a tablet", () => {
    for (const width of [380, 810, 1170]) {
      expect(keyPages(DEFAULT_KEYS, width)).toEqual([
        ["esc", "tab", "ctrl", "alt", "left", "down", "up", "right"],
        ["|", "/", "~", "-", "_", ":", "paste"],
      ]);
    }
  });

  it("gives a narrow phone extra pages with the same keys in the same order", () => {
    const pages = keyPages(DEFAULT_KEYS, 310);
    expect(pages.map((page) => page.length)).toEqual([6, 6, 3]);
    expect(pages.flat()).toEqual(DEFAULT_KEYS);
    expect(keyPages([], 310)).toEqual([]);
  });

  it("handles old settings, invalid keys, duplicates and a deliberately empty row", () => {
    expect(configuredKeys(undefined)).toEqual(DEFAULT_KEYS);
    expect(configuredKeys(["paste", 7, "constructor", "|", "paste", null])).toEqual(["paste", "|"]);
    expect(configuredKeys([])).toEqual([]);
  });

  it("types the symbols using the same modifiers as the keyboard", () => {
    expect(rowKeyText("|", NO_MODIFIERS, false)).toBe("|");
    expect(rowKeyText("_", ctrl, false)).toBe("\x1f");
    expect(rowKeyText(":", alt, false)).toBe("\x1b:");
  });
});
