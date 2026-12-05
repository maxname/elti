// Which Chromium to shoot and measure with: $CHROME, else the first of
// google-chrome, chromium, chromium-browser on the PATH, else Playwright's
// download in ~/.cache/ms-playwright.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export function findChrome() {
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
