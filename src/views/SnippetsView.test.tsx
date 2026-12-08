import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type CoreError, type Group, type Host, type Snippet, type Vault, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { onTerminalRequest, type TerminalRequest } from "../lib/terminalRequests";
import { usePendingRun } from "../lib/snippetRun";
import { PendingSnippetRun, RunQuestion, SnippetDetails, SnippetSheet, SnippetsView } from "./SnippetsView";
import { SnippetPanel } from "./TerminalView";
import { clickHeader, columnText, pressHeader, sortState } from "../test/sorting";
import { chosenHosts, hostsInOrder, lastRunCell, lastRunLine, runLabel, runPlan, runsOn, toggleHost } from "./snippets";

// The Tauri side is never reached: every call into it goes through `api`,
// which these tests replace method by method.

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const group = (name: string): Group => ({ id: `g-${name}`, name, updatedAt: 0 });
const GROUPS = [group("Production"), group("Staging")];

function host(label: string, target: string, groupId: string | null = null): Host {
  const [username, rest] = target.split("@");
  const [address, port] = rest.split(":");
  return {
    id: `h-${label}`,
    label,
    address,
    port: port ? Number(port) : 22,
    username,
    hasPassword: false,
    keyId: null,
    groupId,
    jumpHostId: null,
    tags: [],
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  };
}

/** The hosts of the mockup (Snippets.dc.html), made in an order that is not the groups'. */
const HOSTS = [
  host("nas", "admin@10.0.9.5"),
  host("staging-api", "deploy@198.51.100.24", "g-Staging"),
  host("bastion", "ops@203.0.113.10", "g-Production"),
  host("db-primary", "deploy@10.0.4.12:5022", "g-Production"),
  host("web-01", "deploy@10.0.4.21", "g-Production"),
  host("web-02", "deploy@10.0.4.22", "g-Production"),
  host("staging-db", "deploy@198.51.100.31", "g-Staging"),
];
const id = (label: string) => `h-${label}`;
const SIX = ["bastion", "db-primary", "web-01", "web-02", "staging-api", "staging-db"].map(id);

/** 4 December 2026, 23:30 here. */
const NOW = new Date(2026, 11, 4, 23, 30).getTime();
const at = (day: number, hour: number, minute: number) => new Date(2026, 10 + Math.floor(day / 100), day % 100, hour, minute).getTime();

function snippet(name: string, patch: Partial<Snippet> = {}): Snippet {
  return {
    id: `s-${name}`,
    name,
    script: "df -h /",
    runsOn: "currentTerminal",
    hostIds: [],
    askBeforeRunning: false,
    lastRunAt: null,
    lastRunHostIds: [],
    updatedAt: 0,
    ...patch,
  };
}

/** The six snippets of the mockup. Day 104 is 4 December, 103 the 3rd, 18 is 18 November. */
const SNIPPETS = [
  snippet("Active connections", {
    script: "psql -c 'select count(*) from pg_stat_activity'",
    runsOn: "chosenHosts",
    hostIds: [id("db-primary")],
    lastRunAt: at(104, 22, 58),
    lastRunHostIds: [id("db-primary")],
  }),
  snippet("Disk usage", { runsOn: "chosenHosts", hostIds: SIX, lastRunAt: at(104, 23, 2), lastRunHostIds: SIX }),
  snippet("Restart Postgres", {
    script: "sudo systemctl restart postgresql@16-main",
    runsOn: "chosenHosts",
    hostIds: [id("db-primary")],
    askBeforeRunning: true,
    lastRunAt: at(18, 9, 40),
    lastRunHostIds: [id("db-primary")],
  }),
  snippet("Who is logged in", { script: "w", lastRunAt: at(28, 12, 0), lastRunHostIds: [] }),
];

const coreError = (code: string, args: Record<string, string>, message: string): CoreError => ({ code, args, message });

function vaultWith(snippets: Snippet[] = SNIPPETS, hosts: Host[] = HOSTS): Vault {
  return { groups: GROUPS, hosts, keys: [], snippets, forwards: [], knownHosts: [] };
}

