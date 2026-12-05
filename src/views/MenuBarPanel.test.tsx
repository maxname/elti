// The menu bar item's panel on a stand-in core: tunnels switched on and off
// (with a click and with Space), the search that connects with ↵, Esc, the
// arrows going from control to control, and what it hears while it is up.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type AppInfo, type CoreError, DEFAULT_SETTINGS, type Host, type PortForward, type TraySession, type Vault, type VaultLock } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useLock } from "../lib/lock";
import { useStore } from "../lib/store";
import { MenuBarPanel, findHosts, openFor, routeOf } from "./MenuBarPanel";

const MAC: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};
const UNLOCKED = { locked: false, since: 0, how: "opened", unlockWith: "system", touchId: false } as VaultLock;
const LOCKED = { locked: true, since: Date.now(), how: "manual", unlockWith: "system", touchId: true } as VaultLock;

function host(id: string, label: string, extra: Partial<Host> = {}): Host {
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
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
    ...extra,
  };
}

function rule(id: string, label: string, extra: Partial<PortForward> = {}): PortForward {
  return {
    id,
    label,
    hostId: "h-db",
    kind: "local",
    bindAddress: "127.0.0.1",
    bindPort: 5432,
    destHost: "localhost",
    destPort: 5432,
    startOnLaunch: false,
    updatedAt: 0,
    ...extra,
  };
}

const DB = host("h-db", "staging-db", { lastConnectedAt: 100 });
const WEB = host("h-web", "web-01", { lastConnectedAt: 500 });
const WEB2 = host("h-web2", "web-02");
const BASTION = host("h-bastion", "bastion");
const PG = rule("f-pg", "Staging database");
const GRAFANA = rule("f-graf", "Grafana", { bindPort: 3000 });
const PREVIEW = rule("f-prev", "Preview for the client", { kind: "remote", hostId: "h-bastion", bindPort: 8080, destPort: 3000 });
const VAULT: Vault = { groups: [], hosts: [DB, WEB, WEB2, BASTION], keys: [], snippets: [], forwards: [PG, GRAFANA, PREVIEW], knownHosts: [] };

const PORT_IN_USE: CoreError = {
  code: "portInUseMac",
  args: { address: "127.0.0.1:3000", reason: "Address already in use (os error 48)" },
  message: "127.0.0.1:3000 is already in use on this Mac. Stop what is listening there or change the port.",
};

const SESSIONS: TraySession[] = [
  { tabId: "t1", title: "db-primary", color: "#5b9df5", since: Date.now() - 72 * 60_000 },
  { tabId: "t2", title: "Local", color: null, since: null },
];

let answers: Record<string, unknown>;
let sent: { cmd: string; args: Record<string, unknown> }[];
const sentTo = (cmd: string) => sent.filter((s) => s.cmd === cmd).map((s) => s.args);

beforeEach(() => {
  applyLanguageSetting("en");
  sent = [];
  answers = {
    app_info: MAC,
    settings_get: DEFAULT_SETTINGS,
    vault_lock_status: UNLOCKED,
    vault_snapshot: VAULT,
    forward_statuses: { "f-pg": { state: "active", since: 0 }, "f-graf": { state: "failed", error: PORT_IN_USE } },
    tray_sessions: SESSIONS,
  };
  mockWindows("tray");
  mockIPC(
    (cmd, args) => {
      sent.push({ cmd, args: args as Record<string, unknown> });
      const answer = answers[cmd];
      if (typeof answer === "function") return (answer as (a: unknown) => unknown)(args);
      return answer ?? null;
    },
    { shouldMockEvents: true },
  );
  useStore.setState({ info: null, forwardStatus: {} });
});

afterEach(() => {
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
});

async function open() {
  render(<MenuBarPanel />);
  await waitFor(() => expect(screen.getByRole("switch", { name: "Staging database" })).toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("button", { name: /db-primary/ })).toBeInTheDocument());
}

