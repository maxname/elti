// The swipe on a row of a phone's list, as arithmetic: when a touch becomes
// a swipe and when it is scrolling, how far the row goes, and where it comes
// to rest when let go.

import { describe, expect, it } from "vitest";

import { LONG_PRESS_SLOP } from "./contextMenu";
import { SWIPE_ACTION_WIDTH, SWIPE_FLICK, SWIPE_SLOP, swipeAxis, swipeOffset, swipeOpens } from "./swipe";

describe("where a touch is going", () => {
  it("is not said until the finger has moved past the slop", () => {
    expect(swipeAxis(0, 0)).toBeNull();
    expect(swipeAxis(-SWIPE_SLOP, 0)).toBeNull();
    expect(swipeAxis(-6, 6)).toBeNull();
    expect(swipeAxis(-(SWIPE_SLOP + 1), 0)).toBe("across");
  });

  it("is across only when clearly more across than along: a slanted scroll stays a scroll", () => {
    expect(swipeAxis(-30, 4)).toBe("across");
    expect(swipeAxis(30, -4)).toBe("across");
    expect(swipeAxis(-4, 30)).toBe("along");
    // 45°, and a little flatter than that: still the list's.
    expect(swipeAxis(-20, 20)).toBe("along");
    expect(swipeAxis(-24, 20)).toBe("along");
    expect(swipeAxis(-31, 20)).toBe("across");
  });

  it("begins where the long press gives up, so a touch is never both", () => {
    expect(SWIPE_SLOP).toBe(LONG_PRESS_SLOP);
  });
});

describe("how far the row goes", () => {
  const width = 3 * SWIPE_ACTION_WIDTH;

  it("follows the finger from where the row was", () => {
    expect(swipeOffset(0, -50, width)).toBe(-50);
    expect(swipeOffset(-width, 50, width)).toBe(-width + 50);
  });

  it("stops at either end: no further than its actions are wide, and never to the right", () => {
    expect(swipeOffset(0, -1000, width)).toBe(-width);
    expect(swipeOffset(0, 80, width)).toBe(0);
    expect(swipeOffset(-width, 1000, width)).toBe(0);
    expect(swipeOffset(-width, -40, width)).toBe(-width);
  });
});

describe("where the row rests when let go", () => {
  const width = 2 * SWIPE_ACTION_WIDTH;

  it("is open with more than half of the actions showing, closed with less", () => {
    expect(swipeOpens(-width / 2 - 1, width, 0)).toBe(true);
    expect(swipeOpens(-width / 2, width, 0)).toBe(false);
    expect(swipeOpens(-10, width, 0)).toBe(false);
    expect(swipeOpens(-width, width, 0)).toBe(true);
  });

  it("goes where a flick was going, however far it got", () => {
    expect(swipeOpens(-12, width, -SWIPE_FLICK)).toBe(true);
    expect(swipeOpens(-width + 5, width, SWIPE_FLICK)).toBe(false);
    // Slower than a flick: by how far it is.
    expect(swipeOpens(-12, width, -SWIPE_FLICK / 2)).toBe(false);
  });

  it("is closed when there is nothing to show", () => {
    expect(swipeOpens(0, 0, -5)).toBe(false);
  });
});