const initial = useStore.getState();
let execRuns: { hostIds: string[]; command: string }[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  useStore.setState({ info: INFO, inspectorOpen: true, query: "", vault: vaultWith(), tabs: [], activeTab: initial.activeTab });
  vi.spyOn(api, "vault").mockImplementation(async () => useStore.getState().vault);
  // Runs on several hosts open a channel to the core; nothing answers on it here.
  mockIPC(() => null);
  execRuns = [];
  vi.spyOn(api, "execRun").mockImplementation(async (_run, hostIds, command) => {
    execRuns.push({ hostIds, command });
  });
});

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
  usePendingRun.setState({ pending: null });
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  useStore.setState({ notice: null, tabs: [], activeTab: initial.activeTab, vault: vaultWith([]) });
});

function renderSnippets() {
  return render(
    <WindowChrome mac>
      <SnippetsView />
      <PendingSnippetRun />
    </WindowChrome>,
  );
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.textContent?.includes(name)) as HTMLElement;
const cells = (name: string) => within(row(name)).getAllByRole("cell").map((cell) => cell.textContent);
const openedOn = () => useStore.getState().tabs.map((tab) => (tab.kind === "terminal" ? tab.panes[0].hostId : null));
/** The run tabs, by their names. */
const runTabs = () => useStore.getState().tabs.flatMap((tab) => (tab.kind === "run" ? [`${tab.title}, ${tab.hosts}`] : []));

describe("where a snippet runs", () => {
  it("is the current terminal, one host, several, or none left", () => {
    expect(runsOn(SNIPPETS[3], HOSTS)).toEqual({ kind: "current" });
    expect(runsOn(SNIPPETS[0], HOSTS)).toMatchObject({ kind: "host", host: { label: "db-primary" } });
    expect(runsOn(SNIPPETS[1], HOSTS)).toEqual({ kind: "hosts", count: 6 });
    // A deleted host no longer counts.
    expect(runsOn(SNIPPETS[1], HOSTS.filter((h) => h.label !== "web-02"))).toEqual({ kind: "hosts", count: 5 });
    expect(runsOn(SNIPPETS[0], [])).toEqual({ kind: "none" });
  });

  it("decides what Run does and what its button says", () => {
    expect(runPlan(SNIPPETS[3], HOSTS)).toEqual({ kind: "pick" });
    expect(runLabel(SNIPPETS[3], HOSTS)).toBe("Run…");
    const plan = runPlan(SNIPPETS[1], HOSTS);
    expect(plan.kind === "hosts" && plan.hosts.map((h) => h.label)).toEqual(["bastion", "db-primary", "web-01", "web-02", "staging-api", "staging-db"]);
    expect(runLabel(SNIPPETS[1], HOSTS)).toBe("Run on 6 Hosts");
    expect(runLabel(SNIPPETS[0], HOSTS)).toBe("Run on db-primary");
    expect(runPlan(SNIPPETS[0], [])).toEqual({ kind: "choose" });
    expect(runLabel(SNIPPETS[0], [])).toBe("Choose Hosts…");
  });

  it("keeps the chosen hosts in the order they were ticked", () => {
    expect(chosenHosts({ hostIds: [id("web-02"), "gone", id("bastion")] }, HOSTS).map((h) => h.label)).toEqual(["web-02", "bastion"]);
    expect(toggleHost(["a", "b"], "c", true)).toEqual(["a", "b", "c"]);
    expect(toggleHost(["a", "b", "c"], "b", false)).toEqual(["a", "c"]);
    expect(toggleHost(["a", "b"], "a", true)).toEqual(["b", "a"]);
  });

  it("lists the hosts group by group, then the ones in none", () => {
    expect(hostsInOrder(HOSTS, GROUPS).map((h) => h.label)).toEqual(["bastion", "db-primary", "web-01", "web-02", "staging-api", "staging-db", "nas"]);
    // A group that is gone leaves its hosts with the loose ones.
    expect(hostsInOrder(HOSTS, [GROUPS[1]]).map((h) => h.label)).toEqual(["staging-api", "staging-db", "nas", "bastion", "db-primary", "web-01", "web-02"]);
  });
});

