// What Settings › Sync says about sync: its state in a line, the devices,
// the conflict journal, and what a typed code or phrase looks like so far.
// The words are in `settings.sync` of the catalogue; the core keeps the truth
// (`sshterm_core::sync`).

import type { SyncConflict, SyncPhase, SyncStatus } from "./api";
import { errorText } from "./errors";
import { formatWhen, whenStep } from "./format";
import { i18n, t } from "./i18n";

/** The lamp beside the state: green synced, a hollow ring while busy or waiting, red failed. */
export function syncLamp(phase: SyncPhase): { tone: "good" | "warn" | "bad" | "off"; hollow: boolean } {
  switch (phase) {
    case "idle":
      return { tone: "good", hollow: false };
    case "syncing":
    case "locked":
      return { tone: "warn", hollow: true };
    case "failed":
    case "removed":
      return { tone: "bad", hollow: false };
    default:
      return { tone: "off", hollow: true };
  }
}

/** "Synced 12 min ago", "Syncing…", "Waiting for the vault to be unlocked". */
export function syncLine(status: Pick<SyncStatus, "phase" | "lastSyncAt">, now = Date.now()): string {
  switch (status.phase) {
    case "off":
      return t("settings.sync.state.off");
    case "syncing":
      return t("settings.sync.state.syncing");
    case "locked":
      return t("settings.sync.state.locked");
    case "removed":
      return t("settings.sync.state.removed");
    case "failed":
      // Why is said under it, in a sentence of its own (`syncFailure`).
      return t("settings.sync.state.failed");
    default:
      return status.lastSyncAt === null ? t("settings.sync.state.never") : syncedWhen(status.lastSyncAt, now);
  }
}

/** Why the last sync failed, as a sentence; nothing when it did not. */
export function syncFailure(status: Pick<SyncStatus, "phase" | "error">): string | null {
  return status.phase === "failed" && status.error ? errorText(status.error) : null;
}

/** "Synced just now", "Synced today at 09:15", "Synced on 28 Nov". */
export function syncedWhen(at: number, now = Date.now()): string {
  const step = whenStep(at, now);
  switch (step.step) {
    case "justNow":
      return t("settings.sync.synced.justNow");
    case "minutesAgo":
      return t("settings.sync.synced.minutesAgo", { count: step.count });
    case "today":
      return t("settings.sync.synced.today", { time: step.time });
    case "yesterday":
      return t("settings.sync.synced.yesterday", { time: step.time });
    default:
      return t("settings.sync.synced.date", { date: step.date });
  }
}

/** When a device last synced, for its row: "12 min ago", "Never". */
export function deviceSeen(at: number | null, now = Date.now()): string {
  return at === null ? t("settings.sync.devices.never") : formatWhen(at, now);
}

const PLATFORMS = ["macos", "windows", "linux", "ios", "android"] as const;

/** "Mac", "Windows PC", "iPhone": what kind of device, in words. */
export function platformName(platform: string): string {
  return (PLATFORMS as readonly string[]).includes(platform) ? t(`settings.sync.platforms.${platform as (typeof PLATFORMS)[number]}`) : platform;
}

/** "Host", "Key", "Settings": what kind of record. */
export function kindName(kind: string): string {
  const key = `settings.sync.kinds.${kind}`;
  return i18n.exists(key) ? t(key as "settings.sync.kinds.host") : kind;
}

/** A field as the editor names it ("Port", "Font size"), or as the core names it when it has no words here. */
export function fieldName(kind: string, field: string): string {
  const key = kind === "settings" ? `settings.sync.fields.settings.${field}` : `settings.sync.fields.${kind}.${field}`;
  return i18n.exists(key) ? t(key as "settings.sync.fields.host.port") : field;
}

/**
 * What a journal entry says, in two lines: what met what, and what was kept.
 * A deletion that met an edit says so; a password or key says only that it changed.
 */
export function conflictText(c: SyncConflict): { title: string; detail: string } {
  const record = c.label ? t("settings.sync.conflicts.record", { kind: kindName(c.kind), name: c.label }) : kindName(c.kind);
  const unknown = t("settings.sync.conflicts.unknownDevice");
  if (c.field === "~deleted") {
    return {
      title: record,
      detail: t("settings.sync.conflicts.deleted", {
        by: c.keptBy ?? unknown,
        field: fieldName(c.kind, c.edited ?? ""),
        editedBy: c.lostBy ?? unknown,
      }),
    };
  }
  const title = t("settings.sync.conflicts.field", { record, field: fieldName(c.kind, c.field) });
  if (c.secret) {
    return { title, detail: t("settings.sync.conflicts.secret", { by: c.keptBy ?? unknown, other: c.lostBy ?? unknown }) };
  }
  return {
    title,
    detail: t("settings.sync.conflicts.kept", {
      kept: shown(c.kept),
      by: c.keptBy ?? unknown,
      lost: shown(c.lost),
      other: c.lostBy ?? unknown,
    }),
  };
}

function shown(value: string | null): string {
  return value === null || value === "" ? t("settings.sync.conflicts.empty") : value;
}

/** Crockford's base32, as the core writes codes. */
const CODE_LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 20;

/**
 * A code as typed, as the new device shows it: capitals, O read as 0 and I
 * or L as 1, a dash after every four. Anything else typed is dropped.
 */
export function formatCode(typed: string): string {
  const letters = [...typed.toUpperCase()]
    .map((c) => (c === "O" ? "0" : c === "I" || c === "L" ? "1" : c))
    .filter((c) => CODE_LETTERS.includes(c))
    .slice(0, CODE_LENGTH)
    .join("");
  return letters.match(/.{1,4}/g)?.join("-") ?? "";
}

/** Whether a code has all its letters. */
export function codeComplete(code: string): boolean {
  return code.replace(/-/g, "").length === CODE_LENGTH;
}

/** How many words of a recovery phrase are typed. */
export function phraseWords(typed: string): number {
  return typed.split(/[\s,.-]+/).filter((word) => word.length > 0).length;
}

export const PHRASE_LENGTH = 24;
