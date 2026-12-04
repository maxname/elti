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
  resizeLayout,
  sharesOf,
  splitAt,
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

/** The layout with its shares to four places, to compare. */
function rounded(layout: PaneLayout | null): PaneLayout | null {
  if (!layout || "pane" in layout) return layout;
  const parts = layout.parts.map((part) => rounded(part) as PaneLayout);
  return layout.sizes ? { ...layout, parts, sizes: layout.sizes.map((size) => Math.round(size * 1e4) / 1e4) } : { ...layout, parts };
}

describe("splitting a layout", () => {
  const one: PaneLayout = { pane: "a" };

  it("puts a new pane beside the one split, at the mockup's proportions", () => {
    // Split right, the pane keeps 45 % and the new one takes 55 %, as db-primary beside web-01 in Split.dc.html.
    expect(splitLayout(one, "a", "right", "b")).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [0.45, 0.55] });
    // Split down, they share it equally, as web-01 above web-02.
    expect(splitLayout(one, "a", "down", "b")).toEqual({ split: "down", parts: [{ pane: "a" }, { pane: "b" }] });
  });

  it("adds to a split the same way instead of nesting, from the share of the pane split", () => {
    const row = splitLayout(splitLayout(one, "a", "right", "b"), "a", "right", "c");
    expect(rounded(row)).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "c" }, { pane: "b" }], sizes: [0.2025, 0.2475, 0.55] });
    const column = splitLayout(splitLayout(one, "a", "down", "b"), "b", "down", "c");
    expect(column).toEqual({ split: "down", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }], sizes: [0.5, 0.25, 0.25] });
  });

  it("nests a split the other way, and the outer shares stay", () => {
    const layout = splitLayout(splitLayout(one, "a", "right", "b"), "a", "down", "c");
    expect(layout).toEqual({
      split: "right",
      parts: [{ split: "down", parts: [{ pane: "a" }, { pane: "c" }] }, { pane: "b" }],
      sizes: [0.45, 0.55],
    });
    expect(layoutOrder(layout)).toEqual(["a", "c", "b"]);
  });

  it("leaves a layout without the pane as it was", () => {
    expect(splitLayout(one, "x", "down", "b")).toBe(one);
  });
});

describe("taking a pane out of a layout", () => {
  const layout: PaneLayout = { split: "right", parts: [{ split: "down", parts: [{ pane: "a" }, { pane: "c" }] }, { pane: "b" }], sizes: [0.3, 0.7] };

  it("gives a split left with one part to that part", () => {
    expect(removeFromLayout(layout, "c")).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [0.3, 0.7] });
    expect(removeFromLayout(layout, "b")).toEqual({ split: "down", parts: [{ pane: "a" }, { pane: "c" }] });
  });

  it("shares the room of the pane gone among the others, in proportion", () => {
    const row: PaneLayout = { split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }], sizes: [0.2, 0.3, 0.5] };
    expect(rounded(removeFromLayout(row, "c"))).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [0.4, 0.6] });
    // Left equal, the shares are dropped.
    const even: PaneLayout = { split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }], sizes: [0.25, 0.25, 0.5] };
    expect(removeFromLayout(even, "c")).toEqual({ split: "right", parts: [{ pane: "a" }, { pane: "b" }] });
  });

  it("joins a part split the same way as its new parent into it, with the share it had", () => {
    const nested: PaneLayout = {
      split: "right",
      parts: [{ split: "down", parts: [{ split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [0.25, 0.75] }, { pane: "c" }] }, { pane: "d" }],
      sizes: [0.6, 0.4],
    };
    expect(rounded(removeFromLayout(nested, "c"))).toEqual({
      split: "right",
      parts: [{ pane: "a" }, { pane: "b" }, { pane: "d" }],
      sizes: [0.15, 0.45, 0.4],
    });
  });

  it("leaves nothing when the last pane goes", () => {
    expect(removeFromLayout({ pane: "a" }, "a")).toBeNull();
  });
});

describe("resizing a split", () => {
  const layout: PaneLayout = { split: "right", parts: [{ split: "down", parts: [{ pane: "a" }, { pane: "c" }] }, { pane: "b" }] };

  it("gives the split at a path new shares, and evens them out again", () => {
    const resized = resizeLayout(layout, [0], [0.7, 0.3]);
    expect(splitAt(resized, [0])).toEqual({ split: "down", parts: [{ pane: "a" }, { pane: "c" }], sizes: [0.7, 0.3] });
    expect(splitAt(resizeLayout(resized, [0], undefined), [0])).toEqual({ split: "down", parts: [{ pane: "a" }, { pane: "c" }] });
  });

  it("ignores a path that leads to no split, and shares that do not fit", () => {
    expect(resizeLayout(layout, [1], [0.5, 0.5])).toEqual(layout);
    expect(resizeLayout(layout, [7], [0.5, 0.5])).toEqual(layout);
    expect(resizeLayout(layout, [], [0.2, 0.3, 0.5])).toEqual(layout);
  });

  it("reads shares that do not add up, or are not there, sensibly", () => {
    expect(sharesOf({ split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [1, 3] })).toEqual([0.25, 0.75]);
    expect(sharesOf({ split: "right", parts: [{ pane: "a" }, { pane: "b" }], sizes: [0, 1] })).toEqual([0.5, 0.5]);
    expect(sharesOf({ split: "right", parts: [{ pane: "a" }, { pane: "b" }, { pane: "c" }], sizes: [0.5, 0.5] })).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  it("is kept with the tab: the store changes only that tab", () => {
    const store = useStore.getState();
    store.openTerminal(WEB1);
    store.openTerminal(DB);
    const first = terminal(0);
    store.splitPane(first.id, "right", DB);
    store.resizeSplit(first.id, [], [0.7, 0.3]);
    expect(terminal(0).layout).toMatchObject({ sizes: [0.7, 0.3] });
    store.focusPane(first.id);
    expect(terminal(0).layout).toMatchObject({ sizes: [0.7, 0.3] });
    expect(terminal(1).layout).toEqual({ pane: terminal(1).id });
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

  it("splits a local pane with the profile it runs, before the profiles are listed and after", () => {
    useStore.setState({
      tabs: [],
      environments: null,
      info: {
        version: "0",
        capabilities: { os: "linux", localTerminal: true, sshAgent: true, sshConfigImport: true },
        home: "/home/dev",
        vaultError: null,
        systemLanguages: [],
      },
    });
    useStore.getState().openEnvironment("p-fish");
    const tab = terminal();
    expect(tab.panes[0]).toMatchObject({ profileId: "p-fish", cwd: null });
    useStore.getState().splitPane(tab.id, "right", null);
    expect(terminal().panes.map((pane) => pane.profileId)).toEqual(["p-fish", "p-fish"]);
    // On a host there is no profile.
    useStore.getState().splitPane(tab.id, "down", DB);
    expect(terminal().panes.at(-1)).not.toHaveProperty("profileId");
    useStore.setState({ tabs: [], info: null });
  });

  it("names itself after the pane with the keyboard", () => {
    const tab = mockupTab();
    expect([tabTitle(tab), tabTarget(tab, "linux"), tabColor(tab)]).toEqual(["web-01", "deploy@web-01.example.net", "#5CC17E"]);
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
