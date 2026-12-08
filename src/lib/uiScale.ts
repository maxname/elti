// The size of the whole interface on a computer: Settings › General, 90 to
// 125 %, and ⇧⌘+ ⇧⌘− ⇧⌘0 (Ctrl+Shift elsewhere). One scale for the main
// window and Settings, kept in the settings as any other, so the keys change
// what the settings show.
//
// The web view draws the page larger, as a browser's zoom does (the shell's
// `window_scale`, src-tauri/src/ui_scale.rs): every size in the stylesheet
// stays as it is written, and the 11 px of a status bar is 13.75 px at 125 %.
// Each window asks for the scale itself as it reads the settings. A phone
// follows the system's text size instead, and the menu bar item's panel is a
// window of a fixed size: neither is scaled.

import { api } from "./api";
import { isPhone, osFromAgent } from "./platform";
import { useStore } from "./store";

/** The scales the core keeps, in percent (`ui_scale()` in crates/sshterm-core/src/settings.rs). */
export const UI_SCALE_MIN = 90;
export const UI_SCALE_MAX = 125;
export const UI_SCALE_STEP = 5;
export const UI_SCALE_DEFAULT = 100;

export type UiScaleStep = "bigger" | "smaller" | "reset";

/** `percent` as a scale the settings keep: within the limits, on a step; the default for what is no number. */
export function uiScale(percent: number | null | undefined): number {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return UI_SCALE_DEFAULT;
  const within = Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, percent));
  return Math.round(within / UI_SCALE_STEP) * UI_SCALE_STEP;
}

/** Every scale there is, smallest first: what Settings offers. */
export const UI_SCALES: readonly number[] = Array.from({ length: (UI_SCALE_MAX - UI_SCALE_MIN) / UI_SCALE_STEP + 1 }, (_, at) => UI_SCALE_MIN + at * UI_SCALE_STEP);

/** The scale after a step from `percent`: one step up or down within the limits, or the default. */
export function steppedUiScale(percent: number | null | undefined, step: UiScaleStep): number {
  if (step === "reset") return UI_SCALE_DEFAULT;
  return uiScale(uiScale(percent) + (step === "bigger" ? UI_SCALE_STEP : -UI_SCALE_STEP));
}

/** Whether this window is scaled at all: not on a phone, and not the menu bar item's panel. */
export function scalesInterface(os: string | undefined, label: string | undefined): boolean {
  return !isPhone(os) && label !== "tray";
}

/**
 * Changes the scale by a step, kept as any setting is; at a limit nothing
 * changes. False where the interface is not scaled (a phone): the key is not
 * Elti's then.
 */
export function stepUiScale(step: UiScaleStep): boolean {
  const { info, settings, saveSettings } = useStore.getState();
  if (isPhone(info?.capabilities.os ?? osFromAgent(typeof navigator === "undefined" ? "" : navigator.userAgent))) return false;
  const now = uiScale(settings.general.uiScale);
  const next = steppedUiScale(now, step);
  if (next !== now) void saveSettings((kept) => ({ ...kept, general: { ...kept.general, uiScale: next } }));
  return true;
}

/** The last scale shown, so a window opens at it before the settings are read. */
const REMEMBERED = "ui-scale";

let shown: number | null = null;

function show(percent: number) {
  const scale = uiScale(percent);
  if (scale === shown) return;
  shown = scale;
  // A web view that cannot be scaled leaves the page as it is: nothing to say.
  void api.windowScale(scale).catch(() => undefined);
  try {
    localStorage.setItem(REMEMBERED, String(scale));
  } catch {
    // Only the first frame of the next window depends on it.
  }
}

/**
 * Draws this window at the scale of the settings, from now on: the one last
 * shown until they are read, then theirs, whenever it changes (here, in
 * another window, or on another device through sync). Returns what stops it.
 */
export function startUiScale(label: string): () => void {
  shown = null;
  if (!scalesInterface(osFromAgent(typeof navigator === "undefined" ? "" : navigator.userAgent), label)) return () => undefined;
  let remembered: string | null = null;
  try {
    remembered = localStorage.getItem(REMEMBERED);
  } catch {
    // Then 100 %, until the settings say otherwise.
  }
  // Nothing remembered and nothing chosen is 100 %, which a new window is at already.
  if (remembered !== null && uiScale(Number(remembered)) !== UI_SCALE_DEFAULT) show(Number(remembered));
  else shown = UI_SCALE_DEFAULT;
  return useStore.subscribe((state, before) => {
    if (state.settings !== before.settings) show(uiScale(state.settings.general.uiScale));
  });
}
