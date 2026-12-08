// The rows of Settings › General, Terminal and Connections added after the
// first version (R3-5): each is there as in the mockups, and each change is
// kept at once.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, type Settings, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { macList } from "../test/environments";
import { useStore } from "../lib/store";
import { ConnectionsPane, GeneralPane, TerminalPane } from "./SettingsWindow";

function infoFor(os: AppInfo["capabilities"]["os"], localTerminal = true): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, localTerminal, sshAgent: true, sshConfigImport: true },
    home: "/Users/test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

const settle = () => act(async () => {});
const saved = () => vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0] as Settings;
/** The labels down the left of the form, in order. */
const labels = (container: HTMLElement) =>
  [...container.querySelectorAll("span.text-right, label.text-right")].map((node) => node.textContent).filter(Boolean);

beforeEach(() => {
  useStore.setState({ info: infoFor("macos"), settings: DEFAULT_SETTINGS });
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
  vi.spyOn(api, "settings").mockImplementation(async () => useStore.getState().settings);
  vi.spyOn(api, "environments").mockResolvedValue(macList());
  vi.spyOn(api, "profileSetDefault").mockResolvedValue(undefined);
});

afterEach(() => applyLanguageSetting("system"));

describe("Settings › General", () => {
  it("has the rows of the mockup, in its order", async () => {
    const { container } = render(<GeneralPane />);
    await settle();
    expect(labels(container)).toEqual(["Appearance", "Language", "Interface size", "Keyboard", "When Elti starts", "New local terminal", "Menu bar", "Closing", "Updates"]);
    expect(screen.getByRole("combobox", { name: "When Elti starts" })).toHaveValue("tabs");
    expect(screen.getByRole("checkbox", { name: "Open Elti when I log in" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ask before closing a tab with a running session" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ask before quitting while sessions are open" })).toBeChecked();
  });

  it("keeps each change at once", async () => {
    render(<GeneralPane />);
    await settle();
    fireEvent.change(screen.getByRole("combobox", { name: "When Elti starts" }), { target: { value: "hosts" } });
    await settle();
    expect(saved().general.reopenTabs).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Open Elti when I log in" }));
    await settle();
    expect(saved().general.openAtLogin).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Ask before closing a tab with a running session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Ask before quitting while sessions are open" }));
    await settle();
    expect(saved().general).toMatchObject({ askBeforeClosingTab: false, askBeforeQuitting: false, reopenTabs: false, openAtLogin: true });
  });

  it("offers the profiles of Environments for new tabs, and makes the one chosen the default", async () => {
    render(<GeneralPane />);
    await settle();
    const shell = screen.getByRole("combobox", { name: "New local terminal" });
    expect([...shell.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["zsh", "bash", "fish", "api dev"]);
    expect(shell).toHaveValue("p-zsh");
    fireEvent.change(shell, { target: { value: "p-fish" } });
    await settle();
    expect(api.profileSetDefault).toHaveBeenCalledWith("p-fish");
    expect(shell).toHaveValue("p-fish");
    // Not a setting any more: Environments keeps it.
    expect(api.settingsSave).not.toHaveBeenCalled();
  });

  it("still works when the profiles cannot be listed", async () => {
    vi.mocked(api.environments).mockRejectedValue(new Error("locked"));
    render(<GeneralPane />);
    await settle();
    const shell = screen.getByRole("combobox", { name: "New local terminal" });
    expect(shell).toBeDisabled();
    expect([...shell.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["No environments"]);
  });

  it("leaves out what the platform has not got", async () => {
    useStore.setState({ info: infoFor("ios", false) });
    const { container } = render(<GeneralPane />);
    await settle();
    expect(labels(container)).toEqual(["Appearance", "Language", "When Elti starts", "Closing"]);
    expect(screen.queryByRole("checkbox", { name: "Open Elti when I log in" })).toBeNull();
  });

  it("offers the system tray on Windows, and keeps the window running only while its icon is there", async () => {
    useStore.setState({ info: infoFor("windows") });
    const { container } = render(<GeneralPane />);
    await settle();
    expect(labels(container)).toEqual(["Appearance", "Language", "Interface size", "Keyboard", "When Elti starts", "New local terminal", "System tray", "Closing", "Updates"]);
    const tray = screen.getByRole("checkbox", { name: "Show the tunnels in the system tray" });
    const keep = screen.getByRole("checkbox", { name: "Keep the tunnels running after the window is closed" });
    expect(tray).toBeChecked();
    expect(keep).toBeChecked();
    expect(keep).toBeEnabled();
    expect(screen.getByText(/the icon in the system tray brings it back/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/menu bar|Dock/);
    // The tray brings the window back, so closing it does not quit.
    expect(screen.queryByText(/Closing the main window quits Elti/)).toBeNull();

    // Without the icon nothing would bring a hidden window back: closing it quits.
    fireEvent.click(tray);
    await settle();
    expect(saved().general.menuBar).toBe(false);
    expect(keep).not.toBeChecked();
    expect(keep).toBeDisabled();
    expect(screen.getByText(/Needs the icon in the system tray/)).toBeInTheDocument();
    // What was chosen is kept for when the icon comes back.
    expect(saved().general.keepRunning).toBe(true);
    fireEvent.click(tray);
    await settle();
    expect(keep).toBeChecked();
    expect(keep).toBeEnabled();
  });

  it("names the Dock on a Mac and the system tray on Linux", async () => {
    const { container, unmount } = render(<GeneralPane />);
    await settle();
    expect(screen.getByRole("checkbox", { name: "Show the tunnels in the menu bar" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show the tunnels in the menu bar" }));
    await settle();
    // The Dock brings the window back on a Mac, menu bar item or not.
    expect(screen.getByRole("checkbox", { name: "Keep the tunnels running after the window is closed" })).toBeEnabled();
    expect(container.textContent).toMatch(/the Dock or the menu bar brings it back/);
    unmount();

    useStore.setState({ info: infoFor("linux"), settings: DEFAULT_SETTINGS });
    const linux = render(<GeneralPane />);
    await settle();
    expect(labels(linux.container)).not.toContain("Menu bar");
    expect(screen.getByRole("checkbox", { name: "Show the tunnels in the system tray" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Keep the tunnels running/ })).toBeEnabled();
    expect(screen.getByText(/With a supported system tray/)).toBeInTheDocument();
  });

  it("speaks Russian", async () => {
    applyLanguageSetting("ru");
    useStore.setState({ info: infoFor("windows") });
    render(<GeneralPane />);
    await settle();
    expect(screen.getByRole("checkbox", { name: "Открывать Elti при входе в систему" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Открыть вкладки прошлого раза" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Показывать туннели в области уведомлений" })).toBeInTheDocument();
  });
});

describe("Settings › Terminal", () => {
  it("has Ligatures beside the size, and the Bell before what names the tab", async () => {
    const { container } = render(<TerminalPane />);
    expect(labels(container).slice(-3)).toEqual(["Bell", "Tab name", "Shell integration"]);
    const bell = screen.getByRole("combobox", { name: "Bell" });
    expect(bell).toHaveValue("flash");
    expect([...bell.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Flash the tab", "Do nothing"]);
    fireEvent.change(bell, { target: { value: "off" } });
    await settle();
    expect(saved().terminal.bell).toBe("off");

    const ligatures = screen.getByRole("checkbox", { name: "Ligatures" });
    expect(ligatures).not.toBeChecked();
    fireEvent.click(ligatures);
    await settle();
    expect(saved().terminal.ligatures).toBe(true);
    // The sample joins them too.
    expect(screen.getByRole("img", { name: /sample of terminal text/ }).style.fontVariantLigatures).toBe("normal");
  });

  it("chooses what a tab's name shows, and whether shells on hosts start with Elti's hooks", async () => {
    render(<TerminalPane />);
    const group = screen.getByRole("group", { name: "Tab name" });
    const boxes = within(group).getAllByRole("checkbox");
    expect(boxes.map((box) => box.getAttribute("aria-label") ?? box.closest("label")?.textContent)).toEqual(["Folder", "Program", "Git branch", "Host or environment"]);
    for (const box of boxes) expect(box).toBeChecked();
    fireEvent.click(within(group).getByRole("checkbox", { name: "Git branch" }));
    await settle();
    expect(saved().terminal.tabShows).toEqual({ folder: true, program: true, branch: false, environment: true });

    const hooks = screen.getByRole("checkbox", { name: "Start bash, zsh and fish on hosts with it" });
    expect(hooks).toBeChecked();
    fireEvent.click(hooks);
    await settle();
    expect(saved().terminal.shellIntegration).toBe(false);
  });
});

describe("Settings › Connections", () => {
  it("has agent forwarding, the new host key and the changed one, as in the mockup", async () => {
    const { container } = render(<ConnectionsPane />);
    expect(labels(container).slice(-4)).toEqual(["SSH agent", "Agent forwarding", "A host seen for the first time", "A host whose key changed"]);
    expect(screen.getByRole("combobox", { name: "Agent forwarding" })).toHaveValue("perHost");
    expect(screen.getByRole("combobox", { name: "A host seen for the first time" })).toHaveValue("ask");
    expect(screen.getByText("Always stops the connection. This cannot be turned off.")).toBeInTheDocument();
  });

  it("keeps each change, and says what trusting or refusing new keys means", async () => {
    render(<ConnectionsPane />);
    fireEvent.change(screen.getByRole("combobox", { name: "Agent forwarding" }), { target: { value: "never" } });
    await settle();
    expect(saved().connections.agentForwarding).toBe("never");

    const newKey = screen.getByRole("combobox", { name: "A host seen for the first time" });
    fireEvent.change(newKey, { target: { value: "trust" } });
    await settle();
    expect(saved().connections.newHostKey).toBe("trust");
    expect(screen.getByText(/Nobody checks the key then/)).toBeInTheDocument();
    fireEvent.change(newKey, { target: { value: "refuse" } });
    await settle();
    expect(saved().connections.newHostKey).toBe("refuse");
    expect(screen.getByText(/Only hosts whose key is in Known Hosts connect/)).toBeInTheDocument();
  });
});
