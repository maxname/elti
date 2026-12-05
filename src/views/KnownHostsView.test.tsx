// Known Hosts against a stubbed core: when each key was last checked, a key
// the host no longer shows in red, the history of a key, and the list read
// again as soon as the core says the keys changed.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import type { AppInfo, Host, KnownHost, Vault } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { clickHeader, columnText, pressHeader, sortState } from "../test/sorting";
import { FOLLOW_DELAY, KnownHostsView, changedCounts, formatChanged } from "./KnownHostsView";

/** 4 Dec 2026, 23:50: the evening of the mockup. */
const NOW = new Date(2026, 11, 4, 23, 50).getTime();
const at = (month: number, day: number, hours: number, minutes: number) => new Date(2026, month, day, hours, minutes).getTime();

function host(label: string, address: string, port = 22): Host {
  return {
    id: `h-${label}`,
    label,
    address,
    port,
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
}

function known(id: string, address: string, patch: Partial<KnownHost> = {}): KnownHost {
  return {
    id,
    host: address,
    port: 22,
    algorithm: "ssh-ed25519",
    fingerprint: `SHA256:${id.padEnd(43, "x")}`,
    publicKey: "",
    addedAt: at(8, 14, 10, 12),
    lastCheckedAt: null,
    matched: 0,
    changedAt: null,
    replacedAt: null,
    ...patch,
  };
}

const KNOWN: KnownHost[] = [
  known("db", "10.0.4.12", { port: 5022, lastCheckedAt: at(11, 4, 22, 41), matched: 214 }),
  known("staging", "198.51.100.31", { lastCheckedAt: at(11, 4, 22, 6), changedAt: at(11, 4, 22, 6), matched: 40 }),
  known("web", "10.0.4.21", { lastCheckedAt: at(11, 3, 18, 42), matched: 12 }),
  known("git", "git.example.net", { lastCheckedAt: at(10, 30, 9, 0), matched: 3 }),
  known("nas", "192.0.2.40", { lastCheckedAt: at(11, 4, 23, 38), matched: 1 }),
  known("old", "10.0.4.20", { addedAt: at(11, 1, 8, 0) }),
  known("pi", "192.0.2.53", { addedAt: at(11, 2, 7, 5), replacedAt: at(11, 2, 7, 5), lastCheckedAt: at(11, 2, 7, 5) }),
];

const VAULT: Vault = {
  groups: [],
  hosts: [
    host("db-primary", "10.0.4.12", 5022),
    host("staging-db", "198.51.100.31"),
    host("web-01", "10.0.4.21"),
    host("nas", "192.0.2.40"),
    host("pi-hole", "192.0.2.53"),
  ],
  keys: [],
  snippets: [],
  forwards: [],
  knownHosts: KNOWN,
};

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const refresh = vi.fn(async () => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  refresh.mockClear();
  useStore.setState({ vault: VAULT, info: INFO, query: "", inspectorOpen: true, sidebarOpen: true, notice: null, refreshVault: refresh });
  applyLanguageSetting("en");
});

afterEach(() => {
  vi.useRealTimers();
  clearMocks();
  applyLanguageSetting("system");
});

function renderView() {
  return render(
    <WindowChrome mac>
      <KnownHostsView />
    </WindowChrome>,
  );
}

function rowOf(text: string): HTMLElement {
  return screen.getAllByRole("row").find((row) => row.textContent?.includes(text))!;
}

/** The last cell of a row: Last checked. */
function lastChecked(text: string): HTMLElement {
  return within(rowOf(text)).getAllByRole("cell").at(-1)!;
}

function select(text: string): HTMLElement {
  fireEvent.mouseDown(rowOf(text));
  return screen.getByRole("complementary");
}

describe("the Last checked column", () => {
  it("says when the host last showed the key, on the steps of the date ladder", () => {
    renderView();
    expect(screen.getByRole("columnheader", { name: "Last checked" })).toBeInTheDocument();
    expect(lastChecked("db-primary")).toHaveTextContent(/^Today, 22:41$/);
    expect(lastChecked("nas")).toHaveTextContent(/^12 min ago$/);
    expect(lastChecked("web-01")).toHaveTextContent(/^Yesterday, 18:42$/);
    expect(lastChecked("git.example.net")).toHaveTextContent(/^30 Nov$/);
    // Imported and never met by a connection.
    expect(lastChecked("10.0.4.20")).toHaveTextContent(/^Not yet$/);
    // The exact moment is a hover away.
    expect(within(lastChecked("db-primary")).getByTitle("4 Dec 2026, 22:41")).toBeInTheDocument();
  });

  it("says in red when the host answered with a different key", () => {
    renderView();
    const cell = lastChecked("staging-db");
    expect(cell).toHaveTextContent(/^Changed today, 22:06$/);
    expect(cell.querySelector(".text-bad")).not.toBeNull();
    expect(cell.querySelector("svg")).not.toBeNull();
    expect(lastChecked("db-primary").querySelector(".text-bad")).toBeNull();
  });

  it("writes the trusted date in full, as a record", () => {
    renderView();
    expect(within(rowOf("db-primary")).getByText("14 Sep 2026")).toBeInTheDocument();
  });
});