describe("a snippet's last run", () => {
  it("reads as the mockup writes it", () => {
    expect(lastRunLine(SNIPPETS[1], HOSTS, NOW)).toBe("Last run today at 23:02 on 6 hosts");
    expect(lastRunLine(SNIPPETS[0], HOSTS, NOW)).toBe("Last run today at 22:58 on db-primary");
    expect(lastRunLine(snippet("x", { lastRunAt: at(103, 17, 20), lastRunHostIds: SIX.slice(0, 1) }), HOSTS, NOW)).toBe(
      "Last run yesterday at 17:20 on bastion",
    );
    expect(lastRunLine(SNIPPETS[2], HOSTS, NOW)).toBe("Last run 18 Nov on db-primary");
    expect(lastRunLine(SNIPPETS[3], HOSTS, NOW)).toBe("Last run 28 Nov in a local shell");
    expect(lastRunLine(snippet("never"), HOSTS, NOW)).toBe("Not run yet");
    // The one host it ran on is gone: it still ran on one.
    expect(lastRunLine(SNIPPETS[0], [], NOW)).toBe("Last run today at 22:58 on 1 host");
    // A clock that was ahead says the day rather than "just now".
    expect(lastRunLine(snippet("x", { lastRunAt: at(106, 8, 0), lastRunHostIds: [] }), HOSTS, NOW)).toBe("Last run 6 Dec in a local shell");
  });

  it("fills the column", () => {
    expect(lastRunCell(SNIPPETS[1], NOW)).toBe("Today, 23:02");
    expect(lastRunCell(snippet("x", { lastRunAt: at(103, 17, 20) }), NOW)).toBe("Yesterday, 17:20");
    expect(lastRunCell(snippet("x", { lastRunAt: at(104, 20, 15) }), NOW)).toBe("Today, 20:15");
    expect(lastRunCell(SNIPPETS[2], NOW)).toBe("18 Nov");
    expect(lastRunCell(snippet("never"), NOW)).toBe("Never");
  });

  it("says it in Russian with the right forms of the numbers", () => {
    applyLanguageSetting("ru");
    expect(lastRunLine(SNIPPETS[1], HOSTS, NOW)).toBe("Последний запуск сегодня в 23:02 на 6 хостах");
    const many = Array.from({ length: 21 }, (_, i) => `h${i}`);
    expect(lastRunLine(snippet("x", { lastRunAt: at(103, 7, 5), lastRunHostIds: many }), HOSTS, NOW)).toBe(
      "Последний запуск вчера в 07:05 на 21 хосте",
    );
    expect(lastRunLine(SNIPPETS[3], HOSTS, NOW)).toBe("Последний запуск 28 нояб. в локальной оболочке");
    expect(runLabel(SNIPPETS[1], HOSTS)).toBe("Выполнить на 6 хостах");
    expect(runLabel(SNIPPETS[0], HOSTS)).toBe("Выполнить на db-primary");
  });
});

