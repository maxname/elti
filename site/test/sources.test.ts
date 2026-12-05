// The generators on the app as it is now: they must find what they read. A
// refactor that moves a definition should fail here, not empty a page.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCli, parseMcp } from "../src/reference/cli.ts";
import { NAMESPACE_PAGES } from "../src/reference/detect.ts";
import { errorEntries, parseRemedies } from "../src/reference/errors.ts";
import { readCatalogue, readSource } from "../src/reference/repo.ts";
import { parseDefaults, parsePresets, parseRanges } from "../src/reference/settings.ts";
import { untranslated } from "../src/reference/translations.ts";

describe("the app's sources", () => {
  it("give the settings with defaults and ranges", () => {
    const defaults = parseDefaults(readSource("api"));
    assert.ok(Object.keys(defaults).length >= 20);
    assert.ok(Object.keys(parseRanges(readSource("settings"))).length >= 5);
    assert.ok(parsePresets(readSource("lock"))["vault.idleMinutes"].length > 0);
  });

  it("give the commands of elti and the tools of its MCP server", () => {
    assert.ok(parseCli(readSource("cli")).commands.some((c) => c.name === "exec"));
    assert.ok(parseMcp(readSource("mcp")).some((t) => t.name === "run_command"));
  });

  it("have every word of elti and its MCP tools in Russian and Chinese", () => {
    const cli = parseCli(readSource("cli"));
    const english = [
      ...cli.commands.flatMap((c) => [c.about, c.details ?? "", ...c.args.map((a) => a.help)]),
      ...cli.global.map((a) => a.help),
      ...parseMcp(readSource("mcp")).flatMap((t) => [t.description, ...t.params.map((p) => p.help)]),
    ];
    assert.deepEqual(untranslated(english, "ru"), []);
    assert.deepEqual(untranslated(english, "zh"), []);
  });

  it("give every error message in each language", () => {
    const zh = readCatalogue("zh");
    const entries = errorEntries(readCatalogue("en"), readCatalogue("ru"), parseRemedies(readSource("errors")), zh);
    assert.ok(entries.length >= 50);
    for (const entry of entries) assert.ok(entry.en && entry.ru && entry.zh, entry.code);
    // Chinese has words of its own for every code, not the English fallback.
    assert.ok(typeof zh.errors === "object");
    for (const entry of entries) assert.notEqual(entry.zh, entry.en, entry.code);
  });

  it("have each part of the catalogue tied to its pages, or to none on purpose", () => {
    // A new part of en.json is placed in NAMESPACE_PAGES (site/src/reference/detect.ts), so the Docs check can name its pages.
    assert.deepEqual(Object.keys(readCatalogue("en")).filter((part) => !(part in NAMESPACE_PAGES)), []);
  });
});