describe("a changed key", () => {
  it("is counted under the list and in the status bar", () => {
    renderView();
    expect(screen.getByText("1 host answers with a different key")).toHaveClass("text-bad");
    const status = screen.getAllByRole("contentinfo").at(-1)!;
    expect(within(status).getByText("7 saved keys")).toBeInTheDocument();
    expect(within(status).getByText("1 changed")).toBeInTheDocument();
  });

  it("is not mentioned when every host shows its saved key", () => {
    useStore.setState({ vault: { ...VAULT, knownHosts: KNOWN.filter((k) => k.changedAt == null) } });
    renderView();
    expect(screen.queryByText(/different key/)).not.toBeInTheDocument();
    expect(screen.queryByText(/changed/)).not.toBeInTheDocument();
  });

  it("counts hosts once, and keys each", () => {
    const twice = [
      known("a", "h", { changedAt: 1 }),
      known("b", "H", { algorithm: "ecdsa-sha2-nistp256", changedAt: 3 }),
      known("c", "h", { port: 2222, changedAt: 2 }),
      known("d", "h"),
    ];
    expect(changedCounts(twice)).toEqual({ hosts: 2, keys: 3, latest: 3 });
    expect(changedCounts([])).toEqual({ hosts: 0, keys: 0, latest: null });
  });

  it("pulses the lamp once when a new change arrives, not when first shown", () => {
    renderView();
    const pulsing = () => document.querySelectorAll(".lamp-pulse").length;
    expect(pulsing()).toBe(0);
    act(() => {
      const knownHosts = KNOWN.map((k) => (k.id === "web" ? { ...k, changedAt: NOW, lastCheckedAt: NOW } : k));
      useStore.setState({ vault: { ...VAULT, knownHosts } });
    });
    expect(screen.getByText("2 hosts answer with a different key")).toBeInTheDocument();
    expect(screen.getByText("2 changed")).toBeInTheDocument();
    expect(pulsing()).toBe(1);
  });

  it("does not pulse when one of two changes is cleared", () => {
    const withWeb = KNOWN.map((k) => (k.id === "web" ? { ...k, changedAt: at(11, 4, 20, 0) } : k));
    useStore.setState({ vault: { ...VAULT, knownHosts: withWeb } });
    renderView();
    const pulsing = () => document.querySelectorAll(".lamp-pulse").length;
    // staging-db, the later of the two, shows its saved key again.
    act(() => {
      const knownHosts = withWeb.map((k) => (k.id === "staging" ? { ...k, changedAt: null } : k));
      useStore.setState({ vault: { ...VAULT, knownHosts } });
    });
    expect(screen.getByText("1 changed")).toBeInTheDocument();
    expect(pulsing()).toBe(0);
  });
});

describe("the history in the inspector", () => {
  it("has when the key was trusted, last checked, and how many connections matched it", () => {
    renderView();
    const inspector = select("db-primary");
    expect(within(inspector).getByText("Trusted on").nextSibling).toHaveTextContent("14 Sep 2026, 10:12");
    expect(within(inspector).getByText("Last checked").nextSibling).toHaveTextContent("Today, 22:41");
    expect(within(inspector).getByText("Matched").nextSibling).toHaveTextContent("214 connections");
  });

  it("says so for a key never checked, and for one that replaced an older key", () => {
    renderView();
    let inspector = select("10.0.4.20");
    expect(within(inspector).getByText("Last checked").nextSibling).toHaveTextContent("Not yet");
    expect(within(inspector).getByText("Matched").nextSibling).toHaveTextContent("No connections yet");

    inspector = select("pi-hole");
    expect(within(inspector).queryByText("Trusted on")).not.toBeInTheDocument();
    expect(within(inspector).getByText("Replaced on").nextSibling).toHaveTextContent("2 Dec 2026, 07:05");
  });

  it("shows the change in red", () => {
    renderView();
    const inspector = select("staging-db");
    const fact = within(inspector).getByText("Last checked").nextSibling as HTMLElement;
    expect(fact).toHaveTextContent("Changed today, 22:06");
    expect(fact.querySelector(".text-bad")).not.toBeNull();
  });

  it("speaks Russian", () => {
    applyLanguageSetting("ru");
    renderView();
    expect(screen.getByRole("columnheader", { name: "Проверен" })).toBeInTheDocument();
    expect(lastChecked("staging-db")).toHaveTextContent(/^Изменён сегодня, 22:06$/);
    expect(screen.getByText("1 хост отвечает другим ключом")).toBeInTheDocument();
    expect(screen.getByText("1 изменился")).toBeInTheDocument();
    const inspector = select("db-primary");
    expect(within(inspector).getByText("Доверен").nextSibling).toHaveTextContent(/14 сент\. 2026( г\.)?, 10:12/);
    expect(within(inspector).getByText("Совпадал").nextSibling).toHaveTextContent("в 214 подключениях");
  });
});

