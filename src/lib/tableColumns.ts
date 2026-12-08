import { useCallback, useSyncExternalStore } from "react";

const PREFIX = "elti.columns.";
export const MAX_COLUMN_WIDTH = 960;
const STEP = 10;

export interface ColumnPreference {
  width?: number;
  hidden?: boolean;
}

export type ColumnPreferences = Record<string, ColumnPreference>;

const cache = new Map<string, ColumnPreferences>();
const listeners = new Map<string, Set<() => void>>();

export function clampColumnWidth(width: number, min: number): number {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(min, Math.round(width)));
}

/** Width used by the table's minimum. Automatic flexible columns can shrink to their floor. */
export function columnFloor(fixed: number | undefined, width: number | undefined, min: number): number {
  return width === undefined ? Math.max(fixed ?? min, min) : clampColumnWidth(width, min);
}

export function widthForKey(key: string, width: number, min: number, large: boolean): number | undefined {
  if (key === "Home") return min;
  if (key === "End") return MAX_COLUMN_WIDTH;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const delta = (key === "ArrowLeft" ? -STEP : STEP) * (large ? 4 : 1);
    return clampColumnWidth(width + delta, min);
  }
  return undefined;
}

export function readColumnPreferences(table: string): ColumnPreferences {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PREFIX + table) ?? "null");
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).flatMap(([key, value]) => {
        if (value === null || typeof value !== "object") return [];
        const width = typeof value.width === "number" && Number.isFinite(value.width) ? value.width : undefined;
        const hidden = value.hidden === true;
        return width !== undefined || hidden ? [[key, { width, hidden }]] : [];
      }),
    );
  } catch {
    return {};
  }
}

export function writeColumnPreferences(table: string, preferences: ColumnPreferences): void {
  try {
    if (Object.keys(preferences).length === 0) localStorage.removeItem(PREFIX + table);
    else localStorage.setItem(PREFIX + table, JSON.stringify(preferences));
  } catch {
    // The change still applies to the current table when storage is unavailable.
  }
}

function currentPreferences(table: string): ColumnPreferences {
  const cached = cache.get(table);
  if (cached) return cached;
  const stored = readColumnPreferences(table);
  cache.set(table, stored);
  return stored;
}

/** Separate tabs can show copies of the same table in one window. */
export function useColumnPreferences(table: string) {
  const subscribe = useCallback((listener: () => void) => {
    let set = listeners.get(table);
    if (!set) listeners.set(table, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }, [table]);
  const preferences = useSyncExternalStore(subscribe, () => currentPreferences(table));
  const save = (update: (current: ColumnPreferences) => ColumnPreferences) => {
    const next = update(currentPreferences(table));
    cache.set(table, next);
    writeColumnPreferences(table, next);
    for (const listener of listeners.get(table) ?? []) listener();
  };
  return [preferences, save] as const;
}
