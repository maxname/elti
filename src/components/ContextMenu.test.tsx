import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LONG_PRESS_MS, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { useStore } from "../lib/store";
import { pointOf, useContextMenu, useLongPress } from "./ContextMenu";
import { PHONE, TABLET_UPRIGHT, resetWindowWidth, setWindowWidth } from "../test/viewport";

const INFO = { version: "0", capabilities: { os: "linux", localTerminal: true, sshAgent: true, sshConfigImport: true }, home: "/home/t", vaultError: null, systemLanguages: ["en-GB"] };

function setOs(os: string) {
  useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, os } } as never });
}

/** A button with a menu: a right click opens it at the pointer, the menu key at the button. */
function Thing({ entries, long }: { entries: MenuEntry[]; long?: boolean }) {
  const menu = useContextMenu();
  const press = useLongPress(long ? (at) => menu.open("web-01", at, entries) : undefined);
  return (
    <>
      <button
        type="button"
        onContextMenu={long ? press.onContextMenu : (event) => menu.open("web-01", pointOf(event), entries)}
        onKeyDown={(event) => event.key === "ContextMenu" && menu.open("web-01", event.currentTarget, entries, true)}
        {...(long ? { onPointerDown: press.onPointerDown, onPointerMove: press.onPointerMove, onPointerUp: press.onPointerUp, onClickCapture: press.onClickCapture } : {})}
        onClick={() => clicked()}
      >
        row
      </button>
      <button type="button">elsewhere</button>
      {menu.element}
    </>
  );
}

const clicked = vi.fn();

function entriesOf() {
  const connect = vi.fn();
  const edit = vi.fn();
  const remove = vi.fn();
  const entries: MenuEntry[] = [
    { id: "connect", label: "Connect", keys: "↵", run: connect },
    { id: "files", label: "Open Files", disabled: true, run: vi.fn() },
    SEPARATOR,
    { id: "edit", label: "Edit…", run: edit },
    false,
    SEPARATOR,
    { id: "remove", label: "Delete…", danger: true, run: remove },
  ];
  return { entries, connect, edit, remove };
}

/** jsdom lays nothing out: the menu is given a size, the window is 1024 × 768. */
function sized(width: number, height: number) {
  const w = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
  const h = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(height);
  return () => {
    w.mockRestore();
    h.mockRestore();
  };
}

