// The Forwards screen against a stubbed core: when a tunnel started, a port in
// use said in words, and the lamp that pulses once when a tunnel drops by itself.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { AppInfo, CoreError, ForwardStatus, Host, PortForward, Vault } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { clickHeader, columnText, hasArrow, header, pressHeader, sortState } from "../test/sorting";
import { ForwardsView, forwardAddressParts } from "./ForwardsView";
import { PhonePageContext } from "./phone/parts";

it.each([
  ["192.0.2.42", 8443, "192.0.2.42", ":8443"],
  ["2001:db8:0:1::cafe", 65535, "[2001:db8:0:1::cafe]", ":65535"],
  ["[fe80::1%eth0]", 22, "[fe80::1%eth0]", ":22"],
  ["cache.primary.eu-west.example.net", 443, "cache.primary.eu-west.example.net", ":443"],
  ["/run/service/long:name.sock", undefined, "/run/service/long:name.sock", ""],
])("separates the fixed port from the address that can be shortened (%s)", (host, port, address, suffix) => {
  expect(forwardAddressParts(host, port)).toEqual([address, suffix]);
});

const HOST: Host = {
  id: "h1",
  label: "staging-db",
  address: "198.51.100.31",
  port: 22,
  username: "deploy",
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

const RULE: PortForward = {
  id: "f1",
  label: "Staging database",
  hostId: "h1",
  kind: "local",
  bindAddress: "127.0.0.1",
  bindPort: 5432,
  destHost: "127.0.0.1",
  destPort: 5432,
  startOnLaunch: false,
  updatedAt: 0,
};

const VAULT: Vault = { groups: [], hosts: [HOST], keys: [], snippets: [], forwards: [RULE], knownHosts: [] };

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

/** What the core says for a port something else holds (`forward::listen_error`). */
const PORT_IN_USE: CoreError = {
  code: "portInUseMac",
  args: { address: "127.0.0.1:3000", reason: "Address already in use (os error 48)" },
  message: "127.0.0.1:3000 is already in use on this Mac. Stop what is listening there or change the port.",
  cause: { code: "io.addressInUse", args: { detail: "Address already in use (os error 48)" }, message: "Address already in use (os error 48)" },
};

const LOST: CoreError = {
  code: "connectionLost",
  args: { target: "deploy@198.51.100.31" },
  message: "the connection to deploy@198.51.100.31 was lost",
};

/** Today at 21:14, local time. */
function today2114(): number {
  const date = new Date();
  date.setHours(21, 14, 0, 0);
  return date.getTime();
}

function setStatus(status: ForwardStatus) {
  act(() => useStore.getState().setForwardStatus(RULE.id, status));
}

/** Shows the screen with the rule selected and the inspector open. */
function show(status: ForwardStatus) {
  useStore.setState({ forwardStatus: { [RULE.id]: status } });
  render(<ForwardsView />);
  fireEvent.mouseDown(screen.getByText(RULE.label, { selector: "[role=row] *" }));
  const inspector = screen.getByRole("complementary");
  expect(within(inspector).getByRole("heading", { name: RULE.label })).toBeInTheDocument();
  return inspector;
}

/** Why the rule failed, under its row in the list. */
function rowAlert(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("alert");
}

/** The places a lamp of the rule is drawn that pulse: its row and the inspector. */
function pulsing(): number {
  return document.querySelectorAll(".lamp-drop .lamp").length;
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  useStore.setState({ vault: VAULT, info: INFO, query: "", inspectorOpen: true, sidebarOpen: true, forwardStatus: {} });
});

afterEach(() => {
  vi.useRealTimers();
  clearMocks();
  applyLanguageSetting("en");
});

describe("a running tunnel", () => {
  it("says since when in the inspector, and only there", () => {
    const inspector = show({ state: "active", since: today2114() });
    expect(within(inspector).getByText("Running")).toBeInTheDocument();
    expect(within(inspector).getByText("since 21:14")).toBeInTheDocument();
    const row = screen.getAllByRole("row").find((r) => r.textContent?.includes(RULE.label));
    expect(row).toHaveTextContent("Running");
    expect(row).not.toHaveTextContent("since");
  });

  it("says it in Russian", () => {
    applyLanguageSetting("ru");
    const inspector = show({ state: "active", since: today2114() });
    expect(within(inspector).getByText("Работает")).toBeInTheDocument();
    expect(within(inspector).getByText("с 21:14")).toBeInTheDocument();
  });

  it("gives the date as well when it started on another day", () => {
    const since = new Date(2025, 11, 2, 21, 14).getTime();
    const inspector = show({ state: "active", since });
    expect(within(inspector).getByText("since 2 Dec 2025, 21:14")).toBeInTheDocument();
  });

  it("says nothing of a time once stopped", () => {
    const inspector = show({ state: "stopped" });
    expect(within(inspector).queryByText(/since/)).not.toBeInTheDocument();
  });
});

