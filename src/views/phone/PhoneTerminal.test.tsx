import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { type Host } from "../../lib/api";
import { type TerminalPane, useStore } from "../../lib/store";
import { PhoneTerminal } from "./PhoneTerminal";

vi.mock("../../components/terminal/SessionPane", () => ({
  SessionPane: ({ pane }: { pane: TerminalPane }) => <p data-pane-body={pane.id}>terminal</p>,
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
});

it("opens another shell on the same host and switches by tapping or swiping its header", () => {
  useStore.setState({ vault: { ...initial.vault, hosts: [HOST] }, tabs: [] });
  useStore.getState().openTerminal(HOST);
  function Harness() {
    const tab = useStore((state) => state.tabs[0]);
    return tab.kind === "terminal" ? <PhoneTerminal tab={tab} active /> : null;
  }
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
