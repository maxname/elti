// Which pane is where in a split terminal tab, and which pane the keyboard
// moves to.

import { type PaneLayout, type PaneSplit, type SplitDirection, type TerminalTab, layoutOrder, sharesOf } from "../../lib/store";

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

/** The rooms of a split's parts within the split's room, by their shares. */
function partRooms(split: PaneSplit, room: Box): Box[] {
  const shares = sharesOf(split);
  const across = split.split === "right";
  const start = across ? room.left : room.top;
  const length = across ? room.right - room.left : room.bottom - room.top;
  let at = start;
  return shares.map((share, index) => {
    const from = at;
    // The last part ends exactly where the room does, whatever the rounding.
    const to = index === shares.length - 1 ? start + length : at + share * length;
    at = to;
    return across ? { ...room, left: from, right: to } : { ...room, top: from, bottom: to };
  });
}

/**
 * Where each pane of a layout is: the parts of a split share its room by
 * their shares, side by side or one above the other. In reading order.
 */
export function layoutBoxes(layout: PaneLayout, room: Box = { left: 0, top: 0, right: 1, bottom: 1 }): Map<string, Box> {
  if ("pane" in layout) return new Map([[layout.pane, room]]);
  const out = new Map<string, Box>();
  const rooms = partRooms(layout, room);
  layout.parts.forEach((part, index) => {
    for (const [id, box] of layoutBoxes(part, rooms[index])) out.set(id, box);
  });
  return out;
}

/** A line between two parts of a split, which can be moved. */
export interface Divider {
  /** The split it is in: indices into `parts` from the top of the layout. */
  path: number[];
  /** It lies before part `index` of the split, after part `index - 1`. */
  index: number;
  direction: SplitDirection;
  /** The split's room, as fractions of the tab's. */
  room: Box;
  /** Where it lies across the tab (a fraction of its width for a split right, of its height for one down). */
  at: number;
  /** The panes before and after it, in reading order. */
  before: string[];
  after: string[];
}

/** Every line that parts two panes of a layout, outer splits first. */
export function layoutDividers(layout: PaneLayout, room: Box = { left: 0, top: 0, right: 1, bottom: 1 }, path: number[] = []): Divider[] {
  if ("pane" in layout) return [];
  const rooms = partRooms(layout, room);
  const out: Divider[] = [];
  for (let index = 1; index < layout.parts.length; index += 1) {
    out.push({
      path,
      index,
      direction: layout.split,
      room,
      at: layout.split === "right" ? rooms[index].left : rooms[index].top,
      before: layoutOrder(layout.parts[index - 1]),
      after: layoutOrder(layout.parts[index]),
    });
  }
  layout.parts.forEach((part, index) => out.push(...layoutDividers(part, rooms[index], [...path, index])));
  return out;
}

/** The least a pane may be, in px: room for its header and a few lines, or for a few words across. */
export const MIN_PANE = { width: 160, height: 96 };

/**
 * The least room `layout` needs along a split's direction, in px: one pane
 * its minimum, parts side by side the sum of theirs, parts the other way
 * the largest of theirs.
 */
export function minExtent(layout: PaneLayout, direction: SplitDirection): number {
  if ("pane" in layout) return direction === "right" ? MIN_PANE.width : MIN_PANE.height;
  const each = layout.parts.map((part) => minExtent(part, direction));
  return layout.split === direction ? each.reduce((sum, size) => sum + size, 0) : Math.max(...each);
}

/**
 * The shares of `split`'s parts with divider `index` moved to `to` (a
 * fraction of the split's room, from its start), `length` px long. Only the
 * two parts beside the divider change; neither gets less than it needs
 * (`minExtent`). When the two together have less room than that, they share
 * it in proportion to what they need.
 */
export function moveDivider(split: PaneSplit, index: number, to: number, length: number): number[] {
  const shares = sharesOf(split);
  if (index < 1 || index >= shares.length || !(length > 0)) return shares;
  const start = shares.slice(0, index - 1).reduce((sum, share) => sum + share, 0);
  const pair = shares[index - 1] + shares[index];
  const needBefore = minExtent(split.parts[index - 1], split.split) / length;
  const needAfter = minExtent(split.parts[index], split.split) / length;
  let before: number;
  if (needBefore + needAfter > pair) before = (pair * needBefore) / (needBefore + needAfter);
  else before = Math.min(pair - needAfter, Math.max(needBefore, to - start));
  const out = [...shares];
  out[index - 1] = before;
  out[index] = pair - before;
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
