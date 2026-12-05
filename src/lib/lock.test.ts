import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type VaultLock, api } from "./api";
import { i18n } from "./i18n";
import {
  applyLock,
  idleChoices,
  idleLabel,
  importLine,
  isLockShortcut,
  lockLine,
  lockMoment,
  lockReason,
  unlock,
  useLock,
  watchUse,
} from "./lock";
import { HOME, type TerminalTab, singlePaneTab, useStore } from "./store";

const NOW = new Date(2026, 11, 4, 12, 0).getTime();
const at = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime();

function lock(patch: Partial<VaultLock> = {}): VaultLock {
  return {
    locked: false,
    since: at(4, 8, 54),
    how: "touchId",
    unlockWith: "system",
    touchId: true,
    passwordSet: false,
    canLock: true,
    closedSessions: false,
    ...patch,
  };
}

function tab(id: string): TerminalTab {
  return singlePaneTab({
    id,
    title: id,
    target: `deploy@${id}`,
    color: null,
    hostId: null,
    status: "open",
    note: null,
    attempt: 0,
    initialInput: null,
    opened: true,
    lostAt: null,
    failedAt: null,
    retries: 0,
  });
}

afterEach(async () => {
  await i18n.changeLanguage("en");
  useLock.setState({ lock: null });
});

describe("the words for when", () => {
  it("say today, yesterday or the date, with the time", () => {
    expect(lockMoment(at(4, 8, 54), NOW)).toBe("today at 08:54");
    expect(lockMoment(at(3, 18, 42), NOW)).toBe("yesterday at 18:42");
    expect(lockMoment(at(1, 9, 5), NOW)).toBe("on 1 Dec 2026 at 09:05");
    // Three letters for September, whatever ICU writes.
    expect(lockMoment(new Date(2026, 8, 14, 7, 0).getTime(), NOW)).toBe("on 14 Sep 2026 at 07:00");
  });

  it("say it in Russian too", async () => {
    await i18n.changeLanguage("ru");
    expect(lockMoment(at(4, 8, 54), NOW)).toBe("сегодня в 08:54");
    expect(lockMoment(at(3, 18, 42), NOW)).toBe("вчера в 18:42");
  });
});

describe("the line beside the lamp", () => {
  it("says how the vault was unlocked, as in the mockup", () => {
    expect(lockLine(lock(), NOW)).toBe("Unlocked with Touch ID today at 08:54");
    expect(lockLine(lock({ how: "password" }), NOW)).toBe("Unlocked with your Mac password today at 08:54");
    expect(lockLine(lock({ how: "password", unlockWith: "password" }), NOW)).toBe("Unlocked with the vault password today at 08:54");
    expect(lockLine(lock({ how: "opened" }), NOW)).toBe("Unlocked since Elti opened today at 08:54");
    expect(lockLine(lock({ locked: true, how: "idle" }), NOW)).toBe("Locked today at 08:54");
  });

  it("says why it was locked, on the lock screen", () => {
    expect(lockReason(lock({ locked: true, how: "manual" }), 15, "macos", NOW)).toBe("Locked today at 08:54.");
    expect(lockReason(lock({ locked: true, how: "idle" }), 15, "macos", NOW)).toBe(
      "Locked after 15 minutes without use, today at 08:54.",
    );
    expect(lockReason(lock({ locked: true, how: "sleep" }), 15, "macos", NOW)).toContain("when the Mac slept");
    expect(lockReason(lock({ locked: true, how: "sleep" }), 15, "linux", NOW)).toContain("when the computer slept");
    expect(lockReason(lock({ locked: true, how: "sleep" }), 15, "windows", NOW)).toContain("when the PC slept");
  });
});

describe("the time without use", () => {
  it("offers the usual choices, and keeps one set elsewhere", () => {
    expect(idleChoices(15)).toEqual([1, 5, 15, 30, 60, 240]);
    expect(idleChoices(20)).toEqual([1, 5, 15, 20, 30, 60, 240]);
  });

  it("is said in minutes or whole hours", async () => {
    expect([1, 15, 60, 240, 90].map(idleLabel)).toEqual(["1 minute", "15 minutes", "1 hour", "4 hours", "90 minutes"]);
    await i18n.changeLanguage("ru");
    // After «через»: the accusative.
    expect([1, 5, 15, 21, 60, 240].map(idleLabel)).toEqual(["1 минуту", "5 минут", "15 минут", "21 минуту", "1 час", "4 часа"]);
  });
});

