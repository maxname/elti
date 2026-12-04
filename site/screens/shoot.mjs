// Takes the screenshots of the app that the site shows: the real interface
// (site/screens/main.tsx, Tauri stubbed, demo data) served by the app's own
// Vite, shot in headless Chromium, saved as WebP in src/assets/screens/.
//
//   CHROME=/path/to/chromium pnpm --dir site screens [scene…]
//
// Needs the app's dependencies (`pnpm install` at the root); the site build
// does not run this.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { launch } from "./cdp.mjs";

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
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENES);

const port = 4700 + Math.floor(Math.random() * 200);
const vite = spawn(join(root, "node_modules", ".bin", "vite"), ["--port", String(port), "--strictPort"], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (chunk) => String(chunk).includes("Local:") && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited with ${code}`)));
});

const browser = await launch();
try {
  for (const lang of ["en", "ru"]) {
    mkdirSync(join(out, lang), { recursive: true });
    for (const scene of wanted) {
      const size = SCENES[scene];
      const page = await browser.page({ ...size, scale: 2 });
      await page.goto(`http://localhost:${port}/site/screens/index.html?scene=${scene}&lang=${lang}`, 2500);
      const png = join(out, lang, `${scene}.png`);
      await page.shot(png);
      await sharp(png).webp({ quality: 90, effort: 6 }).toFile(join(out, lang, `${scene}.webp`));
      await import("node:fs").then((fs) => fs.rmSync(png));
      if (page.errors.length) console.warn(`${lang}/${scene}:`, page.errors.join("\n"));
      console.log(`${lang}/${scene}.webp`);
      await page.close();
    }
  }
} finally {
  await browser.close();
  vite.kill();
}
