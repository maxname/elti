// Which system the window is on, and what differs for it: the title bar,
// the interface font, and what the machine in front of the user is called
// ("this Mac", "this PC", "this computer").
//
// The core says (`capabilities.os`); until it has, the web view's user agent
// is a good guess. The page carries it as `<html data-os="…">`, so that
// src/styles.css can pick the system's own font: Segoe UI Variable first on
// Windows, as docs/ui-rules.md (§4, §13) asks.

import { useStore } from "./store";

/** `capabilities.os` as the core names it (Rust's `std::env::consts::OS`). */
export type Os = "macos" | "windows" | "linux" | "ios" | "android" | (string & {});

/** The system a user agent string speaks of. */
export function osFromAgent(agent: string): Os {
  if (/iPhone|iPad/.test(agent)) return "ios";
  if (agent.includes("Mac")) return "macos";
  if (agent.includes("Windows")) return "windows";
  if (agent.includes("Android")) return "android";
  return "linux";
}

/** The system: the core's word for it, or the user agent's until the core has spoken. */
export function currentOs(info: { capabilities: { os: string } } | null | undefined): Os {
  if (info) return info.capabilities.os;
  return osFromAgent(typeof navigator === "undefined" ? "" : navigator.userAgent);
}

/** The system the window is on, for a component. */
export function useOs(): Os {
  return useStore((s) => currentOs(s.info));
}

/** Writes the system on the page, for the stylesheet. */
export function showOs(os: Os) {
  if (typeof document !== "undefined") document.documentElement.dataset.os = os;
}

/**
 * Whether the page draws the whole title bar, the window's own buttons
 * included. On Windows the window has no system frame (src-tauri/src/window_chrome.rs);
 * a Mac keeps its traffic lights over the page, and elsewhere the system's title bar stays.
 */
export function drawsWindowButtons(os: Os): boolean {
  return os === "windows";
}

/**
 * Whether Elti has an icon of its own outside its windows: the menu bar item
 * on a Mac, the icon in the system tray on Windows (src-tauri/src/tray.rs).
 */
export function hasTray(os: Os): boolean {
  return os === "macos" || os === "windows" || os === "linux";
}

/**
 * One of three texts for the machine in front of the user: "this Mac" on a
 * Mac, "this PC" on Windows, "this computer" elsewhere; "this phone" on
 * iOS and Android where a text for it is given.
 */
export function onThisMachine<T>(os: Os, texts: { mac: T; windows: T; other: T; phone?: T }): T {
  if (texts.phone !== undefined && isPhone(os)) return texts.phone;
  if (os === "macos") return texts.mac;
  if (os === "windows") return texts.windows;
  return texts.other;
}

/**
 * Whether the app's own keys are held with Command: on a Mac, and on an iPad
 * with a keyboard, which has the same key (src/lib/shortcuts.ts, `mac`).
 * An iPad has no menu bar to carry any of them: the page hears them all.
 */
export function usesCommandKey(os: Os | undefined): boolean {
  return os === "macos" || os === "ios";
}

/** Whether `os` is a phone's: iOS or Android. */
export function isPhone(os: Os | undefined): boolean {
  return os === "ios" || os === "android";
}
