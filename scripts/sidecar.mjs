// Builds the `elti` command line (crates/elti-cli) and puts it where Tauri
// looks for a sidecar: src-tauri/binaries/elti-<target triple>[.exe], the file
// that `bundle.externalBin: ["binaries/elti"]` in tauri.conf.json stands for.
//
// Tauri runs this before `tauri dev` and `tauri build` (beforeDevCommand,
// beforeBuildCommand) and says what it is building through TAURI_ENV_*.
// Run by hand (`pnpm sidecar`, e.g. before `cargo check -p sshterm-app` in a
// fresh checkout) it builds for this machine; add `--release` for a release build.
//
// The profile has to match the app's: a debug `elti` looks for the vault of a
// debug app (a key file), a release one for the key in the OS key store.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const binaries = join(root, "src-tauri", "binaries");

const host = execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
const fromTauri = Boolean(process.env.TAURI_ENV_TARGET_TRIPLE);
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || host;
const release = fromTauri ? process.env.TAURI_ENV_DEBUG !== "true" : process.argv.includes("--release");

/** Builds `elti` for one target and returns the path of the executable. */
function build(target) {
  const args = ["build", "--package", "elti-cli", "--bin", "elti", "--message-format=json-render-diagnostics"];
  if (release) args.push("--release");
  // Without --target the build shares the app's own target directory.
  if (target !== host) args.push("--target", target);

  const cargo = spawnSync("cargo", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (cargo.status !== 0) process.exit(cargo.status ?? 1);

  // Cargo says where it put the binary; no guessing at target directories.
  for (const line of cargo.stdout.split("\n").reverse()) {
    if (!line.startsWith("{")) continue;
    const message = JSON.parse(line);
    if (message.reason === "compiler-artifact" && message.target?.name === "elti" && message.executable) {
      return message.executable;
    }
  }
  console.error("sidecar: cargo built elti-cli but did not say where the binary is");
  process.exit(1);
}

function sidecar(target) {
  return join(binaries, `elti-${target}${target.includes("windows") ? ".exe" : ""}`);
}

/** Copies only when the bytes differ: a touched sidecar makes Cargo rebuild the app. */
function place(from, to) {
  if (existsSync(to) && readFileSync(from).equals(readFileSync(to))) return;
  copyFileSync(from, to);
}

mkdirSync(binaries, { recursive: true });

if (triple === "universal-apple-darwin") {
  // Tauri builds the app once per architecture and then joins the two; it
  // wants a sidecar for each build and a joined one for the bundle.
  const slices = ["aarch64-apple-darwin", "x86_64-apple-darwin"].map((target) => {
    place(build(target), sidecar(target));
    return sidecar(target);
  });
  const joined = join(binaries, ".elti-universal");
  execFileSync("lipo", ["-create", "-output", joined, ...slices], { stdio: "inherit" });
  place(joined, sidecar(triple));
} else {
  place(build(triple), sidecar(triple));
}

console.log(`sidecar: ${sidecar(triple)} (${release ? "release" : "debug"})`);
