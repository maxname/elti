// How fast a transfer goes: bytes moved over the last few seconds, from the
// progress reports the core sends about eight times a second.

/** One progress report: when it came, and how many bytes had moved by then. */
export interface RateSample {
  at: number;
  /** Bytes this attempt copied, without what an earlier attempt had copied already. */
  moved: number;
}

/** How far back the speed looks: long enough to be steady, short enough to follow a change. */
export const RATE_WINDOW_MS = 3000;
/** Under this much time between the oldest and newest report the speed is not known yet. */
export const RATE_MIN_SPAN_MS = 600;

/**
 * Adds a report to those of the window. Reports older than the window go,
 * except the newest of them, which keeps the window full. A report that has
 * fewer bytes than the last (another attempt) starts over.
 */
export function addSample(samples: readonly RateSample[], sample: RateSample): RateSample[] {
  const last = samples.at(-1);
  if (!last || sample.moved < last.moved || sample.at < last.at) return [sample];
  const kept = [...samples, sample];
  const cut = sample.at - RATE_WINDOW_MS;
  let first = 0;
  while (first + 1 < kept.length && kept[first + 1].at <= cut) first += 1;
  return kept.slice(first);
}

/** Bytes per second over the window, or `null` until the window spans enough time to say. */
export function rateOf(samples: readonly RateSample[]): number | null {
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const span = last.at - first.at;
  if (span < RATE_MIN_SPAN_MS) return null;
  return ((last.moved - first.moved) * 1000) / span;
}
