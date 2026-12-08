// The tab strip on a stand-in layout: jsdom lays nothing out, so the tests
// say how wide the strip and its tabs are, as a browser would have measured.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS } from "../lib/api";
import { i18n } from "../lib/i18n";
import { HOME, newPane, singlePaneTab, useStore } from "../lib/store";
import { moveActiveTab } from "../lib/tabKeys";
import { TAB_MIN_WIDTH, TAB_SEARCH_FROM } from "../lib/tabStrip";
import { TabStrip } from "./TabStrip";

const INFO = { version: "0", capabilities: { os: "linux", localTerminal: false, sshAgent: true, sshConfigImport: true }, home: "/home/test", vaultError: null, systemLanguages: ["en"] } as unknown as AppInfo;

const initial = useStore.getState();
/** The strip's width, and where it is scrolled to. */
let stripWidth = 1280;
const order = () => useStore.getState().tabs.map((tab) => tab.id);

/** Tabs named after hosts: web-01, web-02, … */
function open(count: number) {
  const tabs = Array.from({ length: count }, (_, at) => {
    const name = `web-${String(at + 1).padStart(2, "0")}`;
    return singlePaneTab({ ...newPane(name, null, null), title: name });
  });
  useStore.setState({ tabs, activeTab: HOME });
}

/** The session tabs as the strip shows them, in order. */
const shown = () => Array.from(document.querySelectorAll<HTMLElement>(".tabs-scroll [data-tab-id]")).map((tab) => tab.dataset.tabId);

beforeEach(async () => {
  await i18n.changeLanguage("en");
  stripWidth = 1280;
  useStore.setState({ ...initial, info: INFO, settings: DEFAULT_SETTINGS }, true);
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
  // The layout a browser would make: tabs TAB_MIN_WIDTH wide once they no longer fit, side by side.
  const tabsOf = (strip: Element) => Array.from(strip.children) as HTMLElement[];
  const tabWidth = (strip: Element) => Math.max(TAB_MIN_WIDTH, stripWidth / Math.max(1, tabsOf(strip).length));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches("nav, .tabs-scroll") ? stripWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches(".tabs-scroll") ? tabsOf(this).length * tabWidth(this) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches(".tab") && this.parentElement ? tabWidth(this.parentElement) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    const strip = this.parentElement;
    return this.matches(".tab") && strip ? tabsOf(strip).indexOf(this) * tabWidth(strip) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const strip = this.parentElement;
    if (this.matches(".tabs-scroll")) return new DOMRect(0, 0, stripWidth, 27);
    if (!this.matches(".tab") || !strip) return new DOMRect(0, 0, 0, 0);
    const width = tabWidth(strip);
    return new DOMRect(tabsOf(strip).indexOf(this) * width - strip.scrollLeft, 0, width, 27);
  });
});
afterEach(cleanup);

