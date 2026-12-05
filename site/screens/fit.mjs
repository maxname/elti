// Checks that the words of the interface fit, on every screen and in every
// language: the real interface (site/screens/main.tsx, Tauri stubbed, demo
// data) in headless Chromium at the window's default size, measured.
//
//   pnpm fit [scene…] [--shots dir] [--size 1440x900]
//
// A screen fails when a piece of text is wider than the box it is in
// (scrollWidth > clientWidth): a button, a column heading, a label, a date cut
// off or spilling out. Text that is meant to end in an ellipsis because it is
// the user's own (a host's address, a path, a command, a fingerprint) is
// marked `data-clip` and left out, with whatever is inside it. Scrolling boxes (overflow: auto), text only
// screen readers get (.sr-only) and the terminal's screen are not measured. What cannot be measured this way: a word cut by
// `overflow: clip` on an ancestor that has no box of its own, and colour.
//
// --shots saves a picture of every screen in every language (PR screenshots).
// Chromium: $CHROME, else the one shoot.mjs finds.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { launch } from "./cdp.mjs";
import { findChrome } from "./chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

// The default sizes of the windows (src-tauri/tauri.conf.json, settings_window.rs).
const MAIN = { width: 1280, height: 820 };
const SETTINGS = { width: 760, height: 640 };
export const SCENES = {
  hosts: MAIN,
  hostEditor: MAIN,
  newHost: MAIN,
  importConfig: MAIN,
  split: MAIN,
  terminal: MAIN,
  connecting: MAIN,
  hostKey: MAIN,
  hostKeyChanged: MAIN,
  password: MAIN,
  files: MAIN,
  permissions: MAIN,
  forwards: MAIN,
  forwardStopped: MAIN,
  forwardEditor: MAIN,
  snippets: MAIN,
  snippetEditor: MAIN,
  snippetRun: MAIN,
  keys: MAIN,
  newKey: MAIN,
  knownHosts: MAIN,
  importKnownHosts: MAIN,
  environments: MAIN,
  palette: MAIN,
  "settings-general": SETTINGS,
  "settings-terminal": SETTINGS,
  "settings-connections": SETTINGS,
  "settings-vault": SETTINGS,
};
const LANGS = ["en", "ru", "zh-Hans"];

const { values, positionals } = parseArgs({ allowPositionals: true, options: { shots: { type: "string" }, size: { type: "string" } } });
// --size 1440x900: another window size than the default (the mockups' artboards are 1440 × 900).
const size = values.size && Object.fromEntries(values.size.split("x").map((n, i) => [i ? "height" : "width", Number(n)]));
const wanted = positionals.length ? positionals : Object.keys(SCENES);
for (const scene of wanted) if (!SCENES[scene]) throw new Error(`No scene ${scene}: ${Object.keys(SCENES).join(", ")}`);
const langs = process.env.LANGS ? process.env.LANGS.split(",") : LANGS;

/**
 * Runs in the page: every box that holds text and is narrower than it. Inline
 * boxes have no width of their own, so the text is measured in the nearest
 * box that has one.
 */
function measure() {
  const scrolls = (style) => style.overflowX === "auto" || style.overflowX === "scroll";
  const seen = new Set();
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    let box = node.parentElement;
    if (!box || box.closest("[data-clip], .xterm, script, style, [aria-hidden=true], .sr-only")) continue;
    // Up to each box that holds this text, as far as one that scrolls.
    for (; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (scrolls(style)) break;
      if (style.display === "inline" || style.display === "contents") continue;
      if (seen.has(box)) break;
      seen.add(box);
      if (style.visibility === "hidden" || box.getClientRects().length === 0) break;
      if (box.scrollWidth > box.clientWidth) {
        const name = box.tagName.toLowerCase() + (box.getAttribute("role") ? `[role=${box.getAttribute("role")}]` : "");
        found.push({ box: name, text: box.textContent.trim().replace(/\s+/g, " ").slice(0, 80), over: box.scrollWidth - box.clientWidth, width: box.clientWidth });
      }
    }
  }
  return found;
}

/** Each step of the run has a time limit, so that a stuck browser fails the job and says where, rather than hanging it. */
function within(what, promise, ms = 60_000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const chrome = findChrome();
console.log(`Chromium: ${chrome}`);
const port = 4900 + Math.floor(Math.random() * 300);
const vite = spawn(join(root, "node_modules", ".bin", "vite"), ["--port", String(port), "--strictPort", "--host", "127.0.0.1"], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
process.on("exit", () => vite.kill());
await within("starting Vite", new Promise((resolve, reject) => {
  vite.stdout.on("data", (chunk) => String(chunk).includes("Local:") && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited with ${code}`)));
}));
console.log(`Vite on port ${port}`);

const browser = await within("starting Chromium", launch(chrome));
console.log("Chromium started");
let failures = 0;
try {
  if (values.shots) for (const lang of langs) mkdirSync(join(values.shots, lang), { recursive: true });
  for (const scene of wanted) {
    for (const lang of langs) {
      const page = await within(`${scene} (${lang}): opening a page`, browser.page({ ...(size || SCENES[scene]), scale: values.shots ? 2 : 1 }));
      await within(`${scene} (${lang}): loading`, page.goto(`http://127.0.0.1:${port}/site/screens/index.html?scene=${scene}&lang=${lang}`, 400));
      // The scene says when it is set (window.sceneReady), fonts loaded and sheets open; a scene that never does fails.
      const ready = await within(
        `${scene} (${lang}): setting the scene`,
        page.eval("new Promise((r) => { const end = Date.now() + 20000; const t = () => (window.sceneReady ? r(true) : Date.now() > end ? r(false) : setTimeout(t, 25)); t(); })"),
      );
      if (!ready) {
        failures += 1;
        console.log(`✗ ${scene} (${lang}): the scene did not get ready in 20 s ${page.errors.join(" ")}`);
        await page.close();
        continue;
      }
      await page.eval("new Promise((r) => setTimeout(r, 350))");
      const found = await within(`${scene} (${lang}): measuring`, page.eval(`(${measure})()`));
      if (values.shots) await page.shot(join(values.shots, lang, `${scene}.png`));
      for (const error of page.errors) console.warn(`${lang}/${scene}: ${error}`);
      await page.close();
      if (found.length) {
        failures += found.length;
        console.log(`✗ ${scene} (${lang})`);
        for (const f of found) console.log(`    ${f.box} ${f.width}px, ${f.over}px too narrow: “${f.text}”`);
      } else {
        console.log(`✓ ${scene} (${lang})`);
      }
    }
  }
} finally {
  await browser.close();
  vite.kill();
}

if (failures) {
  console.log(`\n${failures} piece(s) of text do not fit. Make room for them (wrap, widen, a shorter form of a date); do not shorten the translation.`);
  process.exit(1);
}
console.log(`\nEverything fits: ${wanted.length} screens × ${langs.length} languages.`);
