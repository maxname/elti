// The App Store's screenshots of Elti for iPhone and iPad: the phone shell of
// the real interface (site/screens/main.tsx, Tauri stubbed, demo data), as
// iOS lays it out, at each display size App Store Connect asks for, in the
// three languages of the listing. Saved as JPEG, which has no alpha channel
// (App Store Connect refuses transparency), in fastlane/screenshots/<locale>/,
// where `fastlane deliver` (.github/workflows/app-store-metadata.yml) finds
// them and tells the sizes apart by their pixels.
//
//   pnpm --dir site appstore-screens [device…]     (iphone-6.9 iphone-6.5 iphone-6.3 ipad-13)
//   LANGS=ru pnpm --dir site appstore-screens       (only some languages: en-US, ru, zh-Hans)
//
// Chromium as for shoot.mjs. Needs the app's dependencies (`pnpm install` at
// the root). Every file is shot again; git shows what changed.

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { launch } from "./cdp.mjs";
import { findChrome } from "./chrome.mjs";
import { startVite } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const out = join(root, "fastlane", "screenshots");

/**
 * The display sizes, in points, with the scale that gives App Store Connect's
 * pixel size, and the safe areas (status bar, home indicator) of the device.
 * 6.9" and 6.3" are the Dynamic Island classes (an iPhone 17 Pro Max and an
 * iPhone 17 Pro), 6.5" the Face ID class without one; 13" is the iPad's, which
 * is asked for because Elti runs on iPad (TARGETED_DEVICE_FAMILY 1,2).
 */
export const DEVICES = {
  "iphone-6.9": { width: 440, height: 956, scale: 3, safe: [62, 34], pixels: [1320, 2868] },
  "iphone-6.5": { width: 428, height: 926, scale: 3, safe: [47, 34], pixels: [1284, 2778] },
  "iphone-6.3": { width: 402, height: 874, scale: 3, safe: [62, 34], pixels: [1206, 2622] },
  "ipad-13": { width: 1032, height: 1376, scale: 2, safe: [24, 20], pixels: [2064, 2752], tablet: true },
};

/** What the listing shows, in this order: the scenes of main.tsx on an iPhone. */
export const SCENES = ["phone-hosts", "phone-terminal", "phone-files", "phone-environments-ios", "phone-keys"];

/** The listing's languages (fastlane's folder names) and the app's language for each. */
export const LOCALES = { "en-US": "en", ru: "ru", "zh-Hans": "zh-Hans" };

/** The file a scene is kept in: deliver orders a device's pictures by name. */
export function fileName(device, scene) {
  return `${device}-${SCENES.indexOf(scene) + 1}-${scene.replace(/^phone-/, "").replace(/-ios$/, "")}.jpg`;
}

async function main(args) {
  // Loaded here, so that scripts/release/ios-check.mjs can read the lists above without it.
  const { default: sharp } = await import("sharp");
  const devices = args.length ? args : Object.keys(DEVICES);
  for (const device of devices) if (!DEVICES[device]) throw new Error(`No device ${device}: ${Object.keys(DEVICES).join(", ")}`);
  const locales = process.env.LANGS ? process.env.LANGS.split(",") : Object.keys(LOCALES);
  for (const locale of locales) if (!LOCALES[locale]) throw new Error(`No locale ${locale}: ${Object.keys(LOCALES).join(", ")}`);

  const { port, stop } = await startVite(root);
  const browser = await launch(findChrome());
  try {
    for (const locale of locales) {
      const folder = join(out, locale);
      mkdirSync(folder, { recursive: true });
      for (const device of devices) {
        // A device's old pictures go first, so that a scene taken out of SCENES does not stay behind.
        for (const old of readdirSync(folder)) if (old.startsWith(`${device}-`)) rmSync(join(folder, old));
        for (const scene of SCENES) await shoot(sharp, browser, port, { locale, device, scene, file: join(folder, fileName(device, scene)) });
      }
    }
  } finally {
    await browser.close();
    stop();
  }
}

async function shoot(sharp, browser, port, { locale, device, scene, file }) {
  const { width, height, scale, safe, pixels, tablet } = DEVICES[device];
  const page = await browser.page({ width, height, scale, mobile: true });
  const raw = `${file}.raw.png`;
  try {
    const query = new URLSearchParams({ scene, lang: LOCALES[locale], os: "ios", safe: safe.join(",") });
    if (tablet) query.set("tablet", "1");
    await page.goto(`http://127.0.0.1:${port}/site/screens/index.html?${query}`, 400);
    const ready = await page.eval(`new Promise((resolve) => {
      const deadline = Date.now() + 20000;
      (function check() {
        if (window.sceneReady) resolve(true);
        else if (Date.now() > deadline) resolve(false);
        else setTimeout(check, 25);
      })();
    })`);
    if (!ready) throw new Error(`${locale}/${device}/${scene} did not get ready: ${page.errors.join(" ")}`);
    await page.eval("new Promise((resolve) => setTimeout(resolve, 350))");
    await page.shot(raw);
    if (page.errors.length) console.warn(`${locale}/${device}/${scene}:`, page.errors.join("\n"));
  } finally {
    await page.close();
  }
  const image = sharp(raw);
  const { width: w, height: h } = await image.metadata();
  if (w !== pixels[0] || h !== pixels[1]) throw new Error(`${file}: ${w}×${h}, App Store Connect wants ${pixels.join("×")}`);
  // The interface's grain makes a PNG of every picture over a megabyte; a JPEG at 85 is a quarter of that, and its text as sharp.
  writeFileSync(file, await image.removeAlpha().jpeg({ quality: 85, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer());
  rmSync(raw);
  console.log(`${locale}/${fileName(device, scene)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main(process.argv.slice(2));
}
