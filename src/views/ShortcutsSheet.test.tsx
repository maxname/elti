import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const opener = vi.hoisted(() => ({ openUrl: vi.fn(async (_url: string) => undefined) }));
vi.mock("@tauri-apps/plugin-opener", () => opener);

import { type AppInfo, DEFAULT_SETTINGS } from "../lib/api";
import { useCommands } from "../lib/commands";
import { applyLanguageSetting, t } from "../lib/i18n";
import { SHORTCUTS, type ShortcutId } from "../lib/shortcuts";
import { useStore } from "../lib/store";
import { ShortcutsSheet, shortcutRows } from "./ShortcutsSheet";

const info = (os: string): AppInfo => ({ version: "0.0.0", capabilities: { os, localTerminal: true, sshAgent: true, sshConfigImport: true }, home: "/Users/test", vaultError: null, systemLanguages: ["en-GB"] });

const ids = (mac: boolean, query: string) => shortcutRows(t, mac, query).flatMap((group) => group.rows.map((row) => row.id));
const keysOf = (mac: boolean, id: ShortcutId) =>
  shortcutRows(t, mac)
    .flatMap((group) => group.rows)
    .find((row) => row.id === id)?.chords;

function show(os: string) {
  useStore.setState({ info: info(os), settings: DEFAULT_SETTINGS });
  useCommands.setState({ shortcutsOpen: true });
  render(<ShortcutsSheet />);
  return screen.getByRole("dialog", { name: "Keyboard Shortcuts" });
}

const rowsShown = (sheet: HTMLElement) => [...sheet.querySelectorAll("dt")].map((row) => row.textContent);
const keysShown = (sheet: HTMLElement, text: string) => {
  const row = [...sheet.querySelectorAll("dt")].find((term) => term.textContent === text)?.parentElement as HTMLElement;
  return [...row.querySelectorAll("kbd")].map((key) => key.textContent);
};

let overlay: HTMLElement;

beforeEach(() => {
  // Sheets are drawn in the window's overlay (App.tsx, SettingsWindow.tsx).
  overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  opener.openUrl.mockClear();
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
  overlay.remove();
  useCommands.setState({ shortcutsOpen: false });
  applyLanguageSetting("system");
});

describe("the list of shortcuts", () => {
  it("has every shortcut of the system, by group, in the order of the catalogue", () => {
    const mac = shortcutRows(t, true);
    expect(mac.map((group) => group.title)).toEqual(["Everywhere", "Lists", "Files", "Terminal", "Command palette", "Snippets"]);
    const all = Object.entries(SHORTCUTS) as [ShortcutId, { mac: readonly unknown[]; other: readonly unknown[] }][];
    expect(mac.flatMap((group) => group.rows.map((row) => row.id))).toEqual(all.filter(([, s]) => s.mac.length > 0).map(([id]) => id));
    expect(ids(false, "")).toEqual(all.filter(([, s]) => s.other.length > 0).map(([id]) => id));
  });

  it("leaves out what a system has no keys for", () => {
    expect(ids(true, "")).toContain("quit");
    expect(ids(false, "")).not.toContain("quit");
    expect(ids(false, "")).not.toContain("nextPane");
    expect(ids(false, "")).toContain("closeSettings");
    expect(ids(true, "")).not.toContain("closeSettings");
  });

  it("writes the keys the way each system writes them", () => {
    expect(keysOf(true, "palette")).toEqual([["⌘", "K"]]);
    expect(keysOf(false, "palette")).toEqual([["Ctrl", "Shift", "P"]]);
    expect(keysOf(true, "lockVault")).toEqual([["⌃", "⌘", "L"]]);
    expect(keysOf(true, "zoomIn")).toEqual([["⇧", "⌘", "+"]]);
    expect(keysOf(false, "zoomOut")).toEqual([["Ctrl", "Shift", "−"]]);
    expect(keysOf(true, "listOpen")).toEqual([["Return"]]);
    expect(keysOf(false, "listOpen")).toEqual([["Enter"]]);
    // Every chord that does it, the first being the one shown beside a control.
    expect(keysOf(true, "nextTab")).toEqual([["⇧", "⌘", "]"], ["⌃", "Tab"]]);
    expect(keysOf(false, "nextTab")).toEqual([["Ctrl", "Tab"], ["Ctrl", "Shift", "]"]]);
    expect(keysOf(true, "goToTab")).toEqual([["⌘", "1 … 9"]]);
  });

  it("is searched by what a shortcut does, every word in any order, whatever the case", () => {
    expect(ids(true, "palette")).toEqual(expect.arrayContaining(["palette", "paletteMove", "paletteClose"]));
    expect(ids(true, "VAULT lock")).toEqual(["lockVault"]);
    expect(ids(true, "interface bigger")).toEqual(["zoomIn"]);
    expect(ids(true, "   ")).toEqual(ids(true, ""));
    expect(ids(true, "no such thing at all")).toEqual([]);
  });

  it("says where Ctrl+Shift+− is the shell's, on the systems where it is", () => {
    const row = (mac: boolean) =>
      shortcutRows(t, mac)
        .flatMap((group) => group.rows)
        .find((found) => found.id === "zoomOut");
    expect(row(false)?.note).toBe("Outside a terminal. In one, these keys are the shell’s undo (Ctrl+_).");
    expect(row(true)?.note).toBeUndefined();
    expect(
      shortcutRows(t, false)
        .flatMap((group) => group.rows)
        .filter((found) => found.note)
        .map((found) => found.id),
    ).toEqual(["zoomOut"]);
    // Found by what the note says.
    expect(ids(false, "undo")).toContain("zoomOut");
    expect(ids(true, "undo")).not.toContain("zoomOut");
  });

  it("is searched by the name of a group", () => {
    expect(ids(true, "snippets")).toContain("snippetSave");
    expect(shortcutRows(t, true, "files").map((group) => group.group)).toContain("files");
  });

  it("is searched by keys, as written or spelt out", () => {
    expect(ids(true, "⌃⌘L")).toEqual(["lockVault"]);
    // ⌥⌘K has ⌘ and K in it too.
    expect(ids(true, "⌘K")).toEqual(["palette", "clearTerminal"]);
    expect(ids(true, "cmd k")).toEqual(["palette", "clearTerminal"]);
    expect(ids(true, "option command k")).toEqual(["clearTerminal"]);
    expect(ids(true, "cmd shift d")).toEqual(["splitDown"]);
    // P is the key P, not the start of Page Up.
    expect(ids(false, "ctrl+shift+p")).toEqual(["palette"]);
    expect(ids(false, "Ctrl Shift P")).toEqual(["palette"]);
    expect(ids(false, "ctrl+tab")).toEqual(["nextTab", "previousTab"]);
    expect(ids(false, "F3")).toEqual(["findNext", "findPrevious"]);
    // A key still being typed.
    expect(ids(false, "ctrl+shift+pa")).toEqual(["moveTabLeft", "moveTabRight"]);
    // The other system's keys find nothing here.
    expect(ids(false, "⌘K")).toEqual([]);
  });

  it("is in the language shown", () => {
    applyLanguageSetting("ru");
    const groups = shortcutRows(t, true, "масштаб");
    expect(groups.map((group) => group.title)).toEqual(["Везде"]);
    expect(groups[0].rows.map((row) => row.id)).toEqual(["zoomIn", "zoomOut", "zoomReset"]);
  });
});

