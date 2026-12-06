// The iOS app's icon set (src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset)
// from the full-square master, src-tauri/icon-src/ios.png: every size an
// iPhone and an iPad ask for, and the 1024 px App Store icon. All of them are
// RGB, without an alpha channel, square and uncut: App Store Connect refuses
// an upload whose icon has an alpha channel (ITMS-90717) even when every
// pixel is opaque, and iOS cuts the corners itself.
//
//   node src-tauri/icon-src/ios-appicon.mjs           writes the set and its Contents.json
//   node src-tauri/icon-src/ios-appicon.mjs --check   fails if the set differs from what it would write
//
// Uses the site's sharp (`pnpm install` at the root installs it).

import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const master = join(here, "ios.png");
export const SET = join(root, "src-tauri", "gen", "apple", "Assets.xcassets", "AppIcon.appiconset");

/** The background the master is laid on (its own edge colour), as in `tauri icon --ios-color`. */
const BACKGROUND = "#16141B";

/** [idiom, size in points, scale]: Xcode's full list for an iPhone and iPad app. */
export const ICONS = [
  ["iphone", 20, 2], ["iphone", 20, 3],
  ["iphone", 29, 2], ["iphone", 29, 3],
  ["iphone", 40, 2], ["iphone", 40, 3],
  ["iphone", 60, 2], ["iphone", 60, 3],
  ["ipad", 20, 1], ["ipad", 20, 2],
  ["ipad", 29, 1], ["ipad", 29, 2],
  ["ipad", 40, 1], ["ipad", 40, 2],
  ["ipad", 76, 1], ["ipad", 76, 2],
  ["ipad", 83.5, 2],
  ["ios-marketing", 1024, 1],
];

export const pixels = ([, size, scale]) => Math.round(size * scale);
/** One file per pixel size: an iPhone's 40@2x and an iPad's 40@2x are the same picture. */
export const fileName = (icon) => `AppIcon-${pixels(icon)}.png`;

export function contents() {
  return {
    images: ICONS.map((icon) => {
      const [idiom, size, scale] = icon;
      return { filename: fileName(icon), idiom, scale: `${scale}x`, size: `${size}x${size}` };
    }),
    info: { author: "xcode", version: 1 },
  };
}

/** The PNG's colour type from its IHDR chunk: 2 is RGB, 6 RGBA, 3 indexed. */
export function pngColorType(buffer) {
  if (buffer.toString("latin1", 12, 16) !== "IHDR") throw new Error("not a PNG");
  return buffer[25];
}

export function pngSize(buffer) {
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}

async function render() {
  const sharp = createRequire(join(root, "site", "package.json"))("sharp");
  const files = new Map();
  for (const icon of ICONS) {
    const name = fileName(icon);
    if (files.has(name)) continue;
    const size = pixels(icon);
    const png = await sharp(master)
      .flatten({ background: BACKGROUND })
      .resize(size, size, { kernel: "lanczos3" })
      .removeAlpha()
      .toColourspace("srgb")
      .png({ compressionLevel: 9 })
      .toBuffer();
    files.set(name, png);
  }
  files.set("Contents.json", Buffer.from(JSON.stringify(contents(), null, 2) + "\n"));
  return files;
}

async function main(args) {
  const files = await render();
  if (args.includes("--check")) {
    const wrong = [];
    for (const [name, data] of files) {
      const path = join(SET, name);
      if (!existsSync(path)) wrong.push(`${name} is missing`);
      else if (name.endsWith(".png") && pngColorType(readFileSync(path)) !== 2) wrong.push(`${name} is not plain RGB`);
      else if (name === "Contents.json" && readFileSync(path, "utf8") !== data.toString()) wrong.push("Contents.json differs");
    }
    for (const name of readdirSync(SET)) if (!files.has(name)) wrong.push(`${name} is not in the set`);
    if (wrong.length) {
      console.error(`AppIcon.appiconset is out of date (node src-tauri/icon-src/ios-appicon.mjs):\n  ${wrong.join("\n  ")}`);
      return 1;
    }
    console.log("AppIcon.appiconset is up to date");
    return 0;
  }
  for (const name of readdirSync(SET)) rmSync(join(SET, name));
  for (const [name, data] of files) writeFileSync(join(SET, name), data);
  console.log(`${files.size - 1} icons and Contents.json in ${SET}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2));
}
