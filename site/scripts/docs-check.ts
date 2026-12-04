// The Docs check of a pull request: what the change means for the site.
//
//   node scripts/docs-check.ts [--base <rev>] [--head <rev>] [--labels a,b] [--out <file>] [--github]
//     Compares the app at the merge base of <base> (origin/main) and <head>
//     (HEAD) and prints a report in Markdown: what users would see change,
//     and the pages that probably describe it. With --github it also writes
//     the job summary, a warning, and `warn=true|false` to $GITHUB_OUTPUT.
//     It never fails the job for what it finds.
//
//   node scripts/docs-check.ts --sources-changed <before> <after>
//     Prints `true` when the sources the docs are made from changed between
//     the two revisions and the site did not (its own changes rebuild it).
//
// Node 24 runs this file as it is (types are stripped).

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { WATCHED, compare, markdown, readModel, warns } from "../src/reference/detect.ts";
import { repoRoot } from "../src/reference/repo.ts";
import type { ShortcutsModule } from "../src/reference/shortcuts.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: "string", default: "origin/main" },
    head: { type: "string", default: "HEAD" },
    labels: { type: "string", default: "" },
    out: { type: "string" },
    github: { type: "boolean", default: false },
    "sources-changed": { type: "boolean", default: false },
  },
});

const root = repoRoot();
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const changedBetween = (from: string, to: string) => git("diff", "--name-only", from, to).split("\n").filter(Boolean);

if (values["sources-changed"]) {
  const [before, after] = positionals;
  if (!before || !after) throw new Error("--sources-changed wants two revisions");
  let changed: string[];
  try {
    changed = changedBetween(before, after);
  } catch {
    // The revision before is unknown (a new branch, a forced push): say yes.
    console.log("true");
    process.exit(0);
  }
  const watched = new Set(WATCHED);
  console.log(String(changed.some((path) => watched.has(path)) && !changed.some((path) => path.startsWith("site/"))));
  process.exit(0);
}

const base = git("merge-base", values.base, values.head).trim();
const head = values.head;
const changed = changedBetween(base, head);
const labels = values.labels.split(",").map((label) => label.trim()).filter(Boolean);

const reader = (rev: string) => (path: string) => {
  try {
    return git("show", `${rev}:${path}`);
  } catch {
    return null;
  }
};

// src/lib/shortcuts.ts of a revision, as a module: copied out and imported.
const scratch = mkdtempSync(join(tmpdir(), "elti-docs-check-"));
let loaded = 0;
const loadShortcuts = async (source: string) => {
  const file = join(scratch, `shortcuts-${loaded++}.ts`);
  writeFileSync(file, source);
  return (await import(pathToFileURL(file).href)) as ShortcutsModule;
};

try {
  const report = compare(await readModel(reader(base), loadShortcuts), await readModel(reader(head), loadShortcuts), changed);
  const text = markdown(report, labels);
  const warn = warns(report, labels);
  if (values.out) writeFileSync(values.out, text);
  else process.stdout.write(text);

  if (values.github) {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `warn=${warn}\nfindings=${report.findings.length + report.wanting.length > 0}\n`);
    if (warn) {
      const pages = report.pages.length ? `: ${report.pages.map((p) => `docs/${p}`).join(", ")}` : "";
      console.log(`::warning title=Docs check::This pull request changes what users see but not the site${pages}. Update site/, or label it docs-not-needed.`);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
