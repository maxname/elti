// Names that are taken where a transfer goes: found before it starts, then
// settled one at a time, each with its own question.

import type { BatchClash, Collision, FileEntry, Id, OnExisting } from "./api";

/** Something to transfer: an entry of a list, or a file dropped from Finder. */
export interface Source {
  name: string;
  path: string;
  /** What the list said about it, when it came from a list. */
  entry?: FileEntry;
}

/**
 * A transfer waiting for an answer: its name is taken where it goes
 * ("existing"), or a file of it lands on the same name as an earlier file of
 * the same download ("batch": README and Readme on a disk that does not tell
 * case apart).
 */
export interface Clash {
  kind?: "existing" | "batch";
  /** For "batch": the later file, which is the source itself or a file inside it. */
  file?: FileEntry;
  /** For "batch": the folder here both files land in. */
  into?: string;
  /** The transfer's row, which waits in the queue meanwhile. */
  id: Id;
  /** The transfers started together; one answer can settle the rest of them. */
  batch: string;
  direction: "upload" | "download";
  source: Source;
  /** The folder it goes into. */
  to: string;
  /** What has the name there now; for "batch", the earlier file of the download. */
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
 * The source of `sources` a file of a download belongs to: the source
 * itself, or the folder it is in.
 */
export function ownerOf<T extends Source>(sources: readonly T[], path: string): T | undefined {
  return sources.find((source) => path === source.path || path.startsWith(`${source.path}/`));
}

/**
 * The batch clashes the core found, by the source each later file belongs
 * to, with the sources that have to be done before it: the one its earlier
 * file belongs to, and those of every other file that lands on the same
 * name before it (README, Readme and readme go one after another, never
 * two at once). A source already asked about because its name is taken
 * here is not asked again (`ask` is false), since that answer holds once
 * the earlier file is there; it still waits its turn.
 */
export function batchQuestions<T extends Source>(
  sources: readonly T[],
  found: readonly BatchClash[],
  askedAlready: ReadonlySet<T>,
): { source: T; clash: BatchClash; after: T[]; ask: boolean }[] {
  const before = new Map<string, T[]>();
  return found.flatMap((clash) => {
    const source = ownerOf(sources, clash.path);
    if (!source) return [];
    const earlier = ownerOf(sources, clash.landsOn);
    const queued = before.get(clash.landsOn) ?? (earlier ? [earlier] : []);
    const after = [...new Set(queued)].filter((other) => other !== source);
    before.set(clash.landsOn, [...queued, source]);
    const ask = !(askedAlready.has(source) && clash.path === source.path);
    return [{ source, clash, after, ask }];
  });
}

/**
 * What a row of the queue takes from answers: how it treats a taken name,
 * and what it does with each file inside it that lands on an earlier one.
 * Rows that are dropped go.
 */
export interface Decisions {
  remove: Id[];
  onExisting: Map<Id, OnExisting>;
  collisions: Map<Id, Record<string, Collision>>;
}

/** Turns an answer to `decided` into what changes on their rows. */
export function decide(decided: readonly Clash[], answer: Answer): Decisions {
  const out: Decisions = { remove: [], onExisting: new Map(), collisions: new Map() };
  for (const clash of decided) {
    const inside = clash.kind === "batch" && clash.file && clash.file.path !== clash.source.path;
    if (answer === "stop") {
      out.remove.push(clash.id);
    } else if (inside && clash.file) {
      const mine = out.collisions.get(clash.id) ?? {};
      mine[clash.file.path] = answer;
      out.collisions.set(clash.id, mine);
    } else if (answer === "skip") {
      out.remove.push(clash.id);
    } else {
      out.onExisting.set(clash.id, answer);
    }
  }
  return out;
}

/** A row that has not started, as far as starting it goes. */
export interface Waiting {
  id: Id;
  wait?: "waiting" | "asking";
  /** Rows of the same download that have to be done first. */
  after?: Id[];
  progress: { state: string } | null;
}

/**
 * The waiting rows that can start: nothing about them is still to be asked,
 * and the row each comes after has finished, or is gone.
 */
export function readyToStart<T extends Waiting>(rows: readonly T[], queue: readonly Clash[]): T[] {
  const asked = new Set(queue.map((clash) => clash.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return rows.filter((row) => {
    if (!row.wait || asked.has(row.id)) return false;
    return (row.after ?? []).every((id) => {
      const before = byId.get(id);
      return !before || (!before.wait && before.progress !== null && before.progress.state !== "running");
    });
  });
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
