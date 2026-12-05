// The vault's lock as the windows see it: whether it is locked, the words for
// when and how, and what a window does when it hears the lock change. The
// core keeps the lock (src-tauri/src/lock.rs); every window hears each change
// as a `vault-lock` event.

import { create } from "zustand";

import { type Biometry, type ImportSummary, type VaultLock, api, isCancelled } from "./api";
import { errorText } from "./errors";
import { isShortcut } from "./shortcuts";
import { locale, sentences, t } from "./i18n";
import { type Os, isPhone, onThisMachine } from "./platform";
import { useStore } from "./store";

interface LockState {
  /** `null` until the core has said, and when the vault could not be opened. */
  lock: VaultLock | null;
  setLock(lock: VaultLock | null): void;
}

export const useLock = create<LockState>((set) => ({
  lock: null,
  setLock: (lock) => set({ lock }),
}));

export function isLocked(): boolean {
  return useLock.getState().lock?.locked ?? false;
}

/**
 * Takes a change of the lock in. A locked vault is forgotten here too (the
 * core answers an empty one), the palette closes, and the main window
 * closes its sessions when locking stopped them. Unlocked again, the vault is
 * read anew. Returns whether the vault was just unlocked.
 */
export function applyLock(lock: VaultLock, window: "main" | "settings"): boolean {
  const before = useLock.getState().lock;
  useLock.getState().setLock(lock);
  const store = useStore.getState();
  if (lock.locked) {
    if (before?.locked) return false;
    store.setPaletteOpen(false);
    void store.refreshVault();
    if (window === "main" && lock.closedSessions) {
      for (const tab of store.tabs) store.closeTab(tab.id);
    }
    return false;
  }
  if (!before?.locked) return false;
  void store.refreshVault();
  return true;
}

/** Asks to unlock: the system dialog on macOS, the vault's password elsewhere. Resolves to the refusal to show, if any. */
export async function unlock(password: string | null = null): Promise<string | null> {
  try {
    await api.vaultUnlock(password);
    return null;
  } catch (error) {
    // Closing the system's dialog needs no word.
    return isCancelled(error) ? null : errorText(error);
  }
}

// ---- words ---------------------------------------------------------------------

function clock(date: Date): string {
  return date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "today at 08:54", "yesterday at 18:42", "on 28 Nov 2026 at 09:15". */
export function lockMoment(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  const time = clock(date);
  const today = new Date(now);
  if (sameDay(date, today)) return t("lock.when.today", { time });
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return t("lock.when.yesterday", { time });
  const day = date.toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
  return t("lock.when.date", { date: fixMonth(day), time });
}

/** Newer ICU data writes "Sept" for en-GB; the interface writes three letters. */
function fixMonth(day: string): string {
  return day.replace(/\bSept\b/, "Sep");
}

/** The line beside the lamp in Settings: "Unlocked with Touch ID today at 08:54". */
export function lockLine(lock: VaultLock, now = Date.now(), os: Os = ""): string {
  const when = lockMoment(lock.since, now);
  if (lock.locked) return t("lock.now.locked", { when });
  switch (lock.how) {
    case "touchId":
      return t(`lock.now.${biometryOf(lock, os)}`, { when });
    case "password":
      if (lock.unlockWith !== "system") return t("lock.now.vaultPassword", { when });
      return t(isPhone(os) ? "lock.now.passcode" : "lock.now.accountPassword", { when });
    default:
      return t("lock.now.opened", { when });
  }
}

/**
 * Which biometry the lock speaks of: what the core says is set up, or, when
 * none is, what this kind of device usually has (Face ID on an iPhone, a
 * fingerprint on Android, Touch ID on a Mac).
 */
export function biometryOf(lock: Pick<VaultLock, "biometry">, os: Os): Biometry {
  return lock.biometry ?? (os === "ios" ? "faceId" : os === "android" ? "fingerprint" : "touchId");
}

/** Why the vault is locked, for the main window: "Locked after 15 minutes without use, today at 18:42." */
export function lockReason(lock: VaultLock, idleMinutes: number, os: Os, now = Date.now()): string {
  const when = lockMoment(lock.since, now);
  switch (lock.how) {
    case "sleep":
      return t(onThisMachine(os, { mac: "lock.screen.sleepMac", windows: "lock.screen.sleepWindows", other: "lock.screen.sleep", phone: "lock.screen.sleepPhone" } as const), { when });
    case "idle":
      return t("lock.screen.idle", { when, after: idleLabel(idleMinutes) });
    default:
      return t("lock.screen.manual", { when });
  }
}

/** The times without use the vault can lock after, in minutes. */
export const IDLE_CHOICES = [1, 5, 15, 30, 60, 240];

/** The choices to offer: the usual ones, and the one set if it is not among them. */
export function idleChoices(current: number): number[] {
  return IDLE_CHOICES.includes(current) ? IDLE_CHOICES : [...IDLE_CHOICES, current].sort((a, b) => a - b);
}

/** "15 minutes", "1 hour", "4 hours"; in Russian in the accusative, after «через». */
export function idleLabel(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0
    ? t("lock.hours", { count: minutes / 60 })
    : t("lock.minutes", { count: minutes });
}

/** What an import did, in a sentence: "Added or updated 9 hosts, 3 keys and 6 snippets." */
export function importLine(summary: ImportSummary): string {
  const parts = (
    [
      ["hosts", summary.hosts],
      ["keys", summary.keys],
      ["snippets", summary.snippets],
      ["forwards", summary.forwards],
      ["profiles", summary.profiles],
      ["knownHosts", summary.knownHosts],
      ["groups", summary.groups],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => t(`lock.backup.counts.${kind}`, { count }));
  const conflicts = summary.knownHostConflicts > 0 ? t("lock.backup.conflicts", { count: summary.knownHostConflicts }) : "";
  if (parts.length === 0) return conflicts ? sentences(t("lock.backup.nothingImported"), conflicts) : t("lock.backup.nothingNew");
  const list = new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(parts);
  return sentences(t("lock.backup.imported", { list }), conflicts);
}

// ---- keys and use --------------------------------------------------------------

/** Lock Now from the keyboard where there is no menu bar to carry ⌃⌘L: Ctrl+Shift+L. */
export function isLockShortcut(event: KeyboardEvent, mac: boolean): boolean {
  return !mac && isShortcut(event, "lockVault", mac);
}

/** Tells the core of use at most this often: enough for a one-minute limit. */
const TOUCH_EVERY = 20_000;

/**
 * Tells the core whenever the window is used (keys, clicks, the pointer, the
 * wheel), at most every 20 seconds, so that it locks only after the set time
 * without use. Returns the way to stop.
 */
export function watchUse(target: Window = window, now: () => number = Date.now): () => void {
  let last = -Infinity;
  const used = () => {
    const at = now();
    if (at - last < TOUCH_EVERY) return;
    last = at;
    void api.vaultTouch().catch(() => undefined);
  };
  const events = ["keydown", "pointerdown", "pointermove", "wheel"] as const;
  for (const name of events) target.addEventListener(name, used, { capture: true, passive: true });
  return () => {
    for (const name of events) target.removeEventListener(name, used, { capture: true });
  };
}
