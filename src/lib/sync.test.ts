import { afterEach, describe, expect, it } from "vitest";

import type { SyncConflict, SyncStatus } from "./api";
import { applyLanguageSetting } from "./i18n";
import { codeComplete, conflictText, deviceSeen, fieldName, formatCode, kindName, phraseWords, platformName, syncFailure, syncLamp, syncLine } from "./sync";

afterEach(() => applyLanguageSetting("system"));

const NOW = new Date(2026, 11, 5, 15, 0).getTime();
const status = (patch: Partial<SyncStatus>): Pick<SyncStatus, "phase" | "lastSyncAt" | "error"> => ({ phase: "idle", lastSyncAt: null, error: null, ...patch });

function conflict(patch: Partial<SyncConflict>): SyncConflict {
  return {
    id: "c1",
    noticedAt: NOW,
    kind: "host",
    label: "web-01",
    field: "port",
    edited: null,
    kept: "2222",
    lost: "22",
    keptBy: "MacBook",
    lostBy: "Pixel",
    keptAt: NOW,
    lostAt: NOW - 1000,
    secret: false,
    ...patch,
  };
}

describe("the state of sync in a line", () => {
  it("says when it last synced, in the steps the rest of the app uses", () => {
    applyLanguageSetting("en");
    expect(syncLine(status({ lastSyncAt: NOW - 20_000 }), NOW)).toBe("Synced just now");
    expect(syncLine(status({ lastSyncAt: NOW - 12 * 60_000 }), NOW)).toBe("Synced 12 min ago");
    expect(syncLine(status({ lastSyncAt: new Date(2026, 11, 5, 9, 15).getTime() }), NOW)).toBe("Synced today at 09:15");
    expect(syncLine(status({ lastSyncAt: new Date(2026, 11, 4, 18, 42).getTime() }), NOW)).toBe("Synced yesterday at 18:42");
    expect(syncLine(status({ lastSyncAt: new Date(2026, 10, 28, 9, 0).getTime() }), NOW)).toBe("Synced on 28 Nov");
    expect(syncLine(status({ lastSyncAt: null }), NOW)).toBe("On, not synced yet");
  });

  it("says why it failed, in the words of the error", () => {
    applyLanguageSetting("en");
    const error = { code: "syncFolderMissing", args: { path: "/Users/test/Dropbox" }, message: "" };
    expect(syncLine(status({ phase: "failed", error }), NOW)).toBe("Did not sync");
    expect(syncFailure(status({ phase: "failed", error }))).toBe("There is no folder at /Users/test/Dropbox. If it is on a cloud drive, check that the drive is running.");
    expect(syncFailure(status({ phase: "failed" }))).toBeNull();
    expect(syncFailure(status({ phase: "idle", error }))).toBeNull();
  });

  it("has a word for every other state", () => {
    applyLanguageSetting("en");
    expect(syncLine(status({ phase: "off" }))).toBe("Off");
    expect(syncLine(status({ phase: "syncing" }))).toBe("Syncing…");
    expect(syncLine(status({ phase: "locked" }))).toBe("Waits for the vault to be unlocked");
    expect(syncLine(status({ phase: "removed" }))).toBe("This device was removed from the sync");
  });

  it("is in Russian with its plurals", () => {
    applyLanguageSetting("ru");
    expect(syncLine(status({ lastSyncAt: NOW - 3 * 60_000 }), NOW)).toBe("Синхронизировано 3 мин назад");
    expect(syncLine(status({ phase: "off" }))).toBe("Выключена");
  });

  it("has a lamp: green synced, hollow while waiting, red failed or removed, off", () => {
    expect(syncLamp("idle")).toEqual({ tone: "good", hollow: false });
    expect(syncLamp("syncing")).toEqual({ tone: "warn", hollow: true });
    expect(syncLamp("locked")).toEqual({ tone: "warn", hollow: true });
    expect(syncLamp("failed")).toEqual({ tone: "bad", hollow: false });
    expect(syncLamp("removed")).toEqual({ tone: "bad", hollow: false });
    expect(syncLamp("off")).toEqual({ tone: "off", hollow: true });
  });
});

describe("devices", () => {
  it("name their platform, or show what a newer Elti sent as it is", () => {
    applyLanguageSetting("en");
    expect(platformName("macos")).toBe("Mac");
    expect(platformName("ios")).toBe("iPhone or iPad");
    expect(platformName("haiku")).toBe("haiku");
  });

  it("say when they last synced, or that they have not yet", () => {
    applyLanguageSetting("en");
    expect(deviceSeen(null, NOW)).toBe("Not synced yet");
    expect(deviceSeen(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
  });
});

describe("the conflict journal", () => {
  it("says which value was kept, from which device", () => {
    applyLanguageSetting("en");
    expect(conflictText(conflict({}))).toEqual({
      title: "Host “web-01”: port",
      detail: "Kept “2222” from MacBook; “22” from Pixel was set aside.",
    });
  });

  it("says a deletion won over an edit", () => {
    applyLanguageSetting("en");
    expect(conflictText(conflict({ field: "~deleted", edited: "address", kept: null, lost: null }))).toEqual({
      title: "Host “web-01”",
      detail: "Deleted on MacBook, while address was changed on Pixel. It stays deleted.",
    });
  });

  it("never shows a password or a key, only that it changed", () => {
    applyLanguageSetting("en");
    const text = conflictText(conflict({ field: "password", kept: null, lost: null, secret: true }));
    expect(text.title).toBe("Host “web-01”: password");
    expect(text.detail).toBe("Changed on MacBook and on Pixel. The change on MacBook was kept.");
  });

  it("names a device that left the sync, an empty value, and fields of settings", () => {
    applyLanguageSetting("en");
    const text = conflictText(conflict({ kind: "settings", label: null, field: "terminal.fontSize", kept: "14", lost: "", lostBy: null }));
    expect(text.title).toBe("Settings: font size");
    expect(text.detail).toBe("Kept “14” from MacBook; “empty” from a device no longer in the sync was set aside.");
  });

  it("shows a field or kind it has no words for as the core names it", () => {
    applyLanguageSetting("en");
    expect(fieldName("host", "brandNewField")).toBe("brandNewField");
    expect(kindName("teleporter")).toBe("teleporter");
    expect(fieldName("forward", "destPort")).toBe("destination port");
  });
});

describe("a typed code", () => {
  it("is written as the new device shows it: capitals, groups of four", () => {
    expect(formatCode("7kq2abcd")).toBe("7KQ2-ABCD");
    expect(formatCode("7KQ2-ABCD-EFGH-JKMN-PQRS")).toBe("7KQ2-ABCD-EFGH-JKMN-PQRS");
  });

  it("reads O as zero and I or L as one, and drops what is not in the code", () => {
    // U is not in the code (Crockford leaves it out).
    expect(formatCode("o i l u ! ")).toBe("011");
    expect(formatCode("7KQ2 ABCD")).toBe("7KQ2-ABCD");
  });

  it("stops at twenty letters, and knows when it has them all", () => {
    const typed = formatCode("1234567890ABCDEFGHJKMNPQ");
    expect(typed).toBe("1234-5678-90AB-CDEF-GHJK");
    expect(codeComplete(typed)).toBe(true);
    expect(codeComplete("1234-5678")).toBe(false);
    expect(formatCode("")).toBe("");
  });
});

describe("a typed phrase", () => {
  it("counts its words, whatever is between them", () => {
    expect(phraseWords("")).toBe(0);
    expect(phraseWords("  legal  winner\nthank, year. wave-sausage ")).toBe(6);
  });
});
