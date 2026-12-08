import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, type Settings, api } from "./api";
import { useStore } from "./store";
import { UI_SCALES, scalesInterface, startUiScale, stepUiScale, steppedUiScale, uiScale } from "./uiScale";

const info = (os: string) => ({ version: "0", capabilities: { os, localTerminal: true, sshAgent: true, sshConfigImport: true }, home: "/h", vaultError: null, systemLanguages: ["en"] });
const withScale = (uiScale: number | undefined): Settings => ({ ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, uiScale } });

let scale: MockInstance<typeof api.windowScale>;
let stop = () => {};

beforeEach(() => {
  localStorage.removeItem("ui-scale");
  useStore.setState({ info: info("linux") as never, settings: DEFAULT_SETTINGS });
  scale = vi.spyOn(api, "windowScale").mockResolvedValue(undefined);
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
});

afterEach(() => {
  stop();
  stop = () => {};
});

describe("the interface scale", () => {
  it("stays between 90 and 125 %, on a step of 5", () => {
    expect(UI_SCALES).toEqual([90, 95, 100, 105, 110, 115, 120, 125]);
    expect([0, 89, 90, 92, 93, 100, 112.4, 113, 125, 126, 1e9, -5].map((percent) => uiScale(percent))).toEqual([90, 90, 90, 90, 95, 100, 110, 115, 125, 125, 125, 90]);
  });

  it("is 100 % for what is no number: a core from before it, a file by hand", () => {
    expect([undefined, null, Number.NaN, Number.POSITIVE_INFINITY, "110" as unknown as number].map((percent) => uiScale(percent))).toEqual([100, 100, 100, 100, 100]);
  });

  it("steps by 5 and stops at the limits", () => {
    expect(steppedUiScale(100, "bigger")).toBe(105);
    expect(steppedUiScale(100, "smaller")).toBe(95);
    expect(steppedUiScale(125, "bigger")).toBe(125);
    expect(steppedUiScale(90, "smaller")).toBe(90);
    expect(steppedUiScale(120, "reset")).toBe(100);
    expect(steppedUiScale(undefined, "bigger")).toBe(105);
    // From a value off a step, as if the file was written by hand.
    expect(steppedUiScale(112, "bigger")).toBe(115);
  });

  it("is a computer's: a phone and the menu bar item's panel are left as they are", () => {
    expect(scalesInterface("macos", "main")).toBe(true);
    expect(scalesInterface("windows", "settings")).toBe(true);
    expect(scalesInterface("linux", "tray")).toBe(false);
    expect(scalesInterface("ios", "main")).toBe(false);
    expect(scalesInterface("android", "main")).toBe(false);
  });
});

describe("the keys of the interface scale", () => {
  it("change the setting by a step and keep it", async () => {
    expect(stepUiScale("bigger")).toBe(true);
    expect(useStore.getState().settings.general.uiScale).toBe(105);
    await vi.waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ general: expect.objectContaining({ uiScale: 105 }) })));
    stepUiScale("smaller");
    stepUiScale("smaller");
    expect(useStore.getState().settings.general.uiScale).toBe(95);
    stepUiScale("reset");
    expect(useStore.getState().settings.general.uiScale).toBe(100);
  });

  it("save nothing at a limit, and still are Elti's", async () => {
    useStore.setState({ settings: withScale(125) });
    expect(stepUiScale("bigger")).toBe(true);
    await Promise.resolve();
    expect(api.settingsSave).not.toHaveBeenCalled();
    expect(useStore.getState().settings.general.uiScale).toBe(125);
  });

  it("are not Elti's on a phone", () => {
    useStore.setState({ info: info("ios") as never });
    expect(stepUiScale("bigger")).toBe(false);
    expect(useStore.getState().settings.general.uiScale).toBe(100);
  });
});

describe("a window", () => {
  it("is drawn at the scale of the settings whenever it changes, once for each", () => {
    stop = startUiScale("main");
    // 100 % is what a new window is at: nothing to ask for.
    expect(scale).not.toHaveBeenCalled();
    useStore.getState().setSettings(withScale(110));
    expect(scale).toHaveBeenLastCalledWith(110);
    // The same again, from another window's `settings-changed`.
    useStore.getState().setSettings(withScale(110));
    expect(scale).toHaveBeenCalledTimes(1);
    useStore.getState().setSettings(withScale(100));
    expect(scale).toHaveBeenLastCalledWith(100);
    expect(localStorage.getItem("ui-scale")).toBe("100");
  });

  it("opens at the scale last shown, before the settings are read", () => {
    localStorage.setItem("ui-scale", "120");
    stop = startUiScale("settings");
    expect(scale).toHaveBeenCalledExactlyOnceWith(120);
    // The settings say the same: asked once.
    useStore.getState().setSettings(withScale(120));
    expect(scale).toHaveBeenCalledTimes(1);
  });

  it("brings a scale out of range into it, and reads nonsense as 100 %", () => {
    localStorage.setItem("ui-scale", "banana");
    stop = startUiScale("main");
    expect(scale).not.toHaveBeenCalled();
    useStore.getState().setSettings(withScale(400));
    expect(scale).toHaveBeenLastCalledWith(125);
    useStore.getState().setSettings(withScale(undefined));
    expect(scale).toHaveBeenLastCalledWith(100);
  });

  it("is left alone when it is the menu bar item's panel", () => {
    localStorage.setItem("ui-scale", "120");
    stop = startUiScale("tray");
    useStore.getState().setSettings(withScale(110));
    expect(scale).not.toHaveBeenCalled();
  });

  it("stays as it is when the web view cannot be scaled", async () => {
    scale.mockRejectedValue(new Error("no"));
    stop = startUiScale("main");
    useStore.getState().setSettings(withScale(110));
    await Promise.resolve();
    expect(useStore.getState().notice).toBeNull();
  });
});
