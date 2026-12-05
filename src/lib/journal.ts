// The command journal of each terminal pane, as its sessions report it
// (Host › Command journal): every command the shell's hooks said, when it
// started and ended, its exit code and folder. The core keeps the file; this
// keeps what the pane's Journal shows, from the first session in it to the
// last, and forgets it with the pane.

import { create } from "zustand";

import type { JournalEntry } from "./api";
import { allPanes, useStore } from "./store";
import { locale, t } from "./i18n";

/** How many commands a pane keeps on screen; the oldest go first. The file keeps them all. */
export const JOURNAL_KEEP = 5000;

interface JournalState {
  /** Each pane's commands, oldest first. */
  byPane: Record<string, JournalEntry[]>;
  /** A command that started or ended in pane `paneId`'s session. */
  note(paneId: string, entry: JournalEntry): void;
  forget(paneId: string): void;
}

export const useJournal = create<JournalState>((set) => ({
  byPane: {},
  note: (paneId, entry) =>
    set((state) => {
      const now = state.byPane[paneId] ?? [];
      // The same command again, when it ends: in its place.
      let at = now.length - 1;
      while (at >= 0 && !(now[at].id === entry.id && now[at].journal === entry.journal)) at--;
      const next = at >= 0 ? now.map((e, i) => (i === at ? entry : e)) : [...now, entry];
      return { byPane: { ...state.byPane, [paneId]: next.length > JOURNAL_KEEP ? next.slice(-JOURNAL_KEEP) : next } };
    }),
  forget: (paneId) =>
    set((state) => {
      if (!(paneId in state.byPane)) return state;
      const { [paneId]: _gone, ...rest } = state.byPane;
      return { byPane: rest };
    }),
}));

// A pane that closes takes its journal with it (the file stays).
useStore.subscribe((state, before) => {
  if (state.tabs === before.tabs) return;
  const open = new Set(allPanes(state.tabs).map((pane) => pane.id));
  for (const id of Object.keys(useJournal.getState().byPane)) if (!open.has(id)) useJournal.getState().forget(id);
});

/** The commands whose line, folder or exit code has `query` in it, case aside. */
export function journalMatches(entries: readonly JournalEntry[], query: string): JournalEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter(
    (e) => e.command.toLowerCase().includes(needle) || (e.folder ?? "").toLowerCase().includes(needle) || (e.exitCode !== null && String(e.exitCode) === needle),
  );
}

/** How long a command ran, as short as it reads: "0.4 s", "12 s", "3 min 5 s", "2 h 10 min". */
export function formatDuration(milliseconds: number): string {
  const ms = Math.max(0, milliseconds);
  if (ms < 10_000) {
    // Tenths as the language writes them: "0.4 s", "0,4 с".
    const tenths = Math.round(ms / 100) / 10;
    return t("units.seconds", { count: tenths }).replace(String(tenths), tenths.toLocaleString(locale(), { maximumFractionDigits: 1 }));
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return t("units.seconds", { count: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return rest ? `${t("units.minutes", { count: minutes })} ${t("units.seconds", { count: rest })}` : t("units.minutes", { count: minutes });
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${t("units.hours", { count: hours })} ${t("units.minutes", { count: rest })}` : t("units.hours", { count: hours });
}

/** A file name to export a journal to: the host's name made safe, the date, and the format's extension. */
export function journalFileName(host: string, at: number, extension: "csv" | "json"): string {
  const safe = host.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "elti";
  const day = new Date(at);
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  return `${safe}-journal-${date}.${extension}`;
}
