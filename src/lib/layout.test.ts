// Which shell the main window gets: on iOS and Android the phone's while the
// window is narrow and the tablet's two columns from 660 pt on; the phone's
// too in a desktop window as narrow as a phone; the desktop's otherwise.

import { describe, expect, it } from "vitest";

import { PHONE_WIDTH, TABLET_SHORT_SIDE, TABLET_WIDTH, chooseShell, isHardwareKey, isMobileOs, phoneSections } from "./layout";

describe("chooseShell", () => {
  it("lays out iOS and Android as a phone while the window is narrow", () => {
    for (const os of ["ios", "android"]) {
      expect(isMobileOs(os)).toBe(true);
      // Phones upright, Slide Over, a third and a half of an 11-inch iPad, a 7-inch tablet upright.
      for (const width of [320, 375, 390, 430, 592, 600, TABLET_WIDTH - 1]) expect(chooseShell(os, width, 744)).toBe("phone");
    }
  });

  it("gives them two columns from 660 pt on", () => {
    for (const os of ["ios", "android"]) {
      // Half of a 13-inch iPad, an opened foldable, an iPad mini upright, two thirds of an 11-inch iPad, iPads whole.
      for (const width of [TABLET_WIDTH, 673, 678, 744, 809, 820, 1024, 1180, 1366]) expect(chooseShell(os, width, 744)).toBe("tablet");
    }
    // A screen that does not say how large it is counts as a tablet's.
    expect(chooseShell("ios", 820)).toBe("tablet");
  });

  it("keeps a phone a phone when it is held sideways, however wide", () => {
    // An iPhone 15 and a 17 Pro Max on their sides: 844 × 390 and 956 × 440.
    expect(chooseShell("ios", 844, 390)).toBe("phone");
    expect(chooseShell("ios", 956, 440)).toBe("phone");
    expect(chooseShell("android", 915, 412)).toBe("phone");
    expect(chooseShell("android", 960, TABLET_SHORT_SIDE - 1)).toBe("phone");
    // The smallest tablets: 600 dp on the short side.
    expect(chooseShell("android", 960, 600)).toBe("tablet");
  });

  it("goes from one to the other as the window changes, and back", () => {
    // An 11-inch iPad: whole, sideways and upright; two thirds, a half and a third in Split View.
    const widths = [1194, 834, 809, 592, 375, 1194];
    expect(widths.map((width) => chooseShell("ios", width, 834))).toEqual(["tablet", "tablet", "tablet", "phone", "phone", "tablet"]);
  });

  it("lays out the desktops as a desktop, never as a tablet", () => {
    for (const os of ["macos", "windows", "linux"]) {
      expect(isMobileOs(os)).toBe(false);
      expect(chooseShell(os, 1280)).toBe("desktop");
      expect(chooseShell(os, 820)).toBe("desktop");
      expect(chooseShell(os, PHONE_WIDTH)).toBe("desktop");
    }
  });

  it("lays out a window narrower than a phone held sideways as a phone", () => {
    expect(chooseShell("macos", PHONE_WIDTH - 1)).toBe("phone");
    expect(chooseShell("linux", 375)).toBe("phone");
  });
});

describe("isHardwareKey", () => {
  const key = (key: string, held: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "isComposing", boolean>> = {}) =>
    isHardwareKey({ key, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, ...held });

  it("takes a chord, an arrow, Escape, Tab, a function key or a character for a keyboard with keys", () => {
    expect(key("d", { metaKey: true })).toBe(true);
    expect(key("c", { ctrlKey: true })).toBe(true);
    expect(key("ArrowUp")).toBe(true);
    expect(key("Escape")).toBe(true);
    expect(key("Tab")).toBe(true);
    expect(key("F5")).toBe(true);
    expect(key("a")).toBe(true);
  });

  it("takes nothing from what an on-screen keyboard sends too", () => {
    expect(key("Enter")).toBe(false);
    expect(key("Backspace")).toBe(false);
    expect(key("Unidentified")).toBe(false);
    expect(key("Process")).toBe(false);
    expect(key("a", { isComposing: true })).toBe(false);
    // A modifier by itself: the on-screen keyboard's Shift.
    expect(key("Shift")).toBe(false);
    expect(key("Meta", { metaKey: true })).toBe(false);
  });
});

describe("phoneSections", () => {
  it("has Environments where the core lists them", () => {
    // Everywhere now: on iOS, the containers on the saved hosts.
    expect(phoneSections({ environments: true })).toEqual(["hosts", "environments", "snippets", "forwards", "settings"]);
    // A core from before them.
    expect(phoneSections({ environments: false })).toEqual(["hosts", "snippets", "forwards", "settings"]);
    // Before the core has answered, nothing is promised.
    expect(phoneSections(null)).toEqual(["hosts", "snippets", "forwards", "settings"]);
  });
});
