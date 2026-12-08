// A session of the phone shell: one shell at a time under tabs on a phone,
// all of them side by side in the tab's own layout on a tablet, and the same
// screens kept when the window goes from one to the other.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type RefObject, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type Host } from "../../lib/api";
import { layoutBoxes } from "../../components/terminal/layout";
import { type TerminalPane, useStore } from "../../lib/store";
import { PhoneTerminal } from "./PhoneTerminal";

// The screens: each counts how often it is drawn and taken down (a screen
// drawn again has closed its connection), and takes what is sent to it.
const screens = vi.hoisted(() => ({ mounts: 0, unmounts: 0, sent: [] as [string, string][] }));
vi.mock("../../components/terminal/SessionPane", () => ({
  SessionPane: ({ pane, split, focused, control, onTyped }: { pane: TerminalPane; split: boolean; focused: boolean; control: RefObject<unknown>; onTyped?(data: string): void }) => {
    useEffect(() => {
      screens.mounts += 1;
      control.current = { open: true, applicationCursor: false, send: (data: string) => screens.sent.push([pane.id, data]), focus: () => undefined };
      return () => void (screens.unmounts += 1);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <p data-pane-body={pane.id} data-split={split} data-focused={focused}>
        terminal
        <button onClick={() => onTyped?.("x")}>type in {pane.id}</button>
      </p>
    );
  },
}));
// Its lines measure the room, which jsdom does not lay out.
vi.mock("../../components/terminal/PaneDividers", () => ({
  PaneDividers: ({ panes, grip }: { panes: readonly TerminalPane[]; grip?: number }) => <div role="separator" data-between={panes.length} data-grip={grip} />,
}));
vi.mock("../../components/terminal/Assistant", () => ({ AssistantButton: () => null }));

const HOST: Host = {
  id: "nas",
  label: "NAS",
  address: "nas.example",
  port: 22,
  username: "cli",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: null,
  agentAccess: false,
  lastConnectedAt: null,
  updatedAt: 0,
};
const initial = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(initial);
  screens.mounts = 0;
  screens.unmounts = 0;
  screens.sent = [];
});

/** The first tab, drawn as the phone shell draws it. */
function Harness({ tablet = false }: { tablet?: boolean }) {
  const tab = useStore((state) => state.tabs[0]);
  return (
    <>
      {tab?.kind === "terminal" ? <PhoneTerminal tab={tab} active tablet={tablet} /> : null}
      {/* Where the sheets are drawn (App.tsx). */}
      <div id="overlay" />
    </>
  );
}
const terminal = () => {
  const tab = useStore.getState().tabs[0];
  if (tab.kind !== "terminal") throw new Error("Expected a terminal tab");
  return tab;
};
/** Where a pane is drawn: its box, as the layout placed it. */
const boxOf = (id: string) => {
  const { left, top, width, height } = document.getElementById(`phone-terminal-${id}`)!.style;
  return { left: parseFloat(left), top: parseFloat(top), width: parseFloat(width), height: parseFloat(height) };
};
/** Where the tab's layout has a pane, as the same CSS lengths. */
const placeOf = (id: string) => {
  const box = layoutBoxes(terminal().layout).get(id)!;
  return { left: box.left * 100, top: box.top * 100, width: (box.right - box.left) * 100, height: (box.bottom - box.top) * 100 };
};
/** Drawn where the layout has it (as percentages, to a hair). */
const expectPlaced = (id: string) => {
  const drawn = boxOf(id);
  const placed = placeOf(id);
  for (const side of ["left", "top", "width", "height"] as const) expect(drawn[side]).toBeCloseTo(placed[side], 6);
};
const shown = (id: string) => !document.getElementById(`phone-terminal-${id}`)!.hasAttribute("inert");