describe("the Snippets screen", () => {
  it("has the mockup's columns, the asks-first mark and the inspector line", () => {
    renderSnippets();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Name", "Command", "Runs on", "Last run"]);
    expect(cells("Disk usage")).toEqual(["Disk usage", "df -h /", "6 hosts", "Today, 23:02"]);
    expect(cells("Active connections")).toEqual(["Active connections", "psql -c 'select count(*) from pg_stat_activity'", "db-primary", "Today, 22:58"]);
    expect(cells("Restart Postgres")).toEqual(["Restart Postgresasks first", "sudo systemctl restart postgresql@16-main", "db-primary", "18 Nov"]);
    expect(cells("Who is logged in")).toEqual(["Who is logged in", "w", "Current terminal", "28 Nov"]);

    fireEvent.mouseDown(row("Disk usage"));
    const inspector = screen.getByRole("complementary", { name: "Details of Disk usage" });
    expect(within(inspector).getByText("Last run today at 23:02 on 6 hosts")).toBeInTheDocument();
    expect(within(inspector).getByRole("button", { name: /Run on 6 Hosts/ })).toBeInTheDocument();
    expect(within(inspector).getByRole("button", { name: "Duplicate" })).toBeInTheDocument();
    expect(within(inspector).getByText("deploy@10.0.4.12:5022")).toBeInTheDocument();
  });

  it("runs the command on every chosen host at once in a run tab, and notes the run", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(SNIPPETS[1]);
    renderSnippets();
    fireEvent.mouseDown(row("Disk usage"));
    fireEvent.click(screen.getByRole("button", { name: /Run on 6 Hosts/ }));

    // No sessions open: one run tab, in front, with the command going to all six at once.
    expect(openedOn()).toEqual([null]);
    expect(runTabs()).toEqual(["Disk usage, 6"]);
    expect(useStore.getState().activeTab).toBe(useStore.getState().tabs[0].id);
    expect(execRuns).toEqual([{ hostIds: SIX, command: "df -h /" }]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Disk usage", SIX));
  });

  it("asks first when the snippet says so, and Cancel runs nothing", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(SNIPPETS[2]);
    renderSnippets();
    // Enter on the row is the same as the Run button.
    fireEvent.mouseDown(row("Restart Postgres"));
    fireEvent.keyDown(screen.getByRole("table", { name: "Snippets" }), { key: "Enter" });

    let question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });
    expect(within(question).getByText("sudo systemctl restart postgresql@16-main")).toBeInTheDocument();
    fireEvent.click(within(question).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useStore.getState().tabs).toEqual([]);
    expect(execRuns).toEqual([]);
    expect(ran).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Run on db-primary/ }));
    question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });
    fireEvent.submit(question);
    expect(execRuns).toEqual([{ hostIds: [id("db-primary")], command: "sudo systemctl restart postgresql@16-main" }]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Restart Postgres", [id("db-primary")]));
  });

  it("asks once for a run on several hosts, and leaves out a host deleted while the question was up", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(SNIPPETS[1]);
    useStore.setState({ vault: vaultWith([{ ...SNIPPETS[1], askBeforeRunning: true }]) });
    renderSnippets();
    fireEvent.mouseDown(row("Disk usage"));
    fireEvent.click(screen.getByRole("button", { name: /Run on 6 Hosts/ }));
    const question = screen.getByRole("dialog", { name: "Run “Disk usage” on 6 hosts?" });
    // It says the command runs on each host, not that it is typed into a shell.
    expect(within(question).getByText(/will run on each host at once/)).toBeInTheDocument();
    act(() => useStore.setState({ vault: vaultWith([{ ...SNIPPETS[1], askBeforeRunning: true }], HOSTS.filter((h) => h.label !== "web-02")) }));
    fireEvent.submit(question);
    const five = SIX.filter((h) => h !== id("web-02"));
    // One question, one run.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(execRuns).toEqual([{ hostIds: five, command: "df -h /" }]);
    expect(runTabs()).toEqual(["Disk usage, 5"]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Disk usage", five));
  });

  it("asks where to run a snippet for the current terminal, then asks first if it should", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(SNIPPETS[3]);
    useStore.setState({ vault: vaultWith([{ ...SNIPPETS[3], askBeforeRunning: true }]) });
    renderSnippets();
    fireEvent.mouseDown(row("Who is logged in"));
    fireEvent.click(screen.getByRole("button", { name: /Run…/ }));

    const picker = screen.getByRole("dialog", { name: "Run “Who is logged in”" });
    fireEvent.mouseDown(within(picker).getByText("This Mac"));
    fireEvent.submit(picker);

    const question = screen.getByRole("dialog", { name: "Run “Who is logged in” in a local shell?" });
    fireEvent.submit(question);
    expect(openedOn()).toEqual([null]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Who is logged in", []));
  });

  it("opens the editor when none of the chosen hosts is left", () => {
    useStore.setState({ vault: vaultWith([SNIPPETS[0]], HOSTS.filter((h) => h.label !== "db-primary")) });
    renderSnippets();
    expect(cells("Active connections")[2]).toBe("No hosts");
    fireEvent.mouseDown(row("Active connections"));
    expect(screen.getByText(/None of the chosen hosts is left/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Choose Hosts…/ }));
    const sheet = screen.getByRole("dialog", { name: "Edit Active connections" });
    expect(within(sheet).getByRole("radio", { name: "Chosen hosts" })).toHaveAttribute("aria-checked", "true");
    expect(within(sheet).getByText("Tick at least one host.")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: /Save/ })).toBeDisabled();
    expect(openedOn()).toEqual([]);
  });

  it("duplicates a snippet through the editor, with its hosts and question", async () => {
    const save = vi.spyOn(api, "snippetSave").mockImplementation(async (input) => snippet(input.name, { ...input, id: "s-new" }));
    renderSnippets();
    fireEvent.mouseDown(row("Restart Postgres"));
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));

    const sheet = screen.getByRole("dialog", { name: "New Snippet" });
    expect(within(sheet).getByLabelText("Name")).toHaveValue("Restart Postgres copy");
    expect(within(sheet).getByRole("checkbox", { name: "Ask before running" })).toBeChecked();
    fireEvent.submit(sheet);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        id: undefined,
        name: "Restart Postgres copy",
        script: "sudo systemctl restart postgresql@16-main",
        runsOn: "chosenHosts",
        hostIds: [id("db-primary")],
        askBeforeRunning: true,
      }),
    );
  });
});

