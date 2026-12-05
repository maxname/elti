// The run tab of a snippet run on several hosts (SnippetRun.dc.html): what
// the core says becomes rows, output and a summary; Run Again, Stop, Copy
// the results and Open Terminal do what they say.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type Channel, type CoreError, type Host, type RunEvent, type Snippet, type Vault, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { OUTPUT_BATCH_MS, OUTPUT_KEPT, applyRunEvent, lastLine, plainText, runEventSink, runTime, useRuns } from "../lib/runs";
import { confirmPendingRun, startSnippet, usePendingRun } from "../lib/snippetRun";
import { type RunTab, useStore } from "../lib/store";
import { clickHeader, header, pressHeader, sortState } from "../test/sorting";
import { PendingSnippetRun } from "./SnippetsView";
import { SnippetRunView } from "./SnippetRunView";

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

function host(label: string, address: string, color: string | null = null): Host {
  return {
    id: `h-${label}`,
    label,
    address,
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  };
}

// The hosts of the mockup, in the order they were chosen (not the table's).
const HOSTS = [
  host("web-02", "10.0.4.22", "green"),
  host("bastion", "10.0.0.2", "purple"),
  host("staging-db", "10.0.9.5", "pink"),
  host("db-primary", "10.0.4.12", "blue"),
  host("web-01", "10.0.4.21", "green"),
  host("staging-api", "10.0.9.4", "teal"),
];
const byLabel = (label: string) => HOSTS.find((h) => h.label === label) as Host;

const DISK: Snippet = {
  id: "s-disk",
  name: "Disk usage",
  script: "df -h /",
  runsOn: "chosenHosts",
  hostIds: HOSTS.map((h) => h.id),
  askBeforeRunning: false,
  lastRunAt: null,
  lastRunHostIds: [],
  updatedAt: 0,
};

const vaultWith = (snippets: Snippet[] = [DISK], hosts: Host[] = HOSTS): Vault => ({
  groups: [],
  hosts,
  keys: [],
  snippets,
  forwards: [],
  knownHosts: [],
});

const KEY_CHANGED: CoreError = {
  code: "hostKeyChanged",
  args: { host: "10.0.9.5", port: "22", expected: "SHA256:old", actual: "SHA256:new" },
  message: "the host key of 10.0.9.5:22 has changed",
};

const DF = "Filesystem      Size  Used Avail Use% Mounted on\n";

interface Started {
  run: string;
  hostIds: string[];
  command: string;
  events: Channel<RunEvent>;
}

const initial = useStore.getState();
let started: Started[];
let stopped: string[];

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  useStore.setState({ info: INFO, vault: vaultWith(), tabs: [], activeTab: initial.activeTab, notice: null });
  mockIPC(() => null);
  started = [];
  stopped = [];
  vi.spyOn(api, "vault").mockImplementation(async () => useStore.getState().vault);
  vi.spyOn(api, "snippetRan").mockResolvedValue(DISK);
  vi.spyOn(api, "execRun").mockImplementation(async (run, hostIds, command, events) => {
    started.push({ run, hostIds, command, events });
  });
  vi.spyOn(api, "execStop").mockImplementation(async (run) => {
    stopped.push(run);
  });
});

afterEach(() => {
  clearMocks();
  usePendingRun.setState({ pending: null });
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  useStore.setState({ notice: null, tabs: [], activeTab: initial.activeTab, vault: vaultWith([]) });
  useRuns.setState({ runs: {} });
});

/** The core speaks on the channel of the latest run. */
function say(...events: RunEvent[]) {
  const channel = started.at(-1)?.events;
  if (!channel) throw new Error("no run was started");
  act(() => {
    for (const event of events) channel.onmessage(event);
  });
}

function runTab(): RunTab {
  const tab = useStore.getState().tabs.find((t) => t.kind === "run");
  if (!tab || tab.kind !== "run") throw new Error("no run tab");
  return tab;
}

