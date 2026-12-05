import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sidebar, WindowChrome } from "../components/chrome";
import { useLocalBranch } from "../components/terminal/paneName";
import type { AppInfo, Channel, KubeEvent, KubeLogEvent, KubePod, PortForward } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { snapshotTabs } from "../lib/lastTabs";
import { type KubeLogsTab, useStore } from "../lib/store";
import { EnvironmentsView } from "./EnvironmentsView";
import { ForwardsView } from "./ForwardsView";
import { KubeLogsView } from "./KubeLogsView";

const API_POD: KubePod = {
  name: "orders-776c",
  phase: "Running",
  containers: [
    { name: "main", image: "orders:1.0", running: true },
    { name: "proxy", image: "proxy:1.0", running: true },
  ],
  ports: [8080],
};
const TARGET = { context: "lab", namespace: "orders", pod: "orders-776c" };
const FORWARD: PortForward = {
  id: "pod-rule", kind: "kubernetes", kubernetes: TARGET, label: "Orders pod", hostId: "00000000-0000-0000-0000-000000000000",
  bindAddress: "127.0.0.1", bindPort: 18080, destHost: "orders/orders-776c", destPort: 8080, startOnLaunch: false, updatedAt: 0,
};

let watchChannels: { context: string; namespace: string; attempt: string; events: Channel<KubeEvent> }[];
let logEvents: Channel<KubeLogEvent>[];
let previousLogs: boolean[];
let cancellations: string[];
let starts: string[];
let saves: Record<string, unknown>[];
let gitPaths: string[];

function mount(ui: React.ReactNode) {
  return render(<WindowChrome mac>{ui}</WindowChrome>);
}
function emit(index: number, event: KubeEvent) {
  act(() => watchChannels[index].events.onmessage(event));
}
async function openPod() {
  const name = await screen.findByText(API_POD.name);
  fireEvent.mouseDown(name);
  fireEvent.click(screen.getByRole("button", { name: "Pod Actions…" }));
  return screen.findByRole("dialog", { name: API_POD.name });
}

beforeEach(() => {
  applyLanguageSetting("en");
  document.body.insertAdjacentHTML("beforeend", '<div id="overlay"></div>');
  watchChannels = [];
  logEvents = [];
  previousLogs = [];
  cancellations = [];
  starts = [];
  saves = [];
  gitPaths = [];
  useStore.setState({
    info: { capabilities: { os: "macos", environments: true, localTerminal: true } } as AppInfo,
    tabs: [], activeTab: "home", section: "environments", environmentFilter: "kubernetes", query: "", forwardStatus: {},
    vault: { hosts: [], forwards: [], keys: [], groups: [], snippets: [], knownHosts: [] },
  });
  mockIPC((command, data) => {
    const args = data as Record<string, unknown>;
    switch (command) {
      case "kube_contexts":
        return { current: "lab", contexts: [
          { name: "other", cluster: "elsewhere", namespace: "default" },
          { name: "lab", cluster: "local", namespace: "orders" },
        ] };
      case "kube_watch":
        watchChannels.push(args as typeof watchChannels[number]);
        return new Promise(() => {});
      case "kube_logs":
        logEvents.push(args.events as Channel<KubeLogEvent>);
        previousLogs.push(args.previous as boolean);
        return new Promise(() => {});
      case "connect_cancel":
        cancellations.push(args.attempt as string);
        return null;
      case "forward_save":
        saves.push(args.input as Record<string, unknown>);
        useStore.setState(({ vault }) => ({ vault: { ...vault, forwards: [FORWARD] } }));
        return FORWARD;
      case "forward_start":
        starts.push(args.id as string);
        return null;
      case "git_head":
        gitPaths.push(args.path as string);
        return null;
      case "vault_snapshot":
        return useStore.getState().vault;
      default:
        return null;
    }
  });
});

afterEach(() => {
  cleanup();
  document.querySelector("#overlay")?.remove();
  clearMocks();
});

