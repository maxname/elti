// How much two screenshots differ: the share of pixels that changed by more
// than a little, so that the noise of a different machine's anti-aliasing is
// not taken for a change of the app.

import sharp from "sharp";

/** Off by more than this in any channel (0–255), a pixel counts as changed. */
export const TOLERANCE = 32;

/** A screenshot is replaced when more than this share of its pixels changed. */
export const THRESHOLD = 0.005;

/**
 * The share of pixels (0–1) that differ between two RGBA images of the same
 * size; 1 when the sizes differ.
 */
export function changedShare(a, b, tolerance = TOLERANCE) {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let changed = 0;
  const pixels = a.width * a.height;
  for (let at = 0; at < pixels * 4; at += 4) {
    if (
      Math.abs(a.data[at] - b.data[at]) > tolerance ||
      Math.abs(a.data[at + 1] - b.data[at + 1]) > tolerance ||
      Math.abs(a.data[at + 2] - b.data[at + 2]) > tolerance ||
      Math.abs(a.data[at + 3] - b.data[at + 3]) > tolerance
    ) {
      changed++;
    }
  }
  return pixels ? changed / pixels : 0;
}

/** An image file (or buffer) as raw RGBA. */
export async function rgba(input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
