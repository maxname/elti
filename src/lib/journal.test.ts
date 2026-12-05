import { beforeEach, describe, expect, it } from "vitest";

import type { JournalEntry } from "./api";
import { i18n } from "./i18n";
import { JOURNAL_KEEP, formatDuration, journalFileName, journalMatches, useJournal } from "./journal";
import { newPane, singlePaneTab, useStore } from "./store";

function entry(id: number, patch: Partial<JournalEntry> = {}): JournalEntry {
  return {
    journal: "elti-1-a",
    id,
    command: `echo ${id}`,
    startedAt: 1_000 + id,
    endedAt: null,
    exitCode: null,
    folder: "/srv",
    host: "web",
    cast: null,
    file: "/data/journals/elti-1-a.journal.jsonl",
    ...patch,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  useJournal.setState({ byPane: {} });
  useStore.setState({ tabs: [] });
});

describe("a pane's journal", () => {
  it("keeps a command once, as it was last said: started, then ended", () => {
    const { note } = useJournal.getState();
    note("p", entry(1));
    note("p", entry(2));
    note("p", entry(1, { endedAt: 2_000, exitCode: 3 }));
    expect(useJournal.getState().byPane.p.map((e) => [e.id, e.exitCode])).toEqual([
      [1, 3],
      [2, null],
    ]);
  });

  it("tells one session's commands from the next session's in the same pane", () => {
    const { note } = useJournal.getState();
    note("p", entry(1));
    note("p", entry(1, { journal: "elti-2-b" }));
    expect(useJournal.getState().byPane.p).toHaveLength(2);
  });

  it("lets the oldest go past the most it keeps", () => {
    const { note } = useJournal.getState();
    for (let id = 1; id <= JOURNAL_KEEP + 2; id++) note("p", entry(id));
    const kept = useJournal.getState().byPane.p;
    expect(kept).toHaveLength(JOURNAL_KEEP);
    expect(kept[0].id).toBe(3);
  });

  it("is forgotten when its pane closes, and only then", () => {
    const first = newPane("p1", null, null);
    const second = newPane("p2", null, null);
    useStore.setState({ tabs: [singlePaneTab(first), singlePaneTab(second)] });
    useJournal.getState().note("p1", entry(1));
    useJournal.getState().note("p2", entry(1));
    useStore.setState({ tabs: [singlePaneTab(second)] });
    expect(Object.keys(useJournal.getState().byPane)).toEqual(["p2"]);
  });
});

describe("searching it", () => {
  const all = [
    entry(1, { command: "make deploy", folder: "/srv/app", exitCode: 0, endedAt: 2 }),
    entry(2, { command: "cat notes", folder: "/home/dev/Deploy", exitCode: 2, endedAt: 3 }),
    entry(3, { command: "ls", folder: null }),
  ];
  it("finds the words in the command or the folder, case aside, and an exit code as it is", () => {
    expect(journalMatches(all, "DEPLOY").map((e) => e.id)).toEqual([1, 2]);
    expect(journalMatches(all, "2").map((e) => e.id)).toEqual([2]);
    expect(journalMatches(all, "  ").map((e) => e.id)).toEqual([1, 2, 3]);
  });
});

describe("how long a command ran", () => {
  it("is as short as it reads, in the language", async () => {
    expect(formatDuration(420)).toBe("0.4 s");
    expect(formatDuration(12_400)).toBe("12 s");
    expect(formatDuration(185_000)).toBe("3 min 5 s");
    expect(formatDuration(120_000)).toBe("2 min");
    expect(formatDuration(7_800_000)).toBe("2 h 10 min");
    await i18n.changeLanguage("ru");
    expect(formatDuration(420)).toBe("0,4 с");
  });
});

describe("the file to export to", () => {
  it("is named for the host and the day, with nothing a file name cannot hold", () => {
    const day = new Date(2026, 11, 5, 10).getTime();
    expect(journalFileName("db / primary", day, "csv")).toBe("db-primary-journal-2026-12-05.csv");
    expect(journalFileName("///", day, "json")).toBe("elti-journal-2026-12-05.json");
  });
});
