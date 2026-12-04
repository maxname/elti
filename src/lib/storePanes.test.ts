// The panes of a split terminal tab, as the store keeps them.

import { beforeEach, describe, expect, it } from "vitest";

import type { Host } from "./api";
import { i18n } from "./i18n";
import {
  HOME,
  type PaneLayout,
  type TerminalTab,
  focusedPane,
  layoutOrder,
  panesInOrder,
  removeFromLayout,
  splitLayout,
  tabColor,
  tabTarget,
  tabTitle,
  useStore,
} from "./store";

function host(id: string, label: string, color: string): Host {
  return {
    id,
    label,
    address: `${label}.example.net`,
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  };
}

const WEB1 = host("web1", "web-01", "green");
const WEB2 = host("web2", "web-02", "green");
const DB = host("db", "db-primary", "blue");

const terminal = (index = 0) => useStore.getState().tabs[index] as TerminalTab;
const titles = (tab: TerminalTab) => panesInOrder(tab).map((pane) => pane.title);
const idOf = (tab: TerminalTab, title: string) => tab.panes.find((pane) => pane.title === title)!.id;

/** The tab of the mockup: web-01 above web-02 on the left, db-primary on the right, the keyboard in web-01. */
function mockupTab(): TerminalTab {
  const store = useStore.getState();
  store.openTerminal(WEB1);
  const first = terminal().id;
  store.splitPane(first, "right", DB);
  store.focusPane(first);
  store.splitPane(first, "down", WEB2);
  store.focusPane(first);
  return terminal();
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  useStore.setState({ tabs: [], activeTab: HOME, transfers: [] });
});

describe("splitting a layout", () => {
  const one: PaneLayout = { pane: "a" };

  it("puts a new pane beside the one split, sharing its place", () => {
    expect(splitLayout(one, "a", "right", "b")).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }] });
  });

  it("adds to a split the same way instead of nesting, right after the pane split", () => {
    const row = splitLayout(splitLayout(one, "a", "right", "b"), "a", "right", "c");
    expect(row).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "c" }, { pane: "b" }] });
  });

  it("nests a split the other way", () => {
    const layout = splitLayout(splitLayout(one, "a", "right", "b"), "a", "down", "c");
    expect(layout).toEqual({ split: "right", parts: [{ split: "down", parts: [{ pane: "a" }, { pane: "c" }] }, { pane: "b" }] });
    expect(layoutOrder(layout)).toEqual(["a", "c", "b"]);
  });

  it("leaves a layout without the pane as it was", () => {
    expect(splitLayout(one, "x", "down", "b")).toBe(one);
  });
});

describe("taking a pane out of a layout", () => {
  const layout: PaneLayout = { split: "right", parts: [{ split: "down", parts: [{ pane: "a" }, { pane: "c" }] }, { pane: "b" }] };

  it("gives a split left with one part to that part", () => {
    expect(removeFromLayout(layout, "c")).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }] });
    expect(removeFromLayout(layout, "b")).toEqual({ split: "down", parts: [{ pane: "a" }, { pane: "c" }] });
  });

  it("joins a part split the same way as its new parent into it", () => {
    const nested: PaneLayout = {
      split: "right",
      parts: [{ split: "down", parts: [{ split: "right", parts: [{ pane: "a" }, { pane: "b" }] }, { pane: "c" }] }, { pane: "d" }],
    };
    expect(removeFromLayout(nested, "c")).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "d" }] });
  });

  it("leaves nothing when the last pane goes", () => {
    expect(removeFromLayout({ pane: "a" }, "a")).toBeNull();
  });
});

