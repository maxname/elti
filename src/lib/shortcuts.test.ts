import { describe, expect, it } from "vitest";

import en from "../locales/en.json";
import { SHORTCUTS, SHORTCUT_GROUPS, type Chord, type ShortcutId, accelerator, ariaShortcut, ariaShortcutText, chordKeys, chordsOf, isShellKey, isShortcut, shortcutText, whichShortcut } from "./shortcuts";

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

describe("the shell's Ctrl+_", () => {
  it("is Ctrl+Shift+− on a US keyboard and Ctrl with an underscore on any, on Windows and Linux only", () => {
    const held = { metaKey: false, ctrlKey: true, altKey: false, shiftKey: true };
    expect(isShellKey({ ...held, code: "Minus", key: "_" }, false)).toBe(true);
    // A layout whose minus key types something else with Shift.
    expect(isShellKey({ ...held, code: "Minus", key: "?" }, false)).toBe(true);
    expect(isShellKey({ ...held, code: "Slash", key: "_" }, false)).toBe(true);
    expect(isShellKey({ ...held, shiftKey: false, code: "Digit8", key: "_" }, false)).toBe(true);
    // The terminal's text size, and the other two of the interface's.
    expect(isShellKey({ ...held, shiftKey: false, code: "Minus", key: "-" }, false)).toBe(false);
    expect(isShellKey({ ...held, code: "Equal", key: "+" }, false)).toBe(false);
    expect(isShellKey({ ...held, code: "Digit0", key: ")" }, false)).toBe(false);
    expect(isShellKey({ ...held, altKey: true, code: "Minus", key: "_" }, false)).toBe(false);
    expect(isShellKey({ ...held, ctrlKey: false, metaKey: true, code: "Minus", key: "_" }, true)).toBe(false);
    expect(isShellKey({ ...held, code: "Minus", key: "_" }, true)).toBe(false);
  });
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
    // With Shift the plus key sizes the whole interface, not the terminal's text.
    expect(isShortcut(key("Equal", { metaKey: true, shiftKey: true }, "+"), "fontBigger", true)).toBe(false);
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

  it("size the whole interface with the same three keys and Shift, and neither takes the other's", () => {
    const sizes = ["fontBigger", "fontSmaller", "fontReset", "zoomIn", "zoomOut", "zoomReset", "goToTab"] as const;
    for (const mac of [true, false]) {
      const held = mac ? { metaKey: true } : { ctrlKey: true };
      const withShift = { ...held, shiftKey: true };
      expect(whichShortcut(key("Equal", held, "="), sizes, mac)).toBe("fontBigger");
      expect(whichShortcut(key("Minus", held, "-"), sizes, mac)).toBe("fontSmaller");
      expect(whichShortcut(key("Digit0", held), sizes, mac)).toBe("fontReset");
      expect(whichShortcut(key("Equal", withShift, "+"), sizes, mac)).toBe("zoomIn");
      expect(whichShortcut(key("Minus", withShift, "_"), sizes, mac)).toBe("zoomOut");
      expect(whichShortcut(key("Digit0", withShift, ")"), sizes, mac)).toBe("zoomReset");
      // The digits that go to a tab are 1 to 9, with the same keys held elsewhere.
      expect(whichShortcut(key("Digit1", mac ? held : withShift, "1"), sizes, mac)).toBe("goToTab");
    }
    expect(shortcutText("zoomIn", true)).toBe("⇧⌘+");
    expect(shortcutText("zoomOut", false)).toBe("Ctrl+Shift+−");
    expect(shortcutText("zoomReset", true)).toBe("⇧⌘0");
  });

  it("have no chord that two of them answer to where both are heard", () => {
    // Shortcuts of one group are heard in one place; "everywhere" is heard with each of the others.
    const said = (chord: Chord) => chord.keys.map((code) => [chord.meta && "meta", chord.ctrl && "ctrl", chord.alt && "alt", chord.shift && "shift", code].filter(Boolean).join("+"));
    // One key by design: Return opens, ⌘F finds in a terminal and in a list, Esc closes or clears, the arrows move.
    const shared = new Set(["Enter", "Escape", "ArrowUp", "ArrowDown", "Home", "End", "Backspace", "Delete", "meta+KeyF", "meta+Enter", "ctrl+Enter", "meta+ArrowUp", "meta+ArrowDown", "ctrl+ArrowUp", "ctrl+ArrowDown", "meta+Click", "ctrl+Click", "shift+ArrowUp", "shift+ArrowDown", "shift+Click", "meta+Backspace", "ctrl+Backspace"]);
    for (const mac of [true, false]) {
      const taken = new Map<string, ShortcutId>();
      for (const id of ids) {
        const group = SHORTCUTS[id].group;
        if (group !== "everywhere" && group !== "terminal") continue;
        for (const chord of chordsOf(id, mac)) {
          for (const keys of said(chord)) {
            if (shared.has(keys)) continue;
            expect({ keys, mac, first: taken.get(keys), second: taken.has(keys) ? id : undefined }).toEqual({ keys, mac, first: undefined, second: undefined });
            taken.set(keys, id);
          }
        }
      }
    }
  });

  it("are written as the menu bar reads an accelerator", () => {
    expect(accelerator(chordsOf("splitRight", true)[0])).toBe("Cmd+KeyD");
    expect(accelerator(chordsOf("clearTerminal", true)[0])).toBe("Cmd+Alt+KeyK");
    expect(accelerator(chordsOf("lockVault", true)[0])).toBe("Cmd+Ctrl+KeyL");
    expect(accelerator(chordsOf("zoomIn", true)[0])).toBe("Cmd+Shift+Equal");
    expect(accelerator(chordsOf("nextTab", true)[0])).toBe("Cmd+Shift+BracketRight");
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
