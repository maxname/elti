import { describe, expect, it } from "vitest";

import type { FileEntry } from "./api";
import { type Clash, clashesFound, findClashes, newer, restOfBatch, settle } from "./conflicts";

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
