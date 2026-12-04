// Where the panes of a split tab are, where the keyboard moves between them,
// where typing goes, and what a key asks of them.

import { describe, expect, it } from "vitest";

import { type PaneLayout, type PaneSplit, type TerminalPane, type TerminalTab } from "../../lib/store";
import { MIN_PANE, layoutBoxes, layoutDividers, minExtent, moveDivider, paneShortcut, paneToward, stepPane } from "./layout";
import { pasteAction, typingTargets } from "./typing";

// The mockup: web-01 above web-02 on the left, db-primary on the right.
const MOCKUP: PaneLayout = { split: "right", parts: [{ split: "down", parts: [{ pane: "web1" }, { pane: "web2" }] }, { pane: "db" }] };

function tab(broadcast: string[] | null, layout: PaneLayout = MOCKUP): TerminalTab {
  const pane = (id: string) => ({ id }) as TerminalPane;
  return { id: "web1", kind: "terminal", panes: [pane("web1"), pane("db"), pane("web2")], layout, focus: "web1", broadcast };
}

describe("layoutBoxes", () => {
  it("shares the room equally, side by side and one above the other", () => {
    expect([...layoutBoxes(MOCKUP)]).toEqual([
      ["web1", { left: 0, top: 0, right: 0.5, bottom: 0.5 }],
      ["web2", { left: 0, top: 0.5, right: 0.5, bottom: 1 }],
      ["db", { left: 0.5, top: 0, right: 1, bottom: 1 }],
    ]);
  });

  it("gives one pane the whole room", () => {
    expect(layoutBoxes({ pane: "a" }).get("a")).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
  });

  it("splits in three without gaps", () => {
    const boxes = layoutBoxes({ split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }] });
    expect(boxes.get("a")!.right).toBe(boxes.get("b")!.left);
    expect(boxes.get("b")!.right).toBe(boxes.get("c")!.left);
    expect(boxes.get("c")!.right).toBe(1);
  });
});

describe("layoutBoxes with shares", () => {
  it("gives each part its share, the last ending at the edge", () => {
    const boxes = layoutBoxes({ ...MOCKUP, sizes: [0.45, 0.55] } as PaneLayout);
    expect(boxes.get("web1")).toEqual({ left: 0, top: 0, right: 0.45, bottom: 0.5 });
    expect(boxes.get("db")).toEqual({ left: 0.45, top: 0, right: 1, bottom: 1 });
  });
});

describe("layoutDividers", () => {
  it("finds every line, outer splits first, with the panes on each side", () => {
    const lines = layoutDividers({ ...MOCKUP, sizes: [0.45, 0.55] } as PaneLayout);
    expect(lines).toEqual([
      {
        path: [],
        index: 1,
        direction: "right",
        room: { left: 0, top: 0, right: 1, bottom: 1 },
        at: 0.45,
        before: ["web1", "web2"],
        after: ["db"],
      },
      {
        path: [0],
        index: 1,
        direction: "down",
        room: { left: 0, top: 0, right: 0.45, bottom: 1 },
        at: 0.5,
        before: ["web1"],
        after: ["web2"],
      },
    ]);
  });

  it("finds none in one pane", () => {
    expect(layoutDividers({ pane: "a" })).toEqual([]);
  });
});

describe("minExtent", () => {
  it("needs a pane's least, the sum side by side, the largest the other way", () => {
    expect(minExtent({ pane: "a" }, "right")).toBe(MIN_PANE.width);
    expect(minExtent({ pane: "a" }, "down")).toBe(MIN_PANE.height);
    expect(minExtent(MOCKUP, "right")).toBe(2 * MIN_PANE.width);
    expect(minExtent(MOCKUP, "down")).toBe(2 * MIN_PANE.height);
    expect(minExtent({ split: "down", parts: [{ pane: "a" }, { pane: "b" }] }, "right")).toBe(MIN_PANE.width);
  });
});

