import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LockScreen } from "../App";
import { WindowChrome } from "../components/chrome";
import { type AppInfo, DEFAULT_SETTINGS, type Host, type VaultLock, api } from "../lib/api";
import { useLock } from "../lib/lock";
import { useStore } from "../lib/store";
import { VaultPane } from "./SettingsWindow";
import { exportName, passwordProblem } from "./VaultSheets";

const dialog = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));

const today = (hour: number, minute: number) => {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
};

function info(os: "macos" | "linux"): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, localTerminal: true, sshAgent: true, sshConfigImport: true },
    home: "/Users/test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

function lock(patch: Partial<VaultLock> = {}): VaultLock {
  return {
    locked: false,
    since: today(8, 54),
    how: "touchId",
    unlockWith: "system",
    touchId: true,
    passwordSet: false,
    canLock: true,
    closedSessions: false,
    ...patch,
  };
}

const host = (n: number) => ({ id: `h${n}`, label: `web-0${n}` }) as Host;

function setUp(os: "macos" | "linux", vaultLock: VaultLock) {
  useStore.setState({
    info: info(os),
    settings: DEFAULT_SETTINGS,
    vault: {
      groups: [],
      hosts: Array.from({ length: 9 }, (_, i) => host(i)),
      keys: [],
      snippets: [],
      forwards: [],
      knownHosts: [],
    },
  });
  useLock.setState({ lock: vaultLock });
}

function renderPane() {
  return render(
    <div className="window">
      <VaultPane />
      <div id="overlay" />
    </div>,
  );
}

const settle = () => act(async () => {});

beforeEach(() => {
  vi.spyOn(api, "vaultLocation").mockResolvedValue({ file: "/Users/test/Library/Application Support/Elti/vault.bin", keyKept: "keychain" });
  vi.spyOn(api, "vault").mockResolvedValue(useStore.getState().vault);
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
  vi.spyOn(api, "settings").mockImplementation(async () => useStore.getState().settings);
});

afterEach(() => {
  dialog.save.mockReset();
  dialog.open.mockReset();
  useLock.setState({ lock: null });
});

