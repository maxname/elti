import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updater = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: updater.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: updater.relaunch }));

import { type AppInfo, DEFAULT_SETTINGS, api } from "../lib/api";
import { useCommands } from "../lib/commands";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { applyAppearanceSetting } from "../lib/theme";
import { resetUpdates } from "../lib/updates";
import { GeneralPane, updateLine } from "./SettingsWindow";

const info: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const settle = () => act(async () => {});
const shown = () => document.documentElement.dataset.theme;

beforeEach(() => {
  useStore.setState({ info, settings: DEFAULT_SETTINGS });
  applyAppearanceSetting("system");
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
  vi.spyOn(api, "settings").mockImplementation(async () => useStore.getState().settings);
});

afterEach(() => {
  applyLanguageSetting("system");
});

describe("Settings › General › Appearance", () => {
  it("comes first, as in the mockup: Match System · Dark · Light", () => {
    const { container } = render(<GeneralPane />);
    const labels = [...container.querySelectorAll("span.text-right, label.text-right")].map((node) => node.textContent).filter(Boolean);
    expect(labels.slice(0, 2)).toEqual(["Appearance", "Language"]);
    const group = screen.getByRole("radiogroup", { name: "Appearance" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Match System", "Dark", "Light"]);
    expect(within(group).getByRole("radio", { name: "Match System" })).toHaveAttribute("aria-checked", "true");
  });

  it("changes the window at once and keeps the choice", async () => {
    render(<GeneralPane />);
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(shown()).toBe("light");
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    await settle();
    expect(vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0].general).toMatchObject({ appearance: "light", language: "system" });

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(shown()).toBe("dark");
    await settle();
    expect(vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0].general.appearance).toBe("dark");
  });

  it("speaks Russian", async () => {
    applyLanguageSetting("ru");
    render(<GeneralPane />);
    const group = screen.getByRole("radiogroup", { name: "Оформление" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Как в системе", "Тёмное", "Светлое"]);
  });
});

describe("Settings › General › Interface size", () => {
  const popup = () => screen.getByRole("combobox", { name: "Interface size" }) as HTMLSelectElement;

  it("offers 90 to 125 % in steps of 5, at 100 % to begin with, under Language", () => {
    const { container } = render(<GeneralPane />);
    const labels = [...container.querySelectorAll("span.text-right, label.text-right")].map((node) => node.textContent).filter(Boolean);
    expect(labels.slice(0, 3)).toEqual(["Appearance", "Language", "Interface size"]);
    expect([...popup().options].map((option) => option.textContent)).toEqual(["90 %", "95 %", "100 %", "105 %", "110 %", "115 %", "120 %", "125 %"]);
    expect(popup().value).toBe("100");
  });

  it("keeps the choice", async () => {
    render(<GeneralPane />);
    fireEvent.change(popup(), { target: { value: "125" } });
    expect(useStore.getState().settings.general.uiScale).toBe(125);
    await settle();
    expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ general: expect.objectContaining({ uiScale: 125 }) }));
    expect(popup().value).toBe("125");
  });

  it("shows a scale from a file written by hand as the nearest it keeps, and one from before the setting as 100 %", () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, uiScale: 300 } } });
    const { unmount } = render(<GeneralPane />);
    expect(popup().value).toBe("125");
    unmount();
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, uiScale: undefined } } });
    render(<GeneralPane />);
    expect(popup().value).toBe("100");
  });

  it("names the keys of the system it is on", () => {
    const { unmount } = render(<GeneralPane />);
    expect(screen.getByText(/⇧⌘\+ and ⇧⌘− change it from the keyboard, ⇧⌘0 puts it back/)).toBeInTheDocument();
    unmount();
    useStore.setState({ info: { ...info, capabilities: { ...info.capabilities, os: "windows" } } });
    render(<GeneralPane />);
    expect(screen.getByText(/Ctrl\+Shift\+\+ and Ctrl\+Shift\+− change it from the keyboard, Ctrl\+Shift\+0 puts it back/)).toBeInTheDocument();
  });

  it("is not offered on a phone, which follows the system's text size, nor are the shortcuts", () => {
    useStore.setState({ info: { ...info, capabilities: { ...info.capabilities, os: "ios" } } });
    render(<GeneralPane />);
    expect(screen.queryByRole("combobox", { name: "Interface size" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keyboard Shortcuts…" })).toBeNull();
  });

  it("speaks Russian", () => {
    applyLanguageSetting("ru");
    render(<GeneralPane />);
    const russian = screen.getByRole("combobox", { name: "Масштаб интерфейса" }) as HTMLSelectElement;
    expect(russian.options[4].textContent).toBe("110 %");
    expect(screen.getByRole("button", { name: "Сочетания клавиш…" })).toBeInTheDocument();
  });
});

describe("Settings › General › Keyboard", () => {
  it("opens the Keyboard Shortcuts window", () => {
    render(<GeneralPane />);
    expect(useCommands.getState().shortcutsOpen).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Keyboard Shortcuts…" }));
    expect(useCommands.getState().shortcutsOpen).toBe(true);
    useCommands.setState({ shortcutsOpen: false });
  });
});

describe("Settings › General › Closing", () => {
  it("describes how the Linux system tray keeps the app running", () => {
    useStore.setState({ info: { ...info, capabilities: { ...info.capabilities, os: "linux" } } });
    render(<GeneralPane />);
    expect(screen.getByText(/^With a supported system tray/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Keep the tunnels running/ })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /menu bar/ })).toBeNull();
  });

  it("offers the menu bar and keep-running on a Mac", () => {
    render(<GeneralPane />);
    expect(screen.getByRole("checkbox", { name: "Keep the tunnels running after the window is closed" })).toBeChecked();
    expect(screen.queryByText(/^Closing the main window quits Elti/)).toBeNull();
  });
});

