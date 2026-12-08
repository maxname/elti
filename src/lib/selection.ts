// Several rows of a list selected at once: what a click with Shift or with
// Cmd/Ctrl does, what Shift with an arrow does, and what is left when rows
// go away. The list keeps one of these; the rules are here so that every
// list that takes several rows follows the same ones (docs/ui-rules.md §8).

export interface Selection {
  /** Every selected row. */
  picked: ReadonlySet<string>;
  /** The row the keyboard is on: arrows move from it, the menu key opens at it. */
  cursor: string | null;
  /** Where a range starts: the last row chosen without Shift. */
  anchor: string | null;
}

export const NO_SELECTION: Selection = { picked: new Set(), cursor: null, anchor: null };

/** One row, alone. */
export function selectOne(id: string | null): Selection {
  return id === null ? NO_SELECTION : { picked: new Set([id]), cursor: id, anchor: id };
}

/** Adds the row to the selection, or takes it out: a click with Cmd or Ctrl. */
export function toggleRow(selection: Selection, id: string): Selection {
  const picked = new Set(selection.picked);
  if (!picked.delete(id)) picked.add(id);
  return { picked, cursor: id, anchor: id };
}

/**
 * Everything from where the range starts to `id`, in the order of `ids`: a
 * click with Shift, or Shift with an arrow. The start stays where it was, so
 * that the range can grow, shrink and turn round it.
 */
export function selectRange(selection: Selection, ids: readonly string[], id: string): Selection {
  const start = selection.anchor !== null && ids.includes(selection.anchor) ? selection.anchor : (selection.cursor ?? id);
  const a = ids.indexOf(start);
  const b = ids.indexOf(id);
  if (a < 0 || b < 0) return selectOne(id);
  return { picked: new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1)), cursor: id, anchor: start };
}

/** Every row shown. */
export function selectAll(selection: Selection, ids: readonly string[]): Selection {
  if (ids.length === 0) return NO_SELECTION;
  const cursor = selection.cursor !== null && ids.includes(selection.cursor) ? selection.cursor : ids[0];
  return { picked: new Set(ids), cursor, anchor: selection.anchor !== null && ids.includes(selection.anchor) ? selection.anchor : cursor };
}

/**
 * The selection without the rows that are no longer shown (filtered away,
 * folded, deleted). The same object when nothing went, so that a state holding
 * it does not change.
 */
export function keepShown(selection: Selection, ids: readonly string[]): Selection {
  const shown = new Set(ids);
  const picked = [...selection.picked].filter((id) => shown.has(id));
  const cursor = selection.cursor !== null && shown.has(selection.cursor) ? selection.cursor : (picked[0] ?? null);
  const anchor = selection.anchor !== null && shown.has(selection.anchor) ? selection.anchor : cursor;
  if (picked.length === selection.picked.size && cursor === selection.cursor && anchor === selection.anchor) return selection;
  return { picked: new Set(picked), cursor, anchor };
}

/** The selected rows in the order the list shows them. */
export function inOrder(selection: Selection, ids: readonly string[]): string[] {
  return ids.filter((id) => selection.picked.has(id));
}
