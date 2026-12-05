import sharp from "sharp";
const [dir, out, ...names] = process.argv.slice(2);
const w = 390, h = 844;
const tiles = await Promise.all(names.map((n) => sharp(`${dir}/${n}.png`).resize(w, h).toBuffer()));
await sharp({ create: { width: w * names.length, height: h, channels: 3, background: "#000" } })
  .composite(tiles.map((input, i) => ({ input, left: i * w, top: 0 })))
  .png().toFile(out);