describe("Settings › General › Updates", () => {
  const NOW = new Date(2026, 11, 4, 9, 12).getTime();

  beforeEach(() => {
    localStorage.clear();
    updater.check.mockReset();
    updater.relaunch.mockReset();
    resetUpdates();
    useStore.setState({ info: { ...info, version: "0.1.0" } });
  });

  it("comes last, as in the mockup, with the setting on", () => {
    const { container } = render(<GeneralPane />);
    const labels = [...container.querySelectorAll("span.text-right, label.text-right")].map((node) => node.textContent).filter(Boolean);
    expect(labels.at(-1)).toBe("Updates");
    expect(screen.getByRole("checkbox", { name: "Check for updates automatically" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Version 0.1.0. Not checked for updates yet.");
  });

  it("keeps the setting", async () => {
    render(<GeneralPane />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Check for updates automatically" }));
    await settle();
    expect(vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0].general.checkUpdates).toBe(false);
  });

  it("says the version is the newest and when it was checked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    updater.check.mockResolvedValue(null);
    render(<GeneralPane />);
    fireEvent.click(screen.getByRole("button", { name: "Check Now" }));
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("Version 0.1.0 is the newest. Checked today at 09:12.");
    vi.useRealTimers();
  });

  it("offers to install a newer version and start again", async () => {
    const downloadAndInstall = vi.fn(async () => {});
    updater.check.mockResolvedValue({ version: "0.2.0", downloadAndInstall });
    render(<GeneralPane />);
    fireEvent.click(screen.getByRole("button", { name: "Check Now" }));
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/^Version 0\.2\.0 is out; this is 0\.1\.0\. Checked today at/);
    fireEvent.click(screen.getByRole("button", { name: "Install and Restart" }));
    await settle();
    expect(downloadAndInstall).toHaveBeenCalled();
    expect(updater.relaunch).toHaveBeenCalled();
  });

  it("shows a newer version found by the main window", () => {
    localStorage.setItem("updates-last-check", JSON.stringify({ at: Date.now(), newer: "0.3.0" }));
    resetUpdates();
    render(<GeneralPane />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Version 0\.3\.0 is out/);
    expect(screen.getByRole("button", { name: "Install and Restart" })).toBeInTheDocument();
  });

  it("says why it could not check, and can try again", async () => {
    updater.check.mockRejectedValue(new Error("error sending request"));
    render(<GeneralPane />);
    fireEvent.click(screen.getByRole("button", { name: "Check Now" }));
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("Could not check for updates: error sending request");
    expect(screen.getByRole("button", { name: "Check Now" })).toBeEnabled();
  });

  it("speaks Russian", async () => {
    applyLanguageSetting("ru");
    updater.check.mockResolvedValue(null);
    render(<GeneralPane />);
    expect(screen.getByRole("checkbox", { name: "Проверять обновления автоматически" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Проверить" }));
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/^Версия 0\.1\.0 — самая новая\. Проверено сегодня в \d\d:\d\d\.$/);
  });
});

describe("the line under Updates", () => {
  const base = { newer: null, current: "0.1.0", downloaded: 0, total: 0, error: null, last: null };
  it("tells the download and the install", () => {
    expect(updateLine({ ...base, phase: "checking" })).toBe("Looking for a newer version…");
    expect(updateLine({ ...base, phase: "downloading", newer: "0.2.0" })).toBe("Downloading version 0.2.0…");
    expect(updateLine({ ...base, phase: "downloading", newer: "0.2.0", downloaded: 512, total: 1024 })).toBe("Downloading version 0.2.0… 50 %");
    expect(updateLine({ ...base, phase: "installing", newer: "0.2.0" })).toBe("Installing version 0.2.0; Elti will start again…");
  });
});
