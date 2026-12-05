// The Settings window as a whole on a stand-in core: its sections and the
// one remembered, its title, settings that cannot be read, the keys of a
// window without a menu bar, and the Connections section, whose numbers are
// kept only when they are numbers.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ACCOUNT } from "../lib/features";
import { type AppInfo, DEFAULT_SETTINGS, type Settings, type SshKey, type Vault, type VaultLock } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useLock } from "../lib/lock";
import { useStore } from "../lib/store";
import { SettingsWindow } from "./SettingsWindow";

const MAC: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};
const LINUX: AppInfo = { ...MAC, capabilities: { ...MAC.capabilities, os: "linux" } };

const UNLOCKED = { locked: false, since: 0, how: "opened", unlockWith: "system", touchId: false } as VaultLock;
const KEY = { id: "k1", name: "deploy-ed25519" } as SshKey;
const VAULT: Vault = { groups: [], hosts: [], keys: [KEY], snippets: [], forwards: [], knownHosts: [] };

/** What the stand-in core answers, by command; a function is called with the arguments. */
let answers: Record<string, unknown>;
/** Commands sent, with their arguments. */
let sent: { cmd: string; args: Record<string, unknown> }[];
/** The settings as the core keeps them. */
let kept: Settings;

/** The core brings a keep-alive under 5 seconds up to 5, as `settings.rs` does. */
function keep(settings: Settings): Settings {
  kept = { ...settings, connections: { ...settings.connections, keepAliveSeconds: Math.max(5, settings.connections.keepAliveSeconds) } };
  return kept;
}

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // No storage: nothing to clear.
  }
  applyLanguageSetting("en");
  kept = DEFAULT_SETTINGS;
  sent = [];
  answers = {
    app_info: MAC,
    settings_get: () => kept,
    settings_set: (args: { settings: Settings }) => keep(args.settings),
    vault_lock_status: UNLOCKED,
    vault_snapshot: VAULT,
  };
  mockWindows("settings");
  mockIPC(
    (cmd, args) => {
      sent.push({ cmd, args: args as Record<string, unknown> });
      const answer = answers[cmd];
      if (typeof answer === "function") return (answer as (a: unknown) => unknown)(args);
      return answer ?? null;
    },
    { shouldMockEvents: true },
  );
  useStore.setState({ info: null, settings: DEFAULT_SETTINGS, notice: null });
});

afterEach(() => {
  // Unmounting stops listening for the core's events: the mock has to be there for it.
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
});

async function open() {
  render(<SettingsWindow />);
  await waitFor(() => expect(useStore.getState().info).not.toBeNull());
  await act(async () => {});
}

const tab = (name: string) => within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("button", { name });
const titles = () => sent.filter((s) => s.cmd === "plugin:window|set_title").map((s) => s.args.value);
const saves = () => sent.filter((s) => s.cmd === "settings_set").map((s) => (s.args.settings as Settings));

