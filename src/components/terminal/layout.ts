// Which pane is where in a split terminal tab, and which pane the keyboard
// moves to.

import { type PaneLayout, type TerminalTab, layoutOrder } from "../../lib/store";

/** The pane `by` places after `from` in reading order, round the end. */
export function stepPane(tab: TerminalTab, from: string, by: 1 | -1): string {
  const order = layoutOrder(tab.layout);
  const at = order.indexOf(from);
  if (at < 0) return order[0];
  return order[(at + by + order.length) % order.length];
}

export type PaneDirection = "left" | "right" | "up" | "down";

/** Where a pane is in its tab, as fractions of the tab's room: 0 to 1 across and down. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const EPSILON = 1e-6;

/**
 * Where each pane of a layout is: the parts of a split share its room
 * equally, side by side or one above the other. In reading order.
 */
export function layoutBoxes(layout: PaneLayout, room: Box = { left: 0, top: 0, right: 1, bottom: 1 }): Map<string, Box> {
  if ("pane" in layout) return new Map([[layout.pane, room]]);
  const out = new Map<string, Box>();
  const count = layout.parts.length;
  layout.parts.forEach((part, index) => {
    const share =
      layout.split === "right"
        ? { ...room, left: room.left + ((room.right - room.left) * index) / count, right: room.left + ((room.right - room.left) * (index + 1)) / count }
        : { ...room, top: room.top + ((room.bottom - room.top) * index) / count, bottom: room.top + ((room.bottom - room.top) * (index + 1)) / count };
    for (const [id, box] of layoutBoxes(part, share)) out.set(id, box);
  });
  return out;
}

/**
 * The pane next to `from` in direction `direction`: of the panes wholly that
 * way and alongside it, the nearest; of those as near, the one sharing the
 * most of its edge, then the first in reading order. `null` when there is
 * none that way.
 */
export function paneToward(boxes: ReadonlyMap<string, Box>, from: string, direction: PaneDirection): string | null {
  const here = boxes.get(from);
  if (!here) return null;
  const across = direction === "left" || direction === "right";
  let best: { id: string; overlap: number; distance: number } | null = null;
  for (const [id, box] of boxes) {
    if (id === from) continue;
    const distance =
      direction === "left"
        ? here.left - box.right
        : direction === "right"
          ? box.left - here.right
          : direction === "up"
            ? here.top - box.bottom
            : box.top - here.bottom;
    if (distance < -EPSILON) continue;
    const overlap = across
      ? Math.min(here.bottom, box.bottom) - Math.max(here.top, box.top)
      : Math.min(here.right, box.right) - Math.max(here.left, box.left);
    if (overlap <= EPSILON) continue;
    const nearer = !best || distance < best.distance - EPSILON;
    const asNear = best && Math.abs(distance - best.distance) <= EPSILON;
    if (nearer || (asNear && overlap > best!.overlap + EPSILON)) best = { id, overlap, distance };
  }
  return best?.id ?? null;
}

/** What a key asks of the panes of the tab in front. */
export type PaneShortcut = "splitRight" | "splitDown" | PaneDirection | "next" | "previous";

const ARROWS: Record<string, PaneDirection> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

/**
 * The keys of a split terminal. On a Mac, as in other Mac terminals: ⌘D
 * splits right and ⇧⌘D down, ⌥⌘ with an arrow moves to the pane that way,
 * ⌘] and ⌘[ to the next and previous one. Elsewhere, where Ctrl alone
 * belongs to the shell: Ctrl+Shift+E splits right and Ctrl+Shift+O down,
 * Ctrl+Alt with an arrow moves.
 */
export function paneShortcut(
  event: Pick<KeyboardEvent, "code" | "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean,
): PaneShortcut | null {
  const { code, metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift } = event;
  if (mac) {
    if (!meta || ctrl) return null;
    if (code === "KeyD" && !alt) return shift ? "splitDown" : "splitRight";
    if (alt && !shift && ARROWS[event.key]) return ARROWS[event.key];
    if (!alt && !shift && code === "BracketRight") return "next";
    if (!alt && !shift && code === "BracketLeft") return "previous";
    return null;
  }
  if (!ctrl || meta) return null;
  if (shift && !alt && code === "KeyE") return "splitRight";
  if (shift && !alt && code === "KeyO") return "splitDown";
  if (alt && !shift && ARROWS[event.key]) return ARROWS[event.key];
  return null;
}
