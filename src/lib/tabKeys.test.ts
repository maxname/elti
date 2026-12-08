import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, type Settings } from "./api";
import { FONT_SIZE_MAX, FONT_SIZE_MIN } from "./fontSize";
import { HOME, newPane, singlePaneTab, useStore } from "./store";
import { moveActiveTab, onTabMoved, tabKey } from "./tabKeys";

const key = (code: string, held: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  code,
  key: code.replace(/^(Key|Digit)/, "").toLowerCase(),
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...held,
});

const initial = useStore.getState();
const order = () => useStore.getState().tabs.map((tab) => tab.id);
let saved: Settings[];

beforeEach(() => {
  saved = [];
  mockIPC((cmd, args) => {
    if (cmd !== "settings_set") return null;
    const { settings } = args as { settings: Settings };
    saved.push(settings);
    return settings;
  });
  useStore.setState({ ...initial, settings: DEFAULT_SETTINGS, tabs: ["a", "b", "c"].map((id) => singlePaneTab(newPane(id, null, null))), activeTab: HOME }, true);
});
afterEach(() => clearMocks());

describe("Ctrl+Tab", () => {
  it("goes through the tabs and round to Hosts, on every system", () => {
    for (const mac of [true, false]) {
      useStore.getState().activate(HOME);
      const seen = [];
      for (let press = 0; press < 5; press++) {
        expect(tabKey(key("Tab", { ctrlKey: true }), mac)).toBe(true);
        seen.push(useStore.getState().activeTab);
      }
      expect(seen).toEqual(["a", "b", "c", HOME, "a"]);
    }
  });

  it("goes back with Shift, round the other end", () => {
    for (const mac of [true, false]) {
      useStore.getState().activate(HOME);
      tabKey(key("Tab", { ctrlKey: true, shiftKey: true }), mac);
      expect(useStore.getState().activeTab).toBe("c");
      tabKey(key("Tab", { ctrlKey: true, shiftKey: true }), mac);
      expect(useStore.getState().activeTab).toBe("b");
    }
  });

  it("leaves Tab alone, and the bracket keys still go between tabs", () => {
    expect(tabKey(key("Tab"), false)).toBe(false);
    expect(tabKey(key("Tab", { shiftKey: true }), true)).toBe(false);
    expect(useStore.getState().activeTab).toBe(HOME);
    tabKey(key("BracketRight", { metaKey: true, shiftKey: true }), true);
    expect(useStore.getState().activeTab).toBe("a");
    tabKey(key("BracketLeft", { ctrlKey: true, shiftKey: true }), false);
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("stays on Hosts when there is no other tab", () => {
    useStore.setState({ tabs: [] });
    expect(tabKey(key("Tab", { ctrlKey: true }), false)).toBe(true);
    expect(useStore.getState().activeTab).toBe(HOME);
  });
});

describe("moving the tab in front from the keyboard", () => {
  it("moves it a place at a time and tells who listens", () => {
    const told = vi.fn();
    const stop = onTabMoved(told);
    useStore.getState().activate("a");
    expect(tabKey(key("PageDown", { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(order()).toEqual(["b", "a", "c"]);
    expect(tabKey(key("PageUp", { ctrlKey: true, shiftKey: true }), true)).toBe(true);
    expect(order()).toEqual(["a", "b", "c"]);
    expect(told).toHaveBeenCalledTimes(2);
    expect(told).toHaveBeenLastCalledWith("a");
    // The tab stays in front as it moves.
    expect(useStore.getState().activeTab).toBe("a");
    stop();
    moveActiveTab(1);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("stops at the ends, and never moves Hosts", () => {
    useStore.getState().activate("a");
    moveActiveTab(-1);
    expect(order()).toEqual(["a", "b", "c"]);
    useStore.getState().activate("c");
    moveActiveTab(1);
    expect(order()).toEqual(["a", "b", "c"]);
    useStore.getState().activate(HOME);
    const told = vi.fn();
    const stop = onTabMoved(told);
    moveActiveTab(1);
    expect(order()).toEqual(["a", "b", "c"]);
    expect(told).not.toHaveBeenCalled();
    stop();
  });
});

describe("the font size keys", () => {
  const size = () => useStore.getState().settings.terminal.fontSize;
  const usual = DEFAULT_SETTINGS.terminal.fontSize;

  it("change the size of Settings › Terminal and save it, with a terminal in front", async () => {
    useStore.getState().activate("a");
    expect(tabKey(key("Equal", { metaKey: true }), true)).toBe(true);
    expect(size()).toBe(usual + 1);
    expect(tabKey(key("Equal", { ctrlKey: true }), false)).toBe(true);
    expect(size()).toBe(usual + 2);
    // With Shift the key sizes the whole interface (src/lib/uiScale.ts), and is not one of these.
    expect(tabKey(key("Equal", { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(tabKey(key("Equal", { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(size()).toBe(usual + 2);
    expect(tabKey(key("Minus", { ctrlKey: true }), false)).toBe(true);
    expect(size()).toBe(usual + 1);
    expect(tabKey(key("NumpadAdd", { ctrlKey: true }), false)).toBe(true);
    expect(tabKey(key("Digit0", { metaKey: true }), true)).toBe(true);
    expect(size()).toBe(usual);
    await vi.waitFor(() => expect(saved.map((settings) => settings.terminal.fontSize)).toEqual([usual + 1, usual + 2, usual + 1, usual + 2, usual]));
  });

  it("stop at the limits, and save nothing there", async () => {
    useStore.getState().activate("a");
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, fontSize: FONT_SIZE_MAX } } });
    expect(tabKey(key("Equal", { ctrlKey: true }), false)).toBe(true);
    expect(size()).toBe(FONT_SIZE_MAX);
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, fontSize: FONT_SIZE_MIN } } });
    expect(tabKey(key("Minus", { ctrlKey: true }), false)).toBe(true);
    expect(size()).toBe(FONT_SIZE_MIN);
    await Promise.resolve();
    expect(saved).toEqual([]);
  });

  it("are not Elti's without a terminal in front", () => {
    expect(tabKey(key("Equal", { ctrlKey: true }), false)).toBe(false);
    expect(tabKey(key("Digit0", { metaKey: true }), true)).toBe(false);
    expect(size()).toBe(usual);
  });

  it("leave Ctrl+Shift+− to the shell (Ctrl+_ undoes in readline)", () => {
    useStore.getState().activate("a");
    expect(tabKey(key("Minus", { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(size()).toBe(usual);
  });
});