describe("the Settings window", () => {
  it("opens on General, names itself after the section, and remembers the one last looked at", async () => {
    await open();
    expect(tab("General")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("General Settings");
    fireEvent.click(tab("Connections"));
    expect(tab("Connections")).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(titles().at(-1)).toBe("Connections Settings"));
    cleanup();

    await open();
    expect(tab("Connections")).toHaveAttribute("aria-current", "page");
  });

  it("opens on General when the section remembered is not one any more", async () => {
    localStorage.setItem("settings-pane", "shortcuts");
    await open();
    expect(tab("General")).toHaveAttribute("aria-current", "page");
  });

  it("has no Account in a build without ELTI_ACCOUNT, as every release build is, even when it was the section last looked at", async () => {
    expect(ACCOUNT).toBe(false);
    localStorage.setItem("settings-pane", "account");
    await open();
    const sections = within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("button");
    expect(sections.map((b) => b.textContent)).toEqual(["General", "Terminal", "Connections", "Vault", "Sync"]);
    expect(tab("General")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText(/sign in|send code/i)).toBeNull();
    // Nothing asked the core about an account.
    expect(sent.some((s) => s.cmd.startsWith("account_"))).toBe(false);
  });

  it("says why when the settings cannot be read, and offers Try Again", async () => {
    answers.settings_get = () => {
      throw { code: "cannotReadFile", args: { path: "settings.json", reason: "permission denied" }, message: "cannot read settings.json" };
    };
    render(<SettingsWindow />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/^The settings could not be read:/);
    expect(screen.getByRole("button", { name: "Try Again" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("does not open over a vault that would not open", async () => {
    answers.app_info = { ...MAC, vaultError: { code: "vaultUnreadable", args: {}, message: "unreadable" } };
    render(<SettingsWindow />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The settings could not be read");
    expect(sent.map((s) => s.cmd)).not.toContain("settings_get");
  });

  it("takes settings changed in another window, and reads the vault again when it changes", async () => {
    await open();
    fireEvent.click(tab("Connections"));
    await act(() => emit("settings-changed", { ...DEFAULT_SETTINGS, connections: { ...DEFAULT_SETTINGS.connections, reconnect: false } }));
    expect(screen.getByRole("checkbox", { name: "Reconnect, up to" })).not.toBeChecked();
    const reads = sent.filter((s) => s.cmd === "vault_snapshot").length;
    await act(() => emit("vault-changed"));
    expect(sent.filter((s) => s.cmd === "vault_snapshot").length).toBe(reads + 1);
  });

  it("closes on Cmd+W from the menu only when it is in front", async () => {
    await open();
    const focused = document.hasFocus;
    document.hasFocus = () => false;
    await act(() => emit("menu", "close-tab"));
    expect(sent.map((s) => s.cmd)).not.toContain("plugin:window|close");
    document.hasFocus = () => true;
    await act(() => emit("menu", "close-tab"));
    expect(sent.map((s) => s.cmd)).toContain("plugin:window|close");
    document.hasFocus = focused;
  });

  it("closes on Ctrl+W and locks the vault on Ctrl+Shift+L where there is no menu bar, but Esc does not close it", async () => {
    answers.app_info = LINUX;
    await open();
    // The bar has no title of its own there: the window's frame shows it.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(sent.map((s) => s.cmd)).not.toContain("plugin:window|close");
    fireEvent.keyDown(window, { key: "L", code: "KeyL", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(sent.map((s) => s.cmd)).toContain("vault_lock"));
    fireEvent.keyDown(window, { key: "w", code: "KeyW", ctrlKey: true });
    await waitFor(() => expect(sent.map((s) => s.cmd)).toContain("plugin:window|close"));
  });

  it("names itself in Russian", async () => {
    // The language comes with the settings the window reads.
    kept = { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, language: "ru" } };
    await open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Настройки — Основные");
    expect(screen.getByRole("navigation", { name: "Разделы настроек" })).toBeInTheDocument();
  });
});

describe("the Settings window on Windows", () => {
  const WINDOWS: AppInfo = { ...MAC, capabilities: { ...MAC.capabilities, os: "windows" } };
  const menus = () => sent.filter((s) => s.cmd === "window_system_menu").map((s) => s.args);

  beforeEach(() => {
    answers.app_info = WINDOWS;
    // The stand-in core answers `unlisten` but leaves out the half of it that runs in the page.
    Object.assign(window, { __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
  });

  it("draws the title bar as the main window's, with Close alone: it can be neither minimized nor maximized", async () => {
    await open();
    const bar = screen.getByRole("banner");
    expect(within(bar).getByRole("heading", { name: "General Settings" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Close" })).toHaveAttribute("tabindex", "-1");
    expect(within(bar).queryByRole("button", { name: "Minimize" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Maximize" })).toBeNull();
    // The title follows the section, in the bar as in the window's name.
    fireEvent.click(tab("Terminal"));
    expect(within(bar).getByRole("heading", { name: "Terminal Settings" })).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(sent.map((s) => s.cmd)).toContain("plugin:window|close"));
  });

  it("opens the system menu on a right click of the bar and on Alt+Space, not on a section's button", async () => {
    await open();
    const bar = screen.getByRole("banner");
    expect(fireEvent.contextMenu(within(bar).getByRole("heading", { name: /Settings$/ }).parentElement!, { clientX: 120, clientY: 18 })).toBe(false);
    expect(fireEvent.contextMenu(tab("Vault"), { clientX: 300, clientY: 60 })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: " ", code: "Space", altKey: true })).toBe(false);
    await waitFor(() => expect(menus()).toEqual([{ x: 120, y: 18 }, { x: 0, y: 0 }]));
  });

  it("keeps its frame and its bar on a Mac and elsewhere", async () => {
    answers.app_info = LINUX;
    await open();
    expect(within(screen.getByRole("banner")).queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(document.body, { key: " ", code: "Space", altKey: true });
    fireEvent.contextMenu(screen.getByRole("banner"));
    await act(async () => {});
    expect(menus()).toEqual([]);
  });
});

describe("Settings › Connections", () => {
  async function openConnections() {
    await open();
    fireEvent.click(tab("Connections"));
  }

  const number = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
  const last = () => saves().at(-1)!;

  it("keeps a number on Return or on leaving the field, and puts back what is not a number", async () => {
    await openConnections();
    const attempts = number("Reconnect attempts");
    expect(attempts.value).toBe("5");
    fireEvent.change(attempts, { target: { value: "8" } });
    fireEvent.keyDown(attempts, { key: "Enter" });
    await waitFor(() => expect(last().connections.reconnectAttempts).toBe(8));
    expect(screen.getByText("times")).toBeInTheDocument();

    const timeout = number("Seconds before giving up");
    fireEvent.change(timeout, { target: { value: "soon" } });
    fireEvent.blur(timeout);
    expect(timeout.value).toBe("15");
    fireEvent.change(timeout, { target: { value: "" } });
    fireEvent.blur(timeout);
    expect(timeout.value).toBe("15");
    expect(saves()).toHaveLength(1);
  });

  it("puts back what was typed on Escape, and saves nothing when the number did not change", async () => {
    await openConnections();
    const port = number("Port for a new host");
    fireEvent.change(port, { target: { value: "2222" } });
    fireEvent.keyDown(port, { key: "Escape" });
    expect(port.value).toBe("22");
    fireEvent.change(port, { target: { value: " 22 " } });
    fireEvent.blur(port);
    expect(saves()).toEqual([]);
  });

  it("shows what the core brought into range", async () => {
    await openConnections();
    const every = number("Seconds between keep-alives");
    fireEvent.change(every, { target: { value: "1" } });
    fireEvent.blur(every);
    await waitFor(() => expect(every.value).toBe("5"));
  });

  it("turns off the numbers of what is turned off", async () => {
    await openConnections();
    fireEvent.click(screen.getByRole("checkbox", { name: "Ask the server for a reply every" }));
    expect(number("Seconds between keep-alives")).toBeDisabled();
    expect(number("Unanswered keep-alives")).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Reconnect, up to" }));
    expect(number("Reconnect attempts")).toBeDisabled();
    await waitFor(() => expect(last().connections).toMatchObject({ keepAlive: false, reconnect: false }));
  });

  it("keeps the user for a new host without spaces around it, and only when it changed", async () => {
    await openConnections();
    const user = screen.getByRole<HTMLInputElement>("textbox", { name: "User for a new host" });
    expect(user).toHaveAttribute("placeholder", "Typed in for each host");
    fireEvent.change(user, { target: { value: "  admin " } });
    fireEvent.keyDown(user, { key: "Enter" });
    await waitFor(() => expect(last().newHost.user).toBe("admin"));
    fireEvent.blur(user);
    expect(saves()).toHaveLength(1);
  });

  it("offers the vault's keys for a new host, and shows a deleted one as none", async () => {
    kept = { ...DEFAULT_SETTINGS, newHost: { user: "", port: 22, keyId: "gone" } };
    await openConnections();
    const key = screen.getByRole<HTMLSelectElement>("combobox", { name: "Key" });
    expect(key.value).toBe("");
    fireEvent.change(key, { target: { value: "k1" } });
    await waitFor(() => expect(last().newHost.keyId).toBe("k1"));
    fireEvent.change(key, { target: { value: "" } });
    await waitFor(() => expect(last().newHost.keyId).toBeNull());
  });

  it("names the agent of this Mac, this PC or this computer, and leaves it out where there is none", async () => {
    await openConnections();
    expect(screen.getByRole("checkbox", { name: "Offer the keys held by the agent of this Mac" })).toBeChecked();
    cleanup();

    answers.app_info = LINUX;
    await openConnections();
    expect(screen.getByRole("checkbox", { name: "Offer the keys held by the agent of this computer" })).toBeInTheDocument();
    cleanup();

    answers.app_info = { ...LINUX, capabilities: { ...LINUX.capabilities, os: "windows" } };
    await openConnections();
    expect(screen.getByRole("checkbox", { name: "Offer the keys held by the agent of this PC" })).toBeInTheDocument();
    cleanup();

    answers.app_info = { ...LINUX, capabilities: { ...LINUX.capabilities, sshAgent: false } };
    await openConnections();
    expect(screen.queryByRole("checkbox", { name: /agent/ })).toBeNull();
  });

  it("says when a change could not be kept", async () => {
    answers.settings_set = () => {
      throw { code: "settingsNotWritten", args: { reason: "disk full" }, message: "x" };
    };
    await openConnections();
    fireEvent.click(screen.getByRole("checkbox", { name: "Reconnect, up to" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    // What the core still has is shown again.
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Reconnect, up to" })).toBeChecked());
  });
});
