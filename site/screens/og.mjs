// The share pictures (public/og.png, og-ru.png, og-zh.png), 1200 × 630, from og.html.
//   CHROME=/path/to/chromium pnpm --dir site exec node screens/og.mjs
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import sharp from "sharp";

import { launch } from "./cdp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const browser = await launch();
try {
  for (const lang of ["en", "ru", "zh"]) {
    const page = await browser.page({ width: 1200, height: 630, scale: 1 });
    await page.goto(`${pathToFileURL(join(here, "og.html")).href}?lang=${lang}`, 1200);
    const raw = join(here, "..", "public", lang === "en" ? "og.raw.png" : `og-${lang}.raw.png`);
    await page.shot(raw);
    await sharp(raw).png({ palette: true, quality: 90, compressionLevel: 9 }).toFile(raw.replace(".raw", ""));
    (await import("node:fs")).rmSync(raw);
    await page.close();
  }
} finally {
  await browser.close();
}
