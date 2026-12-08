// What a context menu is made of, and where it goes. The menu itself is
// src/components/ContextMenu.tsx; a view builds the actions of a row once and
// hands the same ones to its inspector and to the menu, so that both do the
// same thing (docs/ui-rules.md, section 9, "Контекстное меню").

/** One thing that can be done with a row, a tab or a terminal. */
export interface MenuAction {
  id: string;
  /** In Title Case, with "…" when it asks before it does anything. */
  label: string;
  run(): void;
  /** The keys that do the same, as the row shows them: "↵", "Ctrl+Shift+C". */
  keys?: string;
  /** Listed but grey: it cannot be done now. */
  disabled?: boolean;
  /** When set, the action is a checkbox in the menu. */
  checked?: boolean;
  /** It destroys something: written in red. */
  danger?: boolean;
}

/** A rule between two groups of actions. */
export const SEPARATOR = "separator" as const;

/** What a view lists; the falsy ones are left out, so that `condition && action` reads well. */
export type MenuEntry = MenuAction | typeof SEPARATOR | null | undefined | false;

/** Where a menu opens: where the pointer was, or at an element (a row, a tab) when the keyboard asked. */
export type MenuPlace = { x: number; y: number } | Element;

/**
 * The entries a menu shows: without the left-out ones, without a rule at
 * either end and without two rules in a row.
 */
export function menuItems(entries: readonly MenuEntry[]): (MenuAction | typeof SEPARATOR)[] {
  const out: (MenuAction | typeof SEPARATOR)[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if (entry === SEPARATOR && (out.length === 0 || out[out.length - 1] === SEPARATOR)) continue;
    out.push(entry);
  }
  while (out[out.length - 1] === SEPARATOR) out.pop();
  return out;
}

/** The action after `from` (before, with `by` −1) that can be chosen, going round; −1 when none can. */
export function nextAction(items: readonly (MenuAction | typeof SEPARATOR)[], from: number, by: 1 | -1): number {
  for (let step = 1; step <= items.length; step++) {
    const at = (((from + by * step) % items.length) + items.length) % items.length;
    const item = items[at];
    if (item !== SEPARATOR && !item.disabled) return at;
  }
  return -1;
}

/** The first action from `from` on, going round, whose label starts with `letter`; −1 when none does. */
export function actionByLetter(items: readonly (MenuAction | typeof SEPARATOR)[], from: number, letter: string): number {
  const wanted = letter.toLocaleLowerCase();
  for (let step = 1; step <= items.length; step++) {
    const at = (from + step) % items.length;
    const item = items[at];
    if (item !== SEPARATOR && !item.disabled && item.label.toLocaleLowerCase().startsWith(wanted)) return at;
  }
  return -1;
}

/** The menu keeps this far from the edges of the window. */
export const MENU_MARGIN = 4;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where a menu of `size` goes in a window of `view`.
 *
 * At a point (the pointer): its corner on the point, opening right and down;
 * with no room on the right it opens to the left of the point, with none
 * below, upwards. At a box (the row the keyboard is on): under it, or above
 * when there is no room under. Either way it ends up whole inside the
 * window; a menu taller than the window starts at the top and scrolls
 * (`height` is what it may take).
 */
export function placeMenu(
  at: { x: number; y: number } | Box,
  size: { width: number; height: number },
  view: { width: number; height: number },
): { left: number; top: number; height: number } {
  const room = { width: view.width - 2 * MENU_MARGIN, height: view.height - 2 * MENU_MARGIN };
  const height = Math.min(size.height, Math.max(0, room.height));
  const point = "x" in at;
  const x = point ? at.x : at.left;
  const below = point ? at.y : at.bottom;
  const above = point ? at.y : at.top;
  let left = x + size.width <= view.width - MENU_MARGIN ? x : point ? x - size.width : view.width - MENU_MARGIN - size.width;
  let top = below + height <= view.height - MENU_MARGIN ? below : above - height;
  left = Math.max(MENU_MARGIN, Math.min(left, view.width - MENU_MARGIN - size.width));
  top = Math.max(MENU_MARGIN, Math.min(top, view.height - MENU_MARGIN - height));
  return { left, top, height };
}

/** How long a finger rests on a row before its menu opens. */
export const LONG_PRESS_MS = 500;
/** A finger that moved this far is scrolling, not pressing. */
export const LONG_PRESS_SLOP = 10;

/** Whether a key asks for the context menu: the menu key, or Shift+F10 (`listMenu` in ./shortcuts.ts, where the site lists it). */
export function isMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}
