import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MARKER, WATCHED, compare, markdown, readModel, warns } from "../src/reference/detect.ts";
import { loadShortcuts, tree } from "./helpers.ts";

const models = async (name: string) => [await readModel(tree(`${name}/base`), loadShortcuts), await readModel(tree(`${name}/head`), loadShortcuts)] as const;

describe("the Docs check", () => {
  it("finds what users would see change, area by area", async () => {
    const [base, head] = await models("change");
    const report = compare(base, head, ["src/locales/en.json", "src/lib/api.ts"]);
    const lines = Object.fromEntries(report.findings.map((f) => [f.area, f.lines.join("\n")]));

    assert.match(lines.texts, /New text `hosts.share`: “Share this host with agents”/);
    assert.match(lines.texts, /Removed text `hosts.gone`/);
    assert.match(lines.texts, /Reworded `hosts.newHost`: “New Host” → “Add Host”/);
    // A plural is one text, and unchanged.
    assert.doesNotMatch(lines.texts, /hosts.count/);

    assert.equal(lines.commands, "New Tauri command `sftp_chmod`\nRemoved Tauri command `host_save`");
    assert.match(lines.settings, /New setting `terminal.ligatures`, default `false`/);
    assert.match(lines.settings, /Default of `terminal.fontSize`: `13` → `14`/);
    assert.match(lines.settings, /Range of `terminal.fontSize`: 9–28 → 8–32/);
    assert.match(lines.cli, /New argument `elti exec --timeout <SECONDS>`/);
    assert.match(lines.mcp, /New MCP tool `write_file`/);
    assert.match(lines.shortcuts, /Shortcut `palette` \(Open the palette\): `⌘ K` → `⇧ ⌘ P` on a Mac/);
    assert.match(lines.errors, /`timeout` offers `tryAgain`, `editHost` instead of `tryAgain`/);

    assert.deepEqual(report.pages, ["hosts", "files", "settings", "cli", "shortcuts", "errors"]);
    assert.equal(report.touchesSite, false);
    assert.ok(report.wanting.some((w) => w.includes("`terminal.ligatures` has no words")));
  });

  it("warns unless the site changes too or the label says it need not", async () => {
    const [base, head] = await models("change");
    assert.equal(warns(compare(base, head, ["src/lib/api.ts"]), []), true);
    assert.equal(warns(compare(base, head, ["src/lib/api.ts", "site/src/content/docs/docs/settings.mdx"]), []), false);
    assert.equal(warns(compare(base, head, ["src/lib/api.ts"]), ["docs-not-needed"]), false);
  });

  it("says the same in the comment, which it marks to find again", async () => {
    const [base, head] = await models("change");
    const report = compare(base, head, ["src/lib/api.ts"]);
    const text = markdown(report, []);
    assert.ok(text.startsWith(MARKER));
    assert.match(text, /⚠️ This pull request changes what users see, but not the site/);
    assert.match(text, /\[settings\]\(https:\/\/elti\.sh\/docs\/settings\/\).*made from the code/);
    assert.match(markdown(report, ["docs-not-needed"]), /✅ Labelled `docs-not-needed`/);
  });

  it("is quiet about changes no user sees", async () => {
    const [base, head] = await models("quiet");
    const report = compare(base, head, ["src/lib/errors.ts", "crates/elti-cli/src/main.rs"]);
    assert.deepEqual(report.findings, []);
    assert.equal(warns({ ...report, wanting: [] }, []), false);
    assert.match(markdown({ ...report, wanting: [] }, []), /Nothing users see seems to change/);
  });

  it("takes a source that did not exist before as empty", async () => {
    const [, head] = await models("change");
    const empty = await readModel(() => null, loadShortcuts);
    const report = compare(empty, head, ["src/lib/shortcuts.ts"]);
    assert.ok(report.findings.some((f) => f.area === "shortcuts" && f.lines[0].startsWith("New shortcut")));
  });

  it("watches every source the generated pages are made from", () => {
    for (const path of ["src/locales/en.json", "src/lib/shortcuts.ts", "crates/sshterm-core/src/settings.rs", "crates/elti-cli/src/mcp.rs", "src-tauri/src/lib.rs"]) assert.ok(WATCHED.includes(path), path);
  });
});
