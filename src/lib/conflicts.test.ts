import { describe, expect, it } from "vitest";

import type { FileEntry } from "./api";
import {
  type Clash,
  type Waiting,
  batchQuestions,
  clashesFound,
  decide,
  findClashes,
  newer,
  ownerOf,
  readyToStart,
  restOfBatch,
  settle,
} from "./conflicts";

function entry(name: string, modified: number | null = 1_700_000_000): FileEntry {
  return { name, path: `/srv/${name}`, kind: "file", isLink: false, size: 10, modified, permissions: 0o644 };
}

function clash(id: string, batch: string, index: number, of: number): Clash {
  return {
    id,
    batch,
    direction: "upload",
    source: { name: id, path: `/local/${id}` },
    to: "/srv",
    existing: entry(id),
    index,
    of,
  };
}

const ids = (clashes: readonly Clash[]) => clashes.map((c) => c.id);

describe("findClashes", () => {
  it("splits what goes straight away from what has a name that is taken", () => {
    const { free, taken } = findClashes(
      [
        { name: "config.production.toml", path: "/l/config.production.toml" },
        { name: "README.md", path: "/l/README.md" },
        { name: "orders-service", path: "/l/orders-service" },
      ],
      [entry("config.production.toml"), entry("orders-service"), entry("RELEASE")],
    );
    expect(free.map((s) => s.name)).toEqual(["README.md"]);
    expect(taken.map((t) => [t.source.name, t.existing.path])).toEqual([
      ["config.production.toml", "/srv/config.production.toml"],
      ["orders-service", "/srv/orders-service"],
    ]);
  });

  it("tells names apart by case, as the servers do", () => {
    expect(findClashes([{ name: "readme.md", path: "/l/readme.md" }], [entry("README.md")]).taken).toEqual([]);
  });
});

describe("settle", () => {
  const queue = [clash("a", "b1", 0, 3), clash("b", "b1", 1, 3), clash("x", "b2", 0, 1), clash("c", "b1", 2, 3)];

  it("starts the first with the answer and asks about the next", () => {
    const replaced = settle(queue, "replace", false);
    expect(replaced.start.map((s) => [s.clash.id, s.onExisting])).toEqual([["a", "replace"]]);
    expect(ids(replaced.queue)).toEqual(["b", "x", "c"]);

    const kept = settle(queue, "keepBoth", false);
    expect(kept.start.map((s) => [s.clash.id, s.onExisting])).toEqual([["a", "keepBoth"]]);
  });

  it("drops a skipped one without starting it", () => {
    const skipped = settle(queue, "skip", false);
    expect(skipped.start).toEqual([]);
    expect(ids(skipped.drop)).toEqual(["a"]);
    expect(ids(skipped.queue)).toEqual(["b", "x", "c"]);
  });

  it("gives the same answer to the rest of the batch only", () => {
    const all = settle(queue, "keepBoth", true);
    expect(all.start.map((s) => s.clash.id)).toEqual(["a", "b", "c"]);
    expect(ids(all.queue)).toEqual(["x"]);

    const skipped = settle(queue, "skip", true);
    expect(ids(skipped.drop)).toEqual(["a", "b", "c"]);
  });

  it("stops the rest of the batch, with or without the box ticked", () => {
    for (const same of [false, true]) {
      const stopped = settle(queue, "stop", same);
      expect(stopped.start).toEqual([]);
      expect(ids(stopped.drop)).toEqual(["a", "b", "c"]);
      expect(ids(stopped.queue)).toEqual(["x"]);
    }
  });

  it("does nothing with nothing to ask", () => {
    expect(settle([], "replace", true)).toEqual({ queue: [], start: [], drop: [] });
  });

  it("knows what of the batch is still to come", () => {
    expect(ids(restOfBatch(queue))).toEqual(["b", "c"]);
    expect(ids(restOfBatch(queue.slice(2)))).toEqual([]);
    expect(restOfBatch([])).toEqual([]);
  });
});

describe("newer", () => {
  it("marks the copy that changed last", () => {
    expect(newer(200, 100)).toBe("ours");
    expect(newer(100, 200)).toBe("theirs");
  });

  it("marks neither when they are the same or a time is missing", () => {
    expect(newer(100, 100)).toBeNull();
    expect(newer(null, 100)).toBeNull();
    expect(newer(100, undefined)).toBeNull();
  });
});

describe("clashesFound", () => {
  it("pairs each source with what the core says it lands on", () => {
    const sources = [
      { name: "README", path: "/srv/README" },
      { name: "new.txt", path: "/srv/new.txt" },
    ];
    const found = clashesFound(sources, [entry("Readme"), null]);
    expect(found.map((c) => [c.source.name, c.existing.name])).toEqual([["README", "Readme"]]);
    expect(clashesFound(sources, [])).toEqual([]);
  });
});

