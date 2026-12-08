// The periodic check of host sources: only the sources that asked for it,
// nothing imported by itself, and a notice that opens the source's changes.

import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "./api";
import type { Source } from "./discovery";
import { useDiscoveryRefresh } from "./discoveryRefresh";
import { applyLanguageSetting } from "./i18n";
import { useStore } from "./store";

const source = (id: string, periodic: boolean): Source => ({ id, name: `Source ${id}`, provider: "hetzner", location: "", username: "root", profile: "", privateIp: false, periodic });
const host = { key: "1", name: "web", address: "192.0.2.1", username: "root", port: 22, group: "", tags: [] };

beforeEach(() => {
  vi.useFakeTimers();
  applyLanguageSetting("en");
  useStore.setState({ notice: null, hostSources: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useStore.setState({ notice: null, hostSources: null });
});

it("previews the sources that asked for it every 15 minutes, applies nothing, and its notice opens the changes", async () => {
  vi.spyOn(api, "discoverySources").mockResolvedValue([source("a", true), source("b", false), source("c", true)]);
  const preview = vi.spyOn(api, "sourcePreview").mockImplementation(async (id) => {
    // One source fails: the next is still looked at.
    if (id === "a") throw { code: "discoveryTimeout", args: {}, message: "timed out" };
    return { nonce: "n", preview: { rows: [{ host, status: "new" }], vanished: [] } };
  });
  const apply = vi.spyOn(api, "sourceApply").mockResolvedValue(undefined);
  const save = vi.spyOn(api, "sourceSave").mockResolvedValue(undefined);
  const { unmount } = renderHook(() => useDiscoveryRefresh(true));
  expect(preview).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(15 * 60_000);
  expect(preview.mock.calls.map((call) => call[0])).toEqual(["a", "c"]);
  expect(apply).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  const notice = useStore.getState().notice;
  expect(notice?.text).toBe("Host changes found in Source c.");
  notice?.action?.run();
  expect(useStore.getState().hostSources).toEqual({ source: "c", review: true });

  unmount();
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  expect(preview).toHaveBeenCalledTimes(2);
});

it("does nothing while it is off: a locked vault is not asked", async () => {
  const list = vi.spyOn(api, "discoverySources").mockResolvedValue([source("a", true)]);
  renderHook(() => useDiscoveryRefresh(false));
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(list).not.toHaveBeenCalled();
});
