import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: plugin.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: plugin.relaunch }));

import { CHECK_EVERY, checkDue, checkForUpdate, installUpdate, resetUpdates, useUpdates, watchForUpdates } from "./updates";

const NOW = new Date(2026, 11, 4, 9, 12).getTime();

/** What the plugin's `check` gives for a newer version. */
function update(version: string) {
  return { version, downloadAndInstall: vi.fn(async (_onEvent: (event: unknown) => void) => {}) };
}

beforeEach(() => {
  localStorage.clear();
  plugin.check.mockReset();
  plugin.relaunch.mockReset();
  resetUpdates();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("checking for updates", () => {
  it("says this version is the newest, and keeps when it asked", async () => {
    plugin.check.mockResolvedValue(null);
    await expect(checkForUpdate(() => NOW)).resolves.toBeNull();
    expect(useUpdates.getState()).toMatchObject({ phase: "newest", version: null, last: { at: NOW, newer: null } });
    expect(JSON.parse(localStorage.getItem("updates-last-check") ?? "")).toEqual({ at: NOW, newer: null });
  });

  it("finds a newer version", async () => {
    plugin.check.mockResolvedValue(update("0.2.0"));
    await expect(checkForUpdate(() => NOW)).resolves.toBe("0.2.0");
    expect(useUpdates.getState()).toMatchObject({ phase: "available", version: "0.2.0", last: { at: NOW, newer: "0.2.0" } });
  });

  it("takes a release that is not there yet as nothing newer", async () => {
    plugin.check.mockRejectedValue("Could not fetch a valid release JSON from the remote: status 404 Not Found");
    await expect(checkForUpdate(() => NOW)).resolves.toBeNull();
    expect(useUpdates.getState().phase).toBe("newest");
  });

  it("says why it could not ask", async () => {
    plugin.check.mockRejectedValue(new Error("error sending request"));
    await checkForUpdate(() => NOW);
    expect(useUpdates.getState()).toMatchObject({ phase: "failed", error: "error sending request" });
    // The last good answer stays.
    expect(useUpdates.getState().last).toBeNull();
  });

  it("reads the last answer kept by another window", () => {
    localStorage.setItem("updates-last-check", JSON.stringify({ at: NOW, newer: "0.3.0" }));
    resetUpdates();
    expect(useUpdates.getState().last).toEqual({ at: NOW, newer: "0.3.0" });
    localStorage.setItem("updates-last-check", "{ not json");
    resetUpdates();
    expect(useUpdates.getState().last).toBeNull();
  });

  it("is due when never made, a day after the last one, or when the clock went back", () => {
    expect(checkDue(null, NOW)).toBe(true);
    expect(checkDue({ at: NOW, newer: null }, NOW + CHECK_EVERY - 1)).toBe(false);
    expect(checkDue({ at: NOW, newer: null }, NOW + CHECK_EVERY)).toBe(true);
    expect(checkDue({ at: NOW, newer: null }, NOW - 1000)).toBe(true);
  });
});

describe("installing an update", () => {
  it("downloads, installs and starts again, with the progress on the way", async () => {
    const found = update("0.2.0");
    found.downloadAndInstall.mockImplementationOnce(async (onEvent: (event: unknown) => void) => {
      onEvent({ event: "Started", data: { contentLength: 1000 } });
      onEvent({ event: "Progress", data: { chunkLength: 400 } });
      onEvent({ event: "Progress", data: { chunkLength: 100 } });
      expect(useUpdates.getState()).toMatchObject({ phase: "downloading", version: "0.2.0", downloaded: 500, total: 1000 });
      onEvent({ event: "Finished" });
      expect(useUpdates.getState().phase).toBe("installing");
    });
    plugin.check.mockResolvedValue(found);
    await checkForUpdate(() => NOW);
    await installUpdate();
    expect(plugin.check).toHaveBeenCalledTimes(1);
    expect(found.downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(plugin.relaunch).toHaveBeenCalledTimes(1);
  });

  it("asks again when the update was found in another window", async () => {
    const found = update("0.2.0");
    plugin.check.mockResolvedValue(found);
    await installUpdate();
    expect(found.downloadAndInstall).toHaveBeenCalled();
    expect(plugin.relaunch).toHaveBeenCalled();
  });

  it("finds nothing to install once the newer version is the one running", async () => {
    plugin.check.mockResolvedValue(null);
    await installUpdate();
    expect(useUpdates.getState().phase).toBe("newest");
    expect(plugin.relaunch).not.toHaveBeenCalled();
  });

  it("says why it failed, and does not start again", async () => {
    const found = update("0.2.0");
    found.downloadAndInstall.mockRejectedValue(new Error("signature verification failed"));
    plugin.check.mockResolvedValue(found);
    await installUpdate();
    expect(useUpdates.getState()).toMatchObject({ phase: "failed", error: "signature verification failed" });
    expect(plugin.relaunch).not.toHaveBeenCalled();
  });
});

describe("the main window's checks", () => {
  it("look a little after start and tell of a newer version", async () => {
    vi.useFakeTimers();
    plugin.check.mockResolvedValue(update("0.2.0"));
    const onNewer = vi.fn();
    const stop = watchForUpdates(() => true, onNewer, () => NOW);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(plugin.check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(plugin.check).toHaveBeenCalledTimes(1);
    expect(onNewer).toHaveBeenCalledWith("0.2.0");
    stop();
  });

  it("then look again only once a day", async () => {
    vi.useFakeTimers();
    plugin.check.mockResolvedValue(null);
    let now = NOW;
    const stop = watchForUpdates(() => true, vi.fn(), () => now);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(plugin.check).toHaveBeenCalledTimes(1);
    now += 12 * 60 * 60 * 1000;
    await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    expect(plugin.check).toHaveBeenCalledTimes(1);
    now += 12 * 60 * 60 * 1000;
    await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    expect(plugin.check).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
    expect(plugin.check).toHaveBeenCalledTimes(2);
  });

  it("do not look while the setting is off", async () => {
    vi.useFakeTimers();
    const stop = watchForUpdates(() => false, vi.fn(), () => NOW);
    await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
    expect(plugin.check).not.toHaveBeenCalled();
    stop();
  });
});