describe("a split terminal tab", () => {
  it("opens with one pane that has the tab's id", () => {
    useStore.getState().openTerminal(DB);
    const tab = terminal();
    expect(tab.panes.map((pane) => pane.id)).toEqual([tab.id]);
    expect(tab.focus).toBe(tab.id);
    expect(tab.broadcast).toBeNull();
    expect(tabTitle(tab)).toBe("db-primary");
  });

  it("opens a new session beside the pane split, on the host asked for, with the keyboard", () => {
    const tab = mockupTab();
    expect(titles(tab)).toEqual(["web-01", "web-02", "db-primary"]);
    expect(tab.panes.every((pane) => pane.status === "connecting" && pane.attempt === 0 && !pane.opened)).toBe(true);
    useStore.getState().splitPane(tab.id, "right", null);
    const next = terminal();
    expect(titles(next)).toEqual(["web-01", "", "web-02", "db-primary"]);
    expect(focusedPane(next).hostId).toBeNull();
    expect(useStore.getState().activeTab).toBe(next.id);
  });

  it("names itself after the pane with the keyboard", () => {
    const tab = mockupTab();
    expect([tabTitle(tab), tabTarget(tab), tabColor(tab)]).toEqual(["web-01", "deploy@web-01.example.net", "#5CC17E"]);
    useStore.getState().focusPane(idOf(tab, "db-primary"));
    const now = terminal();
    expect([tabTitle(now), tabColor(now)]).toEqual(["db-primary", "#5B9DF5"]);
  });

  it("changes one pane's session by its id, and leaves the others be", () => {
    const tab = mockupTab();
    const db = idOf(tab, "db-primary");
    const { updateTerminal, reconnect } = useStore.getState();
    updateTerminal(db, { status: "failed", lostAt: 1000, failedAt: 1000 });
    reconnect(db);
    const now = terminal();
    expect(now.panes.find((pane) => pane.id === db)).toMatchObject({ status: "connecting", attempt: 1, retries: 1 });
    expect(now.panes.filter((pane) => pane.id !== db).every((pane) => pane.status === "connecting" && pane.attempt === 0)).toBe(true);
  });

  it("closes a pane: the keyboard goes to the next one, or the one before the last", () => {
    const tab = mockupTab();
    const { closePane } = useStore.getState();
    closePane(tab.id);
    expect(titles(terminal())).toEqual(["web-02", "db-primary"]);
    expect(focusedPane(terminal()).title).toBe("web-02");

    useStore.getState().focusPane(idOf(terminal(), "db-primary"));
    closePane(idOf(terminal(), "db-primary"));
    expect(titles(terminal())).toEqual(["web-02"]);
    expect(focusedPane(terminal()).title).toBe("web-02");
  });

  it("keeps the keyboard where it was when another pane closes", () => {
    const tab = mockupTab();
    useStore.getState().closePane(idOf(tab, "db-primary"));
    expect(terminal().focus).toBe(tab.id);
  });

  it("goes with its last pane, and the tab beside it comes to the front", () => {
    const store = useStore.getState();
    store.openTerminal(WEB1);
    store.openTerminal(DB);
    const db = terminal(1);
    store.splitPane(db.id, "down", WEB2);
    store.closePane(idOf(terminal(1), "web-02"));
    expect(useStore.getState().tabs).toHaveLength(2);
    store.closePane(db.id);
    expect(useStore.getState().tabs.map((t) => (t as TerminalTab).panes[0].title)).toEqual(["web-01"]);
    expect(useStore.getState().activeTab).toBe(terminal().id);
  });

  it("sends typing to fewer panes when one of them closes, and to none once one pane is left", () => {
    const tab = mockupTab();
    const all = tab.panes.map((pane) => pane.id);
    const { setBroadcast, closePane } = useStore.getState();
    setBroadcast(tab.id, all);
    closePane(idOf(tab, "web-02"));
    expect(terminal().broadcast).toEqual(all.filter((id) => id !== idOf(tab, "web-02")));
    closePane(idOf(tab, "db-primary"));
    expect(terminal().broadcast).toBeNull();
  });

  it("does nothing for a pane that is not there", () => {
    const tab = mockupTab();
    const { splitPane, closePane, focusPane } = useStore.getState();
    splitPane("gone", "right", DB);
    closePane("gone");
    focusPane("gone");
    expect(terminal()).toEqual(tab);
  });
});