describe("the snippet sheet", () => {
  it("needs a host for Chosen hosts and sends them in the order ticked", async () => {
    const save = vi.spyOn(api, "snippetSave").mockImplementation(async (input) => snippet(input.name, { ...input, id: "s-new" }));
    const onSaved = vi.fn();
    render(<SnippetSheet snippet={null} onSaved={onSaved} onClose={vi.fn()} />);
    const sheet = screen.getByRole("dialog", { name: "New Snippet" });
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "Uptime" } });
    fireEvent.change(within(sheet).getByLabelText("Command"), { target: { value: "uptime" } });
    expect(within(sheet).getByRole("radio", { name: "Current terminal" })).toHaveAttribute("aria-checked", "true");
    expect(within(sheet).getByRole("button", { name: /Save/ })).toBeEnabled();

    fireEvent.click(within(sheet).getByRole("radio", { name: "Chosen hosts" }));
    const list = within(sheet).getByRole("group", { name: "Hosts to run on" });
    expect(within(list).getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      "Run on bastion",
      "Run on db-primary",
      "Run on web-01",
      "Run on web-02",
      "Run on staging-api",
      "Run on staging-db",
      "Run on nas",
    ]);
    expect(within(sheet).getByRole("button", { name: /Save/ })).toBeDisabled();
    expect(within(sheet).getByText("Tick at least one host.")).toBeInTheDocument();

    fireEvent.click(within(list).getByRole("checkbox", { name: "Run on web-02" }));
    fireEvent.click(within(list).getByRole("checkbox", { name: "Run on bastion" }));
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Ask before running" }));
    expect(within(sheet).getByText(/Chosen: 2 hosts/)).toBeInTheDocument();
    fireEvent.submit(sheet);

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith({
      id: undefined,
      name: "Uptime",
      script: "uptime",
      runsOn: "chosenHosts",
      hostIds: [id("web-02"), id("bastion")],
      askBeforeRunning: true,
    });
  });

  it("keeps the hosts while switching to the current terminal, and shows the core's refusal", async () => {
    vi.spyOn(api, "snippetSave").mockRejectedValue(coreError("snippetNoHosts", {}, "choose at least one host for the snippet to run on"));
    render(<SnippetSheet snippet={SNIPPETS[1]} onClose={vi.fn()} />);
    const sheet = screen.getByRole("dialog", { name: "Edit Disk usage" });
    fireEvent.click(within(sheet).getByRole("radio", { name: "Current terminal" }));
    expect(within(sheet).queryByRole("group", { name: "Hosts to run on" })).not.toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("radio", { name: "Chosen hosts" }));
    expect(within(sheet).getAllByRole("checkbox", { checked: true })).toHaveLength(6);

    await act(async () => {
      fireEvent.submit(sheet);
    });
    expect(within(sheet).getByRole("alert")).toHaveTextContent(/choose at least one host for the snippet to run on/i);
  });

  it("says there is nowhere to run without hosts", () => {
    useStore.setState({ vault: vaultWith(SNIPPETS, []) });
    render(<SnippetSheet snippet={null} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Chosen hosts" }));
    expect(screen.getByText("Add a host first: there is nowhere to run it yet.")).toBeInTheDocument();
  });
});