describe("the menu bar panel", () => {
  it("shows the tunnels with their switches, routes and lamps, and why one failed", async () => {
    await open();
    const panel = screen.getByRole("dialog", { name: "Elti in the menu bar" });
    expect(within(panel).getByText("1 of 3 running")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Staging database" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Preview for the client" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("127.0.0.1:5432 → staging-db")).toBeInTheDocument();
    expect(screen.getByText("bastion:8080 → localhost:3000")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Running" })).toBeInTheDocument();
    // The failed one says why in words, has a lamp named for it, and offers to try again.
    expect(screen.getByText(/127\.0\.0\.1:3000 is already in use on this Mac/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Failed" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try Again" })).toBeInTheDocument();
  });

  it("switches a tunnel off and on, by click and by Space", async () => {
    await open();
    fireEvent.click(screen.getByRole("switch", { name: "Staging database" }));
    await waitFor(() => expect(sentTo("forward_stop")).toEqual([{ id: "f-pg" }]));
    fireEvent.click(screen.getByRole("switch", { name: "Preview for the client" }));
    await waitFor(() => expect(sentTo("forward_start")).toEqual([{ id: "f-prev" }]));
    // Space presses a switch as it presses any button: the browser turns it into a click.
    const grafana = screen.getByRole("switch", { name: "Grafana" });
    grafana.focus();
    fireEvent.keyDown(grafana, { key: " ", code: "Space" });
    fireEvent.keyUp(grafana, { key: " ", code: "Space" });
    fireEvent.click(grafana);
    await waitFor(() => expect(sentTo("forward_start")).toContainEqual({ id: "f-graf" }));
    // Try Again starts the failed one too.
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await waitFor(() => expect(sentTo("forward_start").filter((a) => a.id === "f-graf")).toHaveLength(2));
  });

  it("follows the tunnels as the core reports them", async () => {
    await open();
    await act(() => emit("forward-status", { id: "f-prev", status: { state: "starting" } }));
    expect(screen.getByRole("switch", { name: "Preview for the client" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("img", { name: "Starting" })).toBeInTheDocument();
    await act(() => emit("forward-status", { id: "f-prev", status: { state: "active", since: Date.now() } }));
    expect(screen.getByText("2 of 3 running")).toBeInTheDocument();
  });

  it("lists the open sessions with how long they have been open, and goes to one", async () => {
    await open();
    const session = screen.getByRole("button", { name: "db-primary, open 1 h 12 min" });
    expect(within(session).getByText("1 h 12 min")).toBeInTheDocument();
    fireEvent.click(session);
    await waitFor(() => expect(sentTo("tray_panel_act")).toEqual([{ action: "tab", id: "t1" }]));
    // The main window says when its tabs change.
    await act(() => emit("tray-sessions", [{ tabId: "t3", title: "web-01", color: null, since: Date.now() - 38 * 60_000 }]));
    expect(screen.getByRole("button", { name: "web-01, open 38 min" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /db-primary/ })).not.toBeInTheDocument();
  });

  it("finds hosts as you type and connects to the one picked with ↵", async () => {
    await open();
    const search = screen.getByRole("combobox", { name: "Connect to a host" });
    fireEvent.change(search, { target: { value: "web" } });
    const options = screen.getAllByRole("option");
    // Used last first.
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining("web-01"), expect.stringContaining("web-02")]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(search).toHaveAttribute("aria-activedescendant", options[0].id);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(sentTo("tray_panel_act")).toEqual([{ action: "host", id: "h-web2" }]));
  });

  it("says when no host matches, and a click on a host connects too", async () => {
    await open();
    const search = screen.getByRole("combobox", { name: "Connect to a host" });
    fireEvent.change(search, { target: { value: "nothing-like-it" } });
    expect(screen.getByText("No host matches “nothing-like-it”.")).toBeInTheDocument();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(sentTo("tray_panel_act")).toEqual([]);
    fireEvent.change(search, { target: { value: "bast" } });
    fireEvent.click(screen.getByRole("option", { name: /bastion/ }));
    await waitFor(() => expect(sentTo("tray_panel_act")).toEqual([{ action: "host", id: "h-bastion" }]));
  });

  it("Esc clears the search first, then takes the panel away", async () => {
    await open();
    const search = screen.getByRole("combobox", { name: "Connect to a host" });
    fireEvent.change(search, { target: { value: "web" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(sentTo("tray_panel_hide")).toEqual([]);
    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() => expect(sentTo("tray_panel_hide")).toHaveLength(1));
  });

  it("goes from control to control with the arrows", async () => {
    await open();
    const first = screen.getByRole("switch", { name: "Staging database" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("switch", { name: "Grafana" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Try Again" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    expect(screen.getByRole("switch", { name: "Grafana" })).toHaveFocus();
    // Up from the first goes round to the last: Quit Elti.
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(screen.getByRole("button", { name: /Quit Elti/ })).toHaveFocus();
  });

  it("comes up with an empty search that has the keyboard", async () => {
    await open();
    const search = screen.getByRole("combobox", { name: "Connect to a host" });
    fireEvent.change(search, { target: { value: "web" } });
    await act(() => emit("tray-panel-shown"));
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
  });

  it("opens Elti, Port Forwarding and Settings, and quits the way ⌘Q does", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Open Elti" }));
    fireEvent.click(screen.getByRole("button", { name: "Port Forwarding…" }));
    fireEvent.click(screen.getByRole("button", { name: /Settings…/ }));
    fireEvent.click(screen.getByRole("button", { name: /Quit Elti/ }));
    await waitFor(() =>
      expect(sentTo("tray_panel_act")).toEqual([
        { action: "open", id: null },
        { action: "forwards", id: null },
        { action: "settings", id: null },
        { action: "quit", id: null },
      ]),
    );
  });

  it("says the vault is locked instead of listing what it cannot see", async () => {
    answers.vault_lock_status = LOCKED;
    answers.vault_snapshot = { ...VAULT, hosts: [], forwards: [] };
    render(<MenuBarPanel />);
    await waitFor(() => expect(screen.getByText("The vault is locked")).toBeInTheDocument());
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Port Forwarding…" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Elti" })).toBeInTheDocument();
    // Unlocked in the main window: it shows the tunnels again.
    answers.vault_snapshot = VAULT;
    await act(() => emit("vault-lock", UNLOCKED));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Staging database" })).toBeInTheDocument());
  });

  it("is called the system tray's on Windows, without the Mac's keys", async () => {
    answers.app_info = { ...MAC, capabilities: { ...MAC.capabilities, os: "windows" } };
    await open();
    expect(screen.getByRole("dialog", { name: "Elti in the system tray" })).toBeInTheDocument();
    expect(screen.queryByText("⌘Q")).not.toBeInTheDocument();
  });

  it("speaks Russian", async () => {
    answers.settings_get = { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, language: "ru" } };
    render(<MenuBarPanel />);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Elti в строке меню" })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "db-primary, открыт 1 ч 12 мин" })).toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "Подключиться к хосту" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Завершить Elti/ })).toBeInTheDocument();
  });
});

describe("what the panel says", () => {
  it("says how long a session has been open", () => {
    const now = 10 * 86_400_000;
    expect(openFor(now - 20_000, now)).toBe("< 1 min");
    expect(openFor(now - 38 * 60_000, now)).toBe("38 min");
    expect(openFor(now - 60 * 60_000, now)).toBe("1 h");
    expect(openFor(now - 72 * 60_000, now)).toBe("1 h 12 min");
    expect(openFor(now - 27 * 3_600_000, now)).toBe("1 d 3 h");
    // A clock that went back is not a negative time.
    expect(openFor(now + 60_000, now)).toBe("< 1 min");
  });

  it("puts each kind of rule short, as the mockup does", () => {
    expect(routeOf(PG, DB)).toBe("127.0.0.1:5432 → staging-db");
    expect(routeOf(rule("s", "SOCKS", { kind: "dynamic", bindPort: 1080 }), BASTION)).toBe("SOCKS 127.0.0.1:1080 → bastion");
    expect(routeOf(PREVIEW, BASTION)).toBe("bastion:8080 → localhost:3000");
  });

  it("finds hosts by name first, then by address", () => {
    const hosts = [host("a", "alpha", { address: "10.0.0.5" }), host("b", "web-01", { address: "alpha.internal" }), host("c", "my-alpha")];
    expect(findHosts(hosts, "alpha").map((h) => h.id)).toEqual(["a", "c", "b"]);
    expect(findHosts(hosts, "10.0.0").map((h) => h.id)).toEqual(["a"]);
    expect(findHosts(hosts, "  ")).toEqual([]);
  });
});
