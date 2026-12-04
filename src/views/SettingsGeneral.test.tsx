import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { applyAppearanceSetting } from "../lib/theme";
import { GeneralPane } from "./SettingsWindow";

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
