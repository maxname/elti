// Takes the screenshots of the app that the site shows: the real interface
// (site/screens/main.tsx, Tauri stubbed, demo data) served by the app's own
// Vite, shot in headless Chromium, saved as WebP in src/assets/screens/.
//
//   pnpm --dir site screenshots [scene…] [--force] [--threshold 0.005] [--report file.json]
//
// A picture is replaced only when it changed noticeably: more than
// `--threshold` of its pixels (0.5 % by default) moved by more than a little,
// so that another machine's anti-aliasing does not churn the files. --force
// replaces them all. --report writes what changed, as JSON (CI uses it).
//
// Chromium: $CHROME, else the first of google-chrome, chromium, chromium-browser
// on the PATH, else Playwright's download in ~/.cache/ms-playwright.
//   LANGS=zh pnpm --dir site screenshots   (only some languages: en, ru, zh)
//
//
// Needs the app's dependencies (`pnpm install` at the root); the site build
// does not run this.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import sharp from "sharp";

import { launch } from "./cdp.mjs";
import { THRESHOLD, changedShare, rgba } from "./compare.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const out = join(here, "..", "src", "assets", "screens");

const MAIN = { width: 1280, height: 800 };
const SETTINGS = { width: 760, height: 640 };
const SCENES = {
  hosts: MAIN,
  split: MAIN,
  terminal: MAIN,
  files: MAIN,
  forwards: MAIN,
  snippets: MAIN,
  snippetRun: MAIN,
  keys: MAIN,
  knownHosts: MAIN,
  palette: MAIN,
  "settings-vault": SETTINGS,
  "settings-terminal": SETTINGS,
  "settings-general": SETTINGS,
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    force: { type: "boolean", default: false },
    threshold: { type: "string", default: String(THRESHOLD) },
    report: { type: "string" },
  },
});
const threshold = Number(values.threshold);
const wanted = positionals.length ? positionals : Object.keys(SCENES);
for (const scene of wanted) if (!SCENES[scene]) throw new Error(`No scene ${scene}: ${Object.keys(SCENES).join(", ")}`);

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
      if (existsSync(join(dir, name))) return join(dir, name);
    }
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter((d) => d.startsWith("chromium-")).sort().reverse()) {
      const binary = join(cache, dir, "chrome-linux", "chrome");
      if (existsSync(binary)) return binary;
    }
  }
  throw new Error("No Chromium found: set CHROME to one");
}

const port = 4700 + Math.floor(Math.random() * 200);
const vite = spawn(join(root, "node_modules", ".bin", "vite"), ["--port", String(port), "--strictPort", "--host", "127.0.0.1"], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (chunk) => String(chunk).includes("Local:") && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited with ${code}`)));
});

// The folder each language's pictures go in, and the language the app is set to.
const LANGS = { en: "en", ru: "ru", zh: "zh-Hans" };

const report = [];
const browser = await launch(findChrome());

/** One scene, shot and encoded as it would be kept (WebP). */
async function shoot(scene, lang) {
  const page = await browser.page({ ...SCENES[scene], scale: 2 });
  await page.goto(`http://127.0.0.1:${port}/site/screens/index.html?scene=${scene}&lang=${LANGS[lang]}`, 2500);
  const png = join(out, lang, `${scene}.png`);
  await page.shot(png);
  if (page.errors.length) console.warn(`${lang}/${scene}:`, page.errors.join("\n"));
  await page.close();
  const webp = await sharp(png).webp({ quality: 90, effort: 6 }).toBuffer();
  rmSync(png);
  return webp;
}

try {
  const langs = process.env.LANGS ? process.env.LANGS.split(",") : Object.keys(LANGS);
  for (const lang of langs) {
    mkdirSync(join(out, lang), { recursive: true });
    for (const scene of wanted) {
      const webp = join(out, lang, `${scene}.webp`);
      const fresh = await shoot(scene, lang);
      const share = existsSync(webp) ? changedShare(await rgba(webp), await rgba(fresh)) : 1;
      let replace = values.force || share > threshold;
      let note = "";
      // A scene caught half-drawn (a busy machine) looks like a change: a
      // second shot has to agree with the first before the file is replaced.
      if (replace && !values.force && existsSync(webp)) {
        const again = await shoot(scene, lang);
        if (changedShare(await rgba(fresh), await rgba(again)) > threshold) {
          replace = false;
          note = "  (two shots disagree: kept as it was)";
        }
      }
      if (replace) {
        writeFileSync(`${webp}.new`, fresh);
        renameSync(`${webp}.new`, webp);
      }
      report.push({ file: `${lang}/${scene}.webp`, changed: share, replaced: replace });
      console.log(`${lang}/${scene}.webp  ${(share * 100).toFixed(2)} % changed${replace ? "  → replaced" : ""}${note}`);
    }
  }
} finally {
  await browser.close();
  vite.kill();
}

if (values.report) writeFileSync(values.report, JSON.stringify({ threshold, shots: report }, null, 2) + "\n");
const replaced = report.filter((r) => r.replaced).length;
console.log(`${replaced} of ${report.length} replaced (threshold ${(threshold * 100).toFixed(2)} %)`);
