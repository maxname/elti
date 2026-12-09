// Checks that the words of the interface fit, on every screen and in every
// language: the real interface (site/screens/main.tsx, Tauri stubbed, demo
// data) in headless Chromium at the window's default size, measured.
//
//   pnpm fit [scene…] [--shots dir] [--size 1440x900] [--os ios|android]
//
// A screen fails when a piece of text is wider than the box it is in
// (scrollWidth > clientWidth): a button, a column heading, a label, a date cut
// off or spilling out; or, where text may wrap onto a set number of lines
// (line-clamp), taller than they are (scrollHeight > clientHeight). Text that is meant to end in an ellipsis because it is
// the user's own (a host's address, a path, a command, a fingerprint) is
// marked `data-clip` and left out, with whatever is inside it. Scrolling boxes (overflow: auto), text only
// screen readers get (.sr-only) and the terminal's screen are not measured. What cannot be measured this way: a word cut by
// `overflow: clip` on an ancestor that has no box of its own, and colour.
// Phone scenes also check touch targets against the 44 pt rule.
//
// --shots saves a picture of every screen in every language (PR screenshots).
// Chromium: $CHROME, else the one shoot.mjs finds.

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { launch } from "./cdp.mjs";
import { findChrome } from "./chrome.mjs";
import { startVite } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

// The default sizes of the windows (src-tauri/tauri.conf.json, settings_window.rs).
const MAIN = { width: 1280, height: 820 };
const SETTINGS = { width: 760, height: 740 };
// A phone: an iPhone 15's screen, in points (the phone's scenes, phone-*).
const PHONE = { width: 390, height: 844, mobile: true };
// A tablet upright, in points: an iPad's narrower side, where the two columns have the least room (the tablet's scenes, tablet-*).
const TABLET = { width: 820, height: 1180, mobile: true };
// The menu bar item's panel: as wide as its window (src-tauri/src/tray_panel.rs), as tall as it is with the demo's tunnels.
const MENU_BAR = { width: 330, height: 449 };
export const SCENES = {
  hosts: MAIN,
  messages: MAIN,
  "phone-messages": PHONE,
  discovery: MAIN,
  hostSources: MAIN,
  hostSourceEdit: MAIN,
  hostSourceChecked: MAIN,
  hostSourceMoved: MAIN,
  hostSourceProxmox: MAIN,
  "phone-hostSources": PHONE,
  "phone-hostSourceEdit": PHONE,
  hostsSelection: MAIN,
  hostsMove: MAIN,
  hostsTags: MAIN,
  hostsDrag: MAIN,
  filesDrag: MAIN,
  serialEditor: MAIN,
  clientImport: MAIN,
  hostEditor: MAIN,
  "timed-access": MAIN,
  "phone-timed-access": PHONE,
  newHost: MAIN,
  newHostAddress: MAIN,
  quickConnect: MAIN,
  quickSession: MAIN,
  importConfig: MAIN,
  split: MAIN,
  terminal: MAIN,
  tabNames: MAIN,
  "terminal-ai": MAIN,
  "phone-terminal-ai": PHONE,
  connecting: MAIN,
  hostKey: MAIN,
  hostKeyChanged: MAIN,
  password: MAIN,
  files: MAIN,
  fileEditConflict: MAIN,
  fileEditClose: MAIN,
  fileComparePicker: MAIN,
  fileCompare: MAIN,
  fileTools: MAIN,
  permissions: MAIN,
  forwards: MAIN,
  forwardStopped: MAIN,
  forwardEditor: MAIN,
  journal: MAIN,
  journalRerun: MAIN,
  snippets: MAIN,
  snippetEditor: MAIN,
  snippetRun: MAIN,
  snippetParameters: MAIN,
  snippetRecipe: MAIN,
  keys: MAIN,
  newKey: MAIN,
  knownHosts: MAIN,
  importKnownHosts: MAIN,
  environments: MAIN,
  proxmox: MAIN,
  proxmoxVm: MAIN,
  proxmoxVmNoConsole: MAIN,
  proxmoxVmSsh: MAIN,
  kubernetes: MAIN,
  kubePod: MAIN,
  kubeForward: MAIN,
  kubeDenied: MAIN,
  kubeLogs: MAIN,
  palette: MAIN,
  paletteCommands: MAIN,
  shortcuts: MAIN,
  "settings-general": SETTINGS,
  "settings-general-linux": SETTINGS,
  "settings-terminal": SETTINGS,
  "settings-connections": SETTINGS,
  "settings-vault": SETTINGS,
  "settings-sync": SETTINGS,
  "settings-sync-webdav": SETTINGS,
  "settings-sync-s3": SETTINGS,
  "settings-sync-git": SETTINGS,
  "settings-sync-unchecked": SETTINGS,
  "settings-sync-start": SETTINGS,
  ...(process.env.ELTI_ACCOUNT === "1" ? { "settings-team": SETTINGS, "team-hosts": MAIN, "phone-account": PHONE } : {}),
  menubar: MENU_BAR,
  "phone-hosts": PHONE,
  "phone-host-search": PHONE,
  "phone-hosts-swipe": PHONE,
  "phone-terminal": PHONE,
  "phone-terminal-symbols": PHONE,
  "phone-terminal-key-settings": PHONE,
  "phone-journal": PHONE,
  "phone-journal-entry": PHONE,
  "phone-journal-rerun": PHONE,
  "phone-journal-export": PHONE,
  "phone-files": PHONE,
  "phone-environments": PHONE,
  "phone-environments-ios": PHONE,
  "phone-proxmoxVm": PHONE,
  "phone-hostEditor": PHONE,
  "phone-hostEditor-colours": PHONE,
  "phone-newHost": PHONE,
  "phone-discard": PHONE,
  "phone-snippets": PHONE,
  "phone-settings": PHONE,
  "phone-general": PHONE,
  "phone-terminal-settings": PHONE,
  "phone-connections": PHONE,
  "phone-sync": PHONE,
  "phone-vault": PHONE,
  "phone-keys": PHONE,
  "phone-knownHosts": PHONE,
  "phone-forwards": PHONE,
  "phone-forwards-android": PHONE,
  "phone-forward-details": PHONE,
  "phone-forward-editor": PHONE,
  "phone-lock": PHONE,
  "tablet-hosts": TABLET,
  "tablet-terminal": TABLET,
  "tablet-settings": TABLET,
  "tablet-hostEditor": TABLET,
  "tablet-menu": TABLET,
};
const LANGS = ["en", "ru", "zh-Hans"];

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  shots: { type: "string" },
  size: { type: "string" },
  os: { type: "string" },
} });
if (values.os && !["ios", "android"].includes(values.os)) throw new Error("--os must be ios or android");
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
      const name = box.tagName.toLowerCase() + (box.getAttribute("role") ? `[role=${box.getAttribute("role")}]` : "");
      const text = box.textContent.trim().replace(/\s+/g, " ").slice(0, 80);
      if (box.scrollWidth > box.clientWidth) {
        found.push({ box: name, text, over: box.scrollWidth - box.clientWidth, width: box.clientWidth });
      }
      // Words allowed a few lines (line-clamp) must not need more: the last ones would vanish.
      const clamp = style.webkitLineClamp || style.getPropertyValue("-webkit-line-clamp");
      if (clamp && clamp !== "none" && box.scrollHeight > box.clientHeight) {
        found.push({ box: `${name} (${clamp} lines)`, text, over: box.scrollHeight - box.clientHeight, width: box.clientWidth });
      }
    }
  }
  return found;
}

