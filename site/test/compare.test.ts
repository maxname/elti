import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { changedShare, rgba } from "../screens/compare.mjs";

const image = (width: number, height: number, fill: (x: number, y: number) => number[]) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(fill(x, y), (y * width + x) * 4);
  return { data, width, height };
};

describe("comparing screenshots", () => {
  const grey = image(10, 10, () => [100, 100, 100, 255]);

  it("ignores small differences of colour, as anti-aliasing makes", () => {
    assert.equal(changedShare(grey, image(10, 10, () => [110, 95, 100, 255])), 0);
  });

  it("counts the share of pixels that really changed", () => {
    const changed = image(10, 10, (x, y) => (y === 0 ? [250, 100, 100, 255] : [100, 100, 100, 255]));
    assert.equal(changedShare(grey, changed), 0.1);
  });

  it("takes another size as a change of everything", () => {
    assert.equal(changedShare(grey, image(10, 11, () => [100, 100, 100, 255])), 1);
  });

  it("reads a real screenshot", async () => {
    const shot = await rgba(new URL("../src/assets/screens/en/hosts.webp", import.meta.url).pathname);
    assert.ok(shot.width > 0 && shot.data.length === shot.width * shot.height * 4);
    assert.equal(changedShare(shot, shot), 0);
  });
});
