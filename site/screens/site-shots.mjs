// Screenshots of the built site (dist/), for review: each page at desktop
// and phone width, full length. Serves dist/ itself on a free port.
//   CHROME=/path/to/chromium node screens/site-shots.mjs <out dir> [/path …]
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { launch } from "./cdp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "..", "dist");
const out = process.argv[2];
const paths = process.argv.slice(3).length ? process.argv.slice(3) : ["/", "/ru/", "/docs/terminal/", "/ru/docs/terminal/"];
mkdirSync(out, { recursive: true });

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json", ".xml": "application/xml", ".txt": "text/plain" };
const server = createServer((req, res) => {
  let file = join(dist, decodeURIComponent(new URL(req.url, "http://x").pathname));
  // Only what is in dist/, whatever the path says.
  if (file !== dist && !file.startsWith(dist + sep)) {
    res.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) {
    res.writeHead(404, { "content-type": TYPES[".html"] });
    createReadStream(join(dist, "404.html")).on("error", () => res.end()).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://localhost:${server.address().port}`;
console.log(base);

const sizes = { desktop: { width: 1440, height: 900, scale: 1 }, phone: { width: 390, height: 844, scale: 2, mobile: true } };
const browser = await launch();
try {
  for (const path of paths) {
    for (const [kind, size] of Object.entries(sizes)) {
      const page = await browser.page(size);
      await page.goto(base + path, 800);
      // Lazy pictures load as they come into view: bring them all in first.
      await page.eval(`(async () => { document.querySelectorAll('img[loading="lazy"]').forEach((i) => (i.loading = "eager")); await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); })()`);
      const name = `${path.replace(/^\/|\/$/g, "").replace(/\//g, "-") || "en"}-${kind}.png`;
      await page.shot(join(out, name), { fullPage: true });
      if (page.errors.length) console.warn(path, page.errors);
      console.log(name);
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