describe("a strip its tabs fit in", () => {
  it("shows them all, without arrows or a list", () => {
    open(4);
    render(<TabStrip />);
    expect(shown()).toEqual([HOME, "web-01", "web-02", "web-03", "web-04"]);
    expect(screen.queryByRole("button", { name: "All tabs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scroll the tabs on" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Tabs" }).dataset.overflow).toBeUndefined();
  });

  it("says a tab's whole name in its tooltip", () => {
    open(1);
    render(<TabStrip />);
    expect(screen.getByRole("button", { name: "web-01" }).title).toContain("web-01");
    expect(screen.getByRole("button", { name: "Hosts" }).title).toBe("Hosts");
  });
});

describe("a strip too full to show every tab", () => {
  it("scrolls, with arrows at its ends and a list of all tabs", () => {
    open(15);
    render(<TabStrip />);
    expect(screen.getByRole("navigation", { name: "Tabs" }).dataset.overflow).toBe("true");
    // At the start there is nothing before, so that arrow rests.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Scroll the tabs back" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Scroll the tabs on" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "All tabs" })).toBeTruthy();
  });

  it("starts scrolling at the tab that no longer fits", () => {
    stripWidth = 14 * TAB_MIN_WIDTH;
    open(13);
    render(<TabStrip />);
    expect(screen.queryByRole("button", { name: "All tabs" })).toBeNull();
    act(() => useStore.getState().openTerminal(null));
    expect(screen.getByRole("button", { name: "All tabs" })).toBeTruthy();
    act(() => useStore.getState().closeTab(useStore.getState().tabs.at(-1)!.id));
    expect(screen.queryByRole("button", { name: "All tabs" })).toBeNull();
  });

  it("pages with the arrows, and wakes the one that has somewhere to go", () => {
    open(30);
    render(<TabStrip />);
    const strip = document.querySelector<HTMLElement>(".tabs-scroll")!;
    fireEvent.click(screen.getByRole("button", { name: "Scroll the tabs on" }));
    expect(strip.scrollLeft).toBe(Math.round(stripWidth * 0.8));
    fireEvent.scroll(strip);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Scroll the tabs back" }).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Scroll the tabs back" }));
    expect(strip.scrollLeft).toBe(0);
  });

  it("scrolls along with a wheel that only turns up and down", () => {
    open(30);
    render(<TabStrip />);
    const strip = document.querySelector<HTMLElement>(".tabs-scroll")!;
    fireEvent.wheel(strip, { deltaY: 120 });
    expect(strip.scrollLeft).toBe(120);
    // A sideways swipe is the browser's to scroll.
    fireEvent.wheel(strip, { deltaX: 80, deltaY: 3 });
    expect(strip.scrollLeft).toBe(120);
  });

  it("brings the tab in front into view", () => {
    open(30);
    render(<TabStrip />);
    const strip = document.querySelector<HTMLElement>(".tabs-scroll")!;
    act(() => useStore.getState().activate("web-30"));
    // The last of 31 tabs: its end is the strip's.
    expect(strip.scrollLeft).toBe(31 * TAB_MIN_WIDTH - stripWidth);
    act(() => useStore.getState().activate(HOME));
    expect(strip.scrollLeft).toBe(0);
    act(() => useStore.getState().activate("web-02"));
    expect(strip.scrollLeft).toBe(0);
  });
});

