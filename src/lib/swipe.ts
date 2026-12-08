// A swipe to the left on a row of a phone's list: the row slides away under
// the finger and what can be done with it (Edit, Files, Delete) shows at its
// right edge. The same actions as the long press lists (src/lib/contextMenu.ts),
// for the two or three asked for most.
//
// What keeps it out of the way of everything else a finger does there:
//   - the list scrolls: a finger that first moves more down than across is
//     scrolling, and the row stays where it is for the rest of that touch
//     (the row has `touch-action: pan-y`, so the web view scrolls by itself
//     and takes the touch away, which is a cancel here);
//   - the system's Back on an iPhone is a swipe in from the left edge
//     (src/lib/back.ts): a touch that starts there is not the row's;
//   - a closed row has nothing on its left: a swipe to the right is not its
//     either;
//   - a long press waits for a finger at rest: it gives up at the same
//     distance at which the swipe begins (LONG_PRESS_SLOP).

import { useCallback, useEffect, useRef, useState } from "react";

import { BACK_EDGE } from "./back";
import { LONG_PRESS_SLOP } from "./contextMenu";

/** A finger that moved this far has chosen where it is going: across (a swipe) or along (scrolling). */
export const SWIPE_SLOP = LONG_PRESS_SLOP;
/** It goes across when it moved this many times further across than along. */
export const SWIPE_ANGLE = 1.5;
/** Let go with more than this share of the actions showing, the row stays open. */
export const SWIPE_OPEN_SHARE = 0.5;
/** Faster than this (px/ms) when let go, the row goes where the finger was going, however far it got. */
export const SWIPE_FLICK = 0.4;
/** A click this soon after a swipe was let go is the end of that swipe. */
export const SWIPE_CLICK_MS = 400;
/** As wide as each action is: a finger's width and a half. */
export const SWIPE_ACTION_WIDTH = 72;

/** Where a touch that moved by (`dx`, `dy`) is going: null while it has not moved far enough to say. */
export function swipeAxis(dx: number, dy: number): "across" | "along" | null {
  if (Math.hypot(dx, dy) <= SWIPE_SLOP) return null;
  return Math.abs(dx) > Math.abs(dy) * SWIPE_ANGLE ? "across" : "along";
}

/**
 * How far to the left (0 … −`width`) the row is with a finger `dx` across
 * from where it took hold of a row that was at `from`. The row follows the
 * finger from where it was, and stops at either end.
 */
export function swipeOffset(from: number, dx: number, width: number): number {
  return Math.max(-width, Math.min(0, from + dx));
}

/**
 * Whether a row let go at `offset`, moving at `velocity` (px/ms, negative to
 * the left), stays open: a flick decides by its direction, otherwise how
 * much of the actions is showing.
 */
export function swipeOpens(offset: number, width: number, velocity: number): boolean {
  if (width <= 0) return false;
  if (velocity <= -SWIPE_FLICK) return true;
  if (velocity >= SWIPE_FLICK) return false;
  return -offset > width * SWIPE_OPEN_SHARE;
}

interface Touch {
  id: number;
  x: number;
  y: number;
  /** Where the row was when the finger came down. */
  from: number;
  across: boolean;
  /** The last two places, for how fast it was going when let go. */
  lastX: number;
  lastAt: number;
  velocity: number;
}

export interface SwipeRow {
  /** How far to the left the row is now, in px: 0 closed, −`width` open. */
  offset: number;
  open: boolean;
  /** A finger has it: it follows the finger, without easing. */
  dragging: boolean;
  close(): void;
  /** Opens it without a finger: the keyboard or a screen reader came to its actions. */
  reveal(): void;
  /** For the row's element: it hears the touches, and a tap that ends a swipe or closes the row goes no further. */
  handlers: {
    onPointerDown(event: React.PointerEvent): void;
    onPointerMove(event: React.PointerEvent): void;
    onPointerUp(event: React.PointerEvent): void;
    onPointerCancel(event: React.PointerEvent): void;
    onClickCapture(event: React.MouseEvent): void;
  };
}

/**
 * The swipe of one row whose actions are `width` wide in all; `row` is its
 * element, and `actions` the part of it the actions are in. While it is
 * open, a touch anywhere else and anything scrolling close it, so that one
 * row at a time is open.
 */
export function useSwipeRow(width: number, row: React.RefObject<HTMLElement | null>, actions: React.RefObject<HTMLElement | null>): SwipeRow {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const touch = useRef<Touch | null>(null);
  /** When the last swipe was let go: the click the web view may make of it right then is not a tap. */
  const swipedAt = useRef<number | null>(null);
  const open = !dragging && offset < 0;

  const close = useCallback(() => setOffset(0), []);
  const reveal = useCallback(() => setOffset(-width), [width]);

  // Fewer actions than it was open for (the host is no longer over SSH): no wider than they are.
  useEffect(() => {
    setOffset((now) => (now < 0 && !touch.current ? -width : now));
  }, [width]);

  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (!row.current?.contains(event.target as Node)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", key);
    };
  }, [open, close, row]);

  const end = (event: React.PointerEvent, cancelled: boolean) => {
    const now = touch.current;
    if (!now || now.id !== event.pointerId) return;
    touch.current = null;
    if (!now.across) return;
    swipedAt.current = event.timeStamp;
    setDragging(false);
    // A touch taken away (the system's own gesture, a call coming in) leaves the row as it was.
    const at = swipeOffset(now.from, event.clientX - now.x, width);
    setOffset(cancelled ? now.from : swipeOpens(at, width, now.velocity) ? -width : 0);
  };

  return {
    offset,
    open,
    dragging,
    close,
    reveal,
    handlers: {
      onPointerDown: (event) => {
        swipedAt.current = null;
        if (width <= 0 || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
        // The left edge is the system's Back.
        if (event.clientX <= BACK_EDGE) return;
        touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: offset, across: false, lastX: event.clientX, lastAt: event.timeStamp, velocity: 0 };
      },
      onPointerMove: (event) => {
        const now = touch.current;
        if (!now || now.id !== event.pointerId) return;
        const dx = event.clientX - now.x;
        if (!now.across) {
          const axis = swipeAxis(dx, event.clientY - now.y);
          if (axis === null) return;
          // Scrolling, or to the right on a closed row: not a swipe, for the rest of this touch.
          if (axis === "along" || (now.from === 0 && dx > 0)) {
            touch.current = null;
            return;
          }
          now.across = true;
          setDragging(true);
          // The finger may leave the row; it still has it.
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            // No such pointer any more: the touch ends by itself.
          }
        }
        const elapsed = event.timeStamp - now.lastAt;
        if (elapsed > 0) now.velocity = (event.clientX - now.lastX) / elapsed;
        now.lastX = event.clientX;
        now.lastAt = event.timeStamp;
        setOffset(swipeOffset(now.from, dx, width));
      },
      onPointerUp: (event) => end(event, false),
      onPointerCancel: (event) => end(event, true),
      onClickCapture: (event) => {
        const inActions = actions.current?.contains(event.target as Node) ?? false;
        // Only the click of that same touch: one that comes later with no touch before it
        // (a screen reader's, a keyboard's) is a press of whatever it is on.
        const afterSwipe = swipedAt.current !== null && event.timeStamp - swipedAt.current < SWIPE_CLICK_MS;
        swipedAt.current = null;
        if (afterSwipe) {
          event.preventDefault();
          event.stopPropagation();
        } else if (offset < 0 && !inActions) {
          // A tap on an open row closes it and does nothing else.
          close();
          event.preventDefault();
          event.stopPropagation();
        }
      },
    },
  };
}
