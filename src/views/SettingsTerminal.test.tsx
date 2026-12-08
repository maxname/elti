import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { DEFAULT_KEYS } from "./phone/keys";
import { PhoneKeySettings } from "./phone/PhoneKeySettings";
import { TerminalPane } from "./SettingsWindow";

const info: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const settle = () => act(async () => {});
const tiles = () => within(screen.getByRole("radiogroup", { name: /Colours|Цвета/ })).getAllByRole("radio");
const chosen = () => tiles().filter((tile) => tile.getAttribute("aria-checked") === "true").map((tile) => tile.textContent);

beforeEach(() => {
  useStore.setState({ info, settings: DEFAULT_SETTINGS });
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
  vi.spyOn(api, "settings").mockImplementation(async () => useStore.getState().settings);
});

afterEach(() => {
  applyLanguageSetting("system");
});

describe("Settings › Terminal › Colours", () => {
  it("offers following the appearance first, and chooses it by default", () => {
    expect(DEFAULT_SETTINGS.terminal.colours).toBe("match");
    render(<TerminalPane />);
    expect(tiles().map((tile) => tile.textContent?.replace(/^.*?([A-Z][\w ]+)$/, "$1"))).toEqual([
      "Match Appearance",
      "Ember",
      "Slate",
      "Moss",
      "Paper",
      "Midnight",
      "Ivory",
    ]);
    expect(chosen()).toHaveLength(1);
    expect(chosen()[0]).toMatch(/Match Appearance$/);
  });

  it("keeps a set picked by hand, Ember included, and goes back to following", async () => {
    render(<TerminalPane />);
    fireEvent.click(tiles()[1]);
    await settle();
    expect(vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0].terminal.colours).toBe("ember");
    expect(chosen()[0]).toMatch(/Ember$/);

    fireEvent.click(tiles()[0]);
    await settle();
    expect(vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0].terminal.colours).toBe("match");
    expect(chosen()[0]).toMatch(/Match Appearance$/);
  });

  it.each(["sepia", "constructor", "toString"])("takes %s, a set this version does not have, for following the appearance", (colours) => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, colours } } });
    render(<TerminalPane />);
    expect(chosen()).toHaveLength(1);
    expect(chosen()[0]).toMatch(/Match Appearance$/);
  });

  it("speaks Russian", () => {
    applyLanguageSetting("ru");
    render(<TerminalPane />);
    expect(tiles()[0].textContent).toMatch(/Как оформление$/);
  });
});


it("saves the mobile row's order and visibility, restores them on reopen, and resets", async () => {
  const view = render(<PhoneKeySettings />);
  fireEvent.click(screen.getByText("Terminal key row"));
  fireEvent.click(screen.getByRole("checkbox", { name: "esc" }));
  fireEvent.click(screen.getByRole("button", { name: "Move tab down" }));
  await settle();
  const saved = vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0];
  expect(saved?.terminal.mobileKeys).toEqual(["ctrl", "tab", ...DEFAULT_KEYS.slice(3)]);

  view.unmount();
  useStore.setState({ settings: saved! });
  render(<PhoneKeySettings />);
  fireEvent.click(screen.getByText("Terminal key row"));
  expect(screen.getAllByRole("checkbox").slice(0, 2).map((checkbox) => checkbox.parentElement?.textContent)).toEqual(["ctrl", "tab"]);
  expect(screen.getByRole("checkbox", { name: "esc" })).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Reset Key Row" }));
  await settle();
  expect(vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0].terminal.mobileKeys).toEqual(DEFAULT_KEYS);
});
