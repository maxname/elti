// The version of Elti, written in four places that have to agree:
// package.json, src-tauri/tauri.conf.json, the workspace's Cargo.toml (which
// all three crates take theirs from) and Cargo.lock.
//
//   pnpm release:version 0.2.0          sets it everywhere
//   pnpm release:version --check 0.2.0  fails unless it is that everywhere
//   pnpm release:version --check        fails unless the four agree
//
// release.yml runs the check against the tag (v0.2.0), so that a release is
// never built with another version inside than the one it is published as.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The crates whose version is the workspace's, as Cargo.lock names them. */
export const CRATES = ["sshterm-core", "elti-cli", "sshterm-app"];

/** Where the version is written, relative to the repository root. */
export const FILES = {
  packageJson: "package.json",
  tauriConf: "src-tauri/tauri.conf.json",
  cargoToml: "Cargo.toml",
  cargoLock: "Cargo.lock",
};

// Semantic versioning: 1.2.3, 1.2.3-beta.1. No build metadata: the
// updater and the installers (MSI above all) want plain numbers.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** A version as written in a tag or on the command line ("v0.2.0" or "0.2.0"), or an error. */
export function parseVersion(text) {
  const version = String(text ?? "").trim().replace(/^v/, "");
  if (!SEMVER.test(version)) throw new Error(`"${text}" is not a version like 1.2.3 or v1.2.3-beta.1`);
  // MSI (WiX) takes only numbers, each part no larger than 255.255.65535, and
  // a pre-release only as one number (0.2.0-1).
  const [, major, minor, patch, pre] = version.match(SEMVER).map((part) => part);
  if (Number(major) > 255 || Number(minor) > 255 || Number(patch) > 65535) {
    throw new Error(`${version} is too large for a Windows installer (255.255.65535 at most)`);
  }
  if (pre !== undefined && !(/^\d+$/.test(pre) && Number(pre) <= 65535)) {
    throw new Error(`${version}: a Windows installer takes a pre-release only as a number, like ${major}.${minor}.${patch}-1`);
  }
  return version;
}

/** `[workspace.package] version` in the root Cargo.toml. */
const WORKSPACE_VERSION = /(\[workspace\.package\][^[]*?\nversion\s*=\s*")([^"]*)(")/;

/** Reads the version out of each file's text. */
export function readVersions(texts) {
  const lock = {};
  for (const name of CRATES) {
    const match = texts.cargoLock.match(new RegExp(`\\[\\[package\\]\\]\\nname = "${name}"\\nversion = "([^"]*)"`));
    lock[name] = match ? match[1] : null;
  }
  return {
    "package.json": JSON.parse(texts.packageJson).version ?? null,
    "src-tauri/tauri.conf.json": JSON.parse(texts.tauriConf).version ?? null,
    "Cargo.toml": texts.cargoToml.match(WORKSPACE_VERSION)?.[2] ?? null,
    ...Object.fromEntries(CRATES.map((name) => [`Cargo.lock (${name})`, lock[name]])),
  };
}

/**
 * What does not match: the expected version, or (without one) the version of
 * package.json. An empty list when everything agrees.
 */
export function mismatches(texts, expected) {
  const versions = readVersions(texts);
  const want = expected ?? versions["package.json"];
  return Object.entries(versions)
    .filter(([, found]) => found !== want)
    .map(([where, found]) => `${where} has ${found ?? "no version"}, not ${want}`);
}

/** The files' texts with the version set; everything else is left as it was. */
export function setVersion(texts, version) {
  const json = (text) => {
    // Only the top-level "version" field, keeping the file's layout.
    const replaced = text.replace(/^(\s{2}"version":\s*")[^"]*(")/m, `$1${version}$2`);
    if (JSON.parse(replaced).version !== version) throw new Error("no top-level \"version\" field to set");
    return replaced;
  };
  if (!WORKSPACE_VERSION.test(texts.cargoToml)) throw new Error("Cargo.toml has no [workspace.package] version");
  let cargoLock = texts.cargoLock;
  for (const name of CRATES) {
    const entry = new RegExp(`(\\[\\[package\\]\\]\\nname = "${name}"\\nversion = ")[^"]*(")`);
    if (!entry.test(cargoLock)) throw new Error(`Cargo.lock has no package ${name}`);
    cargoLock = cargoLock.replace(entry, `$1${version}$2`);
  }
  return {
    packageJson: json(texts.packageJson),
    tauriConf: json(texts.tauriConf),
    cargoToml: texts.cargoToml.replace(WORKSPACE_VERSION, `$1${version}$3`),
    cargoLock,
  };
}

function main(args) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const read = () => Object.fromEntries(Object.entries(FILES).map(([key, file]) => [key, readFileSync(join(root, file), "utf8")]));
  const check = args[0] === "--check";
  const given = check ? args[1] : args[0];
  if (!check && !given) {
    console.error("usage: pnpm release:version <x.y.z> | --check [x.y.z]");
    return 2;
  }
  let version;
  try {
    version = given === undefined ? undefined : parseVersion(given);
  } catch (error) {
    console.error(`release:version: ${error.message}`);
    return 2;
  }
  const texts = read();
  if (check) {
    const wrong = mismatches(texts, version);
    if (wrong.length) {
      for (const line of wrong) console.error(`release:version: ${line}`);
      console.error(`Run \`pnpm release:version ${version ?? "<x.y.z>"}\` and commit the result.`);
      return 1;
    }
    console.log(`release:version: ${version ?? readVersions(texts)["package.json"]} everywhere`);
    return 0;
  }
  const changed = setVersion(texts, version);
  for (const [key, file] of Object.entries(FILES)) {
    if (changed[key] !== texts[key]) writeFileSync(join(root, file), changed[key]);
  }
  console.log(`release:version: ${version} in ${Object.values(FILES).join(", ")}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