function renderRun() {
  return render(
    <WindowChrome mac>
      <RunTabView />
      <PendingSnippetRun />
    </WindowChrome>,
  );
}

/** The run tab as the window shows it, following the store. */
function RunTabView() {
  const tab = useStore((s) => s.tabs.find((t) => t.kind === "run"));
  return tab?.kind === "run" ? <SnippetRunView tab={tab} /> : null;
}

const table = () => screen.getByRole("table", { name: /Results by host|Итоги по хостам/ });
const row = (label: string) => within(table()).getAllByRole("row").find((r) => r.textContent?.includes(label)) as HTMLElement;
const cells = (label: string) => within(row(label)).getAllByRole("cell").map((cell) => cell.textContent);
const rowLabels = () =>
  within(table())
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[1].textContent);

/** The run of the mockup: five hosts print their disk, staging-db's key has changed. */
function runTheMockup() {
  startSnippet(DISK, { kind: "exec", hosts: HOSTS });
  renderRun();
  const times: Record<string, number> = { bastion: 410, "db-primary": 620, "staging-api": 830, "web-01": 480, "web-02": 470 };
  const lines: Record<string, string> = {
    bastion: "/dev/vda1        40G   12G   26G  32% /\n",
    "db-primary": "/dev/nvme0n1p2   98G   61G   33G  65% /\n",
    "staging-api": "/dev/sda1        80G   22G   55G  29% /\n",
    "web-01": "/dev/vda1        40G   36G  2.1G  95% /\n",
    "web-02": "/dev/vda1        40G   19G   19G  50% /\n",
  };
  say({ type: "finished", host: "h-staging-db", ms: 90, outcome: { kind: "notReached", error: KEY_CHANGED } });
  for (const [label, line] of Object.entries(lines)) {
    say(
      { type: "running", host: `h-${label}` },
      { type: "output", host: `h-${label}`, text: DF, reset: false },
      { type: "output", host: `h-${label}`, text: line, reset: false },
      { type: "finished", host: `h-${label}`, ms: times[label], outcome: { kind: "exited", exitCode: 0, signal: null, wantedInput: null } },
    );
  }
  say({ type: "done", ms: 830 });
}