describe("Kubernetes in Environments", () => {
  it("shows Kubernetes in Sources before any local shell profiles have been found", () => {
    useStore.setState({ environmentFilter: "all", environments: null });
    mount(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Kubernetes" }));
    expect(useStore.getState().environmentFilter).toBe("kubernetes");
  });

  it("uses the current context, applies watch changes, and discards an old watch on namespace change", async () => {
    const view = mount(<EnvironmentsView />);
    await waitFor(() => expect(watchChannels[0]).toMatchObject({ context: "lab", namespace: "orders" }));
    emit(0, { type: "namespaces", change: { kind: "snapshot", items: ["orders", "jobs"] } });
    emit(0, { type: "pods", change: { kind: "snapshot", items: [] } });
    emit(0, { type: "pods", change: { kind: "applied", item: API_POD } });
    expect(screen.getByText(API_POD.name)).toBeTruthy();
    emit(0, { type: "pods", change: { kind: "deleted", name: API_POD.name } });
    expect(screen.queryByText(API_POD.name)).toBeNull();
    emit(0, { type: "failure", scope: "namespaces", error: { code: "kubeForbidden", args: { context: "lab" }, message: "" } });
    expect(screen.getByText(/check your RBAC permissions/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Namespace"), { target: { value: "private" } });
    fireEvent.click(screen.getByRole("button", { name: "Show Pods" }));
    await waitFor(() => expect(watchChannels[1]).toMatchObject({ context: "lab", namespace: "private" }));
    expect(cancellations).toContain(watchChannels[0].attempt);
    emit(0, { type: "pods", change: { kind: "applied", item: API_POD } });
    expect(screen.queryByText(API_POD.name)).toBeNull();

    fireEvent.change(screen.getByLabelText("Context"), { target: { value: "other" } });
    await waitFor(() => expect(watchChannels[2]).toMatchObject({ context: "other", namespace: "default" }));
    view.unmount();
    expect(cancellations).toContain(watchChannels[2].attempt);
  });

  it("opens a shell for the selected container and omits the shell from saved tabs", async () => {
    mount(<EnvironmentsView />);
    await waitFor(() => expect(watchChannels).toHaveLength(1));
    emit(0, { type: "pods", change: { kind: "snapshot", items: [API_POD] } });
    const pod = await openPod();
    fireEvent.change(within(pod).getByLabelText("Container"), { target: { value: "proxy" } });
    fireEvent.click(within(pod).getByRole("button", { name: "Open Shell" }));
    expect(useStore.getState().tabs[0]).toMatchObject({
      kind: "terminal", panes: [{ kubernetes: { ...TARGET, container: "proxy" } }],
    });
    const { tabs, activeTab } = useStore.getState();
    expect(snapshotTabs(tabs, activeTab).tabs).toEqual([]);
  });

  it("looks up Git branches on this computer only for local terminals", async () => {
    useStore.getState().openKubernetes(TARGET, "shell");
    const tab = useStore.getState().tabs[0];
    if (tab.kind !== "terminal") throw new Error("Expected a terminal tab");
    const pane = { ...tab.panes[0], status: "open" as const, cwd: "/workspace/repo" };
    const hook = renderHook(({ local }) => useLocalBranch(local ? { ...pane, kubernetes: undefined } : pane), {
      initialProps: { local: false },
    });
    expect(gitPaths).toEqual([]);
    hook.rerender({ local: true });
    await waitFor(() => expect(gitPaths).toEqual([pane.cwd]));
  });

  it("opens a read-only log tab and decodes output across chunk boundaries", async () => {
    const picking = mount(<EnvironmentsView />);
    await waitFor(() => expect(watchChannels).toHaveLength(1));
    emit(0, { type: "pods", change: { kind: "snapshot", items: [API_POD] } });
    const pod = await openPod();
    fireEvent.click(within(pod).getByRole("button", { name: "View Logs" }));
    const tab = useStore.getState().tabs[0] as KubeLogsTab;
    expect(tab).toMatchObject({ kind: "kubeLogs", kubernetes: { ...TARGET, container: "main" } });
    picking.unmount();

    const view = mount(<KubeLogsView tab={tab} />);
    const bytes = Array.from(new TextEncoder().encode("你好"));
    act(() => {
      logEvents[0].onmessage({ type: "ready" });
      logEvents[0].onmessage(Uint8Array.from(bytes.slice(0, 2)).buffer);
      logEvents[0].onmessage(Uint8Array.from(bytes.slice(2)).buffer);
    });
    await screen.findByText("你好");
    expect(screen.getByText("Streaming logs")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Previous run" }));
    await waitFor(() => expect(logEvents).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Restart log stream" }));
    await waitFor(() => expect(logEvents).toHaveLength(3));
    expect(previousLogs).toEqual([false, true, true]);
    view.unmount();
    expect(cancellations).toHaveLength(4);
  });

  it("adds a Kubernetes port rule and starts it in Port Forwarding without a saved SSH host", async () => {
    const choosing = mount(<EnvironmentsView />);
    await waitFor(() => expect(watchChannels).toHaveLength(1));
    emit(0, { type: "pods", change: { kind: "snapshot", items: [API_POD] } });
    const pod = await openPod();
    fireEvent.click(within(pod).getByRole("button", { name: "Forward Port…" }));
    const form = await screen.findByRole("dialog", { name: "Forward Port…" });
    expect(within(form).getByDisplayValue("8080")).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Local port"), { target: { value: "18080" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add Rule" }));
    await waitFor(() => expect(useStore.getState().section).toBe("forwards"));
    expect(saves[0]).toMatchObject({ kind: "kubernetes", kubernetes: TARGET, destPort: 8080, bindPort: 18080 });
    choosing.unmount();

    mount(<ForwardsView />);
    fireEvent.click(screen.getByRole("switch", { name: /Orders pod/ }));
    await waitFor(() => expect(starts).toEqual([FORWARD.id]));
  });
});