describe("Settings › Vault on a Mac", () => {
  it("has the rows of the mockup, in its order", async () => {
    setUp("macos", lock());
    const { container } = renderPane();
    await settle();
    const labels = [...container.querySelectorAll("span.text-right, label.text-right")].map((node) => node.textContent).filter(Boolean);
    expect(labels).toEqual(["Now", "Lock the vault", "Unlock it", "While it is locked", "Vault file", "Backup"]);
    expect(screen.getByText(/^Unlocked with Touch ID today at 08:54$/)).toBeInTheDocument();
    const lockNow = screen.getByRole("button", { name: /Lock Now/ });
    expect(within(lockNow).getByText("⌃⌘L")).toBeInTheDocument();
    expect(screen.getByLabelText("When the Mac sleeps or its screen locks")).toBeChecked();
    expect(screen.getByLabelText("After")).toBeChecked();
    expect(screen.getByLabelText("Time without use")).toHaveValue("15");
    expect(screen.getByLabelText("With Touch ID")).toBeChecked();
    expect(screen.getByText("Otherwise with the password of your Mac account.")).toBeInTheDocument();
    expect(screen.getByLabelText("Keep open sessions and tunnels running")).toBeChecked();
    expect(screen.getByText(/^9 hosts, 0 keys and 0 snippets, encrypted\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Import…" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Erase Vault…" })).toHaveClass("btn-danger");
    expect(screen.getByText("Removes every host, key and snippet from this Mac. Servers are not touched.")).toBeInTheDocument();
  });

  it("locks at once, and keeps the settings as they are changed", async () => {
    setUp("macos", lock());
    const locking = vi.spyOn(api, "vaultLock").mockResolvedValue(lock({ locked: true }));
    renderPane();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Lock Now/ }));
    expect(locking).toHaveBeenCalledOnce();

    fireEvent.change(screen.getByLabelText("Time without use"), { target: { value: "60" } });
    fireEvent.click(screen.getByLabelText("Keep open sessions and tunnels running"));
    await settle();
    const saved = vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0];
    expect(saved?.vault).toMatchObject({ idleMinutes: 60, keepSessions: false });
    expect(screen.getByText(/closes open sessions and stops tunnels/)).toBeInTheDocument();
  });

  it("without Touch ID says the account password is asked for", async () => {
    setUp("macos", lock({ touchId: false, how: "password" }));
    renderPane();
    await settle();
    expect(screen.getByText(/^Unlocked with your Mac password/)).toBeInTheDocument();
    expect(screen.getByLabelText("With Touch ID")).toBeDisabled();
    expect(screen.getByLabelText("With Touch ID")).not.toBeChecked();
    expect(screen.getByText(/This Mac has no Touch ID ready/)).toBeInTheDocument();
  });

  it("locked, hides what the vault holds and offers to unlock", async () => {
    setUp("macos", lock({ locked: true, how: "idle" }));
    const unlocking = vi.spyOn(api, "vaultUnlock").mockRejectedValue({ code: "cancelled", args: {}, message: "cancelled" });
    renderPane();
    await settle();
    expect(screen.getByText(/^Locked today at 08:54$/)).toBeInTheDocument();
    expect(screen.getByText(/^Locked: what it holds is hidden/)).toBeInTheDocument();
    for (const name of ["Export…", "Import…", "Erase Vault…"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Unlock…" }));
    await settle();
    expect(unlocking).toHaveBeenCalledWith(null);
    // Closing the system's dialog is not a failure.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("exporting", () => {
  it("refuses a short password or two that differ, then saves where the panel says", async () => {
    setUp("macos", lock());
    const exporting = vi.spyOn(api, "vaultExport").mockResolvedValue();
    renderPane();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Export…" }));
    const sheet = screen.getByRole("dialog", { name: "Export the Vault" });
    expect(within(sheet).getByText(/The file holds 9 hosts, 0 keys and 0 snippets/)).toBeInTheDocument();
    const [first, second] = within(sheet).getAllByLabelText(/Password|Again/);

    fireEvent.change(first, { target: { value: "short" } });
    fireEvent.submit(sheet);
    await settle();
    expect(within(sheet).getByRole("alert")).toHaveTextContent("at least 8 characters");

    fireEvent.change(first, { target: { value: "correct horse" } });
    fireEvent.change(second, { target: { value: "correct house" } });
    fireEvent.submit(sheet);
    await settle();
    expect(within(sheet).getByRole("alert")).toHaveTextContent("The two passwords are not the same.");
    expect(dialog.save).not.toHaveBeenCalled();

    // The panel closed without a place: nothing written, the sheet stays.
    fireEvent.change(second, { target: { value: "correct horse" } });
    dialog.save.mockResolvedValueOnce(null);
    fireEvent.submit(sheet);
    await settle();
    expect(exporting).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Export the Vault" })).toBeInTheDocument();

    dialog.save.mockResolvedValueOnce("/Users/test/Elti Vault 2026-12-04.eltivault");
    fireEvent.submit(sheet);
    await settle();
    expect(dialog.save.mock.calls[1][0]).toMatchObject({ filters: [{ extensions: ["eltivault"] }] });
    expect(exporting).toHaveBeenCalledWith("/Users/test/Elti Vault 2026-12-04.eltivault", "correct horse");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Exported to ~/Elti Vault 2026-12-04.eltivault.");
  });

  it("stays quiet and open when the owner check is cancelled", async () => {
    setUp("macos", lock());
    vi.spyOn(api, "vaultExport").mockRejectedValue({ code: "cancelled", args: {}, message: "cancelled" });
    renderPane();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Export…" }));
    const sheet = screen.getByRole("dialog", { name: "Export the Vault" });
    for (const field of within(sheet).getAllByLabelText(/Password|Again/)) fireEvent.change(field, { target: { value: "correct horse" } });
    dialog.save.mockResolvedValueOnce("/Users/test/out.eltivault");
    fireEvent.submit(sheet);
    await settle();
    expect(screen.getByRole("dialog", { name: "Export the Vault" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("names the file by the date and checks passwords by characters", () => {
    expect(exportName((date) => `Elti Vault ${date}`, new Date(2026, 11, 4))).toBe("Elti Vault 2026-12-04.eltivault");
    expect(passwordProblem("1234567", "1234567")).toBe("short");
    expect(passwordProblem("пароль12", "пароль12")).toBeNull();
    expect(passwordProblem("12345678", "12345679")).toBe("mismatch");
  });
});

describe("importing", () => {
  it("asks for the password of the file picked, again after a wrong one", async () => {
    setUp("macos", lock());
    const importing = vi
      .spyOn(api, "vaultImport")
      .mockRejectedValueOnce({ code: "backupWrongPassword", args: {}, message: "wrong" })
      .mockResolvedValueOnce({ groups: 0, hosts: 9, keys: 3, snippets: 6, forwards: 0, profiles: 0, knownHosts: 0, unchanged: 0, knownHostConflicts: 0 });
    renderPane();
    await settle();

    // A closed panel opens no sheet.
    dialog.open.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "Import…" }));
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    dialog.open.mockResolvedValueOnce("/Users/test/Backups/Elti Vault 2026-11-30.eltivault");
    fireEvent.click(screen.getByRole("button", { name: "Import…" }));
    await settle();
    const sheet = screen.getByRole("dialog", { name: "Import “Elti Vault 2026-11-30.eltivault”" });
    fireEvent.change(within(sheet).getByLabelText("Password"), { target: { value: "guess" } });
    fireEvent.submit(sheet);
    await settle();
    expect(within(sheet).getByRole("alert")).toHaveTextContent("The password is wrong, or the file is damaged.");

    fireEvent.change(within(sheet).getByLabelText("Password"), { target: { value: "correct horse" } });
    fireEvent.submit(sheet);
    await settle();
    expect(importing).toHaveBeenLastCalledWith("/Users/test/Backups/Elti Vault 2026-11-30.eltivault", "correct horse");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Imported 9 hosts, 3 keys and 6 snippets.");
  });
});

describe("erasing", () => {
  it("asks first, with Cancel as the default", async () => {
    setUp("macos", lock());
    const erasing = vi.spyOn(api, "vaultErase").mockResolvedValue();
    renderPane();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Erase Vault…" }));
    const sheet = screen.getByRole("dialog", { name: "Erase the vault?" });
    // ↵ is Cancel.
    fireEvent.submit(sheet);
    expect(erasing).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Erase Vault…" }));
    fireEvent.click(screen.getByRole("button", { name: "Erase Vault" }));
    await settle();
    expect(erasing).toHaveBeenCalledOnce();
  });
});

describe("Settings › Vault off a Mac", () => {
  it("cannot lock until the vault has a password of its own", async () => {
    setUp("linux", lock({ unlockWith: "password", touchId: false, how: "opened", canLock: false }));
    const setting = vi.spyOn(api, "vaultUnlockPassword").mockResolvedValue(lock({ unlockWith: "password", passwordSet: true }));
    renderPane();
    await settle();
    expect(screen.getByLabelText("When the computer sleeps")).toBeInTheDocument();
    const lockNow = screen.getByRole("button", { name: /Lock Now/ });
    expect(lockNow).toBeDisabled();
    expect(within(lockNow).getByText("Ctrl+Shift+L")).toBeInTheDocument();
    expect(screen.getByText("No password yet")).toBeInTheDocument();
    expect(screen.queryByLabelText("With Touch ID")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Set Password…" }));
    const sheet = screen.getByRole("dialog", { name: "Set an Unlock Password" });
    const [first, second] = within(sheet).getAllByLabelText(/Password|Again/);
    fireEvent.change(first, { target: { value: "correct horse" } });
    fireEvent.change(second, { target: { value: "correct horse" } });
    fireEvent.submit(sheet);
    await settle();
    expect(setting).toHaveBeenCalledWith("correct horse");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("unlocks from Settings with the vault password", async () => {
    setUp("linux", lock({ locked: true, unlockWith: "password", touchId: false, passwordSet: true, how: "manual" }));
    const unlocking = vi.spyOn(api, "vaultUnlock").mockResolvedValue(lock({ unlockWith: "password" }));
    renderPane();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Unlock…" }));
    const sheet = screen.getByRole("dialog", { name: "Unlock the Vault" });
    fireEvent.change(within(sheet).getByLabelText("Password"), { target: { value: "correct horse" } });
    fireEvent.submit(sheet);
    await settle();
    expect(unlocking).toHaveBeenCalledWith("correct horse");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("the lock screen", () => {
  const renderScreen = () =>
    render(
      <WindowChrome mac>
        <LockScreen />
      </WindowChrome>,
    );

  it("says why, and unlocks with Touch ID", async () => {
    setUp("macos", lock({ locked: true, how: "idle" }));
    const unlocking = vi.spyOn(api, "vaultUnlock").mockResolvedValue(lock());
    renderScreen();
    expect(screen.getByRole("heading", { name: "The vault is locked" })).toBeInTheDocument();
    expect(screen.getByText(/Locked after 15 minutes without use, today at 08:54\. .*Open sessions and tunnels keep running\./)).toBeInTheDocument();
    const button = screen.getByRole("button", { name: /Unlock with Touch ID/ });
    expect(button).toHaveFocus();
    fireEvent.click(button);
    await settle();
    expect(unlocking).toHaveBeenCalledWith(null);
  });

  it("without Touch ID offers the system's password dialog, and says why it failed", async () => {
    setUp("macos", lock({ locked: true, how: "sleep", touchId: false }));
    vi.spyOn(api, "vaultUnlock").mockRejectedValue({ code: "unlockFailed", args: { reason: "Too many tries." }, message: "x" });
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: /Unlock…/ }));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("The vault could not be unlocked: Too many tries.");
  });

  it("off a Mac asks for the vault password and clears a wrong one", async () => {
    setUp("linux", lock({ locked: true, how: "manual", unlockWith: "password", touchId: false, passwordSet: true }));
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, vault: { ...DEFAULT_SETTINGS.vault, keepSessions: false } } });
    const unlocking = vi.spyOn(api, "vaultUnlock").mockRejectedValueOnce({ code: "unlockPasswordWrong", args: {}, message: "wrong" });
    renderScreen();
    expect(screen.getByText(/open sessions and tunnels were closed/)).toBeInTheDocument();
    const field = screen.getByLabelText("Vault password");
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: /^Unlock/ })).toBeDisabled();
    fireEvent.change(field, { target: { value: "guess" } });
    fireEvent.submit(field.closest("form")!);
    await settle();
    expect(unlocking).toHaveBeenCalledWith("guess");
    expect(screen.getByRole("alert")).toHaveTextContent("That is not the password of the vault.");
    expect(field).toHaveValue("");
  });
});