describe("words for a change", () => {
  it("follow the ladder", () => {
    expect(formatChanged(NOW - 20_000, NOW)).toBe("Changed just now");
    expect(formatChanged(NOW - 5 * 60_000, NOW)).toBe("Changed 5 min ago");
    expect(formatChanged(at(11, 3, 18, 42), NOW)).toBe("Changed yesterday, 18:42");
    expect(formatChanged(at(9, 2, 8, 0), NOW)).toBe("Changed 2 Oct");
    expect(formatChanged(new Date(2025, 11, 2, 8, 0).getTime(), NOW)).toBe("Changed 2 Dec 2025");
    applyLanguageSetting("ru");
    expect(formatChanged(NOW - 5 * 60_000, NOW)).toBe("Изменён 5 мин назад");
    expect(formatChanged(at(11, 3, 18, 42), NOW)).toBe("Изменён вчера, 18:42");
  });
});

describe("following the core", () => {
  it("reads the keys again on coming up and whenever the core says they changed", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const view = renderView();
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);

    // A burst of changes is read once, after it.
    const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, FOLLOW_DELAY + 50)));
    await act(() => emit("known-hosts-changed"));
    await act(() => emit("known-hosts-changed"));
    await act(() => emit("known-hosts-changed"));
    expect(refresh).toHaveBeenCalledTimes(1);
    await wait();
    expect(refresh).toHaveBeenCalledTimes(2);

    // A change just before the list goes away is not read after it.
    await act(() => emit("known-hosts-changed"));
    view.unmount();
    await act(() => emit("known-hosts-changed"));
    await wait();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("still works where there is no core to listen to", () => {
    renderView();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useStore.getState().notice).toBeNull();
  });
});

describe("sorted by a header", () => {
  const addresses = () => columnText(1);
  const BY_NAME = ["10.0.4.20", "10.0.4.12:5022", "git.example.net", "192.0.2.40", "192.0.2.53", "198.51.100.31", "10.0.4.21"];

  it("is by host to begin with", () => {
    renderView();
    expect(addresses()).toEqual(BY_NAME);
    expect(sortState()).toEqual({ Host: "ascending" });
  });

  it("sorts Trusted on by the date, those trusted the same day by host, and goes back on the third click", () => {
    renderView();
    clickHeader("Trusted on");
    expect(addresses()).toEqual(["10.0.4.12:5022", "git.example.net", "192.0.2.40", "198.51.100.31", "10.0.4.21", "10.0.4.20", "192.0.2.53"]);
    expect(sortState()).toEqual({ "Trusted on": "ascending" });
    pressHeader("Trusted on", "Enter");
    expect(addresses()).toEqual(["192.0.2.53", "10.0.4.20", "10.0.4.12:5022", "git.example.net", "192.0.2.40", "198.51.100.31", "10.0.4.21"]);
    expect(sortState()).toEqual({ "Trusted on": "descending" });
    pressHeader("Trusted on", " ");
    expect(addresses()).toEqual(BY_NAME);
    expect(sortState()).toEqual({ Host: "ascending" });
  });

  it("sorts Last checked by the time, a host never checked last", () => {
    renderView();
    clickHeader("Last checked");
    expect(addresses()).toEqual(["git.example.net", "192.0.2.53", "10.0.4.21", "198.51.100.31", "10.0.4.12:5022", "192.0.2.40", "10.0.4.20"]);
    clickHeader("Last checked");
    expect(addresses()).toEqual(["192.0.2.40", "10.0.4.12:5022", "198.51.100.31", "10.0.4.21", "192.0.2.53", "git.example.net", "10.0.4.20"]);
  });
});