describe("the question before a run", () => {
  it("waits while the session is not open", () => {
    const onRun = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(<RunQuestion snippet={SNIPPETS[2]} hosts={["db-primary"]} blocked="The session is not open" onRun={onRun} onClose={onClose} />);
    const question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });
    expect(within(question).getByText("The session is not open")).toBeInTheDocument();
    expect(within(question).getByRole("button", { name: /Run/ })).toBeDisabled();
    fireEvent.submit(question);
    expect(onRun).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // The session is back: now it runs.
    rerender(<RunQuestion snippet={SNIPPETS[2]} hosts={["db-primary"]} blocked={null} onRun={onRun} onClose={onClose} />);
    fireEvent.submit(screen.getByRole("dialog"));
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names the hosts of a run on several, and a very long command scrolls", () => {
    const long = Array.from({ length: 400 }, (_, i) => `echo line ${i}`).join("\n");
    render(<RunQuestion snippet={{ ...SNIPPETS[1], script: long }} hosts={["bastion", "web-01", "web-02"]} onRun={vi.fn()} onClose={vi.fn()} />);
    const question = screen.getByRole("dialog", { name: "Run “Disk usage” on 3 hosts?" });
    expect(within(question).getByText("bastion, web-01 and web-02")).toBeInTheDocument();
    expect(within(question).getByLabelText("Command")).toHaveClass("max-h-[240px]", "overflow-auto");
    expect(within(question).getByRole("button", { name: /Run on 3 Hosts/ })).toBeEnabled();
  });
});

/** An open session on `label` (or a local shell), and what is typed into it. */
function openSessionOn(label: string | null) {
  const store = useStore.getState();
  store.openTerminal(label ? (HOSTS.find((h) => h.label === label) as Host) : null);
  const tab = useStore.getState().tabs.at(-1) as { id: string };
  store.updateTerminal(tab.id, { status: "open" });
  const typed: TerminalRequest[] = [];
  const stop = onTerminalRequest((request) => typed.push(request));
  return { tabId: tab.id, typed, stop, setStatus: (status: "open" | "closed") => act(() => useStore.getState().updateTerminal(tab.id, { status })) };
}

