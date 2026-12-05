// What changed in a version, from CHANGELOG.md: the text under its
// "## <version>" heading, up to the next one. release.yml puts it at the top
// of the GitHub release, and refuses to release a tag without it.
//
//   node scripts/release/notes.mjs 0.2.0    prints the section, or fails

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseVersion } from "./version.mjs";

/** The section of `version` in a changelog's text, without its heading; null when there is none or it is empty. */
export function changes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  const text = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  return text || null;
}

function main([given]) {
  let version;
  try {
    version = parseVersion(given);
  } catch (error) {
    console.error(`usage: node scripts/release/notes.mjs <version>: ${error.message}`);
    return 2;
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const text = changes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version);
  if (!text) {
    console.error(`CHANGELOG.md has nothing under "## ${version}": write what changed in ${version} there first`);
    return 1;
  }
  console.log(text);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