describe("an import", () => {
  const none = { groups: 0, hosts: 0, keys: 0, snippets: 0, forwards: 0, profiles: 0, knownHosts: 0, unchanged: 0, knownHostConflicts: 0 };

  it("says what it added, and only that", () => {
    expect(importLine({ ...none, hosts: 9, keys: 3, snippets: 6 })).toBe("Imported 9 hosts, 3 keys and 6 snippets.");
    expect(importLine({ ...none, hosts: 1, forwards: 2 })).toBe("Imported 1 host and 2 port forwarding rules.");
    expect(importLine({ ...none, profiles: 2 })).toBe("Imported 2 environment profiles.");
    expect(importLine({ ...none, unchanged: 12 })).toBe("Nothing new: everything in the file is in the vault already.");
    // A host key that differs from the one saved here is not taken, and the user hears of it.
    expect(importLine({ ...none, hosts: 1, knownHostConflicts: 2 })).toBe(
      "Imported 1 host. 2 host keys in the file differ from the ones saved here; the saved ones were kept.",
    );
    // Only conflicts: not "everything is there already", which it is not.
    expect(importLine({ ...none, unchanged: 5, knownHostConflicts: 1 })).toBe(
      "Nothing was imported. 1 host key in the file differs from the one saved here; the saved one was kept.",
    );
  });

  it("counts in Russian", async () => {
    await i18n.changeLanguage("ru");
    expect(importLine({ ...none, hosts: 5, keys: 2, snippets: 1 })).toBe("Импортировано: 5 хостов, 2 ключа и 1 сниппет.");
    expect(importLine({ ...none, profiles: 5 })).toBe("Импортировано: 5 профилей окружений.");
  });
});

describe("Lock Now from the keyboard", () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { code: "KeyL", ...init });

  it("is Ctrl+Shift+L off a Mac, and nothing else", () => {
    expect(isLockShortcut(key({ ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isLockShortcut(key({ ctrlKey: true }), false)).toBe(false);
    expect(isLockShortcut(key({ ctrlKey: true, shiftKey: true, altKey: true }), false)).toBe(false);
    expect(isLockShortcut(key({ ctrlKey: true, shiftKey: true, code: "KeyK" }), false)).toBe(false);
    // On a Mac, ⌃⌘L comes from the menu bar.
    expect(isLockShortcut(key({ ctrlKey: true, shiftKey: true }), true)).toBe(false);
  });
});

describe("use of the window", () => {
  it("is told to the core at most every 20 seconds", () => {
    const touch = vi.spyOn(api, "vaultTouch").mockResolvedValue();
    const target = new EventTarget() as unknown as Window;
    let now = 0;
    const stop = watchUse(target, () => now);
    target.dispatchEvent(new Event("keydown"));
    target.dispatchEvent(new Event("pointermove"));
    now = 19_999;
    target.dispatchEvent(new Event("wheel"));
    expect(touch).toHaveBeenCalledTimes(1);
    now = 20_000;
    target.dispatchEvent(new Event("pointerdown"));
    expect(touch).toHaveBeenCalledTimes(2);
    stop();
    now = 100_000;
    target.dispatchEvent(new Event("keydown"));
    expect(touch).toHaveBeenCalledTimes(2);
  });
});

describe("hearing the lock change", () => {
  beforeEach(() => {
    vi.spyOn(api, "vault").mockResolvedValue({ groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] });
    useStore.setState({ tabs: [tab("web"), tab("db")], activeTab: "web", paletteOpen: true });
  });

  it("forgets the vault and closes the palette, keeping sessions when asked to", () => {
    useLock.setState({ lock: lock() });
    expect(applyLock(lock({ locked: true, how: "manual" }), "main")).toBe(false);
    expect(useLock.getState().lock?.locked).toBe(true);
    expect(useStore.getState().paletteOpen).toBe(false);
    expect(api.vault).toHaveBeenCalled();
    expect(useStore.getState().tabs).toHaveLength(2);
  });

  it("closes the sessions in the main window when locking stopped them", () => {
    useLock.setState({ lock: lock() });
    applyLock(lock({ locked: true, closedSessions: true }), "settings");
    expect(useStore.getState().tabs).toHaveLength(2);

    useLock.setState({ lock: lock() });
    applyLock(lock({ locked: true, closedSessions: true }), "main");
    expect(useStore.getState().tabs).toHaveLength(0);
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("says when the vault has just been unlocked, and reads it again", () => {
    useLock.setState({ lock: lock({ locked: true }) });
    expect(applyLock(lock({ how: "touchId" }), "main")).toBe(true);
    expect(api.vault).toHaveBeenCalledTimes(1);
    // Hearing it again is no news.
    expect(applyLock(lock({ how: "touchId" }), "main")).toBe(false);
  });
});

describe("unlocking", () => {
  it("keeps quiet when the system dialog is closed, and says why otherwise", async () => {
    const ask = vi.spyOn(api, "vaultUnlock");
    ask.mockRejectedValueOnce({ code: "cancelled", args: {}, message: "cancelled" });
    expect(await unlock()).toBeNull();
    ask.mockRejectedValueOnce({ code: "unlockPasswordWrong", args: {}, message: "wrong" });
    expect(await unlock("guess")).toBe("That is not the password of the vault.");
    expect(ask).toHaveBeenLastCalledWith("guess");
    ask.mockResolvedValueOnce(lock());
    expect(await unlock()).toBeNull();
  });
});