describe("the snippet panel in a terminal", () => {
  it("asks first for a snippet that says so, and waits while the session is down", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(SNIPPETS[2]);
    const session = openSessionOn("db-primary");
    const onSend = vi.fn();
    const panel = (enabled: boolean) => (
      <>
        <SnippetPanel tabId={session.tabId} enabled={enabled} onSend={onSend} />
        <PendingSnippetRun />
      </>
    );
    const { rerender } = render(panel(true));
    const list = screen.getByRole("listbox", { name: "Snippets" });

    // One that does not ask goes straight in, and the run is noted.
    fireEvent.mouseDown(within(list).getByText("Disk usage"));
    fireEvent.keyDown(list, { key: "Enter" });
    expect(session.typed).toEqual([{ tabId: session.tabId, kind: "type", script: "df -h /", run: true }]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Disk usage", [id("db-primary")]));

    fireEvent.mouseDown(within(list).getByText("Restart Postgres"));
    fireEvent.keyDown(list, { key: "Enter" });
    expect(session.typed).toHaveLength(1);
    const question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });

    // The connection drops while the question is up.
    session.setStatus("closed");
    rerender(panel(false));
    expect(within(question).getByText("The session is not open")).toBeInTheDocument();
    fireEvent.submit(question);
    expect(session.typed).toHaveLength(1);

    session.setStatus("open");
    rerender(panel(true));
    fireEvent.submit(question);
    expect(session.typed[1]).toEqual({ tabId: session.tabId, kind: "type", script: "sudo systemctl restart postgresql@16-main", run: true });
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Restart Postgres", [id("db-primary")]));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Paste is not a run: it types without Enter and is neither asked about nor noted.
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    expect(onSend).toHaveBeenCalledWith("sudo systemctl restart postgresql@16-main");
    expect(ran).toHaveBeenCalledTimes(2);
    session.stop();
  });

  it("asks about a local shell in its own words, and Cancel sends nothing", () => {
    const ran = vi.spyOn(api, "snippetRan");
    const session = openSessionOn(null);
    render(
      <>
        <SnippetPanel tabId={session.tabId} enabled onSend={vi.fn()} />
        <PendingSnippetRun />
      </>,
    );
    const list = screen.getByRole("listbox", { name: "Snippets" });
    fireEvent.doubleClick(within(list).getByText("Restart Postgres"));
    const question = screen.getByRole("dialog", { name: "Run “Restart Postgres” in a local shell?" });
    fireEvent.keyDown(question, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(session.typed).toEqual([]);
    expect(ran).not.toHaveBeenCalled();
    session.stop();
  });
});

describe("the Snippets table sorted by a header", () => {
  const names = () => columnText(0).map((text) => text.replace(/asks first$/i, ""));

  it("is by name to begin with", () => {
    renderSnippets();
    expect(names()).toEqual(["Active connections", "Disk usage", "Restart Postgres", "Who is logged in"]);
    expect(sortState()).toEqual({ Name: "ascending" });
  });

  it("sorts Last run by the time, not by the words, then goes back to by name", () => {
    renderSnippets();
    clickHeader("Last run");
    expect(names()).toEqual(["Restart Postgres", "Who is logged in", "Active connections", "Disk usage"]);
    expect(sortState()).toEqual({ "Last run": "ascending" });
    pressHeader("Last run", "Enter");
    expect(names()).toEqual(["Disk usage", "Active connections", "Who is logged in", "Restart Postgres"]);
    expect(sortState()).toEqual({ "Last run": "descending" });
    pressHeader("Last run", " ");
    expect(names()).toEqual(["Active connections", "Disk usage", "Restart Postgres", "Who is logged in"]);
    expect(sortState()).toEqual({ Name: "ascending" });
  });

  it("puts names in the order of the language spoken", () => {
    useStore.setState({ vault: vaultWith([snippet("server-2"), snippet("сервер"), snippet("server-10"), snippet("ёлка")]) });
    applyLanguageSetting("ru");
    renderSnippets();
    expect(names()).toEqual(["ёлка", "сервер", "server-2", "server-10"]);
    clickHeader("Имя");
    expect(names()).toEqual(["server-10", "server-2", "сервер", "ёлка"]);
    expect(sortState()).toEqual({ Имя: "descending" });
  });
});

