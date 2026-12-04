import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { shortcutGroups, shortcutSummary } from "../src/reference/shortcuts.ts";
import { fixture, loadShortcuts } from "./helpers.ts";

describe("the shortcuts", () => {
  const catalogue = { shortcuts: { groups: { everywhere: "Everywhere" }, palette: "Open the palette", settings: "Settings" } };

  it("list each group with the keys of the platform and what they do", async () => {
    const module = await loadShortcuts(fixture("change/base/src/lib/shortcuts.ts"));
    assert.deepEqual(shortcutGroups(catalogue, true, module), [
      {
        group: "everywhere",
        title: "Everywhere",
        rows: [
          { id: "palette", chords: [["⌘", "K"]], text: "Open the palette" },
          { id: "settings", chords: [["⌘", ","]], text: "Settings" },
        ],
      },
    ]);
    assert.deepEqual(shortcutGroups(catalogue, false, module)[0].rows[0].chords, [["Ctrl", "Shift", "P"]]);
  });

  it("come from the app's own catalogue by default, every one with its words", async () => {
    const en = JSON.parse(fixture("../../../src/locales/en.json"));
    const groups = shortcutGroups(en, true);
    assert.ok(groups.length >= 5);
    for (const group of groups) for (const row of group.rows) assert.notEqual(row.text, row.id, `${row.id} has no words`);
  });

  it("sum each up per platform for comparing two versions", async () => {
    const module = await loadShortcuts(fixture("change/base/src/lib/shortcuts.ts"));
    assert.deepEqual(shortcutSummary(module).palette, { mac: "⌘ K", other: "Ctrl Shift P", group: "everywhere" });
  });
});
