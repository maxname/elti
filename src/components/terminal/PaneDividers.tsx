// The lines between the panes of a split tab, which can be moved: dragged,
// or with the arrow keys once one has the keyboard. The terminals keep their
// size while a line moves and fit once, when it stops. A double click (or
// Enter) shares the split's room out equally again.

import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { holdPanes } from "../../lib/paneMotion";
import { enumerate } from "../../lib/i18n";
import { type PaneLayout, type TerminalPane, paneTitle, resizeLayout, sharesOf, splitAt, useStore } from "../../lib/store";
import { cx } from "../ui";
import { type Divider, layoutDividers, minExtent, moveDivider } from "./layout";

/** How far an arrow key moves a line, in px; with Shift, further. */
const STEP = 16;
const BIG_STEP = 64;
/** How long after the last arrow key the terminals fit. */
const KEYS_SETTLE_MS = 200;
/** How wide the line is to the pointer, in px; what is drawn stays the 1 px line. */
const GRIP = 7;

/** As a CSS length, a fraction of the tab's room. */
function share(fraction: number): string {
  return `${fraction * 100}%`;
}

export function PaneDividers({
  tabId,
  layout,
  panes,
  room,
  grip = GRIP,
  onPreview,
}: {
  tabId: string;
  /** The layout as drawn: the tab's, or the one a drag has got to. */
  layout: PaneLayout;
  panes: readonly TerminalPane[];
  /** The element the panes are laid out in. */
  room: RefObject<HTMLElement | null>;
  /** How wide a line is to the pointer, in px: wider where the pointer is a finger (a tablet). */
  grip?: number;
  /** The layout to draw while a line is being dragged; `null` once it is let go. */
  onPreview(layout: PaneLayout | null): void;
}) {
  const resizeSplit = useStore((s) => s.resizeSplit);
  const { t } = useTranslation();
  const [dragging, setDragging] = useState<string | null>(null);
  const drag = useRef<{ key: string; path: number[]; grab: number; sizes: number[] | null; release(): void; unlisten(): void } | null>(null);
  const keys = useRef<{ release(): void; timer: number } | null>(null);
  /** A line, by where it is and the panes on each side of it. */
  const keyOf = (divider: Divider) => `${divider.path.join(".")}:${divider.index}:${divider.before.join(",")}|${divider.after.join(",")}`;

  /**
   * The drag is over: the tab keeps where the line got to (unless `keep` is
   * false), and the terminals fit once, now that it has stopped.
   */
  const finishDrag = (keep: boolean) => {
    const now = drag.current;
    if (!now) return;
    drag.current = null;
    now.unlisten();
    if (keep && now.sizes) resizeSplit(tabId, now.path, now.sizes);
    onPreview(null);
    setDragging(null);
    now.release();
  };
  const finish = useRef(finishDrag);
  finish.current = finishDrag;

  // A line that goes while it is dragged (a pane beside it closed) ends the drag where the tab is.
  const lines = layoutDividers(layout).map((divider) => keyOf(divider));
  const linesKey = lines.join(" ");
  useEffect(() => {
    if (drag.current && !linesKey.split(" ").includes(drag.current.key)) finish.current(false);
  }, [linesKey]);

  // Whatever holds the terminals still is let go with the tab.
  useEffect(
    () => () => {
      drag.current?.unlisten();
      drag.current?.release();
      if (keys.current) {
        clearTimeout(keys.current.timer);
        keys.current.release();
      }
    },
    [],
  );

  const names = (ids: string[]) => enumerate(ids.map((id) => paneTitle(panes.find((pane) => pane.id === id) ?? ({ title: "" } as TerminalPane))));

  /** The divider's split, how long it is in px, and where a point of the window falls along it (0 to 1). */
  const measure = (divider: Divider, base: PaneLayout = layout) => {
    const split = splitAt(base, divider.path);
    const box = room.current?.getBoundingClientRect();
    if (!split || !box) return null;
    const across = divider.direction === "right";
    const from = across ? divider.room.left : divider.room.top;
    const span = across ? divider.room.right - divider.room.left : divider.room.bottom - divider.room.top;
    const length = span * (across ? box.width : box.height);
    const along = (x: number, y: number) => ((across ? (x - box.left) / box.width : (y - box.top) / box.height) - from) / span;
    // Where the line is now, from the split's shares rather than as drawn: keys may come faster than frames.
    const here = sharesOf(split)
      .slice(0, divider.index)
      .reduce((sum, part) => sum + part, 0);
    return { split, length, along, here };
  };

  /** The layout the tab keeps now, which a run of keys has already changed. */
  const kept = () => {
    const tab = useStore.getState().tabs.find((t) => t.id === tabId);
    return tab?.kind === "terminal" ? tab.layout : layout;
  };

  const apply = (divider: Divider, to: number, commit: boolean) => {
    const base = commit ? kept() : layout;
    const measured = measure(divider, base);
    if (!measured) return null;
    const sizes = moveDivider(measured.split, divider.index, to, measured.length);
    if (commit) resizeSplit(tabId, divider.path, sizes);
    else onPreview(resizeLayout(base, divider.path, sizes));
    return sizes;
  };

  const onPointerDown = (divider: Divider, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const measured = measure(divider);
    if (!measured) return;
    // The keyboard stays in the terminal it was in.
    event.preventDefault();
    try {
      // The line follows the pointer even off its narrow grip.
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser no longer knows: the drag still follows it while it is over the line.
    }
    finish.current(false);
    // Let go anywhere, even where the line does not hear it (the pointer could not be captured), the drag ends.
    const end = () => finish.current(true);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    drag.current = {
      key: keyOf(divider),
      path: divider.path,
      grab: measured.along(event.clientX, event.clientY) - measured.here,
      sizes: null,
      release: holdPanes(),
      unlisten: () => {
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
      },
    };
    setDragging(keyOf(divider));
  };

  const onPointerMove = (divider: Divider, event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || now.key !== keyOf(divider)) return;
    const measured = measure(divider);
    if (!measured) return;
    // Where it got to last is kept, should the room be gone for a moment.
    const sizes = apply(divider, measured.along(event.clientX, event.clientY) - now.grab, false);
    if (sizes) now.sizes = sizes;
  };

  const onPointerEnd = (divider: Divider) => {
    if (drag.current?.key === keyOf(divider)) finish.current(true);
  };

  const onKeyDown = (divider: Divider, event: KeyboardEvent<HTMLDivElement>) => {
    const across = divider.direction === "right";
    const back = across ? "ArrowLeft" : "ArrowUp";
    const forth = across ? "ArrowRight" : "ArrowDown";
    const measured = measure(divider, kept());
    if (!measured) return;
    let to: number | null = null;
    if (event.key === back || event.key === forth) {
      const step = (event.shiftKey ? BIG_STEP : STEP) / Math.max(1, measured.length);
      to = measured.here + (event.key === forth ? step : -step);
    } else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = 1;
    else if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    // A run of keys moves the line as often as it likes; the terminals fit once it rests.
    if (keys.current) clearTimeout(keys.current.timer);
    const release = keys.current?.release ?? holdPanes();
    keys.current = {
      release,
      timer: window.setTimeout(() => {
        keys.current = null;
        release();
      }, KEYS_SETTLE_MS),
    };
    if (to === null) resizeSplit(tabId, divider.path, undefined);
    else apply(divider, to, true);
  };

  return (
    <>
      {layoutDividers(layout).map((divider) => {
        const key = keyOf(divider);
        const split = splitAt(layout, divider.path);
        const shares = split ? sharesOf(split) : [];
        const pair = (shares[divider.index - 1] ?? 0) + (shares[divider.index] ?? 0);
        const across = divider.direction === "right";
        const length = across ? divider.room.right - divider.room.left : divider.room.bottom - divider.room.top;
        const before = names(divider.before);
        const after = names(divider.after);
        // What the parts beside it need, as a share of the pair, for the value it reports.
        const box = room.current?.getBoundingClientRect();
        const px = box ? length * pair * (across ? box.width : box.height) : 0;
        const least = split && px > 0 ? Math.min(50, (minExtent(split.parts[divider.index - 1], divider.direction) / px) * 100) : 0;
        const most = split && px > 0 ? Math.max(50, 100 - (minExtent(split.parts[divider.index], divider.direction) / px) * 100) : 100;
        return (
          <div
            key={key}
            role="separator"
            tabIndex={0}
            aria-orientation={across ? "vertical" : "horizontal"}
            aria-label={t("terminal.split.divider", { before, after })}
            aria-valuemin={Math.round(least)}
            aria-valuemax={Math.round(most)}
            aria-valuenow={pair > 0 ? Math.round(((shares[divider.index - 1] ?? 0) / pair) * 100) : 50}
            title={t("terminal.split.dividerHint")}
            data-dragging={dragging === key || undefined}
            className={cx("group absolute z-10 touch-none outline-none", across ? "cursor-col-resize" : "cursor-row-resize")}
            style={
              across
                ? {
                    left: `calc(${share(divider.at)} - ${(grip - 1) / 2}px)`,
                    width: grip,
                    top: share(divider.room.top),
                    height: share(divider.room.bottom - divider.room.top),
                  }
                : {
                    top: `calc(${share(divider.at)} - ${(grip - 1) / 2}px)`,
                    height: grip,
                    left: share(divider.room.left),
                    width: share(divider.room.right - divider.room.left),
                  }
            }
            onPointerDown={(event) => onPointerDown(divider, event)}
            onPointerMove={(event) => onPointerMove(divider, event)}
            onPointerUp={() => onPointerEnd(divider)}
            onPointerCancel={() => onPointerEnd(divider)}
            onLostPointerCapture={() => onPointerEnd(divider)}
            onDoubleClick={() => resizeSplit(tabId, divider.path, undefined)}
            onKeyDown={(event) => onKeyDown(divider, event)}
          >
            {/* The line it moves, in the accent while it has the keyboard or is being dragged. */}
            <span
              aria-hidden
              className={cx(
                "pointer-events-none absolute bg-accent opacity-0 group-focus-visible:opacity-100 group-data-[dragging]:opacity-100",
                across ? "inset-y-0 w-[2px]" : "inset-x-0 h-[2px]",
              )}
              style={across ? { left: (grip - 2) / 2 } : { top: (grip - 2) / 2 }}
            />
          </div>
        );
      })}
    </>
  );
}