describe("recipe editor and results", () => {
  it("edits parameter definitions and saves an ordered recipe for the checked host", async () => {
    const saved = snippet("Check service");
    const save = vi.spyOn(api, "snippetSave").mockResolvedValue(saved);
    const onSaved = vi.fn();
    render(<SnippetSheet snippet={null} onClose={vi.fn()} onSaved={onSaved} />);
    const sheet = screen.getByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: saved.name } });
    fireEvent.change(within(sheet).getByLabelText("Command"), { target: { value: "systemctl is-active '{{service}}'" } });
    fireEvent.change(within(sheet).getByLabelText("Default for service"), { target: { value: "nginx" } });
    fireEvent.change(within(sheet).getByLabelText("Hint for service"), { target: { value: "Unit name" } });
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Recipe" }));
    fireEvent.click(within(sheet).getByRole("checkbox", { name: /web-01/ }));
    fireEvent.change(within(sheet).getByLabelText("Step 2"), { target: { value: "uptime" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add Step" }));
    fireEvent.change(within(sheet).getByLabelText("Step 3"), { target: { value: "hostname" } });
    fireEvent.click(within(sheet).getAllByRole("checkbox", { name: "Run only where the previous step succeeded" })[1]);
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Move Up" })[1]);
    expect(within(sheet).getByLabelText("Step 2")).toHaveValue("hostname");
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Move Down" })[0]);
    expect(within(sheet).getByLabelText("Step 3")).toHaveValue("hostname");
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Move Up" })[1]);
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Remove Step" })[1]);
    fireEvent.submit(sheet);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      hostIds: [id("web-01")],
      runsOn: "chosenHosts",
      plan: { parameters: { service: { defaultValue: "nginx", hint: "Unit name" } }, steps: [{ script: "hostname", requiresSuccess: false }] },
    }));
  });

  it("opens another run and step in saved results without opening a connection", () => {
    const label = "web-01";
    const hostId = id(label);
    const saved = snippet("Check service", {
      recipeHistory: [
        { id: "new", startedAt: NOW, finishedAt: null, stopped: false, steps: [[{ hostId, label, state: "failed", exitCode: 3 }]] },
        { id: "old", startedAt: NOW - 60_000, finishedAt: NOW - 20_000, stopped: true, steps: [
          [{ hostId, label, state: "succeeded", exitCode: 0 }],
          [{ hostId, label, state: "stopped", exitCode: null, outputTail: "\x1b[32mwaiting\x1b[0m\n" }],
        ] },
      ],
    });
    const onRun = vi.fn();
    render(<SnippetDetails snippet={saved} hosts={HOSTS} onRun={onRun} onDuplicate={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByText("The recipe has no recorded finish yet.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Previous runs" }), { target: { value: "old" } });
    expect(screen.getByText("The recipe was stopped.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Step" }), { target: { value: "1" } });
    expect(screen.getByText("waiting")).toBeInTheDocument();
    expect(onRun).not.toHaveBeenCalled();
  });
});

describe("the context menu of a snippet", () => {
  const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

  it("opens on a right click with the inspector's actions, named as its run button is", () => {
    renderSnippets();
    fireEvent.contextMenu(row("Disk usage"), { clientX: 200, clientY: 120 });
    expect(row("Disk usage")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("menu", { name: "Disk usage" })).toBeInTheDocument();
    expect(items()).toEqual(["Run on 6 Hosts↵", "Edit…", "Duplicate", "Delete…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(runTabs()).toEqual([]);
  });

  it("runs, duplicates and deletes as the inspector does", () => {
    renderSnippets();
    fireEvent.contextMenu(row("Disk usage"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Run on 6 Hosts" }));
    expect(runTabs()).toEqual(["Disk usage, 6"]);
    expect(execRuns).toHaveLength(1);

    fireEvent.contextMenu(row("Who is logged in"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    // A copy opens in the sheet of a new snippet, as the inspector's Duplicate opens it.
    const copy = screen.getByRole("dialog");
    expect(within(copy).getByDisplayValue("w")).toBeInTheDocument();
    fireEvent.click(within(copy).getByRole("button", { name: /Cancel/ }));

    fireEvent.contextMenu(row("Restart Postgres"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Restart Postgres");
    expect(useStore.getState().vault.snippets).toHaveLength(4);
  });

  it("opens from the keyboard at the selected snippet", () => {
    renderSnippets();
    const list = screen.getByRole("table", { name: "Snippets" });
    fireEvent.mouseDown(row("Who is logged in"));
    fireEvent.keyDown(list, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Who is logged in" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Run…" })).toHaveFocus();
  });
});
