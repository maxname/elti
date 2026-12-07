import { describe, expect, it } from "vitest";

import { TAB_MIN_WIDTH, clampScroll, matching, moved, overflowOf, placeAt, scrollPage, scrollToShow, stepped } from "./tabStrip";

describe("what is out of sight in the strip", () => {
  it("is nothing while the tabs fit", () => {
    expect(overflowOf({ left: 0, view: 1200, width: 1200 })).toEqual({ overflows: false, before: false, after: false });
    // A pixel of rounding is not a tab.
    expect(overflowOf({ left: 0, view: 1200, width: 1200.6 }).overflows).toBe(false);
  });

  it("is after the view at the start, on both sides in the middle, before it at the end", () => {
    const strip = { view: 1000, width: 15 * TAB_MIN_WIDTH };
    expect(overflowOf({ ...strip, left: 0 })).toEqual({ overflows: true, before: false, after: true });
    expect(overflowOf({ ...strip, left: 200 })).toEqual({ overflows: true, before: true, after: true });
    expect(overflowOf({ ...strip, left: 350 })).toEqual({ overflows: true, before: true, after: false });
  });

  it("keeps a scroll within what there is", () => {
    expect(clampScroll(-40, { view: 1000, width: 1350 })).toBe(0);
    expect(clampScroll(900, { view: 1000, width: 1350 })).toBe(350);
    expect(clampScroll(50, { view: 1000, width: 800 })).toBe(0);
  });
});

describe("bringing a tab into view", () => {
  const strip = { view: 400, width: 1350 };

  it("leaves the strip alone when the tab is in view", () => {
    expect(scrollToShow({ ...strip, left: 90 }, 180, 90)).toBe(90);
  });

  it("scrolls on by the least that shows a tab past the end", () => {
    expect(scrollToShow({ ...strip, left: 0 }, 360, 90)).toBe(50);
    expect(scrollToShow({ ...strip, left: 0 }, 1260, 90)).toBe(950);
  });

  it("scrolls back to a tab before the start", () => {
    expect(scrollToShow({ ...strip, left: 500 }, 180, 90)).toBe(180);
    expect(scrollToShow({ ...strip, left: 500 }, 0, 90)).toBe(0);
  });

  it("shows the start of something wider than the view", () => {
    expect(scrollToShow({ view: 60, width: 1350, left: 0 }, 180, 90)).toBe(180);
  });

  it("pages most of a view at a time, and stops at the ends", () => {
    expect(scrollPage({ ...strip, left: 0 }, 1)).toBe(320);
    expect(scrollPage({ ...strip, left: 900 }, 1)).toBe(950);
    expect(scrollPage({ ...strip, left: 100 }, -1)).toBe(0);
  });
});

describe("moving a tab", () => {
  const tabs = ["a", "b", "c", "d"];

  it("puts it at its new place and closes the gap", () => {
    expect(moved(tabs, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moved(tabs, 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("stops at the ends", () => {
    expect(moved(tabs, 2, 99)).toEqual(["a", "b", "d", "c"]);
    expect(moved(tabs, 1, -5)).toEqual(["b", "a", "c", "d"]);
  });

  it("is the same list when nothing moves", () => {
    expect(moved(tabs, 1, 1)).toBe(tabs);
    expect(moved(tabs, 0, -1)).toBe(tabs);
    expect(moved(tabs, 3, 4)).toBe(tabs);
    expect(moved(tabs, -1, 2)).toBe(tabs);
    expect(moved([], 0, 0)).toEqual([]);
  });

  it("lands where the pointer is", () => {
    const places = [
      { left: 100, right: 190 },
      { left: 190, right: 280 },
      { left: 280, right: 370 },
    ];
    expect(placeAt(20, places)).toBe(0);
    expect(placeAt(189, places)).toBe(0);
    expect(placeAt(190, places)).toBe(1);
    expect(placeAt(300, places)).toBe(2);
    expect(placeAt(5000, places)).toBe(2);
    expect(placeAt(10, [])).toBe(-1);
  });
});

describe("the next tab", () => {
  const ids = ["home", "a", "b"];

  it("goes round the ends, both ways", () => {
    expect(stepped(ids, "home", 1)).toBe("a");
    expect(stepped(ids, "b", 1)).toBe("home");
    expect(stepped(ids, "home", -1)).toBe("b");
    expect(stepped(ids, "a", -1)).toBe("home");
  });

  it("stays put with one tab, and starts from the first when the tab is gone", () => {
    expect(stepped(["home"], "home", 1)).toBe("home");
    expect(stepped(ids, "closed", 1)).toBe("a");
    expect(stepped([], "home", 1)).toBe("home");
  });
});

describe("finding a tab by name", () => {
  const tabs = [{ label: "Hosts" }, { label: "web-01" }, { label: "vim · main · db-primary" }, { label: "WEB-02 — Files" }];

  it("lists them all for an empty query", () => {
    expect(matching(tabs, "  ")).toEqual(tabs);
  });

  it("takes every word, in any order and any case", () => {
    expect(matching(tabs, "web").map((tab) => tab.label)).toEqual(["web-01", "WEB-02 — Files"]);
    expect(matching(tabs, "primary VIM").map((tab) => tab.label)).toEqual(["vim · main · db-primary"]);
    expect(matching(tabs, "nothing")).toEqual([]);
  });
});