describe("clashes inside one download", () => {
  const docs = { name: "docs", path: "/srv/docs" };
  const readme = { name: "README", path: "/srv/README" };
  const lower = { name: "Readme", path: "/srv/Readme" };
  const found = (path: string, landsOn: string) => ({
    path,
    landsOn,
    target: `/here/${landsOn.slice(5)}`,
    entry: entry(path.split("/").pop()!),
    other: entry(landsOn.split("/").pop()!),
  });

  it("finds the source each file belongs to", () => {
    expect(ownerOf([docs, readme], "/srv/docs/a/b")).toBe(docs);
    expect(ownerOf([docs, readme], "/srv/README")).toBe(readme);
    expect(ownerOf([docs], "/srv/docsy/x")).toBeUndefined();
  });

  it("asks about a later file, and has its source wait for the earlier one's", () => {
    const qs = batchQuestions([readme, lower, docs], [found("/srv/Readme", "/srv/README"), found("/srv/docs/b", "/srv/docs/B")], new Set());
    expect(qs.map((q) => [q.source.name, q.clash.path, q.after.map((a) => a.name), q.ask])).toEqual([
      ["Readme", "/srv/Readme", ["README"], true],
      ["docs", "/srv/docs/b", [], true],
    ]);
  });

  it("has three files of one name go one after another, never two at once", () => {
    const third = { name: "readme", path: "/srv/readme" };
    // The core pairs each later file with the first of its name.
    const qs = batchQuestions(
      [readme, lower, third],
      [found("/srv/Readme", "/srv/README"), found("/srv/readme", "/srv/README")],
      new Set(),
    );
    expect(qs.map((q) => [q.source.name, q.after.map((a) => a.name)])).toEqual([
      ["Readme", ["README"]],
      ["readme", ["README", "Readme"]],
    ]);
  });

  it("does not ask twice about a source whose own name is taken here already, but keeps it waiting", () => {
    const qs = batchQuestions([readme, lower], [found("/srv/Readme", "/srv/README")], new Set([lower]));
    expect(qs.map((q) => [q.source.name, q.after.map((a) => a.name), q.ask])).toEqual([["Readme", ["README"], false]]);
  });

  const asked = (id: string, file: string, source = docs): Clash => ({
    ...clash(id, "b1", 0, 1),
    kind: "batch",
    source,
    file: { ...entry(file.split("/").pop()!), path: file },
  });

  it("turns answers into what each row does", () => {
    const inside = decide([asked("d", "/srv/docs/Readme"), asked("d", "/srv/docs/readme")], "keepBoth");
    expect(inside.collisions.get("d")).toEqual({ "/srv/docs/Readme": "keepBoth", "/srv/docs/readme": "keepBoth" });
    expect(inside.remove).toEqual([]);

    const skippedInside = decide([asked("d", "/srv/docs/Readme")], "skip");
    expect(skippedInside.collisions.get("d")).toEqual({ "/srv/docs/Readme": "skip" });

    // A top-level file that lands on another is the row itself.
    const top = asked("r", "/srv/Readme", lower);
    expect(decide([top], "skip").remove).toEqual(["r"]);
    expect(decide([top], "replace").onExisting.get("r")).toBe("replace");
    expect(decide([clash("x", "b1", 0, 1)], "keepBoth").onExisting.get("x")).toBe("keepBoth");
    expect(decide([top, clash("x", "b1", 0, 1)], "stop").remove).toEqual(["r", "x"]);
  });

  it("starts a row once nothing is asked about it and the row before it is done", () => {
    const row = (id: string, patch: Partial<Waiting> = {}): Waiting => ({ id, progress: null, ...patch });
    const rows = [
      row("first", { progress: { state: "running" } }),
      row("second", { wait: "waiting", after: ["first"] }),
      row("asked", { wait: "asking" }),
      row("free", { wait: "waiting" }),
      row("orphan", { wait: "waiting", after: ["gone"] }),
    ];
    const queue = [clash("asked", "b1", 0, 1)];
    expect(readyToStart(rows, queue).map((r) => r.id)).toEqual(["free", "orphan"]);

    rows[0] = row("first", { progress: { state: "done" } });
    expect(readyToStart(rows, queue).map((r) => r.id)).toEqual(["second", "free", "orphan"]);
    // A row before it that failed lets it go too: what it would land on is not there.
    rows[0] = row("first", { progress: { state: "failed" } });
    expect(readyToStart(rows, []).map((r) => r.id)).toContain("second");
    // With several rows before it, all of them.
    const both = [row("a", { progress: { state: "done" } }), row("b", { progress: { state: "running" } }), row("c", { wait: "waiting", after: ["a", "b"] })];
    expect(readyToStart(both, [])).toEqual([]);
  });
});
