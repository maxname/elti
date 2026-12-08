import { describe, expect, it } from "vitest";

import en from "../locales/en.json";
import { SHORTCUTS, SHORTCUT_GROUPS, type Chord, type ShortcutId, ariaShortcut, ariaShortcutText, chordKeys, chordsOf, isShortcut, shortcutText, whichShortcut } from "./shortcuts";

// node:fs by a computed name, as in csp.test.ts: the app's types know no Node.
const { readFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
  readFileSync: (path: URL, encoding: "utf8") => string;
};
const MENU = "../../src-tauri/src/menu.rs";

const ids = Object.keys(SHORTCUTS) as ShortcutId[];
const key = (code: string, held: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}, typed?: string) => ({
  code,
  key: typed ?? code.replace(/^(Key|Digit)/, "").toLowerCase(),
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...held,
});

describe("icon tooltip shortcuts", () => {
  it("uses Mac symbols and key names", () => {
    expect(ariaShortcutText("Meta+D Shift+Meta+D", true)).toBe("⌘D / ⇧⌘D");
    expect(ariaShortcutText("Control+Alt+ArrowLeft", true)).toBe("⌃⌥←");
  });

  it("shows modifiers with plus signs elsewhere", () => {
    expect(ariaShortcutText(" Control+Shift+P   Alt+Enter ", false)).toBe("Ctrl+Shift+P / Alt+Enter");
    expect(ariaShortcutText("", false)).toBe("");
  });
});

