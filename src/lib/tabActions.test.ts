import { beforeEach, describe, expect, it } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, type Host } from "./api";
import { SEPARATOR } from "./contextMenu";
import { i18n } from "./i18n";
import { HOME, type FilesTab, type TerminalTab, newPane, singlePaneTab, useStore } from "./store";
import { canDuplicate, closeTabs, duplicateTab, splitTab, tabActions, tabMenu } from "./tabActions";
import { type TerminalRequest, onTerminalRequest } from "./terminalRequests";

const INFO = { version: "0", capabilities: { os: "linux", localTerminal: true, sshAgent: true, sshConfigImport: true }, home: "/home/test", vaultError: null, systemLanguages: ["en"] } as unknown as AppInfo;
const initial = useStore.getState();

const WEB = { id: "h-web", label: "web-01", address: "10.0.0.1", port: 22, username: "deploy", tags: [], color: null } as unknown as Host;

/** Terminal tabs a, b, c…; those in `running` have an open session. */
function open(names: string[], running: string[] = []) {
  const tabs = names.map((name) => {
    const pane = { ...newPane(name, null, null), title: name };
    return singlePaneTab(running.includes(name) ? { ...pane, status: "open" as const } : pane);
  });
  useStore.setState({ tabs, activeTab: tabs[0]?.id ?? HOME });
}
const order = () => useStore.getState().tabs.map((tab) => tab.id);
/** Answers the question that is up, and lets what waited for the answer go on. */
async function answer(yes: boolean) {
  useStore.getState().settleClose(yes);
  await Promise.resolve();
}
const labels = (entries: ReturnType<typeof tabMenu>) => entries.filter(Boolean).map((entry) => (entry === SEPARATOR ? "—" : entry && entry.label));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  useStore.setState({ ...initial, info: INFO, settings: DEFAULT_SETTINGS }, true);
});

describe("closing several tabs", () => {
  it("closes the others at once when none of them would ask", async () => {
    open(["a", "b", "c", "d"]);
    tabActions("b", false)?.closeOthers.run();
    expect(order()).toEqual(["b"]);
    expect(useStore.getState().closing).toBeNull();
  });

  it("closes those to the right, and keeps the rest", async () => {
    open(["a", "b", "c", "d"]);
    tabActions("b", false)?.closeRight.run();
    expect(order()).toEqual(["a", "b"]);
  });

  it("asks about each tab with a running session, by name, and goes on after a yes", async () => {
    open(["a", "b", "c", "d"], ["b", "d"]);
    closeTabs(["b", "c", "d"]);
    // b asks; c and d wait for the answer.
    expect(useStore.getState().closing).toMatchObject({ kind: "tab", tabId: "b" });
    expect(order()).toEqual(["a", "b", "c", "d"]);
    await answer(true);
    // c closed without a question, d asks in its turn.
    expect(order()).toEqual(["a", "d"]);
    expect(useStore.getState().closing).toMatchObject({ kind: "tab", tabId: "d" });
    await answer(true);
    expect(order()).toEqual(["a"]);
  });

  it("stops at the first Cancel: that tab and those after it stay", async () => {
    open(["a", "b", "c", "d"], ["b"]);
    closeTabs(["b", "c", "d"]);
    await answer(false);
    expect(order()).toEqual(["a", "b", "c", "d"]);
    expect(useStore.getState().closing).toBeNull();
    // Nothing is left waiting: a later question of another kind closes no more tabs.
    useStore.getState().requestCloseTab("b");
    await answer(false);
    expect(order()).toEqual(["a", "b", "c", "d"]);
  });

  it("closes without asking where the settings say not to ask", async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, askBeforeClosingTab: false } } });
    open(["a", "b", "c"], ["b", "c"]);
    closeTabs(["b", "c"]);
    expect(order()).toEqual(["a"]);
  });

  it("passes a tab that was closed meanwhile, and does nothing for none", async () => {
    open(["a", "b", "c"], ["b"]);
    closeTabs(["b", "c"]);
    useStore.getState().closeTab("c");
    await answer(true);
    expect(order()).toEqual(["a"]);
    closeTabs([]);
    expect(order()).toEqual(["a"]);
  });

  it("a new request takes the place of one still waiting for its answer", async () => {
    open(["a", "b", "c", "d"], ["b"]);
    closeTabs(["b", "c"]);
    closeTabs(["d"]);
    // The question about b is still up; answered, it closes b alone: c was the old request's.
    await answer(true);
    expect(order()).toEqual(["a", "c"]);
  });
});

