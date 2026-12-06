// What release.yml adds to a release once every build is in: SHA256SUMS for
// the downloads, latest.json for the updater, and release-info.json for the site.
//
//   node scripts/release/assets.mjs <dir> <tag> [owner/repo] [unsigned platforms]
//
// <dir> holds the release's assets (gh release download); both files are
// written there. latest.json is made here rather than by tauri-action: the
// builds run side by side, each would rewrite it, and the last one would win.
// It names every platform the updater asks for, with the installer kind as
// well ("darwin-aarch64-app", "linux-x86_64-deb"), so that each install
// updates from the same kind of file it was installed from.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The installer kinds, by the end of the file name. */
const KINDS = [
  { suffix: ".app.tar.gz", platform: "darwin", installer: "app" },
  { suffix: ".dmg", platform: "darwin", installer: "dmg" },
  { suffix: "-setup.exe", platform: "windows", installer: "nsis" },
  { suffix: ".msi", platform: "windows", installer: "msi" },
  { suffix: ".AppImage", platform: "linux", installer: "appimage" },
  { suffix: ".deb", platform: "linux", installer: "deb" },
  { suffix: ".rpm", platform: "linux", installer: "rpm" },
];

/** The updater's name for each architecture, by how the bundles write it. */
const ARCHES = {
  universal: ["aarch64", "x86_64"],
  aarch64: ["aarch64"],
  arm64: ["aarch64"],
  x64: ["x86_64"],
  x86_64: ["x86_64"],
  amd64: ["x86_64"],
};

/** What the updater takes for "<platform>-<arch>" when nothing says the kind. */
const DEFAULT_INSTALLER = { darwin: "app", windows: "nsis", linux: "appimage" };

/**
 * What a release file is: its platform, the architectures it runs on and the
 * installer kind; null for anything else (signatures, checksums, latest.json).
 */
export function classify(name) {
  const kind = KINDS.find((k) => name.endsWith(k.suffix));
  if (!kind) return null;
  const stem = name.slice(0, -kind.suffix.length);
  // Elti_0.2.0_universal, Elti_0.2.0_x64_en-US, Elti_0.2.0_amd64, Elti-0.2.0-1.x86_64
  const found = [...stem.matchAll(/(?<=^|[_.-])(universal|aarch64|arm64|x86_64|x64|amd64)(?=$|[_.-])/g)];
  const arch = found.at(-1)?.[1];
  if (!arch) return null;
  return { platform: kind.platform, arches: ARCHES[arch], installer: kind.installer };
}

/**
 * The updater's manifest. `files` are the release's file names; `signatures`
 * maps a file name to the text of its .sig. Only files with a signature can
 * be updated to.
 */
export function latestJson({ version, notes, pubDate, files, signatures, baseUrl }) {
  const platforms = {};
  const defaults = {};
  for (const name of [...files].sort()) {
    const what = classify(name);
    const signature = signatures[name];
    if (!what || !signature || what.installer === "dmg") continue;
    const entry = { signature: signature.trim(), url: `${baseUrl}/${encodeURIComponent(name)}` };
    for (const arch of what.arches) {
      const target = `${what.platform}-${arch}`;
      platforms[`${target}-${what.installer}`] = entry;
      if (what.installer === DEFAULT_INSTALLER[what.platform]) defaults[target] = entry;
    }
  }
  const sorted = (entries) => Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { version, notes, pub_date: pubDate, platforms: { ...sorted(defaults), ...sorted(platforms) } };
}

/** The platforms a release has to have for every installed Elti to find its update. */
export const REQUIRED_PLATFORMS = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "linux-x86_64"];

/** `sha256sum` output for the files people download, sorted by name. */
export function sha256sums(entries) {
  return [...entries]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, sha256 }) => `${sha256}  ${name}\n`)
    .join("");
}

const METADATA_FILES = ["SHA256SUMS", "latest.json", "release-info.json"];

/** SHA256SUMS covers the release payloads. */
export function summed(name) {
  return !name.endsWith(".sig") && !METADATA_FILES.includes(name);
}

function main([dir, tag, repo = "maxname/elti", unsignedPlatforms = ""]) {
  if (!dir || !tag) {
    console.error("usage: node scripts/release/assets.mjs <dir> <tag> [owner/repo] [unsigned platforms]");
    return 2;
  }
  const names = readdirSync(dir).filter((name) => !METADATA_FILES.includes(name) && statSync(join(dir, name)).isFile());
  const describeAsset = (name) => {
    const data = readFileSync(join(dir, name));
    return { name, size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  };
  const assets = names.sort().map(describeAsset);
  const sums = assets.filter(({ name }) => summed(name));
  writeFileSync(join(dir, "SHA256SUMS"), sha256sums(sums));

  const signatures = Object.fromEntries(
    names.filter((name) => name.endsWith(".sig")).map((name) => [name.slice(0, -4), readFileSync(join(dir, name), "utf8")]),
  );
  const version = tag.replace(/^v/, "");
  const date = new Date().toISOString();
  const manifest = latestJson({
    version,
    notes: `https://github.com/${repo}/releases/tag/${tag}`,
    pubDate: date,
    files: names,
    signatures,
    baseUrl: `https://github.com/${repo}/releases/download/${tag}`,
  });
  const missing = REQUIRED_PLATFORMS.filter((platform) => !manifest.platforms[platform]);
  writeFileSync(join(dir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`SHA256SUMS: ${sums.length} files; latest.json: ${Object.keys(manifest.platforms).join(", ")}`);
  if (missing.length) {
    console.error(`latest.json has no update for ${missing.join(", ")}: is a build or its signature missing?`);
    return 1;
  }
  const unsigned = unsignedPlatforms.split(/\s+/).filter(Boolean);
  assets.push(describeAsset("SHA256SUMS"), describeAsset("latest.json"));
  const info = { version, date, unsigned, assets };
  writeFileSync(join(dir, "release-info.json"), `${JSON.stringify(info, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