describe("the list of all tabs", () => {
  const openList = () => {
    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    return screen.getByRole("dialog", { name: "All tabs" });
  };

  it("names every tab in full and marks the one in front", () => {
    open(15);
    useStore.setState({ activeTab: "web-03" });
    render(<TabStrip />);
    const list = openList();
    const rows = within(list).getAllByRole("option");
    expect(rows.map((row) => row.textContent)).toEqual(["Hosts", ...order()]);
    expect(rows.find((row) => row.getAttribute("aria-current") === "page")?.textContent).toBe("web-03");
    // The keys start on the tab in front.
    expect(rows.find((row) => row.getAttribute("aria-selected") === "true")?.textContent).toBe("web-03");
  });

  it("brings a tab to the front with a click, and closes", () => {
    open(15);
    render(<TabStrip />);
    fireEvent.click(within(openList()).getByRole("option", { name: "web-12" }));
    expect(useStore.getState().activeTab).toBe("web-12");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("narrows as its field is typed in, and Return opens the first found", () => {
    open(15);
    render(<TabStrip />);
    const list = openList();
    const field = within(list).getByRole("combobox", { name: "Search tabs" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "web-1" } });
    expect(within(list).getAllByRole("option").map((row) => row.textContent)).toEqual(["web-10", "web-11", "web-12", "web-13", "web-14", "web-15"]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useStore.getState().activeTab).toBe("web-11");
  });

  it("says so when no tab has the name, and Return does nothing", () => {
    open(15);
    render(<TabStrip />);
    const list = openList();
    const field = within(list).getByRole("combobox");
    fireEvent.change(field, { target: { value: "db" } });
    expect(within(list).queryAllByRole("option")).toEqual([]);
    expect(list.textContent).toContain("No tab is named “db”.");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useStore.getState().activeTab).toBe(HOME);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("has no field for a few tabs: the arrows move through the rows", () => {
    stripWidth = 400;
    open(TAB_SEARCH_FROM - 4);
    render(<TabStrip />);
    const list = openList();
    expect(within(list).queryByRole("combobox")).toBeNull();
    const rows = within(list).getByRole("listbox");
    expect(document.activeElement).toBe(rows);
    fireEvent.keyDown(rows, { key: "ArrowUp" });
    fireEvent.keyDown(rows, { key: "Enter" });
    expect(useStore.getState().activeTab).toBe(order().at(-1));
  });

  it("closes with Esc and gives the keyboard back to its button", () => {
    open(15);
    render(<TabStrip />);
    const list = openList();
    fireEvent.keyDown(within(list).getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "All tabs" }));
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("goes when the tabs fit again", () => {
    open(15);
    render(<TabStrip />);
    openList();
    act(() => useStore.setState({ tabs: useStore.getState().tabs.slice(0, 3) }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "All tabs" })).toBeNull();
  });
});

describe("dragging a tab", () => {
  // Five tabs and Hosts share 1200: 200 each, the first session tab from 200.
  const at = (place: number) => 200 * (place + 1) + 100;
  const pointer = { pointerId: 1, isPrimary: true, button: 0 };
  beforeEach(() => {
    stripWidth = 1200;
    open(5);
  });

  it("moves it to where the pointer is, as it goes", () => {
    render(<TabStrip />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "web-01" }), { ...pointer, clientX: at(0) });
    fireEvent.pointerMove(window, { ...pointer, clientX: at(1) });
    expect(order()).toEqual(["web-02", "web-01", "web-03", "web-04", "web-05"]);
    expect(shown()).toEqual([HOME, ...order()]);
    fireEvent.pointerMove(window, { ...pointer, clientX: at(3) });
    expect(order()).toEqual(["web-02", "web-03", "web-04", "web-01", "web-05"]);
    fireEvent.pointerUp(window, { ...pointer, clientX: at(3) });
    expect(order()).toEqual(["web-02", "web-03", "web-04", "web-01", "web-05"]);
    // The dragged tab is the one in front, and where it went is said.
    expect(useStore.getState().activeTab).toBe("web-01");
    expect(document.querySelector("[aria-live]")?.textContent).toBe("web-01: tab 5 of 6");
  });

  it("never goes before Hosts, or past the last tab", () => {
    render(<TabStrip />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "web-03" }), { ...pointer, clientX: at(2) });
    fireEvent.pointerMove(window, { ...pointer, clientX: 10 });
    expect(order()[0]).toBe("web-03");
    expect(shown()[0]).toBe(HOME);
    fireEvent.pointerMove(window, { ...pointer, clientX: 5000 });
    expect(order().at(-1)).toBe("web-03");
    fireEvent.pointerUp(window, pointer);
  });

  it("is a click when the pointer hardly moves", () => {
    render(<TabStrip />);
    const tab = screen.getByRole("button", { name: "web-02" });
    fireEvent.pointerDown(tab, { ...pointer, clientX: at(1) });
    fireEvent.pointerMove(window, { ...pointer, clientX: at(1) + 3 });
    fireEvent.pointerUp(window, { ...pointer, clientX: at(1) + 3 });
    fireEvent.click(tab);
    expect(order()).toEqual(["web-01", "web-02", "web-03", "web-04", "web-05"]);
    expect(useStore.getState().activeTab).toBe("web-02");
  });

  it("goes back where it was with Esc, or when the pointer is taken away", () => {
    render(<TabStrip />);
    const before = order();
    fireEvent.pointerDown(screen.getByRole("button", { name: "web-01" }), { ...pointer, clientX: at(0) });
    fireEvent.pointerMove(window, { ...pointer, clientX: at(4) });
    expect(order()).not.toEqual(before);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(order()).toEqual(before);
    // The drag is over: the pointer moves nothing more.
    fireEvent.pointerMove(window, { ...pointer, clientX: at(4) });
    expect(order()).toEqual(before);

    fireEvent.pointerDown(screen.getByRole("button", { name: "web-02" }), { ...pointer, clientX: at(1) });
    fireEvent.pointerMove(window, { ...pointer, clientX: at(3) });
    fireEvent.pointerCancel(window, pointer);
    expect(order()).toEqual(before);
  });

  it("does not take the click that ends it for a press", () => {
    render(<TabStrip />);
    const tab = screen.getByRole("button", { name: "web-01" });
    act(() => useStore.getState().activate("web-04"));
    fireEvent.pointerDown(tab, { ...pointer, clientX: at(0) });
    fireEvent.pointerMove(window, { ...pointer, clientX: at(1) });
    fireEvent.pointerUp(window, { ...pointer, clientX: at(1) });
    act(() => useStore.getState().activate("web-04"));
    fireEvent.click(tab);
    expect(useStore.getState().activeTab).toBe("web-04");
  });

  it("leaves the other buttons of the mouse alone", () => {
    render(<TabStrip />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "web-01" }), { ...pointer, button: 2, clientX: at(0) });
    fireEvent.pointerMove(window, { ...pointer, clientX: at(3) });
    expect(order()[0]).toBe("web-01");
  });
});

