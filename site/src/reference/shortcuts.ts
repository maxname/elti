// The keyboard shortcuts the docs list, from the app's own catalogue of them
// (src/lib/shortcuts.ts) and what the app's catalogues say each one does
// (`shortcuts` in src/locales).

import * as app from "../../../src/lib/shortcuts.ts";
import { type Tree, text } from "./repo.ts";

/** What the docs need of src/lib/shortcuts.ts: the module itself, or another version of it. */
export type ShortcutsModule = Pick<typeof app, "SHORTCUTS" | "SHORTCUT_GROUPS" | "chordKeys">;

export interface ShortcutRow {
  id: string;
  /** Each chord that does it, as keys to show: [["⌘", "K"]]. */
  chords: string[][];
  text: string;
}

export interface ShortcutGroupRows {
  group: string;
  title: string;
  rows: ShortcutRow[];
}

/** The shortcuts of a platform by group, in the order of the catalogue; those it has none of are left out. */
export function shortcutGroups(catalogue: Tree, mac: boolean, module: ShortcutsModule = app): ShortcutGroupRows[] {
  const all = module.SHORTCUTS as Record<string, app.Shortcut>;
  return module.SHORTCUT_GROUPS.map((group) => ({
    group,
    title: text(catalogue, `shortcuts.groups.${group}`) ?? group,
    rows: Object.entries(all)
      .filter(([, shortcut]) => shortcut.group === group)
      .map(([id, shortcut]) => ({
        id,
        chords: (mac ? shortcut.mac : shortcut.other).map((chord) => module.chordKeys(chord, mac)),
        text: text(catalogue, `shortcuts.${id}`) ?? id,
      }))
      .filter((row) => row.chords.length > 0),
  })).filter((group) => group.rows.length > 0);
}

/** Each shortcut as one line per platform ("⌘ K"), for telling two versions apart. */
export function shortcutSummary(module: ShortcutsModule): Record<string, { mac: string; other: string; group: string }> {
  const all = module.SHORTCUTS as Record<string, app.Shortcut>;
  const line = (chords: readonly app.Chord[], mac: boolean) => chords.map((chord) => module.chordKeys(chord, mac).join(" ")).join(" / ") || "—";
  return Object.fromEntries(Object.entries(all).map(([id, s]) => [id, { mac: line(s.mac, true), other: line(s.other, false), group: s.group }]));
}
