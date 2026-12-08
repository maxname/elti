import { describe, expect, it } from "vitest";

import { NO_SELECTION, inOrder, keepShown, selectAll, selectOne, selectRange, toggleRow } from "./selection";

const IDS = ["a", "b", "c", "d", "e"];
const picked = (selection: { picked: ReadonlySet<string> }) => [...selection.picked].sort();

describe("several rows selected at once", () => {
  it("takes the range from the last plain choice to the row clicked with Shift, either way", () => {
    const down = selectRange(selectOne("b"), IDS, "d");
    expect(picked(down)).toEqual(["b", "c", "d"]);
    expect(down).toMatchObject({ cursor: "d", anchor: "b" });
    // The range turns round where it started.
    const up = selectRange(down, IDS, "a");
    expect(picked(up)).toEqual(["a", "b"]);
    expect(up).toMatchObject({ cursor: "a", anchor: "b" });
  });

  it("grows and shrinks a row at a time, as Shift with an arrow does", () => {
    let selection = selectOne("c");
    selection = selectRange(selection, IDS, "d");
    selection = selectRange(selection, IDS, "e");
    expect(picked(selection)).toEqual(["c", "d", "e"]);
    selection = selectRange(selection, IDS, "d");
    expect(picked(selection)).toEqual(["c", "d"]);
  });

  it("with nothing chosen before, Shift chooses the one row", () => {
    expect(picked(selectRange(NO_SELECTION, IDS, "c"))).toEqual(["c"]);
  });

  it("starts the range again from a row the list no longer shows", () => {
    const stale = { picked: new Set(["x"]), cursor: "x", anchor: "x" };
    expect(picked(selectRange(stale, IDS, "c"))).toEqual(["c"]);
  });

  it("adds a row and takes it out with Cmd or Ctrl, and the next range starts there", () => {
    let selection = toggleRow(selectOne("a"), "c");
    expect(picked(selection)).toEqual(["a", "c"]);
    selection = toggleRow(selection, "a");
    expect(picked(selection)).toEqual(["c"]);
    selection = toggleRow(selection, "e");
    expect(picked(selectRange(selection, IDS, "c"))).toEqual(["c", "d", "e"]);
  });

  it("selects every row shown, keeping the keyboard where it was", () => {
    const all = selectAll(selectOne("c"), IDS);
    expect(picked(all)).toEqual(IDS);
    expect(all.cursor).toBe("c");
    expect(selectAll(NO_SELECTION, IDS).cursor).toBe("a");
    expect(selectAll(selectOne("a"), [])).toBe(NO_SELECTION);
  });

  it("drops the rows that went away, and is the same object when none did", () => {
    const three = selectRange(selectOne("b"), IDS, "d");
    expect(keepShown(three, IDS)).toBe(three);
    const left = keepShown(three, ["a", "b", "e"]);
    expect(picked(left)).toEqual(["b"]);
    expect(left).toMatchObject({ cursor: "b", anchor: "b" });
    expect(keepShown(three, []).picked.size).toBe(0);
    expect(keepShown(NO_SELECTION, IDS)).toBe(NO_SELECTION);
  });

  it("lists what is selected in the order of the list, not of the clicks", () => {
    expect(inOrder(toggleRow(toggleRow(selectOne("e"), "a"), "c"), IDS)).toEqual(["a", "c", "e"]);
  });
});
