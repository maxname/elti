// How a table orders its rows when a column header is clicked: the first
// click sorts by that column ascending, the second descending, the third
// gives the table its own order back (docs/ui-rules.md §8). The choice is
// kept per table in this window's storage, shared by every copy of the table.

import { useCallback, useSyncExternalStore } from "react";

import { locale } from "./i18n";

/**
 * What a row is ordered by in a column: text (compared as words, numbers in
 * it as numbers), a number (a size in bytes, a time in milliseconds, a rank),
 * or several of these compared in turn. Nothing (`null`, `undefined`, "")
 * goes after everything, whichever way the column is sorted.
 */
export type SortValue = string | number | boolean | null | undefined | readonly SortValue[];

export type SortDirection = "ascending" | "descending";

export interface SortOrder<K extends string = string> {
  column: K;
  direction: SortDirection;
}

// ---- comparing -------------------------------------------------------------

const collators = new Map<string, Intl.Collator>();

/**
 * Text in the language's order: "web-2" before "web-10", "ёж" among the
 * "е" words in Russian, Chinese by pinyin. Case and accents decide only
 * between words that are otherwise the same.
 */
export function collator(at: string = locale()): Intl.Collator {
  let made = collators.get(at);
  if (!made) {
    made = new Intl.Collator(at, { numeric: true, usage: "sort" });
    collators.set(at, made);
  }
  return made;
}

function missing(value: SortValue): boolean {
  return value === null || value === undefined || value === "" || (typeof value === "number" && Number.isNaN(value));
}

/** Compares two values ascending; nothing goes last. */
export function compareValues(a: SortValue, b: SortValue, at: string = locale()): number {
  if (missing(a) || missing(b)) return Number(missing(a)) - Number(missing(b));
  if (Array.isArray(a) || Array.isArray(b)) {
    const left: readonly SortValue[] = Array.isArray(a) ? a : [a];
    const right: readonly SortValue[] = Array.isArray(b) ? b : [b];
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const order = compareValues(left[i], right[i], at);
      if (order !== 0) return order;
    }
    return 0;
  }
  if (typeof a === "string" && typeof b === "string") return collator(at).compare(a, b);
  if (typeof a !== "string" && typeof b !== "string") return Number(a) - Number(b);
  // A number before text, as Finder puts "2" before "a".
  return typeof a === "string" ? 1 : -1;
}

/** Text compared as `collator` compares it: for a list sorted in code, not in a table. */
export function compareText(a: string, b: string): number {
  return collator().compare(a, b);
}

/** How a table finds the value of a row in each column it can be sorted by. */
export type SortKeys<K extends string, T> = Partial<Record<K, (row: T) => SortValue>>;

/**
 * `rows` in `order`; rows alike in that column keep the table's own order
 * (`fallback`, or the order they came in). Nothing goes last either way.
 */
export function sortRows<K extends string, T>(
  rows: readonly T[],
  order: SortOrder<K> | null,
  keys: SortKeys<K, T>,
  fallback: SortOrder<K> | null = null,
): T[] {
  const by = order ? keys[order.column] : undefined;
  const then = fallback && fallback.column !== order?.column ? keys[fallback.column] : undefined;
  if (!order || !by) return [...rows];
  const at = locale();
  const sign = order.direction === "ascending" ? 1 : -1;
  const values = rows.map((row, index) => ({ row, index, value: by(row), then: then?.(row) }));
  values.sort((a, b) => {
    const gone = Number(missing(a.value)) - Number(missing(b.value));
    if (gone !== 0) return gone;
    const first = sign * compareValues(a.value, b.value, at);
    if (first !== 0) return first;
    if (then && fallback) {
      const second = (fallback.direction === "ascending" ? 1 : -1) * compareValues(a.then, b.then, at);
      if (second !== 0) return second;
    }
    return a.index - b.index;
  });
  return values.map((v) => v.row);
}

/** The order after a click on `column`: ascending, then descending, then the table's own. */
export function nextOrder<K extends string>(current: SortOrder<K> | null, column: K, fallback: SortOrder<K> | null): SortOrder<K> | null {
  if (current?.column !== column) return { column, direction: "ascending" };
  if (current.direction === "ascending") return { column, direction: "descending" };
  return fallback;
}

// ---- remembering -----------------------------------------------------------

const PREFIX = "elti.sort.";
const listeners = new Map<string, Set<() => void>>();
/** What was read or set, so that every render reads the same object. */
const cache = new Map<string, SortOrder | null>();

function read(table: string): SortOrder | null {
  if (cache.has(table)) return cache.get(table)!;
  let order: SortOrder | null = null;
  try {
    const raw = localStorage.getItem(PREFIX + table);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as SortOrder).column === "string" &&
      ((parsed as SortOrder).direction === "ascending" || (parsed as SortOrder).direction === "descending")
    ) {
      order = { column: (parsed as SortOrder).column, direction: (parsed as SortOrder).direction };
    }
  } catch {
    // No storage, or something else in it: the table's own order.
  }
  cache.set(table, order);
  return order;
}

function write(table: string, order: SortOrder | null) {
  cache.set(table, order);
  try {
    if (order) localStorage.setItem(PREFIX + table, JSON.stringify(order));
    else localStorage.removeItem(PREFIX + table);
  } catch {
    // Not kept, but still used while the window is open.
  }
  for (const listener of listeners.get(table) ?? []) listener();
}

/** Forgets what was read, for tests that change the storage under it. */
export function forgetSortOrders() {
  cache.clear();
}

export interface TableSort<K extends string> {
  /** The order the rows are in; `null` is the table's own order, with no arrow. */
  order: SortOrder<K> | null;
  /** The column's key when the table can be sorted by it. */
  keyOf(column: object): K | undefined;
  /** A click on a column's header. */
  toggle(column: K): void;
}

/**
 * The order of table `table`, whose columns are `columns` and which can be
 * sorted by the columns in `sortable`. `fallback` is the table's own order:
 * `null` where it has one of its own (hosts in the order they were made).
 */
export function useTableSort<K extends string>(
  table: string,
  columns: Record<K, object>,
  sortable: readonly K[],
  fallback: SortOrder<K> | null = null,
): TableSort<K> {
  const subscribe = useCallback(
    (listener: () => void) => {
      let set = listeners.get(table);
      if (!set) listeners.set(table, (set = new Set()));
      set.add(listener);
      return () => set.delete(listener);
    },
    [table],
  );
  const stored = useSyncExternalStore(subscribe, () => read(table));
  // A column this table no longer has (or never had) is no order.
  const order = stored && (sortable as readonly string[]).includes(stored.column) ? (stored as SortOrder<K>) : fallback;
  const keyOf = (column: object): K | undefined => {
    const key = (Object.keys(columns) as K[]).find((k) => columns[k] === column);
    return key !== undefined && sortable.includes(key) ? key : undefined;
  };
  const toggle = (column: K) => {
    const next = nextOrder(order, column, fallback);
    write(table, next && fallback && next.column === fallback.column && next.direction === fallback.direction ? null : next);
  };
  return { order, keyOf, toggle };
}