it("opens another shell on the same host and switches by tapping or swiping its header", () => {
  useStore.setState({ vault: { ...initial.vault, hosts: [HOST] }, tabs: [] });
  useStore.getState().openTerminal(HOST);
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
  const tab = useStore.getState().tabs[0];
  if (tab.kind !== "terminal") throw new Error("Expected a terminal tab");
  expect(tab.panes.map((pane) => pane.hostId)).toEqual([HOST.id, HOST.id]);
  expect(document.querySelectorAll("[data-pane-body]")).toHaveLength(2);
  expect(screen.getByRole("tab", { name: "Terminal 2" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("tab", { name: "Terminal 1" }));
  expect(screen.getByRole("tab", { name: "Terminal 1" })).toHaveAttribute("aria-selected", "true");
  const header = screen.getByRole("button", { name: "Back to Hosts" }).closest("header")!;
  fireEvent.touchStart(header, { touches: [{ clientX: 240, clientY: 40 }] });
  fireEvent.touchEnd(header, { changedTouches: [{ clientX: 135, clientY: 45 }] });
  expect(screen.getByRole("tab", { name: "Terminal 2" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("button", { name: "Files" }));
  expect(useStore.getState().tabs[1]).toMatchObject({ kind: "files", hostId: HOST.id, returnTo: tab.id });
});

describe("on a tablet", () => {
  const start = () => {
    useStore.setState({ vault: { ...initial.vault, hosts: [HOST] }, tabs: [], info: { capabilities: { os: "ios" } } as never });
    useStore.getState().openTerminal(HOST);
  };

  it("draws the shells of a split side by side, by the tab's own layout, with lines to drag between them", () => {
    start();
    render(<Harness tablet />);
    const [first] = terminal().panes;
    // One pane: the whole room, no head of its own and no line.
    expect(boxOf(first.id)).toEqual({ left: 0, top: 0, width: 100, height: 100 });
    expect(document.querySelector("[data-pane-body]")).toHaveAttribute("data-split", "false");
    expect(screen.queryByRole("separator")).toBeNull();

    // ⌘D on an iPad's keyboard: another shell on the same host, to the right.
    fireEvent.keyDown(window, { key: "d", code: "KeyD", metaKey: true });
    const [, second] = terminal().panes;
    expect(terminal().layout).toMatchObject({ split: "right" });
    // Side by side, the whole height each, the second where the first ends: as a computer lays them out.
    expectPlaced(first.id);
    expectPlaced(second.id);
    expect(boxOf(first.id)).toMatchObject({ left: 0, top: 0, height: 100 });
    expect(boxOf(second.id)).toMatchObject({ top: 0, height: 100 });
    expect(boxOf(second.id).left).toBeCloseTo(boxOf(first.id).width, 6);
    expect(boxOf(first.id).width + boxOf(second.id).width).toBeCloseTo(100, 6);
    // Both on the screen at once, each with its head; no tabs "Terminal 1", "Terminal 2".
    expect(shown(first.id) && shown(second.id)).toBe(true);
    expect(document.querySelectorAll('[data-split="true"]')).toHaveLength(2);
    expect(screen.queryByRole("tab", { name: "Terminal 1" })).toBeNull();
    expect(screen.getByRole("separator")).toHaveAttribute("data-between", "2");
    // A line a finger can take.
    expect(Number(screen.getByRole("separator").getAttribute("data-grip"))).toBeGreaterThanOrEqual(24);

    // ⇧⌘D: the pane with the keyboard splits down, inside its half.
    fireEvent.keyDown(window, { key: "D", code: "KeyD", metaKey: true, shiftKey: true });
    const third = terminal().panes[2];
    for (const pane of terminal().panes) expectPlaced(pane.id);
    expect(boxOf(third.id).left).toBeCloseTo(boxOf(second.id).left, 6);
    expect(boxOf(third.id).top).toBeCloseTo(boxOf(second.id).height, 6);
    expect(boxOf(second.id).top).toBe(0);
    expect(boxOf(first.id).height).toBe(100);

    // ⌥⌘← moves the keyboard to the pane on the left.
    expect(terminal().focus).toBe(third.id);
    fireEvent.keyDown(window, { key: "ArrowLeft", code: "ArrowLeft", metaKey: true, altKey: true });
    expect(terminal().focus).toBe(first.id);
  });

  it("asks where the new pane connects from its buttons, and has no Back: the sections are beside it", () => {
    start();
    render(<Harness tablet />);
    expect(screen.queryByRole("button", { name: "Back to Hosts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New terminal" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Split right" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    // Nothing is split until the sheet says where.
    expect(terminal().panes).toHaveLength(1);
  });

  it("keeps every screen when the window narrows to a phone's and widens again", () => {
    start();
    const view = render(<Harness tablet />);
    fireEvent.keyDown(window, { key: "d", code: "KeyD", metaKey: true });
    const [first, second] = terminal().panes;
    expect(screens.mounts).toBe(2);

    // A phone: the shell with the keyboard alone, the other a tab away.
    view.rerender(<Harness />);
    expect(shown(second.id)).toBe(true);
    expect(shown(first.id)).toBe(false);
    expect(boxOf(second.id).width).toBeNaN();
    expect(screen.getByRole("tab", { name: "Terminal 2" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelectorAll('[data-split="true"]')).toHaveLength(0);
    expect(screen.queryByRole("separator")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Terminal 1" }));
    expect(shown(first.id)).toBe(true);

    // And a tablet again: both, where the layout has them.
    view.rerender(<Harness tablet />);
    expect(shown(first.id) && shown(second.id)).toBe(true);
    expectPlaced(second.id);
    expect(boxOf(second.id).left).toBeGreaterThan(0);
    // No screen was drawn again on the way: the connections are the ones there were.
    expect(screens.mounts).toBe(2);
    expect(screens.unmounts).toBe(0);
    expect(terminal().panes.map((pane) => pane.id)).toEqual([first.id, second.id]);
  });

  it("sends what is typed, and the row's keys, to every pane while typing goes to several", () => {
    start();
    render(<Harness tablet />);
    fireEvent.keyDown(window, { key: "d", code: "KeyD", metaKey: true });
    const [first, second] = terminal().panes;
    // Both shells are up: the row's keys are live.
    act(() => {
      for (const pane of terminal().panes) useStore.getState().updateTerminal(pane.id, { status: "open" });
    });
    fireEvent.click(screen.getByRole("button", { name: `type in ${first.id}` }));
    expect(screens.sent).toEqual([[first.id, "x"]]);

    screens.sent = [];
    fireEvent.click(screen.getByRole("button", { name: "Send typing to several panes" }));
    expect(terminal().broadcast).toEqual([first.id, second.id]);
    fireEvent.click(screen.getByRole("button", { name: `type in ${first.id}` }));
    expect(screens.sent).toEqual([[first.id, "x"], [second.id, "x"]]);
    // Ctrl from the row, then a letter: Ctrl+X in both.
    screens.sent = [];
    fireEvent.click(screen.getByRole("button", { name: /ctrl/i }));
    fireEvent.click(screen.getByRole("button", { name: `type in ${second.id}` }));
    expect(screens.sent).toEqual([[first.id, "\x18"], [second.id, "\x18"]]);
    screens.sent = [];
    fireEvent.click(screen.getByRole("button", { name: "esc" }));
    expect(screens.sent).toEqual([[first.id, "\x1b"], [second.id, "\x1b"]]);
  });

  it("splits from the palette's request on a tablet, and not on a phone", async () => {
    const { askTerminal: requestTerminal } = await import("../../lib/terminalRequests");
    start();
    const view = render(<Harness />);
    act(() => requestTerminal({ kind: "split", tabId: terminal().id, direction: "down" }));
    expect(terminal().panes).toHaveLength(1);
    view.rerender(<Harness tablet />);
    act(() => requestTerminal({ kind: "split", tabId: terminal().id, direction: "down" }));
    expect(terminal().panes).toHaveLength(2);
    expect(terminal().layout).toMatchObject({ split: "down" });
  });
});
