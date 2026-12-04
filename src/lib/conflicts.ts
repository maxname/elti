// Names that are taken where a transfer goes: found before it starts, then
// settled one at a time, each with its own question.

import type { FileEntry, Id, OnExisting } from "./api";

/** Something to transfer: an entry of a list, or a file dropped from Finder. */
export interface Source {
  name: string;
  path: string;
  /** What the list said about it, when it came from a list. */
  entry?: FileEntry;
}

/** A transfer waiting for an answer, because its name is taken where it goes. */
export interface Clash {
  /** The transfer's row, which waits in the queue meanwhile. */
  id: Id;
  /** The transfers started together; one answer can settle the rest of them. */
  batch: string;
  direction: "upload" | "download";
  source: Source;
  /** The folder it goes into. */
  to: string;
  /** What has the name there now. */
  existing: FileEntry;
  /** Its place among the clashes of its batch, from 0, and how many there are. */
  index: number;
  of: number;
}

export type Answer = "replace" | "keepBoth" | "skip" | "stop";

/** Splits `sources` into those that go straight away and those whose name `entries` already has. */
export function findClashes(
  sources: readonly Source[],
  entries: readonly FileEntry[],
): { free: Source[]; taken: { source: Source; existing: FileEntry }[] } {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const free: Source[] = [];
  const taken: { source: Source; existing: FileEntry }[] = [];
  for (const source of sources) {
    const existing = byName.get(source.name);
    if (existing) taken.push({ source, existing });
    else free.push(source);
  }
  return { free, taken };
}

/**
 * The clashes the core found for `sources`, one answer each in the same
 * order: what in the folder each would land on, or `null`. The core asks the
 * file system, so "README" finds "Readme" where the disk does not tell case
 * apart, and a name in NFD finds the same name in NFC.
 */
export function clashesFound(
  sources: readonly Source[],
  found: readonly (FileEntry | null | undefined)[],
): { source: Source; existing: FileEntry }[] {
  return sources.flatMap((source, index) => {
    const existing = found[index];
    return existing ? [{ source, existing }] : [];
  });
}

/** What an answer does: the transfers that start now, and those that are dropped without starting. */
export interface Settled {
  /** The clashes still to ask about, the next one first. */
  queue: Clash[];
  start: { clash: Clash; onExisting: OnExisting }[];
  drop: Clash[];
}

/**
 * Applies an answer to the first clash of the queue. `sameForRest` gives it
 * to the clashes of the same batch still waiting as well. "stop" drops the
 * rest of the batch in any case: nothing more of it is copied, but what
 * already started goes on. Other batches keep waiting their turn.
 */
export function settle(queue: readonly Clash[], answer: Answer, sameForRest: boolean): Settled {
  const [first, ...rest] = queue;
  if (!first) return { queue: [], start: [], drop: [] };
  const all = answer === "stop" || sameForRest;
  const settled = [first, ...(all ? rest.filter((clash) => clash.batch === first.batch) : [])];
  const left = rest.filter((clash) => !settled.includes(clash));
  if (answer === "skip" || answer === "stop") return { queue: left, start: [], drop: settled };
  return { queue: left, start: settled.map((clash) => ({ clash, onExisting: answer })), drop: [] };
}

/** How many of the batch of the first clash wait after it. */
export function restOfBatch(queue: readonly Clash[]): Clash[] {
  const [first, ...rest] = queue;
  return first ? rest.filter((clash) => clash.batch === first.batch) : [];
}

/**
 * Which of two copies changed last, by their times in seconds: the one to
 * mark "newer". Neither when a time is missing or they are the same.
 */
export function newer(ours: number | null | undefined, theirs: number | null | undefined): "ours" | "theirs" | null {
  if (ours == null || theirs == null || ours === theirs) return null;
  return ours > theirs ? "ours" : "theirs";
}
