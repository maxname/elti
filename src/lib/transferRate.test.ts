import { describe, expect, it } from "vitest";

import { RATE_WINDOW_MS, type RateSample, addSample, rateOf } from "./transferRate";

function feed(reports: [number, number][]): RateSample[] {
  return reports.reduce<RateSample[]>((samples, [at, moved]) => addSample(samples, { at, moved }), []);
}

describe("transfer speed", () => {
  it("is not known until the reports span enough time", () => {
    expect(rateOf([])).toBeNull();
    expect(rateOf(feed([[0, 0]]))).toBeNull();
    expect(rateOf(feed([[0, 0], [120, 300_000]]))).toBeNull();
  });

  it("is the bytes moved over the time they took", () => {
    const reports: [number, number][] = [];
    for (let at = 0; at <= 2400; at += 120) reports.push([at, at * 2400]);
    expect(rateOf(feed(reports))).toBeCloseTo(2_400_000);
  });

  it("follows a change of pace within the window", () => {
    const reports: [number, number][] = [];
    let moved = 0;
    for (let at = 0; at <= 10_000; at += 100) {
      reports.push([at, moved]);
      moved += at < 5000 ? 100_000 : 10_000;
    }
    const samples = feed(reports);
    expect(samples[0].at).toBeGreaterThanOrEqual(10_000 - RATE_WINDOW_MS - 100);
    expect(rateOf(samples)).toBeCloseTo(100_000);
  });

  it("starts over when another attempt reports fewer bytes", () => {
    const samples = feed([
      [0, 0],
      [1000, 5_000_000],
      [1100, 0],
    ]);
    expect(samples).toEqual([{ at: 1100, moved: 0 }]);
    expect(rateOf(samples)).toBeNull();
  });

  it("is zero when nothing moves", () => {
    expect(rateOf(feed([[0, 500], [1000, 500], [2000, 500]]))).toBe(0);
  });
});
