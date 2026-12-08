// The terminal's font size from the keyboard (⌘+ ⌘− ⌘0, Ctrl elsewhere):
// one size for every terminal, the one in Settings › Terminal, so that what
// the keys change is what the settings show and what sync carries.

/** The sizes the core keeps (`normalised()` in crates/sshterm-core/src/settings.rs). */
export const FONT_SIZE_MIN = 9;
export const FONT_SIZE_MAX = 28;

export type FontSizeStep = "bigger" | "smaller" | "reset";

/** The size after a step from `size`: a point up or down within the limits, or `initial`. */
export function steppedFontSize(size: number, step: FontSizeStep, initial: number): number {
  const next = step === "reset" ? initial : Math.round(size) + (step === "bigger" ? 1 : -1);
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, next));
}