describe("the Keyboard Shortcuts window", () => {
  it("is not there until it is asked for", () => {
    useCommands.setState({ shortcutsOpen: false });
    render(<ShortcutsSheet />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the groups with the keys of a Mac on a Mac", () => {
    const sheet = show("macos");
    expect(within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Everywhere", "Lists", "Files", "Terminal", "Command palette", "Snippets"]);
    expect(keysShown(sheet, "Open or close the command palette")).toEqual(["⌘", "K"]);
    expect(keysShown(sheet, "Lock the vault")).toEqual(["⌃", "⌘", "L"]);
    expect(keysShown(sheet, "Make the whole interface bigger")).toEqual(["⇧", "⌘", "+"]);
    expect(rowsShown(sheet)).toContain("Quit Elti, asking first while sessions are open");
  });

  it("lists the keys of Windows and Linux elsewhere", () => {
    const sheet = show("linux");
    expect(keysShown(sheet, "Open or close the command palette")).toEqual(["Ctrl", "Shift", "P"]);
    expect(keysShown(sheet, "Make the whole interface smaller")).toEqual(["Ctrl", "Shift", "−"]);
    expect(within(sheet).getByText("Outside a terminal. In one, these keys are the shell’s undo (Ctrl+_).").tagName).toBe("DD");
    expect(rowsShown(sheet)).not.toContain("Quit Elti, asking first while sessions are open");
  });

  it("puts the keyboard in the search, which narrows the list as it is typed in", () => {
    const sheet = show("macos");
    const search = within(sheet).getByRole("searchbox", { name: "Search shortcuts" });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "split" } });
    expect(rowsShown(sheet)).toEqual(["Split right, to the same host", "Split down, to the same host"]);
    expect(within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Terminal"]);
    expect(sheet.querySelector('[aria-live="polite"]')?.textContent).toBe("2 shortcuts");
    fireEvent.change(search, { target: { value: "⌃⌘L" } });
    expect(rowsShown(sheet)).toEqual(["Lock the vault"]);
    expect(sheet.querySelector('[aria-live="polite"]')?.textContent).toBe("1 shortcut");
  });

  it("says so when nothing matches, with a long query cut", () => {
    const sheet = show("macos");
    const search = within(sheet).getByRole("searchbox");
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(within(sheet).getByText("No shortcut matches “zzz”.")).toBeInTheDocument();
    expect(rowsShown(sheet)).toEqual([]);
    fireEvent.change(search, { target: { value: "y".repeat(500) } });
    expect(within(sheet).getByText(`No shortcut matches “${"y".repeat(80)}…”.`)).toBeInTheDocument();
  });

  it("empties the search on Escape first, and closes on the next", () => {
    const sheet = show("macos");
    const search = within(sheet).getByRole("searchbox");
    fireEvent.change(search, { target: { value: "split" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(useCommands.getState().shortcutsOpen).toBe(true);
    expect(rowsShown(sheet).length).toBeGreaterThan(20);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(useCommands.getState().shortcutsOpen).toBe(false);
  });

  it("closes with Done, asking nothing about what was typed in the search", () => {
    const sheet = show("macos");
    fireEvent.change(within(sheet).getByRole("searchbox"), { target: { value: "split" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /Done/ }));
    expect(useCommands.getState().shortcutsOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the site's page of them", () => {
    const sheet = show("macos");
    fireEvent.click(within(sheet).getByRole("button", { name: "All shortcuts on elti.sh" }));
    expect(opener.openUrl).toHaveBeenCalledWith("https://elti.sh/docs/shortcuts/");
    expect(useCommands.getState().shortcutsOpen).toBe(true);
  });

  it("changes its words with the language", () => {
    const sheet = show("macos");
    act(() => void applyLanguageSetting("ru"));
    expect(within(sheet).getByRole("heading", { level: 2 }).textContent).toBe("Сочетания клавиш");
    expect(rowsShown(sheet)).toContain("Увеличить масштаб интерфейса");
  });
});
