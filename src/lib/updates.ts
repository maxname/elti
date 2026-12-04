// Updates (Settings › General › Updates): Elti asks the latest GitHub release
// whether there is a newer version (latest.json, which release.yml publishes
// beside the installers), and installs it and starts again when asked.
//
// Each window keeps its own state, but the last answer is kept in
// localStorage, which the main and Settings windows share: a check made in
// one shows in the other.

import { relaunch } from "@tauri-apps/plugin-process";
import { type Update, check } from "@tauri-apps/plugin-updater";
import { create } from "zustand";

import { errorMessage } from "./api";

export type UpdatePhase =
  /** Nothing asked yet in this window: the last answer kept (if any) is shown. */
  | "idle"
  | "checking"
  /** This version is the newest. */
  | "newest"
  /** `version` is newer and can be installed. */
  | "available"
  | "downloading"
  | "installing"
  | "failed";

/** The last answer from the release, kept between runs and windows. */
export interface LastCheck {
  /** When it was asked, in milliseconds. */
  at: number;
  /** A newer version found then, or null when the running one was the newest. */
  newer: string | null;
}

interface UpdateState {
  phase: UpdatePhase;
  /** The newer version, while one is available or being installed. */
  version: string | null;
  /** Bytes downloaded and expected (0 when the server does not say). */
  downloaded: number;
  total: number;
  /** Why the last check or install failed. */
  error: string | null;
  last: LastCheck | null;
}

const KEY = "updates-last-check";
/** How often a check is due when Elti stays open: once a day. */
export const CHECK_EVERY = 24 * 60 * 60 * 1000;
/** A first look a little after start, not in the middle of it. */
const FIRST_CHECK_AFTER = 10_000;
/** How often the main window asks itself whether a check is due. */
const DUE_EVERY = 60 * 60 * 1000;

function readLast(): LastCheck | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastCheck>;
    if (typeof parsed.at !== "number") return null;
    return { at: parsed.at, newer: typeof parsed.newer === "string" ? parsed.newer : null };
  } catch {
    return null;
  }
}

function keepLast(last: LastCheck) {
  try {
    localStorage.setItem(KEY, JSON.stringify(last));
  } catch {
    // Shown in this window all the same.
  }
}

export const useUpdates = create<UpdateState>(() => ({
  phase: "idle",
  version: null,
  downloaded: 0,
  total: 0,
  error: null,
  last: readLast(),
}));

/** The update found by the last check in this window, ready to install. */
let found: Update | null = null;

/**
 * No release has been published yet (or it has no latest.json): GitHub answers
 * 404 for `releases/latest/download/latest.json`. Nothing newer, then.
 */
function nothingPublished(message: string): boolean {
  return /\b404\b|not found/i.test(message);
}

/** Asks the latest release whether there is a newer version. Resolves to it, or null. */
export async function checkForUpdate(now: () => number = Date.now): Promise<string | null> {
  const state = useUpdates.getState();
  if (state.phase === "checking" || state.phase === "downloading" || state.phase === "installing") return state.version;
  useUpdates.setState({ phase: "checking", error: null });
  try {
    const update = await check();
    found = update;
    const last: LastCheck = { at: now(), newer: update?.version ?? null };
    keepLast(last);
    useUpdates.setState({ phase: update ? "available" : "newest", version: update?.version ?? null, last });
    return last.newer;
  } catch (error) {
    const message = errorMessage(error);
    if (nothingPublished(message)) {
      const last: LastCheck = { at: now(), newer: null };
      keepLast(last);
      useUpdates.setState({ phase: "newest", version: null, last });
      return null;
    }
    useUpdates.setState({ phase: "failed", error: message });
    return null;
  }
}

/**
 * Downloads the newer version, installs it and starts Elti again. On Windows
 * the installer closes Elti itself; elsewhere the restart is ours.
 */
export async function installUpdate(): Promise<void> {
  try {
    // Found in another window, or by an earlier run: asked again here.
    const update = found ?? (await check());
    if (!update) {
      const last: LastCheck = { at: Date.now(), newer: null };
      keepLast(last);
      useUpdates.setState({ phase: "newest", version: null, last });
      return;
    }
    found = update;
    useUpdates.setState({ phase: "downloading", version: update.version, downloaded: 0, total: 0, error: null });
    await update.downloadAndInstall((event) => {
      if (event.event === "Started") useUpdates.setState({ total: event.data.contentLength ?? 0 });
      else if (event.event === "Progress") useUpdates.setState((s) => ({ downloaded: s.downloaded + event.data.chunkLength }));
      else useUpdates.setState({ phase: "installing" });
    });
    useUpdates.setState({ phase: "installing" });
    await relaunch();
  } catch (error) {
    useUpdates.setState({ phase: "failed", error: errorMessage(error) });
  }
}

/** Whether a check is due: never made, or made a day ago or more. */
export function checkDue(last: LastCheck | null, now: number): boolean {
  return !last || now - last.at >= CHECK_EVERY || now < last.at;
}

/**
 * The main window's automatic checks: a little after start, then whenever a
 * day has passed since the last one. `enabled` is read each time, so turning
 * the setting off stops them at once. `onNewer` hears of a newer version.
 * Returns what stops them.
 */
export function watchForUpdates(enabled: () => boolean, onNewer: (version: string) => void, now: () => number = Date.now): () => void {
  let stopped = false;
  const look = async (force: boolean) => {
    if (stopped || !enabled()) return;
    if (!force && !checkDue(useUpdates.getState().last, now())) return;
    const newer = await checkForUpdate(now);
    if (newer && !stopped) onNewer(newer);
  };
  const first = setTimeout(() => void look(true), FIRST_CHECK_AFTER);
  const every = setInterval(() => void look(false), DUE_EVERY);
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(every);
  };
}

/** For tests: forgets what this window knows. */
export function resetUpdates() {
  found = null;
  useUpdates.setState({ phase: "idle", version: null, downloaded: 0, total: 0, error: null, last: readLast() });
}
