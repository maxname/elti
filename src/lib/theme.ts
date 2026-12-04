// Dark or light. Settings › General names one, or "system" to follow the
// system's preference (`prefers-color-scheme`) and change when it does.
//
// The choice is resolved here and written on the page as
// `<html data-theme="dark|light">`: src/styles.css keeps one set of colour
// tokens for each, and `color-scheme` follows, so the web view's own
// scrollbars and pop-ups match. Every window applies the setting itself as it
// arrives (`settings-changed`), so a change shows everywhere at once. The
// Rust shell tells the windows' title bars the same (`apply_appearance`).

import { create } from "zustand";

export type Scheme = "dark" | "light";
export type AppearanceSetting = "system" | Scheme;

const LIGHT_QUERY = "(prefers-color-scheme: light)";
/** The last appearance shown, so a window opens in it before the settings are read. */
const REMEMBERED = "appearance";

/** The scheme to show: the one chosen, or the system's for "system". */
export function resolveScheme(setting: AppearanceSetting, systemPrefersLight: boolean): Scheme {
  if (setting === "dark" || setting === "light") return setting;
  return systemPrefersLight ? "light" : "dark";
}

interface ThemeState {
  setting: AppearanceSetting;
  /** What is shown now. */
  scheme: Scheme;
}

export const useTheme = create<ThemeState>(() => ({ setting: "system", scheme: "dark" }));

let query: MediaQueryList | null = null;

function systemPrefersLight(): boolean {
  return query?.matches ?? false;
}

function show(scheme: Scheme) {
  if (typeof document !== "undefined") document.documentElement.dataset.theme = scheme;
  if (useTheme.getState().scheme !== scheme) useTheme.setState({ scheme });
}

function apply() {
  show(resolveScheme(useTheme.getState().setting, systemPrefersLight()));
}

/** Shows the appearance the settings name, from now on. */
export function applyAppearanceSetting(setting: AppearanceSetting | undefined) {
  // A setting this version does not know (from a later one) is the system's.
  const known: AppearanceSetting = setting === "dark" || setting === "light" ? setting : "system";
  if (useTheme.getState().setting !== known) useTheme.setState({ setting: known });
  apply();
  try {
    localStorage.setItem(REMEMBERED, known);
  } catch {
    // Only the first frame of the next window depends on it.
  }
}

/**
 * Starts following the system's preference, and shows the appearance last
 * chosen until the settings are read. Returns what stops the following.
 */
export function startTheme(): () => void {
  query = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(LIGHT_QUERY) : null;
  let remembered: string | null = null;
  try {
    remembered = localStorage.getItem(REMEMBERED);
  } catch {
    // Then the system's, until the settings say otherwise.
  }
  applyAppearanceSetting((remembered ?? undefined) as AppearanceSetting | undefined);
  const changed = () => apply();
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
}