describe("the tab's menu", () => {
  it("lists closing, duplicating and splitting for a terminal, with the keys", () => {
    open(["a", "b", "c"]);
    expect(labels(tabMenu("b", false))).toEqual(["Close Tab", "Close Other Tabs", "Close Tabs to the Right", "—", "Duplicate Tab", "—", "Split Right", "Split Down"]);
    const actions = tabActions("b", false)!;
    expect(actions.close.keys).toBe("Ctrl+Shift+W");
    expect(actions.splitRight.keys).toBe("Ctrl+Shift+E");
    expect(tabActions("b", true)!.close.keys).toBe("⌘W");
  });

  it("greys what there is nothing to do for: no other tabs, none to the right", () => {
    open(["a"]);
    const only = tabActions("a", false)!;
    expect(only.closeOthers.disabled).toBe(true);
    expect(only.closeRight.disabled).toBe(true);
    open(["a", "b"]);
    expect(tabActions("b", false)!.closeRight.disabled).toBe(true);
    expect(tabActions("b", false)!.closeOthers.disabled).toBe(false);
  });

  it("has no splitting for a files tab, and no second files tab of a host", () => {
    const files: FilesTab = { id: "f", kind: "files", hostId: WEB.id, title: "web-01", target: "deploy@10.0.0.1", color: null };
    useStore.setState({ tabs: [files], activeTab: "f" });
    expect(labels(tabMenu("f", false))).toEqual(["Close Tab", "Close Other Tabs", "Close Tabs to the Right", "—", "Duplicate Tab"]);
    expect(canDuplicate(files)).toBe(false);
    expect(tabActions("f", false)!.duplicate.disabled).toBe(true);
    duplicateTab("f");
    expect(order()).toEqual(["f"]);
  });

  it("is empty for a tab that is gone", () => {
    expect(tabMenu("nope", false)).toEqual([]);
  });

  it("closes the way the close button does: a running session asks", () => {
    open(["a", "b"], ["a"]);
    tabActions("a", false)!.close.run();
    expect(useStore.getState().closing).toMatchObject({ kind: "tab", tabId: "a" });
    expect(order()).toEqual(["a", "b"]);
  });
});

describe("duplicating a tab", () => {
  it("opens the same host in a new tab right after it, in front", () => {
    const vault = useStore.getState().vault;
    useStore.setState({ vault: { ...vault, hosts: [WEB] } });
    useStore.getState().openTerminal(WEB);
    const first = useStore.getState().tabs[0].id;
    useStore.getState().openEnvironment(null);
    const last = useStore.getState().tabs[1].id;
    duplicateTab(first);
    const tabs = useStore.getState().tabs as TerminalTab[];
    expect(tabs.map((tab) => tab.panes[0].hostId)).toEqual([WEB.id, WEB.id, null]);
    expect(tabs[2].id).toBe(last);
    expect(useStore.getState().activeTab).toBe(tabs[1].id);
    expect(tabs[1].id).not.toBe(first);
  });

  it("opens the same local profile, and an unsaved host by its address", () => {
    useStore.getState().openEnvironment("p-fish");
    duplicateTab(useStore.getState().tabs[0].id);
    expect((useStore.getState().tabs as TerminalTab[]).map((tab) => tab.panes[0].profileId)).toEqual(["p-fish", "p-fish"]);

    useStore.setState({ tabs: [] });
    const quick = { address: "203.0.113.10", username: "deploy", port: 2222 };
    useStore.getState().openQuickSsh(quick);
    duplicateTab(useStore.getState().tabs[0].id);
    expect((useStore.getState().tabs as TerminalTab[]).map((tab) => tab.panes[0].quickTarget)).toEqual([quick, quick]);
  });

  it("cannot open again a host that was deleted since", () => {
    const vault = useStore.getState().vault;
    useStore.setState({ vault: { ...vault, hosts: [WEB] } });
    useStore.getState().openTerminal(WEB);
    useStore.setState({ vault: { ...vault, hosts: [] } });
    const tab = useStore.getState().tabs[0];
    expect(canDuplicate(tab)).toBe(false);
    duplicateTab(tab.id);
    expect(useStore.getState().tabs).toHaveLength(1);
  });
});

describe("splitting a tab from its menu", () => {
  it("brings the tab to the front and asks its terminal to split, as the split keys do", () => {
    open(["a", "b"]);
    const asked: TerminalRequest[] = [];
    const stop = onTerminalRequest((request) => asked.push(request));
    splitTab("b", "down");
    stop();
    expect(useStore.getState().activeTab).toBe("b");
    expect(asked).toEqual([{ tabId: "b", kind: "split", direction: "down" }]);
  });
});
