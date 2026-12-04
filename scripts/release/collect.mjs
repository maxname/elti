// Gathers what one build of release.yml made into one flat folder, under the
// names the release will carry, so that every build's files can be put
// together, checked and summed in one place before anything is published.
//
//   node scripts/release/collect.mjs <out-dir> <version> <arch> <artifact paths as JSON>
//
// The paths are tauri-action's `artifactPaths` output. Tauri names its files
// with the version and architecture already (Elti_0.2.0_x64-setup.exe), all
// but the macOS updater bundle (Elti.app.tar.gz), which gets them here as
// tauri-action would give them on a release: Elti_0.2.0_universal.app.tar.gz.
// The .app folder itself is not a download: the .dmg and the archive hold it.

import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The name a built file is published under, or null for what is not published. */
export function releaseName(path, version, arch) {
  // Windows paths too, whatever system this runs on.
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1);
  if (name.endsWith(".app")) return null;
  for (const suffix of [".app.tar.gz", ".app.tar.gz.sig"]) {
    if (name.endsWith(suffix)) return `${name.slice(0, -suffix.length)}_${version}_${arch}${suffix}`;
  }
  return name;
}

function main([out, version, arch, paths]) {
  if (!out || !version || !arch || !paths) {
    console.error("usage: node scripts/release/collect.mjs <out-dir> <version> <arch> <artifact paths as JSON>");
    return 2;
  }
  mkdirSync(out, { recursive: true });
  let count = 0;
  for (const path of JSON.parse(paths)) {
    const name = releaseName(path, version, arch);
    if (!name || !statSync(path).isFile()) continue;
    copyFileSync(path, join(out, name));
    console.log(`${path} -> ${name}`);
    count += 1;
  }
  if (count === 0) {
    console.error("collect: the build left nothing to publish");
    return 1;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
