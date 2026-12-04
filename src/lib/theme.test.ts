import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, type Settings, api } from "./api";
import { useStore } from "./store";
import { type AppearanceSetting, applyAppearanceSetting, resolveScheme, startTheme, useTheme } from "./theme";

/** A stand-in for the system's dark/light preference, which a test can flip. */
function fakeSystem(prefersLight: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: prefersLight,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn((text: string) => {
      expect(text).toBe("(prefers-color-scheme: light)");
      return query;
    }),
  );
  return {
    listeners,
    set(light: boolean) {
      query.matches = light;
      for (const listener of listeners) listener();
    },
  };
}

const shown = () => document.documentElement.dataset.theme;

function withAppearance(appearance: AppearanceSetting): Settings {
  return { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, appearance } };
}

let stop: () => void = () => undefined;

beforeEach(() => {
  localStorage.clear();
  useTheme.setState({ setting: "system", scheme: "dark" });
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

describe("resolveScheme", () => {
  it("takes a chosen appearance as it is, and the system's otherwise", () => {
    expect(resolveScheme("dark", true)).toBe("dark");
    expect(resolveScheme("light", false)).toBe("light");
    expect(resolveScheme("system", true)).toBe("light");
    expect(resolveScheme("system", false)).toBe("dark");
  });
});

describe("the appearance", () => {
  it("follows the system under Match System, and changes when the system does", () => {
    const system = fakeSystem(false);
    stop = startTheme();
    expect(shown()).toBe("dark");

    system.set(true);
    expect(shown()).toBe("light");
    expect(useTheme.getState().scheme).toBe("light");
    system.set(false);
    expect(shown()).toBe("dark");
  });

  it("stays as chosen when the system changes", () => {
    const system = fakeSystem(false);
    stop = startTheme();
    applyAppearanceSetting("light");
    expect(shown()).toBe("light");
    system.set(false);
    system.set(true);
    system.set(false);
    expect(shown()).toBe("light");

    applyAppearanceSetting("dark");
    system.set(true);
    expect(shown()).toBe("dark");
    // Back to the system's, which is light now.
    applyAppearanceSetting("system");
    expect(shown()).toBe("light");
  });

  it("opens in the appearance last shown, before the settings are read", () => {
    fakeSystem(false);
    localStorage.setItem("appearance", "light");
    stop = startTheme();
    expect(shown()).toBe("light");
  });

  it("takes an appearance it does not know, or none, as the system's", () => {
    fakeSystem(true);
    localStorage.setItem("appearance", "sepia");
    stop = startTheme();
    expect(useTheme.getState().setting).toBe("system");
    expect(shown()).toBe("light");
    applyAppearanceSetting(undefined);
    expect(useTheme.getState().setting).toBe("system");
    applyAppearanceSetting("solarized" as AppearanceSetting);
    expect(shown()).toBe("light");
  });

  it("does without storage, and without a system preference to ask", () => {
    vi.stubGlobal("matchMedia", undefined);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    stop = startTheme();
    expect(shown()).toBe("dark");
    applyAppearanceSetting("light");
    expect(shown()).toBe("light");
  });

  it("stops following the system when asked", () => {
    const system = fakeSystem(false);
    stop = startTheme();
    expect(system.listeners.size).toBe(1);
    stop();
    expect(system.listeners.size).toBe(0);
  });
});

describe("a change of appearance", () => {
  beforeEach(() => {
    fakeSystem(false);
    stop = startTheme();
    useStore.setState({ settings: DEFAULT_SETTINGS });
  });

  it("shows at once in the window where it is made, before the core has kept it", async () => {
    let keep: (settings: Settings) => void = () => undefined;
    vi.spyOn(api, "settingsSave").mockImplementation((settings) => new Promise((resolve) => (keep = () => resolve(settings))));
    let saved: Promise<void> = Promise.resolve();
    act(() => {
      saved = useStore.getState().saveSettings((s) => ({ ...s, general: { ...s.general, appearance: "light" } }));
    });
    expect(shown()).toBe("light");
    // The save goes out after what is queued before it.
    await act(async () => {});
    keep(withAppearance("light"));
    await act(() => saved);
    expect(shown()).toBe("light");
  });

  it("shows at once in every other window, as the settings arrive", () => {
    // What another window's change sends here (settings-changed).
    act(() => useStore.getState().receiveSettings(withAppearance("light")));
    expect(shown()).toBe("light");
    act(() => useStore.getState().receiveSettings(withAppearance("system")));
    expect(shown()).toBe("dark");
  });

  it("is put back if the core could not keep it", async () => {
    vi.spyOn(api, "settingsSave").mockRejectedValue({ code: "settingsNotWritten", message: "disk full" });
    vi.spyOn(api, "settings").mockResolvedValue(DEFAULT_SETTINGS);
    await act(() => useStore.getState().saveSettings((s) => ({ ...s, general: { ...s.general, appearance: "light" } })));
    expect(shown()).toBe("dark");
  });
});