describe("moveDivider", () => {
  const row: PaneSplit = { split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }] };

  it("moves only the two parts beside the line", () => {
    const shares = moveDivider(row, 1, 0.5, 1200);
    expect(shares.map((x) => Math.round(x * 1000) / 1000)).toEqual([0.5, 0.167, 0.333]);
  });

  it("leaves each part at least its least", () => {
    // 1200 px: 160 px is 0.1333 of it.
    expect(moveDivider(row, 1, 0.01, 1200)[0]).toBeCloseTo(160 / 1200);
    expect(moveDivider(row, 1, 0.9, 1200)[1]).toBeCloseTo(160 / 1200);
    // A column of two panes beside it needs what its widest pane needs.
    const mixed: PaneSplit = { split: "right", parts: [{ split: "down", parts: [{ pane: "a" }, { pane: "b" }] }, { pane: "c" }] };
    expect(moveDivider(mixed, 1, 0, 800)[0]).toBeCloseTo(160 / 800);
  });

  it("shares a room too small for both in proportion to what they need", () => {
    const pair: PaneSplit = { split: "right", parts: [{ pane: "a" }, { split: "right", parts: [{ pane: "b" }, { pane: "c" }] }] };
    const shares = moveDivider(pair, 1, 0.9, 300);
    expect(shares[0]).toBeCloseTo(1 / 3);
    expect(shares[1]).toBeCloseTo(2 / 3);
  });

  it("changes nothing for a line that is not there or a room of no size", () => {
    expect(moveDivider(row, 0, 0.5, 1200)).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(moveDivider(row, 3, 0.5, 1200)).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(moveDivider(row, 1, 0.5, 0)).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });
});

describe("paneToward", () => {
  const boxes = layoutBoxes(MOCKUP);

  it("moves to the pane that way", () => {
    expect(paneToward(boxes, "web1", "right")).toBe("db");
    expect(paneToward(boxes, "web1", "down")).toBe("web2");
    expect(paneToward(boxes, "web2", "up")).toBe("web1");
    expect(paneToward(boxes, "web2", "right")).toBe("db");
  });

  it("takes the first of two as near and as wide", () => {
    expect(paneToward(boxes, "db", "left")).toBe("web1");
  });

  it("finds nothing past the edge", () => {
    expect(paneToward(boxes, "web1", "left")).toBeNull();
    expect(paneToward(boxes, "web1", "up")).toBeNull();
    expect(paneToward(boxes, "db", "right")).toBeNull();
    expect(paneToward(boxes, "db", "down")).toBeNull();
  });

  it("prefers the nearer pane to one further on", () => {
    const row = layoutBoxes({ split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }] });
    expect(paneToward(row, "a", "right")).toBe("b");
    expect(paneToward(row, "c", "left")).toBe("b");
  });

  it("prefers the pane that shares more of the edge", () => {
    // a over b on the left, the line between them low; c on the right.
    const boxes = new Map([
      ["a", { left: 0, top: 0, right: 0.5, bottom: 0.8 }],
      ["b", { left: 0, top: 0.8, right: 0.5, bottom: 1 }],
      ["c", { left: 0.5, top: 0, right: 1, bottom: 1 }],
    ]);
    expect(paneToward(boxes, "c", "left")).toBe("a");
  });

  it("knows no pane it was not given", () => {
    expect(paneToward(boxes, "gone", "left")).toBeNull();
  });
});

describe("stepPane", () => {
  it("goes round in reading order", () => {
    const t = tab(null);
    expect(stepPane(t, "web1", 1)).toBe("web2");
    expect(stepPane(t, "web2", 1)).toBe("db");
    expect(stepPane(t, "db", 1)).toBe("web1");
    expect(stepPane(t, "web1", -1)).toBe("db");
  });
});