describe("moving a tab from the keyboard", () => {
  it("says where the tab is now, and how to move one", () => {
    open(3);
    useStore.setState({ activeTab: "web-01" });
    render(<TabStrip />);
    act(() => moveActiveTab(1));
    expect(shown()).toEqual([HOME, "web-02", "web-01", "web-03"]);
    expect(document.querySelector("[aria-live]")?.textContent).toBe("web-01: tab 3 of 4");
    const strip = screen.getByRole("navigation", { name: "Tabs" });
    expect(document.getElementById(strip.getAttribute("aria-describedby")!)?.textContent).toBe("To move a tab, drag it, or press Ctrl+Shift+Page Up, Ctrl+Shift+Page Down.");
  });
});

describe("the context menu of a tab", () => {
  const tabButton = (name: string) => within(screen.getByRole("navigation", { name: "Tabs" })).getByRole("button", { name });
  const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

  it("opens on a right click on a tab, without bringing it to the front", () => {
    open(3);
    render(<TabStrip />);
    expect(fireEvent.contextMenu(tabButton("web-02"), { clientX: 200, clientY: 20 })).toBe(false);
    expect(screen.getByRole("menu", { name: "Tab web-02" })).toBeInTheDocument();
    expect(items()).toEqual(["Close TabCtrl+Shift+W", "Close Other Tabs", "Close Tabs to the Right", "Duplicate Tab", "Split RightCtrl+Shift+E", "Split DownCtrl+Shift+O"]);
    expect(useStore.getState().activeTab).toBe(HOME);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(order()).toEqual(["web-01", "web-02", "web-03"]);
  });

  it("closes the tab, the others, or those to its right", () => {
    open(4);
    render(<TabStrip />);
    fireEvent.contextMenu(tabButton("web-02"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close Tabs to the Right" }));
    expect(order()).toEqual(["web-01", "web-02"]);

    fireEvent.contextMenu(tabButton("web-02"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close Other Tabs" }));
    expect(order()).toEqual(["web-02"]);

    fireEvent.contextMenu(tabButton("web-02"));
    expect(screen.getByRole("menuitem", { name: "Close Other Tabs" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Close Tab" }));
    expect(order()).toEqual([]);
  });

  it("opens from the keyboard on the tab that has it: the menu key and Shift+F10", () => {
    open(2);
    render(<TabStrip />);
    const tab = tabButton("web-01");
    tab.focus();
    fireEvent.keyDown(tab, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Tab web-01" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Close Tab" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(tab).toHaveFocus();
    fireEvent.keyDown(tab, { key: "ContextMenu" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(order()).toEqual(["web-01"]);
  });

  it("has no menu on the Hosts tab, which cannot be closed", () => {
    open(1);
    render(<TabStrip />);
    fireEvent.contextMenu(tabButton("Hosts"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
