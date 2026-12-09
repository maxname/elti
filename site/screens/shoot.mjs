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

import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import sharp from "sharp";

import { launch } from "./cdp.mjs";
import { findChrome } from "./chrome.mjs";
import { startVite } from "./serve.mjs";
import { THRESHOLD, changedShare, rgba } from "./compare.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const out = join(here, "..", "src", "assets", "screens");

const MAIN = { width: 1280, height: 800 };
const SETTINGS = { width: 760, height: 740 };
// A phone: an iPhone 15's screen, in points (the phone's scenes, phone-*).
const PHONE = { width: 390, height: 844, mobile: true };
// A tablet: an 11-inch iPad on its side, in points (the tablet's scenes, tablet-*).
const TABLET = { width: 1180, height: 820, mobile: true };
// The menu bar item's panel, as tall as it is with the demo's tunnels (fit.mjs).
const MENU_BAR = { width: 330, height: 449 };
const SCENES = {
  hosts: MAIN,
  messages: MAIN,
  "phone-messages": PHONE,
  hostsSelection: MAIN,
  discovery: MAIN,
  hostSources: MAIN,
  serialEditor: MAIN,
  hostEditorAgents: MAIN,
  "timed-access": MAIN,
  clientImport: MAIN,
  split: MAIN,
  terminal: MAIN,
  "terminal-ai": MAIN,
  files: MAIN,
  fileEditConflict: MAIN,
  fileCompare: MAIN,
  forwards: MAIN,
  proxmox: MAIN,
  proxmoxVm: MAIN,
  proxmoxVmNoConsole: MAIN,
  proxmoxVmSsh: MAIN,
  kubernetes: MAIN,
  kubeLogs: MAIN,
  journal: MAIN,
  snippets: MAIN,
  snippetRun: MAIN,
  snippetParameters: MAIN,
  snippetRecipe: MAIN,
  keys: MAIN,
  knownHosts: MAIN,
  palette: MAIN,
  shortcuts: MAIN,
  newHostAddress: MAIN,
  quickConnect: MAIN,
  quickSession: MAIN,
  "settings-vault": SETTINGS,
  "settings-sync": SETTINGS,
  "settings-sync-webdav": SETTINGS,
  "settings-sync-s3": SETTINGS,
  "settings-sync-git": SETTINGS,
  "settings-sync-unchecked": SETTINGS,
  "settings-sync-start": SETTINGS,
  ...(process.env.ELTI_ACCOUNT === "1" ? { "settings-team": SETTINGS, "team-hosts": MAIN } : {}),
  "phone-hosts": PHONE,
  "phone-hosts-swipe": PHONE,
  "phone-hostEditor": PHONE,
  "phone-snippets": PHONE,
  "phone-terminal": PHONE,
  "phone-terminal-symbols": PHONE,
  "phone-terminal-key-settings": PHONE,
  "phone-journal": PHONE,
  "phone-files": PHONE,
  "phone-environments": PHONE,
  "phone-environments-ios": PHONE,
  "phone-proxmoxVm": PHONE,
  "phone-vault": PHONE,
  "phone-forwards": PHONE,
  "tablet-terminal": TABLET,
  "settings-terminal": SETTINGS,
  "settings-general": SETTINGS,
  "settings-general-linux": SETTINGS,
  menubar: MENU_BAR,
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

const { port, stop } = await startVite(root);

// The folder each language's pictures go in, and the language the app is set to.
const LANGS = { en: "en", ru: "ru", zh: "zh-Hans" };

const report = [];
const browser = await launch(findChrome());

/** One scene, shot and encoded as it would be kept (WebP). */
async function shoot(scene, lang) {
  const page = await browser.page({ ...SCENES[scene], scale: 2 });
  const png = join(out, lang, `${scene}.png`);
  try {
    await page.goto(`http://127.0.0.1:${port}/site/screens/index.html?scene=${scene}&lang=${LANGS[lang]}`, 400);
    // The fixture marks the scene ready after fonts load and its sheets open, as in fit.mjs.
    const ready = await page.eval(`new Promise((resolve) => {
      const deadline = Date.now() + 20000;
      function check() {
        if (window.sceneReady) resolve(true);
        else if (Date.now() > deadline) resolve(false);
        else setTimeout(check, 25);
      }
      check();
    })`);
    if (!ready) throw new Error(`${lang}/${scene} did not get ready: ${page.errors.join(" ")}`);
    await page.eval("new Promise((resolve) => setTimeout(resolve, 350))");
    await page.shot(png);
    if (page.errors.length) console.warn(`${lang}/${scene}:`, page.errors.join("\n"));
  } finally {
    await page.close();
  }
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
  stop();
}

if (values.report) writeFileSync(values.report, JSON.stringify({ threshold, shots: report }, null, 2) + "\n");
const replaced = report.filter((r) => r.replaced).length;
console.log(`${replaced} of ${report.length} replaced (threshold ${(threshold * 100).toFixed(2)} %)`);