describe("typingTargets", () => {
  it("sends typing where it is typed while it goes to one pane", () => {
    expect(typingTargets(tab(null), "web2")).toEqual(["web2"]);
  });

  it("sends it to every pane of the group, in reading order, when typed in one of them", () => {
    expect(typingTargets(tab(["db", "web1"]), "web1")).toEqual(["web1", "db"]);
  });

  it("sends what is typed in a pane outside the group to that pane alone", () => {
    expect(typingTargets(tab(["web1", "web2"]), "db")).toEqual(["db"]);
  });
});

describe("pasteAction", () => {
  const plain = { open: true, bracketed: false };
  const bracketed = { open: true, bracketed: true };
  const closed = { open: false, bracketed: false };

  it("asks once before several lines run one by one", () => {
    expect(pasteAction(2, [plain], true)).toBe("ask");
    expect(pasteAction(5, [bracketed, plain], true)).toBe("ask");
  });

  it("does not ask when every shell takes the paste as text, or none is open, or the settings say not to", () => {
    expect(pasteAction(5, [bracketed, bracketed], true)).toBe("each");
    expect(pasteAction(5, [closed], true)).toBe("here");
    expect(pasteAction(5, [plain, plain], false)).toBe("each");
  });

  it("leaves one line, into one pane, to xterm.js", () => {
    expect(pasteAction(1, [plain], true)).toBe("here");
    expect(pasteAction(1, [plain, plain], true)).toBe("each");
  });
});

describe("paneShortcut", () => {
  const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>, name = "") => ({
    code,
    key: name,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it("on a Mac: ⌘D, ⇧⌘D, ⌥⌘ with an arrow, ⌘] and ⌘[", () => {
    expect(paneShortcut(key("KeyD", { metaKey: true }), true)).toBe("splitRight");
    expect(paneShortcut(key("KeyD", { metaKey: true, shiftKey: true }), true)).toBe("splitDown");
    expect(paneShortcut(key("ArrowLeft", { metaKey: true, altKey: true }, "ArrowLeft"), true)).toBe("left");
    expect(paneShortcut(key("ArrowDown", { metaKey: true, altKey: true }, "ArrowDown"), true)).toBe("down");
    expect(paneShortcut(key("BracketRight", { metaKey: true }), true)).toBe("next");
    expect(paneShortcut(key("BracketLeft", { metaKey: true }), true)).toBe("previous");
  });

  it("on a Mac leaves the shell its keys and the tabs theirs", () => {
    expect(paneShortcut(key("KeyD", { ctrlKey: true }), true)).toBeNull();
    expect(paneShortcut(key("ArrowLeft", { altKey: true }, "ArrowLeft"), true)).toBeNull();
    // ⇧⌘] steps between tabs.
    expect(paneShortcut(key("BracketRight", { metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(paneShortcut(key("KeyD", { metaKey: true, ctrlKey: true }), true)).toBeNull();
  });

  it("elsewhere: Ctrl+Shift+E, Ctrl+Shift+O and Ctrl+Alt with an arrow", () => {
    expect(paneShortcut(key("KeyE", { ctrlKey: true, shiftKey: true }), false)).toBe("splitRight");
    expect(paneShortcut(key("KeyO", { ctrlKey: true, shiftKey: true }), false)).toBe("splitDown");
    expect(paneShortcut(key("ArrowRight", { ctrlKey: true, altKey: true }, "ArrowRight"), false)).toBe("right");
    expect(paneShortcut(key("ArrowUp", { ctrlKey: true, altKey: true }, "ArrowUp"), false)).toBe("up");
  });

  it("elsewhere leaves Ctrl alone and Ctrl+Shift arrows to the shell", () => {
    expect(paneShortcut(key("KeyE", { ctrlKey: true }), false)).toBeNull();
    expect(paneShortcut(key("KeyD", { metaKey: true }), false)).toBeNull();
    expect(paneShortcut(key("ArrowRight", { ctrlKey: true, shiftKey: true }, "ArrowRight"), false)).toBeNull();
  });
});