beforeEach(() => {
  setOs("linux");
  clicked.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("ContextMenu", () => {
  it("opens on a right click with the actions as menu items, and keeps the system's menu away", () => {
    const { entries } = entriesOf();
    render(<Thing entries={entries} />);
    const row = screen.getByRole("button", { name: "row" });
    expect(fireEvent.contextMenu(row, { clientX: 30, clientY: 40 })).toBe(false);

    const menu = screen.getByRole("menu", { name: "web-01" });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Connect↵", "Open Files", "Edit…", "Delete…"]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(screen.getByRole("menuitem", { name: "Open Files" })).toHaveAttribute("aria-disabled", "true");
    // Opened with the pointer: the keyboard is in the menu, on no action yet.
    expect(menu).toHaveFocus();
  });

  it("runs the chosen action once, after closing and giving the keyboard back", () => {
    const { entries, edit } = entriesOf();
    render(<Thing entries={entries} />);
    const row = screen.getByRole("button", { name: "row" });
    row.focus();
    fireEvent.contextMenu(row, { clientX: 30, clientY: 40 });
    // The keyboard is back in the list by the time the action runs: a sheet it opens returns it there.
    let focused: Element | null = null;
    edit.mockImplementation(() => void (focused = document.activeElement));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(focused).toBe(row);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does nothing for an action that cannot be done now, and stays open", () => {
    const { entries } = entriesOf();
    render(<Thing entries={entries} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "row" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open Files" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("opens from the keyboard on the first action; arrows, Home, End and letters move, Enter chooses", () => {
    const { entries, connect, remove } = entriesOf();
    render(<Thing entries={entries} />);
    const row = screen.getByRole("button", { name: "row" });
    row.focus();
    fireEvent.keyDown(row, { key: "ContextMenu" });
    const item = (name: string) => screen.getByRole("menuitem", { name });
    expect(item("Connect")).toHaveFocus();

    // Down passes the rule and the action that cannot be chosen.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(item("Edit…")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(item("Delete…")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(item("Connect")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(item("Delete…")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(item("Connect")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(item("Delete…")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "e" });
    expect(item("Edit…")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "d" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("closes on Esc without doing anything, and the key goes no further", () => {
    const { entries, connect, edit, remove } = entriesOf();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <Thing entries={entries} />
      </div>,
    );
    const row = screen.getByRole("button", { name: "row" });
    row.focus();
    fireEvent.keyDown(row, { key: "ContextMenu" });
    outer.mockClear();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(row).toHaveFocus();
    expect(outer).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("closes on a press anywhere else, on Tab, when the window is resized and when something scrolls", () => {
    const { entries, connect } = entriesOf();
    render(<Thing entries={entries} />);
    const row = screen.getByRole("button", { name: "row" });
    const open = () => fireEvent.contextMenu(row, { clientX: 5, clientY: 5 });

    open();
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: "Edit…" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole("button", { name: "elsewhere" }));
    expect(screen.queryByRole("menu")).toBeNull();

    open();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    open();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();

    open();
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("menu")).toBeNull();

    open();
    fireEvent.wheel(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it("closes when Elti goes to the back, but not on a blur that passes", () => {
    vi.useFakeTimers();
    const { entries } = entriesOf();
    render(<Thing entries={entries} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "row" }));
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    fireEvent.blur(window);
    act(() => void vi.advanceTimersByTime(400));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    focused.mockReturnValue(false);
    fireEvent.blur(window);
    act(() => void vi.advanceTimersByTime(400));
    expect(screen.queryByRole("menu")).toBeNull();
    focused.mockRestore();
  });

  it("opens no menu when there is nothing to choose", () => {
    render(<Thing entries={[SEPARATOR, false, null]} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "row" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("stays inside the window at its right and bottom edges", () => {
    const restore = sized(200, 150);
    const { entries } = entriesOf();
    render(<Thing entries={entries} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "row" }), { clientX: 1020, clientY: 760 });
    const menu = screen.getByRole("menu");
    // To the left of the pointer and above it: 1020 − 200, 760 − 152 (the height and its line).
    expect(menu.style.left).toBe("820px");
    expect(menu.style.top).toBe("608px");
    expect(parseFloat(menu.style.left) + 200).toBeLessThanOrEqual(window.innerWidth);
    expect(parseFloat(menu.style.top) + 152).toBeLessThanOrEqual(window.innerHeight);
    restore();
  });

  it("is no taller than the window, and scrolls", () => {
    const restore = sized(200, 2000);
    const { entries } = entriesOf();
    render(<Thing entries={entries} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "row" }), { clientX: 10, clientY: 300 });
    const menu = screen.getByRole("menu");
    expect(menu.style.top).toBe("4px");
    expect(menu.style.maxHeight).toBe(`${window.innerHeight - 8}px`);
    restore();
  });

  it("a right click somewhere else while it is open opens the menu there", () => {
    const { entries } = entriesOf();
    render(<Thing entries={entries} />);
    const row = screen.getByRole("button", { name: "row" });
    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    fireEvent.pointerDown(row, { button: 2 });
    fireEvent.contextMenu(row, { clientX: 200, clientY: 100 });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menu").style.left).toBe("200px");
  });
});

describe("ContextMenu on a phone", () => {
  beforeEach(() => {
    setOs("ios");
    setWindowWidth(PHONE);
  });
  afterEach(() => resetWindowWidth());

  it("comes up as a sheet after a long press, with Cancel, and the tap that ends the press does nothing", () => {
    vi.useFakeTimers();
    const { entries, connect } = entriesOf();
    render(<Thing entries={entries} long />);
    const row = screen.getByRole("button", { name: "row" });
    fireEvent.pointerDown(row, { clientX: 50, clientY: 60, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    const menu = screen.getByRole("menu", { name: "web-01" });
    expect(menu).toHaveClass("menu-sheet");
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    expect(clicked).not.toHaveBeenCalled();

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Connect", "Open Files", "Edit…", "Delete…", "Cancel"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(connect).not.toHaveBeenCalled();

    // A plain tap afterwards is a tap again.
    fireEvent.pointerDown(row, { pointerType: "touch" });
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("a finger that scrolls or lifts early opens nothing", () => {
    vi.useFakeTimers();
    const { entries } = entriesOf();
    render(<Thing entries={entries} long />);
    const row = screen.getByRole("button", { name: "row" });
    fireEvent.pointerDown(row, { clientX: 50, clientY: 60, pointerType: "touch" });
    fireEvent.pointerMove(row, { clientX: 50, clientY: 90, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.pointerDown(row, { clientX: 50, clientY: 60, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS / 2));
    fireEvent.pointerUp(row);
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a web view that says contextmenu for the long press itself opens the sheet once", () => {
    vi.useFakeTimers();
    const { entries, edit } = entriesOf();
    render(<Thing entries={entries} long />);
    const row = screen.getByRole("button", { name: "row" });
    fireEvent.pointerDown(row, { clientX: 50, clientY: 60, pointerType: "touch" });
    fireEvent.contextMenu(row, { clientX: 50, clientY: 60 });
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
    expect(edit).toHaveBeenCalledTimes(1);
  });
});

describe("ContextMenu on a tablet", () => {
  beforeEach(() => {
    setOs("ios");
    setWindowWidth(TABLET_UPRIGHT);
  });
  afterEach(() => resetWindowWidth());

  it("is the menu a computer has, at the finger after a long press: no sheet, no Cancel", () => {
    vi.useFakeTimers();
    const restore = sized(200, 160);
    const { entries, connect } = entriesOf();
    render(<Thing entries={entries} long />);
    const row = screen.getByRole("button", { name: "row" });
    fireEvent.pointerDown(row, { clientX: 300, clientY: 200, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    const menu = screen.getByRole("menu", { name: "web-01" });
    expect(menu).not.toHaveClass("menu-sheet");
    expect(menu.style.left).toBe("300px");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).not.toContain("Cancel");
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    expect(clicked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: /Connect/ }));
    expect(connect).toHaveBeenCalledTimes(1);
    restore();
  });

  it("opens at the pointer for a mouse's or a trackpad's right button", () => {
    const restore = sized(200, 160);
    const { entries } = entriesOf();
    render(<Thing entries={entries} long />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "row" }), { clientX: 420, clientY: 310, button: 2 });
    const menu = screen.getByRole("menu", { name: "web-01" });
    expect(menu).not.toHaveClass("menu-sheet");
    expect(menu.style.left).toBe("420px");
    restore();
  });

  it("is a sheet again once the window is as narrow as a phone (Split View, Slide Over)", () => {
    vi.useFakeTimers();
    const { entries } = entriesOf();
    render(<Thing entries={entries} long />);
    act(() => setWindowWidth(PHONE));
    const row = screen.getByRole("button", { name: "row" });
    fireEvent.pointerDown(row, { clientX: 50, clientY: 60, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    expect(screen.getByRole("menu", { name: "web-01" })).toHaveClass("menu-sheet");
  });
});
