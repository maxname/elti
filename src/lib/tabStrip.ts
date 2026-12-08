// The arithmetic of the tab strip: what is out of sight when the tabs no
// longer fit, how far to scroll to bring one into view, where a dragged tab
// lands, and which tab comes next. Numbers in, numbers out: the strip
// (src/components/TabStrip.tsx) measures and draws.

/** A tab is never narrower than this; past it the strip scrolls (styles.css, `.tab`). */
export const TAB_MIN_WIDTH = 90;
/** From this many tabs the list of all tabs has a search field. */
export const TAB_SEARCH_FROM = 10;
/** A press becomes a drag once the pointer has gone this far. */
export const DRAG_SLOP = 5;
/** A click of an arrow scrolls this share of what is in view. */
const PAGE = 0.8;

/** What a scroller says of itself: `scrollLeft`, `clientWidth`, `scrollWidth`. */
export interface Scroll {
  readonly left: number;
  readonly view: number;
  readonly width: number;
}

/** Whether tabs are out of sight, and on which side. A pixel of rounding is not a tab. */
export function overflowOf({ left, view, width }: Scroll): { overflows: boolean; before: boolean; after: boolean } {
  const most = Math.max(0, width - view);
  return { overflows: most > 1, before: left > 1, after: left < most - 1 };
}

/** `left` held to what the scroller can show. */
export function clampScroll(left: number, { view, width }: Pick<Scroll, "view" | "width">): number {
  return Math.min(Math.max(0, left), Math.max(0, width - view));
}

/**
 * Where to scroll so that what lies from `start` to `start + size` is all in
 * view: nowhere when it already is, otherwise by the least that shows it.
 * Something wider than the view shows its start.
 */
export function scrollToShow(scroll: Scroll, start: number, size: number): number {
  const end = start + size;
  let left = scroll.left;
  if (end > left + scroll.view) left = end - scroll.view;
  if (start < left) left = start;
  return clampScroll(left, scroll);
}

/** Where an arrow of the strip scrolls to: most of a view further, `by` being -1 or 1. */
export function scrollPage(scroll: Scroll, by: -1 | 1): number {
  return clampScroll(scroll.left + by * Math.round(scroll.view * PAGE), scroll);
}

/** `list` with the item at `from` moved to `to`; the same list when nothing moves. */
export function moved<T>(list: readonly T[], from: number, to: number): readonly T[] {
  const last = list.length - 1;
  const target = Math.min(Math.max(0, to), last);
  if (from < 0 || from > last || from === target) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

/**
 * The place the pointer at `x` is over, among tabs that lie from `left` to
 * `right` each, in order: the first whose right edge is past it. Before the
 * first is the first, past the last is the last.
 */
export function placeAt(x: number, tabs: readonly { left: number; right: number }[]): number {
  const at = tabs.findIndex((tab) => x < tab.right);
  return at < 0 ? tabs.length - 1 : at;
}

/** The one `by` places on from `current` in `ids`, round the ends; `current` when there is nowhere to go. */
export function stepped<T>(ids: readonly T[], current: T, by: number): T {
  if (ids.length === 0) return current;
  const at = Math.max(0, ids.indexOf(current));
  return ids[(((at + by) % ids.length) + ids.length) % ids.length];
}

/** The tabs whose name has every word of `query`, in any order and any case; all of them for an empty query. */
export function matching<T extends { label: string }>(tabs: readonly T[], query: string): T[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...tabs];
  return tabs.filter((tab) => {
    const label = tab.label.toLocaleLowerCase();
    return words.every((word) => label.includes(word));
  });
}
