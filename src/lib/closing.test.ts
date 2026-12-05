import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, type Settings, api } from "./api";
import { BELL_MS, type FilesTab, HOME, type TerminalPane, type TerminalTab, newPane, singlePaneTab, useStore } from "./store";

function pane(id: string, status: TerminalPane["status"]): TerminalPane {
  return { ...newPane(id, null, null), status, opened: status === "open" };
}

function split(id: string, ...panes: TerminalPane[]): TerminalTab {
  return {
    id,
    kind: "terminal",
    panes,
    layout: { split: "right", parts: panes.map((p) => ({ pane: p.id })) },
    focus: panes[0].id,
    broadcast: null,
  };
}

const files: FilesTab = { id: "files", kind: "files", hostId: "h", title: "web-01", target: "", color: null };

function withGeneral(patch: Partial<Settings["general"]>, terminal: Partial<Settings["terminal"]> = {}): Settings {
  return { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, ...patch }, terminal: { ...DEFAULT_SETTINGS.terminal, ...terminal } };
}

beforeEach(() => {
  vi.spyOn(api, "appQuit").mockResolvedValue(undefined);
  useStore.setState({
    settings: DEFAULT_SETTINGS,
    tabs: [singlePaneTab(pane("open", "open")), split("two", pane("a", "open"), pane("b", "failed")), singlePaneTab(pane("ended", "closed")), files],
    activeTab: "open",
    closing: null,
    bells: {},
  });
});

afterEach(() => vi.useRealTimers());

const tabIds = () => useStore.getState().tabs.map((tab) => tab.id);

describe("closing a tab with a running session", () => {
  it("asks first, and No leaves the tab be", () => {
    useStore.getState().requestCloseTab("two");
    expect(useStore.getState().closing).toEqual({ kind: "tab", tabId: "two", sessions: 1 });
    useStore.getState().settleClose(false);
    expect(useStore.getState().closing).toBeNull();
    expect(tabIds()).toContain("two");

    useStore.getState().requestCloseTab("two");
    useStore.getState().settleClose(true);
    expect(tabIds()).not.toContain("two");
  });

  it("closes at once a tab with no session running, files, and any tab when the settings say not to ask", () => {
    useStore.getState().requestCloseTab("ended");
    useStore.getState().requestCloseTab("files");
    expect(useStore.getState().closing).toBeNull();
    expect(tabIds()).toEqual(["open", "two"]);

    useStore.setState({ settings: withGeneral({ askBeforeClosingTab: false }) });
    useStore.getState().requestCloseTab("open");
    useStore.getState().requestClosePane("a");
    expect(useStore.getState().closing).toBeNull();
    expect(tabIds()).toEqual(["two"]);
    expect((useStore.getState().tabs[0] as TerminalTab).panes.map((p) => p.id)).toEqual(["b"]);
  });

  it("asks before discarding pending edits even when terminal close prompts are off", () => {
    useStore.setState({ settings: withGeneral({ askBeforeClosingTab: false }) });
    const state = useStore.getState();
    state.setFileEditsPending("files", true);
    state.requestCloseTab("files");
    expect(useStore.getState().closing).toEqual({ kind: "files", tabId: "files" });
    state.settleClose(false);
    expect(tabIds()).toContain("files");

    state.requestCloseTab("files");
    state.settleClose(true);
    expect(tabIds()).not.toContain("files");
    expect(useStore.getState().pendingFileEdits.has("files")).toBe(false);
  });

  it("asks before closing a pane whose session is open, and not before one that failed", () => {
    useStore.getState().requestClosePane("b");
    expect(useStore.getState().closing).toBeNull();
    expect((useStore.getState().tabs[1] as TerminalTab).panes.map((p) => p.id)).toEqual(["a"]);

    useStore.getState().requestClosePane("a");
    expect(useStore.getState().closing).toEqual({ kind: "pane", paneId: "a" });
    useStore.getState().settleClose(true);
    expect(tabIds()).not.toContain("two");
  });

  it("asks nothing about a tab or a pane that is not there", () => {
    useStore.getState().requestCloseTab("nowhere");
    useStore.getState().requestClosePane("nowhere");
    expect(useStore.getState().closing).toBeNull();
    useStore.getState().settleClose(true);
    expect(tabIds()).toHaveLength(4);
  });
});

describe("quitting while sessions are open", () => {
  it("asks, counting the open sessions, and quits only on a yes", () => {
    useStore.getState().requestQuit();
    expect(useStore.getState().closing).toEqual({ kind: "quit", sessions: 2 });
    useStore.getState().settleClose(false);
    expect(api.appQuit).not.toHaveBeenCalled();

    useStore.getState().requestQuit();
    useStore.getState().settleClose(true);
    expect(api.appQuit).toHaveBeenCalledTimes(1);
  });

  it("quits at once with no session open, or when the settings say not to ask", () => {
    useStore.setState({ settings: withGeneral({ askBeforeQuitting: false }) });
    useStore.getState().requestQuit();
    expect(api.appQuit).toHaveBeenCalledTimes(1);

    useStore.setState({ settings: DEFAULT_SETTINGS, tabs: [files], activeTab: HOME });
    useStore.getState().requestQuit();
    expect(useStore.getState().closing).toBeNull();
    expect(api.appQuit).toHaveBeenCalledTimes(2);
  });
});

describe("the terminal bell", () => {
  it("flashes the tab of the pane once, and a bell while it flashes adds nothing", () => {
    vi.useFakeTimers();
    useStore.getState().ring("b");
    const first = useStore.getState().bells.two;
    expect(first).toBeTypeOf("number");
    vi.advanceTimersByTime(BELL_MS / 2);
    useStore.getState().ring("a");
    expect(useStore.getState().bells.two).toBe(first);
    vi.advanceTimersByTime(BELL_MS / 2);
    expect(useStore.getState().bells).toEqual({});

    // After it, the next bell flashes again.
    useStore.getState().ring("a");
    expect(useStore.getState().bells.two).toBeTypeOf("number");
  });

  it("does nothing when the settings say so, or for a pane that has gone", () => {
    useStore.setState({ settings: withGeneral({}, { bell: "off" }) });
    useStore.getState().ring("a");
    useStore.setState({ settings: DEFAULT_SETTINGS });
    useStore.getState().ring("nowhere");
    expect(useStore.getState().bells).toEqual({});
  });
});

describe("a pane held when the tabs were reopened", () => {
  it("connects on Connect, as a new attempt", () => {
    const held = { ...newPane("held", null, null), held: true };
    useStore.setState({ tabs: [singlePaneTab(held)] });
    useStore.getState().release("held");
    const after = (useStore.getState().tabs[0] as TerminalTab).panes[0];
    expect(after).toMatchObject({ held: false, attempt: 1, status: "connecting" });
    // Again: nothing more happens.
    useStore.getState().release("held");
    expect((useStore.getState().tabs[0] as TerminalTab).panes[0].attempt).toBe(1);
  });
});
