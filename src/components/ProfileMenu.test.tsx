// The + of the tab strip: a menu of the profiles a new tab can open, with ⌥
// (Alt) for a split, and the way to Environments.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppInfo } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { HOME, type TerminalTab, useStore } from "../lib/store";
import { dockerList, macList, profile } from "../test/environments";
import { TabStrip } from "./chrome";

function infoFor(os: AppInfo["capabilities"]["os"]): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, localTerminal: true, sshAgent: true, sshConfigImport: true, environments: true },
    home: "/Users/test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

const initial = useStore.getState();

beforeEach(() => {
  useStore.setState(initial, true);
  useStore.setState({ info: infoFor("macos"), environments: macList() });
});

afterEach(() => applyLanguageSetting("system"));

function openMenu() {
  render(<TabStrip />);
  fireEvent.click(screen.getByRole("button", { name: "New local terminal" }));
  return screen.getByRole("menu");
}

const items = (menu: HTMLElement) => within(menu).getAllByRole("menuitem").map((item) => item.textContent);

describe("the + menu", () => {
  it("lists the profiles by source, the default with ⌘T, one's own with its folder, then Show Environments", () => {
    const menu = openMenu();
    expect(within(menu).getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["This Mac", "Custom"]);
    expect(items(menu)).toEqual(["zsh⌘T", "bash", "fish", "api dev~/code/api", "Show Environments⇧⌘E"]);
  });

  it("lists the running containers together after the shells, each with its engine", () => {
    useStore.setState({ environments: dockerList() });
    const menu = openMenu();
    expect(within(menu).getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["This Mac", "Custom", "Containers"]);
    expect(items(menu)).toContain("api-devDocker Desktop");
    expect(items(menu)).toContain("postgres-16Docker Desktop");
    // A stopped one cannot open a shell.
    expect(items(menu).some((text) => text?.startsWith("migrate"))).toBe(false);
  });

  it("leaves out the hidden ones, those not offered and those not found", () => {
    const list = macList();
    list.profiles[1].hidden = true;
    list.profiles[2].inMenu = false;
    list.profiles.push(profile({ id: "p-gone", name: "gone", missing: true }));
    useStore.setState({ environments: list });
    const menu = openMenu();
    expect(items(menu).map((text) => text?.replace(/⌘T|~.*|⇧⌘E/, ""))).toEqual(["zsh", "api dev", "Show Environments"]);
  });

  it("opens a profile in a new tab, and with ⌥ in a split beside the terminal in front", () => {
    const menu = openMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^fish/ }));
    expect(screen.queryByRole("menu")).toBeNull();
    const tab = useStore.getState().tabs[0] as TerminalTab;
    expect(tab.panes[0].profileId).toBe("p-fish");

    fireEvent.click(screen.getByRole("button", { name: "New local terminal" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: /^bash/ }), { altKey: true });
    const split = useStore.getState().tabs as TerminalTab[];
    expect(split).toHaveLength(1);
    expect(split[0].panes.map((pane) => pane.profileId)).toEqual(["p-fish", "p-bash"]);
  });

  it("moves with the arrows, opens on Return, and closes on Escape", () => {
    let menu = openMenu();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(within(menu).getByRole("menuitem", { name: /^fish/ })).toHaveAttribute("aria-current", "true");
    expect(within(menu).getByRole("menuitem", { name: /^fish/ })).toHaveTextContent("⌥ opens in a split");
    fireEvent.keyDown(menu, { key: "Enter" });
    expect((useStore.getState().tabs[0] as TerminalTab).panes[0].profileId).toBe("p-fish");

    fireEvent.click(screen.getByRole("button", { name: "New local terminal" }));
    menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(useStore.getState().tabs).toHaveLength(1);
  });

  it("shows Environments, and closes on a click elsewhere", () => {
    let menu = openMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Show Environments/ }));
    expect(useStore.getState().section).toBe("environments");
    expect(useStore.getState().activeTab).toBe(HOME);

    fireEvent.click(screen.getByRole("button", { name: "New local terminal" }));
    menu = screen.getByRole("menu");
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("has the keys of Windows and Linux there", () => {
    useStore.setState({ info: infoFor("windows") });
    const menu = openMenu();
    expect(items(menu)[0]).toBe("zshCtrl+Shift+T");
    expect(items(menu).at(-1)).toBe("Show EnvironmentsCtrl+Shift+M");
  });
});