describe("a tunnel that dropped", () => {
  it("offers Try Again but no change of the rule", () => {
    show({ state: "failed", error: LOST });
    const row = rowAlert().parentElement as HTMLElement;
    expect(rowAlert()).toHaveTextContent("The connection to deploy@198.51.100.31 was lost.");
    expect(within(row).getByRole("button", { name: "Try Again" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Edit Rule…" })).not.toBeInTheDocument();
  });
});

describe("a port in use", () => {
  it("is said in words, on the rule's row and in the inspector", () => {
    const inspector = show({ state: "failed", error: PORT_IN_USE });
    const words = "127.0.0.1:3000 is already in use on this Mac. Stop what is listening there or change the port.";
    expect(rowAlert()).toHaveTextContent(words);
    expect(within(inspector).getByText(words)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Try Again" })).toHaveLength(2);
  });

  it("is said in Russian", () => {
    applyLanguageSetting("ru");
    show({ state: "failed", error: PORT_IN_USE });
    expect(rowAlert()).toHaveTextContent(
      "127.0.0.1:3000 на этом Mac уже занят. Остановите то, что там слушает, или смените порт.",
    );
  });

  it("offers to change the rule beside Try Again, on its row", () => {
    // Sheets are put in the window's overlay layer.
    const overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
    onTestFinished(() => overlay.remove());
    show({ state: "failed", error: PORT_IN_USE });
    const row = rowAlert().parentElement as HTMLElement;
    expect(within(row).getByRole("button", { name: "Try Again" })).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Edit Rule…" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("names this computer off a Mac", () => {
    show({ state: "failed", error: { ...PORT_IN_USE, code: "portInUse" } });
    expect(rowAlert()).toHaveTextContent("127.0.0.1:3000 is already in use on this computer.");
  });
});

describe("the lamp", () => {
  it("pulses once, row and inspector, when a running tunnel drops by itself", () => {
    vi.useFakeTimers();
    show({ state: "active", since: today2114() });
    expect(pulsing()).toBe(0);

    setStatus({ state: "failed", error: LOST });
    expect(pulsing()).toBe(2);

    // Other changes while it plays do not start it again, and it is gone after.
    act(() => useStore.setState({ query: "" }));
    expect(pulsing()).toBe(2);
    act(() => vi.advanceTimersByTime(1000));
    expect(pulsing()).toBe(0);
    setStatus({ state: "failed", error: LOST });
    expect(pulsing()).toBe(0);
  });

  it("does not pulse again when the screen is shown again", () => {
    useStore.setState({ forwardStatus: { [RULE.id]: { state: "active", since: today2114() } } });
    const first = render(<ForwardsView />);
    setStatus({ state: "failed", error: LOST });
    expect(pulsing()).toBe(1);
    first.unmount();
    render(<ForwardsView />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(pulsing()).toBe(0);
  });

  it("does not pulse when the tunnel is stopped", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      if (command === "forward_stop") useStore.getState().setForwardStatus(RULE.id, { state: "stopped" });
    });
    const inspector = show({ state: "active", since: today2114() });
    await act(async () => {
      fireEvent.click(within(inspector).getByRole("button", { name: "Stop" }));
    });
    expect(calls).toContain("forward_stop");
    expect(useStore.getState().forwardStatus[RULE.id]).toEqual({ state: "stopped" });
    expect(pulsing()).toBe(0);
  });

  it("does not pulse when a start fails, nor for a failure already there", () => {
    show({ state: "failed", error: PORT_IN_USE });
    expect(pulsing()).toBe(0);
    setStatus({ state: "starting" });
    setStatus({ state: "failed", error: PORT_IN_USE });
    expect(pulsing()).toBe(0);
  });

  it("stops pulsing as soon as the tunnel is tried again", () => {
    show({ state: "active", since: today2114() });
    setStatus({ state: "failed", error: LOST });
    expect(pulsing()).toBe(2);
    setStatus({ state: "starting" });
    expect(pulsing()).toBe(0);
  });
});

describe("sorted by a header", () => {
  const rule = (id: string, label: string, bindPort: number): PortForward => ({ ...RULE, id, label, bindPort, destPort: bindPort });
  const RULES = [rule("a", "web-10", 8080), rule("b", "web-2", 443), rule("c", "Admin", 3000)];
  const names = () => columnText(1);

  beforeEach(() => {
    useStore.setState({ vault: { ...VAULT, forwards: RULES } });
  });

  it("is by name to begin with, numbers in names as numbers, and says so", () => {
    render(<ForwardsView />);
    expect(names()).toEqual(["Admin", "web-2", "web-10"]);
    expect(sortState()).toEqual({ Name: "ascending" });
    expect(hasArrow("Name")).toBe(true);
    expect(hasArrow("Listens on")).toBe(false);
  });

  it("turns the order around on a click on Name, and back on the next", () => {
    render(<ForwardsView />);
    clickHeader("Name");
    expect(names()).toEqual(["web-10", "web-2", "Admin"]);
    expect(sortState()).toEqual({ Name: "descending" });
    clickHeader("Name");
    expect(names()).toEqual(["Admin", "web-2", "web-10"]);
    expect(sortState()).toEqual({ Name: "ascending" });
  });

  it("sorts ports as numbers, and goes back to by name on the third click", () => {
    render(<ForwardsView />);
    clickHeader("Listens on");
    expect(names()).toEqual(["web-2", "Admin", "web-10"]);
    expect(sortState()).toEqual({ "Listens on": "ascending" });
    clickHeader("Listens on");
    expect(names()).toEqual(["web-10", "Admin", "web-2"]);
    clickHeader("Listens on");
    expect(names()).toEqual(["Admin", "web-2", "web-10"]);
    expect(sortState()).toEqual({ Name: "ascending" });
  });

  it("puts the running tunnels first by Status", () => {
    useStore.setState({ forwardStatus: { a: { state: "active", since: 0 } } });
    render(<ForwardsView />);
    pressHeader("Status", " ");
    expect(names()[0]).toBe("web-10");
    expect(sortState()).toEqual({ Status: "ascending" });
  });

  it("has no button on the switch's column", () => {
    render(<ForwardsView />);
    expect(within(header("On")).queryByRole("button")).toBeNull();
  });
});

it.each(["ios", "android"] as const)("uses the %s switch to retry or stop a tunnel", (os) => {
  const calls: string[] = [];
  mockIPC((command) => {
    calls.push(command);
    return null;
  });
  useStore.setState({
    info: { ...INFO, capabilities: { ...INFO.capabilities, os } },
    forwardStatus: { [RULE.id]: { state: "failed", error: LOST } },
  });
  render(
    <PhonePageContext.Provider value={{ back: "Settings", onBack: vi.fn() }}>
      <ForwardsView />
    </PhonePageContext.Provider>,
  );
  const toggle = screen.getByRole("switch", { name: new RegExp(RULE.label) });
  expect(toggle).toHaveAttribute("data-mobile", os);
  expect(toggle).toHaveAttribute("aria-checked", "false");
  fireEvent.click(toggle);
  expect(calls).toContain("forward_start");

  setStatus({ state: "active", since: today2114() });
  expect(toggle).toHaveAttribute("aria-checked", "true");
  fireEvent.click(toggle);
  expect(calls).toContain("forward_stop");
});

describe("the context menu of a rule", () => {
  const rowOf = () => document.querySelector<HTMLElement>(`[data-row="${RULE.id}"]`)!;
  const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

  it("starts a stopped rule and stops a running one, as the inspector's button does", () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      return null;
    });
    const inspector = show({ state: "stopped" });
    fireEvent.contextMenu(rowOf(), { clientX: 120, clientY: 90 });
    expect(screen.getByRole("menu", { name: RULE.label })).toBeInTheDocument();
    expect(items()).toEqual(["Start↵", "Edit…", "Duplicate", "Delete…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Start" }));
    fireEvent.click(within(inspector).getByRole("button", { name: "Start" }));
    expect(calls.filter((command) => command === "forward_start")).toHaveLength(2);

    setStatus({ state: "active", since: today2114() });
    fireEvent.contextMenu(rowOf());
    expect(items()[0]).toBe("Stop↵");
    fireEvent.click(screen.getByRole("menuitem", { name: "Stop" }));
    expect(calls).toContain("forward_stop");
  });

  it("offers Try Again for a failed rule, and asks before deleting", () => {
    const overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
    onTestFinished(() => overlay.remove());
    show({ state: "failed", error: LOST });
    fireEvent.contextMenu(rowOf());
    expect(items()[0]).toBe("Try Again↵");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(RULE.label);
    expect(useStore.getState().vault.forwards).toHaveLength(1);
  });

  it("greys Start for a rule whose host is gone", () => {
    useStore.setState({ vault: { ...VAULT, hosts: [] } });
    render(<ForwardsView />);
    fireEvent.contextMenu(rowOf());
    expect(screen.getByRole("menuitem", { name: "Start" })).toHaveAttribute("aria-disabled", "true");
  });
});