function measureTouchTargets() {
  const selector = "button, input, select, textarea, a[href], summary, [role=button], [role=switch], [role=radio], [role=checkbox], [role=menuitem], [role=tab], [contenteditable=true]";
  return [...document.querySelectorAll(selector)].flatMap((control) => {
    if (control.matches(":disabled, [aria-disabled=true], input[type=hidden]") ||
        control.closest("[inert], [aria-hidden=true], .xterm, .phone-keys") ||
        getComputedStyle(control).visibility !== "visible" || !control.getClientRects().length) return [];
    // A native checkbox/radio can also be activated anywhere in its associated label.
    const target = control.matches("input[type=checkbox], input[type=radio]") ? (control.labels?.[0] ?? control) : control;
    const { width, height } = target.getBoundingClientRect();
    if (width >= 44 && height >= 44) return [];
    const name = control.getAttribute("aria-label") || target.textContent.trim() || control.getAttribute("placeholder") || control.id || control.className;
    return [{ name: String(name).slice(0, 80), width, height }];
  });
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
const { port, stop } = await startVite(root, { from: 4900 });
console.log(`Vite on port ${port}`);

const browser = await within("starting Chromium", launch(chrome));
console.log("Chromium started");
let failures = 0;
let touchFailures = 0;
try {
  if (values.shots) for (const lang of langs) mkdirSync(join(values.shots, lang), { recursive: true });
  for (const scene of wanted) {
    for (const lang of langs) {
      const mobile = SCENES[scene].mobile ?? false;
      const page = await within(`${scene} (${lang}): opening a page`, browser.page({ ...SCENES[scene], ...size, scale: values.shots ? 2 : 1 }));
      const params = new URLSearchParams({ scene, lang, ...(values.os && { os: values.os }) });
      await within(`${scene} (${lang}): loading`, page.goto(`http://127.0.0.1:${port}/site/screens/index.html?${params}`, 400));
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
      const small = mobile ? await within(`${scene} (${lang}): touch targets`, page.eval(`(${measureTouchTargets})()`)) : [];
      if (values.shots) await page.shot(join(values.shots, lang, `${scene}.png`));
      for (const error of page.errors) console.warn(`${lang}/${scene}: ${error}`);
      await page.close();
      if (found.length || small.length) {
        failures += found.length;
        touchFailures += small.length;
        console.log(`✗ ${scene} (${lang})`);
        for (const f of found) console.log(`    ${f.box} ${f.width}px wide, ${f.over}px short: “${f.text}”`);
        for (const target of small) console.log(`    Touch target ${target.width.toFixed(1)}×${target.height.toFixed(1)}pt: “${target.name}”`);
      } else {
        console.log(`✓ ${scene} (${lang})`);
      }
    }
  }
} finally {
  await browser.close();
  stop();
}

if (failures || touchFailures) {
  if (failures) console.log(`\n${failures} piece(s) of text do not fit. Make room for them (wrap, widen, a shorter form of a date); do not shorten the translation.`);
  if (touchFailures) console.log(`\n${touchFailures} touch target(s) are smaller than 44×44pt.`);
  process.exit(1);
}
console.log(`\nEverything fits: ${wanted.length} screens × ${langs.length} languages.`);
