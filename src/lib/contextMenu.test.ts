import { describe, expect, it } from "vitest";

import { MENU_MARGIN, type MenuAction, SEPARATOR, actionByLetter, isMenuKey, menuItems, nextAction, placeMenu } from "./contextMenu";

const action = (id: string, more: Partial<MenuAction> = {}): MenuAction => ({ id, label: id, run: () => undefined, ...more });

describe("menuItems", () => {
  it("leaves out what a view left out, and the rules that would then divide nothing", () => {
    const a = action("a");
    const b = action("b");
    expect(menuItems([SEPARATOR, a, false, SEPARATOR, null, SEPARATOR, b, undefined, SEPARATOR])).toEqual([a, SEPARATOR, b]);
    expect(menuItems([SEPARATOR, false])).toEqual([]);
  });
});

describe("nextAction", () => {
  const items = [action("a"), SEPARATOR, action("b", { disabled: true }), action("c")];
  it("steps over rules and what cannot be chosen, and goes round", () => {
    expect(nextAction(items, -1, 1)).toBe(0);
    expect(nextAction(items, 0, 1)).toBe(3);
    expect(nextAction(items, 3, 1)).toBe(0);
    expect(nextAction(items, 0, -1)).toBe(3);
  });
  it("finds nothing where nothing can be chosen", () => {
    expect(nextAction([SEPARATOR, action("a", { disabled: true })], -1, 1)).toBe(-1);
    expect(nextAction([], -1, 1)).toBe(-1);
  });
});

describe("actionByLetter", () => {
  const items = [action("Connect"), action("Copy Address"), SEPARATOR, action("Delete…", { disabled: true }), action("Удалить…")];
  it("goes to the next action that starts with the letter, whatever its case", () => {
    expect(actionByLetter(items, -1, "c")).toBe(0);
    expect(actionByLetter(items, 0, "C")).toBe(1);
    expect(actionByLetter(items, 1, "c")).toBe(0);
    expect(actionByLetter(items, -1, "у")).toBe(4);
  });
  it("passes what cannot be chosen", () => {
    expect(actionByLetter(items, -1, "d")).toBe(-1);
  });
});

describe("placeMenu", () => {
  const view = { width: 800, height: 600 };
  const size = { width: 200, height: 150 };

  it("opens right and down from the pointer where there is room", () => {
    expect(placeMenu({ x: 100, y: 100 }, size, view)).toEqual({ left: 100, top: 100, height: 150 });
  });
  it("opens to the left of the pointer at the right edge", () => {
    expect(placeMenu({ x: 700, y: 100 }, size, view)).toEqual({ left: 500, top: 100, height: 150 });
  });
  it("opens upwards at the bottom edge", () => {
    expect(placeMenu({ x: 100, y: 550 }, size, view)).toEqual({ left: 100, top: 400, height: 150 });
  });
  it("stays whole inside the window in a corner", () => {
    const place = placeMenu({ x: 799, y: 599 }, size, view);
    expect(place.left + size.width).toBeLessThanOrEqual(view.width - MENU_MARGIN);
    expect(place.top + place.height).toBeLessThanOrEqual(view.height - MENU_MARGIN);
    expect(place.left).toBeGreaterThanOrEqual(MENU_MARGIN);
  });
  it("keeps to the window when it is narrower than the menu's flip", () => {
    expect(placeMenu({ x: 150, y: 10 }, { width: 200, height: 50 }, { width: 260, height: 600 }).left).toBe(MENU_MARGIN);
  });
  it("scrolls when taller than the window: from the top, as tall as the window lets it be", () => {
    expect(placeMenu({ x: 10, y: 300 }, { width: 200, height: 900 }, view)).toEqual({ left: 10, top: MENU_MARGIN, height: 600 - 2 * MENU_MARGIN });
  });
  it("hangs under the row the keyboard is on, or stands on it when there is no room under", () => {
    expect(placeMenu({ left: 40, top: 100, right: 500, bottom: 128 }, size, view)).toEqual({ left: 40, top: 128, height: 150 });
    expect(placeMenu({ left: 40, top: 560, right: 500, bottom: 588 }, size, view)).toEqual({ left: 40, top: 410, height: 150 });
    // A row near the right edge: the menu is pushed in, not flipped.
    expect(placeMenu({ left: 700, top: 100, right: 790, bottom: 128 }, size, view).left).toBe(800 - MENU_MARGIN - 200);
  });
});

describe("isMenuKey", () => {
  it("is the menu key and Shift+F10", () => {
    expect(isMenuKey({ key: "ContextMenu", shiftKey: false })).toBe(true);
    expect(isMenuKey({ key: "F10", shiftKey: true })).toBe(true);
    expect(isMenuKey({ key: "F10", shiftKey: false })).toBe(false);
    expect(isMenuKey({ key: "Enter", shiftKey: true })).toBe(false);
  });
});