describe("the shortcuts", () => {
  it("each say what they do, in the catalogue", () => {
    const words = en.shortcuts as Record<string, unknown>;
    for (const id of ids) expect({ id, text: typeof words[id] }).toEqual({ id, text: "string" });
    for (const group of SHORTCUT_GROUPS) expect(en.shortcuts.groups).toHaveProperty(group);
    // Nothing said of a shortcut that is gone.
    expect(Object.keys(words).filter((id) => id !== "groups" && !ids.includes(id as ShortcutId))).toEqual([]);
  });

  it("are the accelerators of the menu bar, where it carries them", () => {
    const menu = readFileSync(new URL(MENU, import.meta.url), "utf8");
    const accelerators = [...menu.matchAll(/\.accelerator\("([^"]+)"\)/g)].map((m) => m[1]).sort();
    const carried = ids.flatMap((id) => {
      const menu: string | undefined = (SHORTCUTS[id] as { menu?: string }).menu;
      return menu ? [menu] : [];
    });
    expect(carried.sort()).toEqual(accelerators);
  });

  it("have a Mac chord that is the menu's accelerator", () => {
    const asAccelerator = (chord: Chord) =>
      [
        chord.meta && chord.ctrl ? "Cmd+Ctrl" : chord.meta ? "CmdOrCtrl" : "",
        ...(chord.shift ? ["Shift"] : []),
        chord.keys[0] === "Comma" ? "," : chord.keys[0].replace(/^Key/, ""),
      ].join("+");
    for (const id of ids) {
      const menu: string | undefined = (SHORTCUTS[id] as { menu?: string }).menu;
      if (menu) expect({ id, menu: asAccelerator(chordsOf(id, true)[0]) }).toEqual({ id, menu });
    }
  });

  it("match exactly the keys held", () => {
    expect(isShortcut(key("KeyK", { metaKey: true }), "palette", true)).toBe(true);
    expect(isShortcut(key("KeyK", { metaKey: true, shiftKey: true }), "palette", true)).toBe(false);
    expect(isShortcut(key("KeyK", { metaKey: true }), "palette", false)).toBe(false);
    expect(isShortcut(key("KeyP", { ctrlKey: true, shiftKey: true }), "palette", false)).toBe(true);
    expect(isShortcut(key("KeyK", { metaKey: true, altKey: true }), "clearTerminal", true)).toBe(true);
  });

  it("go between tabs with Ctrl+Tab on every system, beside the bracket keys", () => {
    for (const mac of [true, false]) {
      expect(isShortcut(key("Tab", { ctrlKey: true }, "Tab"), "nextTab", mac)).toBe(true);
      expect(isShortcut(key("Tab", { ctrlKey: true, shiftKey: true }, "Tab"), "previousTab", mac)).toBe(true);
      expect(isShortcut(key("Tab", {}, "Tab"), "nextTab", mac)).toBe(false);
    }
    expect(isShortcut(key("BracketRight", { metaKey: true, shiftKey: true }, "}"), "nextTab", true)).toBe(true);
    expect(isShortcut(key("BracketLeft", { ctrlKey: true, shiftKey: true }, "{"), "previousTab", false)).toBe(true);
    // What the app shows beside a control is the first.
    expect(shortcutText("nextTab", true)).toBe("⇧⌘]");
    expect(shortcutText("nextTab", false)).toBe("Ctrl+Tab");
    expect(shortcutText("moveTabLeft", false)).toBe("Ctrl+Shift+Page Up");
  });

  it("copy and paste in a terminal with Ctrl+Shift, leaving Ctrl+C to the shell", () => {
    expect(isShortcut(key("KeyC", { ctrlKey: true, shiftKey: true }), "copySelection", false)).toBe(true);
    expect(isShortcut(key("KeyV", { ctrlKey: true, shiftKey: true }), "pasteClipboard", false)).toBe(true);
    expect(isShortcut(key("KeyC", { ctrlKey: true }), "copySelection", false)).toBe(false);
    expect(isShortcut(key("KeyV", { ctrlKey: true }), "pasteClipboard", false)).toBe(false);
    expect(shortcutText("copySelection", true)).toBe("⌘C");
    expect(shortcutText("pasteClipboard", false)).toBe("Ctrl+Shift+V");
  });

  it("size the terminal's text with plus, minus and zero", () => {
    expect(isShortcut(key("Equal", { metaKey: true }, "="), "fontBigger", true)).toBe(true);
    expect(isShortcut(key("Equal", { metaKey: true, shiftKey: true }, "+"), "fontBigger", true)).toBe(true);
    expect(isShortcut(key("NumpadAdd", { ctrlKey: true }, "+"), "fontBigger", false)).toBe(true);
    expect(isShortcut(key("Minus", { ctrlKey: true }, "-"), "fontSmaller", false)).toBe(true);
    expect(isShortcut(key("Digit0", { ctrlKey: true }), "fontReset", false)).toBe(true);
    // Ctrl+Shift+digit goes to a tab, and there is no tab 0.
    expect(isShortcut(key("Digit0", { ctrlKey: true, shiftKey: true }), "fontReset", false)).toBe(false);
    expect(whichShortcut(key("Digit0", { metaKey: true }), ["goToTab", "fontReset"], true)).toBe("fontReset");
    expect(shortcutText("fontBigger", true)).toBe("⌘+");
    expect(shortcutText("fontSmaller", false)).toBe("Ctrl+−");
    expect(chordKeys(chordsOf("fontReset", false)[0], false)).toEqual(["Ctrl", "0"]);
  });

  it("match a letter by what it types, too", () => {
    // A layout that puts F elsewhere: the key typed decides as well as where it is.
    expect(isShortcut(key("KeyY", { metaKey: true }, "f"), "searchList", true)).toBe(true);
    // A Russian layout: where the key is decides.
    expect(isShortcut(key("KeyF", { metaKey: true }, "а"), "searchList", true)).toBe(true);
  });

  it("tell which of several a key is", () => {
    expect(whichShortcut(key("F3", { shiftKey: true }, "F3"), ["findNext", "findPrevious"], false)).toBe("findPrevious");
    expect(whichShortcut(key("Digit4", { metaKey: true }), ["goToTab", "nextTab"], true)).toBe("goToTab");
    expect(whichShortcut(key("Digit4"), ["goToTab"], true)).toBeNull();
  });

  it("are written the way each platform writes them", () => {
    expect(shortcutText("lockVault", true)).toBe("⌃⌘L");
    expect(shortcutText("lockVault", false)).toBe("Ctrl+Shift+L");
    expect(shortcutText("paletteSecond", true)).toBe("⌘↵");
    expect(shortcutText("paletteSecond", false)).toBe("Ctrl+↵");
    expect(shortcutText("nextPane", false)).toBe("");
    expect(chordKeys(SHORTCUTS.goToTab.mac[0], true)).toEqual(["⌘", "1 … 9"]);
    expect(chordKeys(SHORTCUTS.paneToward.other[0], false)).toEqual(["Ctrl", "Alt", "←", "→", "↑", "↓"]);
    expect(chordKeys(SHORTCUTS.listOpen.mac[0], true)).toEqual(["Return"]);
    expect(ariaShortcut("palette", true)).toBe("Meta+K");
    expect(ariaShortcut("splitDown", true)).toBe("Shift+Meta+D");
    expect(ariaShortcut("palette", false)).toBe("Control+Shift+P");
  });
});
