// Back on the screen, a phone reconnects the sessions whose connection was
// lost while Elti was away; ended sessions, local shells and those trying
// already are left as they are.

import { afterEach, describe, expect, it } from "vitest";

import { lostPanes, onForeground } from "./lifecycle";
import { type Tab, type TerminalPane, newPane, singlePaneTab, useStore } from "./store";

const initial = useStore.getState();
afterEach(() => useStore.setState(initial, true));

function pane(id: string, patch: Partial<TerminalPane>): TerminalPane {
  return { ...newPane(id, null, null), hostId: "h-web", title: "web-01", target: "deploy@web-01", opened: true, attempt: 1, ...patch };
}

const LOST = pane("lost", { status: "failed", lostAt: 1000, failedAt: 1000 });
const OPEN = pane("open", { status: "open" });
const ENDED = pane("ended", { status: "closed", lostAt: null });
const RETRYING = pane("retrying", { status: "connecting", lostAt: 1000 });
const LOCAL = pane("local", { hostId: null, status: "failed", lostAt: 1000 });
const NEVER_UP = pane("never", { status: "failed", lostAt: null, opened: false });

describe("lostPanes", () => {
  it("are the sessions on hosts whose connection went away, in every tab and split", () => {
    const split: Tab = { ...singlePaneTab(OPEN), panes: [OPEN, LOST], layout: { split: "right", parts: [{ pane: "open" }, { pane: "lost" }] } };
    const tabs: Tab[] = [split, ...[ENDED, RETRYING, LOCAL, NEVER_UP].map(singlePaneTab)];
    expect(lostPanes(tabs).map((p) => p.id)).toEqual(["lost"]);
  });
});

describe("onForeground", () => {
  it("reconnects the lost sessions at once and leaves the rest", () => {
    useStore.setState({ tabs: [LOST, OPEN, ENDED].map(singlePaneTab) });
    onForeground();
    const panes = Object.fromEntries(useStore.getState().tabs.flatMap((tab) => (tab.kind === "terminal" ? tab.panes : [])).map((p) => [p.id, p]));
    expect(panes.lost).toMatchObject({ status: "connecting", attempt: 2 });
    expect(panes.open).toMatchObject({ status: "open", attempt: 1 });
    expect(panes.ended).toMatchObject({ status: "closed", attempt: 1 });
  });
});