describe("the run tab", () => {
  it("shows how the run went on each host, as the mockup does", () => {
    runTheMockup();
    expect(started).toHaveLength(1);
    expect(started[0].hostIds).toEqual(HOSTS.map((h) => h.id));
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(runTab()).toMatchObject({ title: "Disk usage", hosts: 6 });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Disk usage");
    expect(screen.getByText("df -h /", { selector: "span" })).toBeInTheDocument();

    // By host name, as the arrow on Host says.
    expect(rowLabels()).toEqual(["bastion", "db-primary", "staging-api", "staging-db", "web-01", "web-02"]);
    expect(cells("bastion").slice(1)).toEqual(["bastion", "Done", "0", "0.41 s", "/dev/vda1        40G   12G   26G  32% /"]);
    expect(cells("staging-db").slice(1)).toEqual([
      "staging-db",
      "Not reached",
      "–",
      "0.09 s",
      "The host key has changed, so the command was not sent.",
    ]);
    for (const label of HOSTS.map((h) => h.label)) {
      expect(screen.getByRole("checkbox", { name: `Include ${label} in the next run` })).toBeChecked();
    }

    const footer = screen.getByRole("contentinfo");
    expect(footer).toHaveTextContent("5 succeeded");
    expect(footer).toHaveTextContent("1 not reached");
    expect(footer).toHaveTextContent(/Finished at \d\d:\d\d:\d\d/);
    expect(footer).toHaveTextContent("All hosts at once, 0.8 s");
  });

  it("shows the output of the selected host, and opens a terminal on it", () => {
    runTheMockup();
    // The first host the run was started with is selected to begin with.
    let log = screen.getByRole("log", { name: "Output from web-02" });
    expect(log).toHaveTextContent("deploy@web-02:~$ df -h /");
    expect(log).toHaveTextContent("/dev/vda1 40G 19G 19G 50% /");

    fireEvent.mouseDown(row("web-01"));
    log = screen.getByRole("log", { name: "Output from web-01" });
    expect(log).toHaveTextContent("Filesystem Size Used Avail Use% Mounted on");
    expect(screen.getByText("exit 0 in 0.48 s")).toBeInTheDocument();
    expect(screen.getByText("deploy@10.0.4.21")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open Terminal" }));
    const tabs = useStore.getState().tabs;
    expect(tabs.map((tab) => tab.kind)).toEqual(["run", "terminal"]);
    // A terminal of its own: nothing is typed into it.
    const terminal = tabs[1];
    expect(terminal.kind === "terminal" && terminal.panes.map((pane) => [pane.hostId, pane.initialInput])).toEqual([["h-web-01", null]]);
    expect(useStore.getState().activeTab).toBe(tabs[1].id);
  });

  it("offers to look at a changed key, and opening a terminal goes the usual way", () => {
    runTheMockup();
    fireEvent.mouseDown(row("staging-db"));
    const log = screen.getByRole("log", { name: "Output from staging-db" });
    expect(log).toHaveTextContent("The host key has changed, so the command was not sent.");
    expect(screen.getByText("not reached in 0.09 s")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show in Known Hosts" }));
    expect(useStore.getState().section).toBe("knownHosts");
    expect(useStore.getState().query).toBe("10.0.9.5");
  });

  it("runs again on the ticked hosts only, in the same tab, and keeps the others as rows", async () => {
    runTheMockup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Include staging-db in the next run" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Include web-02 in the next run" }));
    fireEvent.click(screen.getByRole("button", { name: "Run Again" }));

    expect(started).toHaveLength(2);
    expect([...started[1].hostIds].sort()).toEqual(["h-bastion", "h-db-primary", "h-staging-api", "h-web-01"]);
    expect(started[1].run).not.toBe(started[0].run);
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(runTab().hosts).toBe(4);
    expect(cells("staging-db").slice(2)).toEqual(["Left out", "", "", "Left out of this run. Tick it to include it in the next one."]);
    expect(cells("bastion").slice(2)).toEqual(["Connecting…", "", "", ""]);
    expect(screen.getByRole("contentinfo")).toHaveTextContent("Running on 4 hosts…");
    expect(screen.getByRole("contentinfo")).toHaveTextContent("0 of 4 done");
    // While it runs, Run Again gives way to Stop.
    expect(screen.queryByRole("button", { name: "Run Again" })).not.toBeInTheDocument();
    await waitFor(() => expect(api.snippetRan).toHaveBeenLastCalledWith("s-disk", started[1].hostIds));

    // Late news of the run before is not taken for this one.
    act(() => applyRunEvent(runTab().id, started[0].run, { type: "finished", host: "h-bastion", ms: 1, outcome: { kind: "exited", exitCode: 9, signal: null, wantedInput: null } }));
    expect(cells("bastion")[2]).toBe("Connecting…");
  });

  it("asks once before running again when the snippet says so", () => {
    useStore.setState({ vault: vaultWith([{ ...DISK, askBeforeRunning: true }]) });
    startSnippet({ ...DISK, askBeforeRunning: true }, { kind: "exec", hosts: HOSTS });
    renderRun();
    expect(screen.getByRole("dialog", { name: "Run “Disk usage” on 6 hosts?" })).toBeInTheDocument();
    act(() => confirmPendingRun());
    say({ type: "done", ms: 10 });
    fireEvent.click(screen.getByRole("button", { name: "Run Again" }));
    const question = screen.getByRole("dialog", { name: "Run “Disk usage” on 6 hosts?" });
    expect(started).toHaveLength(1);
    fireEvent.submit(question);
    expect(started).toHaveLength(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("cannot run again with nothing ticked, or once the snippet is deleted", () => {
    runTheMockup();
    for (const label of HOSTS.map((h) => h.label)) {
      fireEvent.click(screen.getByRole("checkbox", { name: `Include ${label} in the next run` }));
    }
    expect(screen.getByRole("button", { name: "Run Again" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Include web-01 in the next run" }));
    expect(screen.getByRole("button", { name: "Run Again" })).toBeEnabled();
    act(() => useStore.setState({ vault: vaultWith([]) }));
    expect(screen.getByRole("button", { name: "Run Again" })).toBeDisabled();
  });

  it("stops the run, and stops it too when its tab closes", () => {
    startSnippet(DISK, { kind: "exec", hosts: HOSTS });
    renderRun();
    say(
      { type: "running", host: "h-web-01" },
      { type: "output", host: "h-web-01", text: "started\n", reset: false },
    );
    fireEvent.mouseDown(row("web-01"));
    expect(cells("web-01")[2]).toBe("Running…");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stopped).toEqual([started[0].run]);
    expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
    expect(screen.getByRole("contentinfo")).toHaveTextContent("Stopping…");

    say({ type: "finished", host: "h-web-01", ms: 2500, outcome: { kind: "stopped", sent: true } });
    for (const h of HOSTS.filter((h) => h.label !== "web-01")) {
      say({ type: "finished", host: h.id, ms: 2500, outcome: { kind: "stopped", sent: false } });
    }
    say({ type: "done", ms: 2500 });
    expect(cells("web-01").slice(2)).toEqual(["Stopped", "–", "2.50 s", "started"]);
    expect(cells("bastion")[5]).toBe("Stopped before the command was sent.");
    expect(screen.getByRole("log", { name: "Output from web-01" })).toHaveTextContent(
      "Stopped while it ran: the command may still be running on the host.",
    );
    expect(screen.getByRole("contentinfo")).toHaveTextContent("6 stopped");

    // A new run, then its tab closes while it goes on.
    fireEvent.click(screen.getByRole("button", { name: "Run Again" }));
    act(() => useStore.getState().closeTab(runTab().id));
    expect(stopped).toEqual([started[0].run, started[1].run]);
    expect(useRuns.getState().runs).toEqual({});
  });

  it("says why when the run cannot start at all", async () => {
    vi.spyOn(api, "execRun").mockRejectedValue({ code: "locked", args: {}, message: "the vault is locked" });
    startSnippet(DISK, { kind: "exec", hosts: [byLabel("web-01")] });
    renderRun();
    await waitFor(() => expect(cells("web-01")[2]).toBe("Not reached"));
    expect(cells("web-01")[5]).toBe("The vault is locked, so the command was not sent.");
    expect(screen.getByRole("button", { name: "Run Again" })).toBeEnabled();
  });

  it("copies the results as a table", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    runTheMockup();
    fireEvent.click(screen.getByRole("button", { name: "Copy the results" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    const lines = text.split("\n");
    expect(lines[0]).toBe("Disk usage: df -h /");
    expect(lines[2]).toBe("Host\tResult\tExit\tTime\tLast line of output");
    expect(lines[3]).toBe("bastion\tDone\t0\t0.41 s\t/dev/vda1        40G   12G   26G  32% /");
    expect(lines[6]).toBe("staging-db\tNot reached\t–\t0.09 s\tThe host key has changed, so the command was not sent.");
    expect(lines.at(-2)).toMatch(/^5 succeeded · 1 not reached · Finished at \d\d:\d\d:\d\d$/);
    await waitFor(() => expect(useStore.getState().notice?.text).toBe("The results were copied."));
  });

  it("tells failures apart: an exit code, a signal, a lost connection, no output", () => {
    const four = ["web-01", "web-02", "bastion", "db-primary"].map(byLabel);
    startSnippet(DISK, { kind: "exec", hosts: four });
    renderRun();
    say(
      { type: "running", host: "h-web-01" },
      { type: "output", host: "h-web-01", text: "df: /: No such file or directory\n", reset: false },
      { type: "finished", host: "h-web-01", ms: 300, outcome: { kind: "exited", exitCode: 1, signal: null, wantedInput: null } },
      { type: "finished", host: "h-web-02", ms: 61_500, outcome: { kind: "exited", exitCode: null, signal: "TERM", wantedInput: null } },
      {
        type: "finished",
        host: "h-bastion",
        ms: 900,
        outcome: { kind: "failed", error: { code: "commandConnectionLost", args: { target: "deploy@10.0.0.2:22" }, message: "lost" } },
      },
      { type: "finished", host: "h-db-primary", ms: 12_345, outcome: { kind: "exited", exitCode: 0, signal: null, wantedInput: null } },
      { type: "done", ms: 61_500 },
    );
    expect(cells("web-01").slice(2)).toEqual(["Failed", "1", "0.30 s", "df: /: No such file or directory"]);
    expect(cells("web-02").slice(2)).toEqual(["Failed", "TERM", "1 min 01 s", "Ended by the TERM signal."]);
    expect(cells("bastion").slice(2, 3)).toEqual(["Failed"]);
    expect(cells("bastion")[5]).toBe("The connection to deploy@10.0.0.2:22 was lost before the command finished.");
    expect(cells("db-primary").slice(2)).toEqual(["Done", "0", "12.3 s", "No output."]);
    const footer = screen.getByRole("contentinfo");
    expect(footer).toHaveTextContent("1 succeeded");
    expect(footer).toHaveTextContent("3 failed");
  });

  it("says in plain words when a command wanted input it could not get, with Open Terminal on the row", async () => {
    const three = ["web-01", "web-02", "bastion"].map(byLabel);
    startSnippet(DISK, { kind: "exec", hosts: three });
    renderRun();
    say(
      { type: "running", host: "h-web-01" },
      { type: "output", host: "h-web-01", text: "[sudo] password for deploy: \nsudo: no password was provided\nsudo: a password is required\n", reset: false },
      { type: "finished", host: "h-web-01", ms: 300, outcome: { kind: "exited", exitCode: 1, signal: null, wantedInput: "password" } },
      { type: "running", host: "h-web-02" },
      { type: "output", host: "h-web-02", text: "the input device is not a TTY\n", reset: false },
      { type: "finished", host: "h-web-02", ms: 200, outcome: { kind: "exited", exitCode: 1, signal: null, wantedInput: "terminal" } },
      { type: "running", host: "h-bastion" },
      { type: "output", host: "h-bastion", text: "Continue? [y/N] ", reset: false },
    );
    expect(cells("web-01").slice(2)).toEqual([
      "Failed",
      "1",
      "0.30 s",
      "It wanted a password, which a run cannot type. Run the command in a terminal.Open Terminal",
    ]);
    expect(cells("web-02")[5]).toBe("It wanted a terminal to ask its question on. Run the command in a terminal.Open Terminal");
    // Nothing has said it waits yet: the question is just the last line (once the output's batch is in).
    await waitFor(() => expect(cells("bastion").slice(2)).toEqual(["Running…", "", "", "Continue? [y/N]"]));

    // The core says the output has stood still on the question.
    say({ type: "waiting", host: "h-bastion" });
    expect(cells("bastion")[2]).toBe("Needs input");
    expect(cells("bastion")[5]).toBe("It seems to be waiting for an answer, which a run cannot give. Stop it, or run it in a terminal.Open Terminal");
    expect(screen.getByRole("contentinfo")).toHaveTextContent("2 of 3 done");

    // Open Terminal on the row opens a terminal on that host.
    fireEvent.click(within(row("web-01")).getByRole("button", { name: "Open Terminal" }));
    const terminal = useStore.getState().tabs.at(-1);
    expect(terminal?.kind === "terminal" && terminal.panes.map((pane) => pane.hostId)).toEqual(["h-web-01"]);

    // The output pane says the same under what the command wrote.
    act(() => useStore.getState().activate(runTab().id));
    fireEvent.mouseDown(row("web-01"));
    const log = screen.getByRole("log", { name: "Output from web-01" });
    expect(log).toHaveTextContent("sudo: a password is required");
    expect(log).toHaveTextContent("It wanted a password, which a run cannot type.");

    // More output: it was not waiting after all.
    say({ type: "output", host: "h-bastion", text: "n\nskipped\n", reset: false });
    await waitFor(() => expect(cells("bastion").slice(2)).toEqual(["Running…", "", "", "skipped"]));
    // Waiting again, then stopped: the row keeps saying why it may have hung.
    say(
      { type: "output", host: "h-bastion", text: "Password: ", reset: false },
      { type: "waiting", host: "h-bastion" },
      { type: "finished", host: "h-bastion", ms: 9000, outcome: { kind: "stopped", sent: true } },
      { type: "done", ms: 9000 },
    );
    expect(cells("bastion").slice(2, 3)).toEqual(["Stopped"]);
    expect(cells("bastion")[5]).toBe("Stopped while it seemed to wait for an answer. Run the command in a terminal.Open Terminal");
  });

  it("says it in Russian too", () => {
    applyLanguageSetting("ru");
    startSnippet(DISK, { kind: "exec", hosts: [byLabel("web-01"), byLabel("web-02")] });
    renderRun();
    say(
      { type: "finished", host: "h-web-01", ms: 300, outcome: { kind: "exited", exitCode: 1, signal: null, wantedInput: "password" } },
      { type: "running", host: "h-web-02" },
      { type: "output", host: "h-web-02", text: "Пароль: ", reset: false },
      { type: "waiting", host: "h-web-02" },
    );
    expect(cells("web-01")[5]).toBe("Команда попросила пароль, а без терминала его не ввести. Выполните её в терминале.Открыть терминал");
    expect(cells("web-02")[2]).toBe("Ждёт ввода");
    expect(cells("web-02")[5]).toBe("Похоже, команда ждёт ответа, а здесь его не дать. Остановите её или выполните в терминале.Открыть терминал");
  });

  it("speaks Russian", () => {
    applyLanguageSetting("ru");
    runTheMockup();
    expect(cells("staging-db").slice(2)).toEqual(["Нет связи", "–", "0,09 с", "Ключ хоста изменился, поэтому команда не отправлена."]);
    const footer = screen.getByRole("contentinfo");
    expect(footer).toHaveTextContent("Успешно: 5");
    expect(footer).toHaveTextContent("Без связи: 1");
    expect(footer).toHaveTextContent("Все хосты сразу, 0,8 с");
    expect(screen.getByRole("checkbox", { name: "Включить web-01 в следующий запуск" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Запустить снова" })).toBeInTheDocument();
  });
});

describe("the output", () => {
  it("drops escape sequences and keeps what a carriage return wrote last", () => {
    expect(plainText("\x1b[1;32mok\x1b[0m\nprogress 10%\rprogress 100%\n")).toBe("ok\nprogress 100%\n");
    expect(plainText("\x1b]0;title\x07done")).toBe("done");
    expect(plainText("abcdef\rXY")).toBe("XYcdef");
  });

  it("finds the last line with something on it", () => {
    expect(lastLine("")).toBe("");
    expect(lastLine("\n\n  \n")).toBe("");
    expect(lastLine("one\ntwo\n\n")).toBe("two");
    expect(lastLine("one\ntwo")).toBe("two");
    expect(lastLine("50%\r100%\n")).toBe("100%");
    expect(lastLine("\x1b[31merror\x1b[0m\n")).toBe("error");
  });

  it("keeps the end of a long output, and a reset takes the place of what came before", () => {
    startSnippet(DISK, { kind: "exec", hosts: [byLabel("web-01")] });
    const tabId = runTab().id;
    const runId = started[0].run;
    const output = () => useRuns.getState().runs[tabId].hosts[0].output;
    const chunk = "x".repeat(100_000);
    act(() => {
      for (let i = 0; i < 5; i += 1) applyRunEvent(tabId, runId, { type: "output", host: "h-web-01", text: chunk, reset: false });
    });
    expect(output().length).toBeLessThanOrEqual(OUTPUT_KEPT * 1.25);
    expect(output().length).toBeGreaterThanOrEqual(OUTPUT_KEPT);
    act(() => applyRunEvent(tabId, runId, { type: "output", host: "h-web-01", text: "tail\n", reset: true }));
    expect(output()).toBe("tail\n");
  });

  it("takes output in a batch at a time, and anything else at once in order", () => {
    vi.useFakeTimers();
    try {
      startSnippet(DISK, { kind: "exec", hosts: [byLabel("web-01"), byLabel("web-02")] });
      const tabId = runTab().id;
      const sink = runEventSink(tabId, started[0].run);
      let changes = 0;
      const stop = useRuns.subscribe(() => {
        changes += 1;
      });
      const row = (label: string) => useRuns.getState().runs[tabId].hosts.find((h) => h.host.label === label);
      for (let i = 0; i < 20; i += 1) {
        sink({ type: "output", host: "h-web-01", text: `a${i}\n`, reset: false });
        sink({ type: "output", host: "h-web-02", text: `b${i}\n`, reset: false });
      }
      expect(changes).toBe(0);
      vi.advanceTimersByTime(OUTPUT_BATCH_MS);
      expect(changes).toBe(1);
      expect(row("web-01")?.output).toBe(Array.from({ length: 20 }, (_, i) => `a${i}\n`).join(""));

      // Output still waiting goes in before the host is said to be done.
      sink({ type: "output", host: "h-web-02", text: "last\n", reset: false });
      sink({ type: "finished", host: "h-web-02", ms: 5, outcome: { kind: "exited", exitCode: 0, signal: null, wantedInput: null } });
      expect(changes).toBe(2);
      expect(row("web-02")?.output.endsWith("b19\nlast\n")).toBe(true);
      expect(row("web-02")?.state).toBe("finished");
      vi.advanceTimersByTime(OUTPUT_BATCH_MS);
      expect(changes).toBe(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads times the way the mockup does", () => {
    expect(runTime(410)).toBe("0.41 s");
    expect(runTime(830, 1)).toBe("0.8 s");
    expect(runTime(12_345)).toBe("12.3 s");
    expect(runTime(125_000)).toBe("2 min 05 s");
  });
});

describe("the results sorted by a header", () => {
  it("sorts Time as a duration, then turns it around, then goes back to by host", () => {
    runTheMockup();
    expect(sortState(table())).toEqual({ Host: "ascending" });
    clickHeader("Time", table());
    expect(rowLabels()).toEqual(["staging-db", "bastion", "web-02", "web-01", "db-primary", "staging-api"]);
    expect(sortState(table())).toEqual({ Time: "ascending" });
    pressHeader("Time", "Enter", table());
    expect(rowLabels()).toEqual(["staging-api", "db-primary", "web-01", "web-02", "bastion", "staging-db"]);
    expect(sortState(table())).toEqual({ Time: "descending" });
    pressHeader("Time", " ", table());
    expect(rowLabels()).toEqual(["bastion", "db-primary", "staging-api", "staging-db", "web-01", "web-02"]);
    expect(sortState(table())).toEqual({ Host: "ascending" });
  });

  it("puts what went wrong first by Result, the rest by host", () => {
    runTheMockup();
    clickHeader("Result", table());
    expect(rowLabels()).toEqual(["staging-db", "bastion", "db-primary", "staging-api", "web-01", "web-02"]);
  });

  it("keeps the selected host selected while the rows move", () => {
    runTheMockup();
    fireEvent.mouseDown(row("web-01"));
    clickHeader("Time", table());
    expect(row("web-01")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("log", { name: "Output from web-01" })).toBeInTheDocument();
  });

  it("has no button on the column of boxes", () => {
    runTheMockup();
    expect(within(header("Run", table())).queryByRole("button")).toBeNull();
  });
});
