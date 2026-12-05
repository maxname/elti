// The one run path for snippets, and the command palette as one of its entry
// points (the Snippets screen and the terminal's snippet panel are tested in
// src/views/SnippetsView.test.tsx).

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { Palette } from "../components/Palette";
import { PendingSnippetRun } from "../views/SnippetsView";
import { type AppInfo, type Host, type Snippet, type Vault, api } from "./api";
import { applyLanguageSetting } from "./i18n";
import { useRuns } from "./runs";
import { cancelPendingRun, confirmPendingRun, startSnippet, usePendingRun } from "./snippetRun";
import { useStore } from "./store";
import { type TerminalRequest, onTerminalRequest } from "./terminalRequests";

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

function host(label: string, address: string): Host {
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
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  };
}

function snippet(name: string, script: string, patch: Partial<Snippet> = {}): Snippet {
  return {
    id: `s-${name}`,
    name,
    script,
    runsOn: "currentTerminal",
    hostIds: [],
    askBeforeRunning: false,
    lastRunAt: null,
    lastRunHostIds: [],
    updatedAt: 0,
    ...patch,
  };
}

const DB = host("db-primary", "10.0.4.12");
const WEB = host("web-01", "10.0.4.21");
const DISK = snippet("Disk usage", "df -h /");
const RESTART = snippet("Restart Postgres", "sudo systemctl restart postgresql@16-main", { askBeforeRunning: true });

const vaultWith = (snippets: Snippet[] = [DISK, RESTART], hosts: Host[] = [DB, WEB]): Vault => ({
  groups: [],
  hosts,
  keys: [],
  snippets,
  forwards: [],
  knownHosts: [],
});

const initial = useStore.getState();
let typed: TerminalRequest[];
let stop: () => void;

beforeEach(() => {
  // jsdom lays nothing out, so it has no scrolling; the palette keeps its selected row in sight.
  Element.prototype.scrollIntoView ??= () => {};
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  useStore.setState({ info: INFO, vault: vaultWith(), tabs: [], activeTab: initial.activeTab, paletteOpen: false });
  vi.spyOn(api, "vault").mockImplementation(async () => useStore.getState().vault);
  typed = [];
  stop = onTerminalRequest((request) => typed.push(request));
});

afterEach(() => {
  stop();
  usePendingRun.setState({ pending: null });
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  useStore.setState({ notice: null, tabs: [], activeTab: initial.activeTab, paletteOpen: false, vault: vaultWith([]) });
});

/** An open session on `on` (or a local shell), in front. */
function openSession(on: Host | null): string {
  const store = useStore.getState();
  store.openTerminal(on);
  const id = useStore.getState().tabs.at(-1)?.id as string;
  store.updateTerminal(id, { status: "open" });
  return id;
}

const opened = () => useStore.getState().tabs.map((tab) => (tab.kind === "terminal" ? tab.panes[0].hostId : null));

describe("the run path", () => {
  it("runs a snippet that does not ask at once, and notes it", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(DISK);
    const tabId = openSession(DB);
    startSnippet(DISK, { kind: "session", tabId });
    expect(usePendingRun.getState().pending).toBeNull();
    expect(typed).toEqual([{ tabId, kind: "type", script: "df -h /", run: true }]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Disk usage", ["h-db-primary"]));
  });

  it("holds a snippet that asks until Run, and Cancel runs nothing", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(RESTART);
    const tabId = openSession(null);

    startSnippet(RESTART, { kind: "session", tabId });
    expect(usePendingRun.getState().pending?.snippet.id).toBe("s-Restart Postgres");
    expect(typed).toEqual([]);
    cancelPendingRun();
    expect(usePendingRun.getState().pending).toBeNull();
    confirmPendingRun();
    expect(typed).toEqual([]);
    expect(ran).not.toHaveBeenCalled();

    startSnippet(RESTART, { kind: "session", tabId });
    confirmPendingRun();
    expect(typed).toEqual([{ tabId, kind: "type", script: RESTART.script, run: true }]);
    // A local shell has no host.
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Restart Postgres", []));
  });

  it("takes what has changed while the question was up", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(RESTART);
    const tabId = openSession(DB);

    // The session closed: nothing is typed, nothing noted.
    startSnippet(RESTART, { kind: "session", tabId });
    useStore.getState().updateTerminal(tabId, { status: "closed" });
    confirmPendingRun();
    expect(typed).toEqual([]);

    // The snippet was edited: the saved command runs.
    useStore.getState().updateTerminal(tabId, { status: "open" });
    startSnippet(RESTART, { kind: "session", tabId });
    useStore.setState({ vault: vaultWith([DISK, { ...RESTART, script: "sudo systemctl reload postgresql@16-main" }]) });
    confirmPendingRun();
    expect(typed).toEqual([{ tabId, kind: "type", script: "sudo systemctl reload postgresql@16-main", run: true }]);

    // A host was deleted: the rest still run; with none left, nothing does.
    startSnippet(RESTART, { kind: "hosts", hosts: [DB, WEB] });
    useStore.setState({ vault: vaultWith([DISK, RESTART], [WEB]) });
    confirmPendingRun();
    expect(opened()).toEqual(["h-db-primary", "h-web-01"]);
    startSnippet(RESTART, { kind: "hosts", hosts: [DB] });
    confirmPendingRun();
    expect(opened()).toEqual(["h-db-primary", "h-web-01"]);
    await waitFor(() => expect(ran).toHaveBeenLastCalledWith("s-Restart Postgres", ["h-web-01"]));
    expect(ran).toHaveBeenCalledTimes(2);
  });

  it("opens a local shell and new sessions, and notes where", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(DISK);
    startSnippet(DISK, { kind: "local" });
    startSnippet(DISK, { kind: "hosts", hosts: [DB, WEB] });
    expect(opened()).toEqual([null, "h-db-primary", "h-web-01"]);
    expect(useStore.getState().tabs.every((tab) => tab.kind === "terminal" && tab.panes[0].initialInput === "df -h /")).toBe(true);
    await waitFor(() => expect(ran).toHaveBeenCalledTimes(2));
    expect(ran.mock.calls).toEqual([
      ["s-Disk usage", []],
      ["s-Disk usage", ["h-db-primary", "h-web-01"]],
    ]);
  });
});

describe("a run on several hosts at once", () => {
  let runs: { hostIds: string[]; command: string }[];

  beforeEach(() => {
    mockIPC(() => null);
    runs = [];
    vi.spyOn(api, "execRun").mockImplementation(async (_run, hostIds, command) => {
      runs.push({ hostIds, command });
    });
  });

  afterEach(() => clearMocks());

  it("asks once for all the hosts, runs in one tab, and is noted", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(RESTART);
    startSnippet(RESTART, { kind: "exec", hosts: [DB, WEB] });
    expect(usePendingRun.getState().pending?.target).toEqual({ kind: "exec", hosts: [DB, WEB] });
    expect(runs).toEqual([]);
    confirmPendingRun();
    expect(usePendingRun.getState().pending).toBeNull();
    expect(runs).toEqual([{ hostIds: ["h-db-primary", "h-web-01"], command: RESTART.script }]);
    // One tab for the run, no sessions, nothing typed anywhere.
    expect(useStore.getState().tabs.map((tab) => tab.kind)).toEqual(["run"]);
    expect(typed).toEqual([]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Restart Postgres", ["h-db-primary", "h-web-01"]));
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("runs again in the same tab, and nowhere once every host is gone", async () => {
    vi.spyOn(api, "snippetRan").mockResolvedValue(DISK);
    startSnippet(DISK, { kind: "exec", hosts: [DB, WEB] });
    const tabId = useStore.getState().tabs[0].id;
    startSnippet(DISK, { kind: "exec", hosts: [WEB], tabId });
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(useStore.getState().tabs[0]).toMatchObject({ kind: "run", title: "Disk usage", hosts: 1 });
    expect(runs.map((run) => run.hostIds)).toEqual([["h-db-primary", "h-web-01"], ["h-web-01"]]);

    // A tab that was closed meanwhile gives way to a new one.
    act(() => useStore.getState().closeTab(tabId));
    startSnippet(DISK, { kind: "exec", hosts: [DB], tabId });
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(useStore.getState().tabs[0].id).not.toBe(tabId);

    useStore.setState({ vault: vaultWith([DISK], []) });
    startSnippet(DISK, { kind: "exec", hosts: [DB, WEB] });
    expect(runs).toHaveLength(3);
  });
});

describe("a snippet from the command palette", () => {
  function openPalette(query: string) {
    act(() => useStore.getState().setPaletteOpen(true));
    const field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: query } });
    return field;
  }

  function renderWindow() {
    return render(
      <WindowChrome mac>
        <Palette />
        <PendingSnippetRun />
      </WindowChrome>,
    );
  }

  it("runs at once in the session in front and is noted", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(DISK);
    const tabId = openSession(DB);
    renderWindow();
    fireEvent.keyDown(openPalette("Disk usage"), { key: "Enter" });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(typed).toEqual([{ tabId, kind: "type", script: "df -h /", run: true }]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Disk usage", ["h-db-primary"]));
  });

  it("asks first when the snippet says so, and Cancel types nothing", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(RESTART);
    const tabId = openSession(DB);
    renderWindow();

    fireEvent.keyDown(openPalette("Restart"), { key: "Enter" });
    let question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });
    expect(within(question).getByText(RESTART.script)).toBeInTheDocument();
    fireEvent.click(within(question).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(typed).toEqual([]);
    expect(ran).not.toHaveBeenCalled();

    fireEvent.keyDown(openPalette("Restart"), { key: "Enter" });
    question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });
    fireEvent.submit(question);
    expect(typed).toEqual([{ tabId, kind: "type", script: RESTART.script, run: true }]);
    await waitFor(() => expect(ran).toHaveBeenCalledWith("s-Restart Postgres", ["h-db-primary"]));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("waits while the session is down, in its own words for a local shell", () => {
    const tabId = openSession(null);
    renderWindow();
    fireEvent.keyDown(openPalette("Restart"), { key: "Enter" });
    const question = screen.getByRole("dialog", { name: "Run “Restart Postgres” in a local shell?" });

    act(() => useStore.getState().updateTerminal(tabId, { status: "closed" }));
    expect(within(question).getByText("The session is not open")).toBeInTheDocument();
    expect(within(question).getByRole("button", { name: /Run/ })).toBeDisabled();
    fireEvent.submit(question);
    expect(typed).toEqual([]);

    act(() => useStore.getState().updateTerminal(tabId, { status: "open" }));
    fireEvent.submit(question);
    expect(typed).toEqual([{ tabId, kind: "type", script: RESTART.script, run: true }]);
  });

  it("shows the command as it will run when the snippet is edited, and runs nothing once it is deleted", async () => {
    const ran = vi.spyOn(api, "snippetRan").mockResolvedValue(RESTART);
    const tabId = openSession(DB);
    renderWindow();
    fireEvent.keyDown(openPalette("Restart"), { key: "Enter" });
    const question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });

    const edited = { ...RESTART, script: "sudo systemctl reload postgresql@16-main" };
    act(() => useStore.setState({ vault: vaultWith([DISK, edited]) }));
    expect(within(question).getByText(edited.script)).toBeInTheDocument();
    expect(within(question).queryByText(RESTART.script)).not.toBeInTheDocument();

    act(() => useStore.setState({ vault: vaultWith([DISK]) }));
    expect(within(question).getByText("This snippet was deleted.")).toBeInTheDocument();
    expect(within(question).getByRole("button", { name: /Run/ })).toBeDisabled();
    fireEvent.submit(question);
    // Confirmed anyway (it cannot be from the sheet): still nothing.
    act(() => confirmPendingRun());
    expect(typed).toEqual([]);
    expect(ran).not.toHaveBeenCalled();
    expect(tabId).toBeTruthy();
  });

  it("still names the host when its tab is closed while the question is up", () => {
    const tabId = openSession(DB);
    renderWindow();
    fireEvent.keyDown(openPalette("Restart"), { key: "Enter" });
    act(() => useStore.getState().closeTab(tabId));
    const question = screen.getByRole("dialog", { name: "Run “Restart Postgres” on db-primary?" });
    expect(within(question).getByText("The session is not open")).toBeInTheDocument();
    expect(within(question).getByRole("button", { name: /Run/ })).toBeDisabled();
    act(() => confirmPendingRun());
    expect(typed).toEqual([]);
  });

  it("pastes without asking and without noting a run", () => {
    const ran = vi.spyOn(api, "snippetRan");
    const tabId = openSession(DB);
    renderWindow();
    fireEvent.keyDown(openPalette("Restart"), { key: "Enter", metaKey: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(typed).toEqual([{ tabId, kind: "type", script: RESTART.script, run: false }]);
    expect(ran).not.toHaveBeenCalled();
  });
});

describe("every way a snippet runs", () => {
  const SOURCES = import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;

  it("goes through the run path, so none can skip the question or the note", () => {
    // Typing a snippet with Enter, opening a session to run one, noting a run:
    // only src/lib/snippetRun.ts does these. api.ts only declares the call.
    const by = (pattern: RegExp) =>
      Object.entries(SOURCES)
        .filter(([file, source]) => file !== "/src/lib/api.ts" && pattern.test(source))
        .map(([file]) => file)
        .sort();
    expect(Object.keys(SOURCES).length).toBeGreaterThan(20);
    expect(by(/\bsnippetRan\(/)).toEqual(["/src/lib/snippetRun.ts"]);
    expect(by(/kind: "type",[^}]*run: true/)).toEqual(["/src/lib/snippetRun.ts"]);
    expect(by(/openTerminal\([^)]+(?:\.script|, script)\)/)).toEqual(["/src/lib/snippetRun.ts"]);
    // A run on several hosts at once starts only from the run path (runs.ts
    // keeps it, and alone sends the command to the core).
    expect(by(/\bbeginRun\(/)).toEqual(["/src/lib/runs.ts", "/src/lib/snippetRun.ts"]);
    expect(by(/\bexecRun\(/)).toEqual(["/src/lib/runs.ts"]);
    expect(by(/\brecipeRun\(/)).toEqual(["/src/lib/runs.ts"]);
    expect(by(/\bsnippetRanWithParameters\(/)).toEqual(["/src/lib/snippetRun.ts"]);
  });
});

describe("parameters and recipes", () => {
  const way = (plan: NonNullable<Snippet["plan"]>, patch: Partial<Snippet> = {}) => snippet("Roll out", "echo '{{service}}'", { plan, ...patch });
  beforeEach(() => mockIPC(() => null));
  afterEach(() => clearMocks());

  it("prompts once for a multi-host run and previews and remembers exact values", async () => {
    const saved = way({ parameters: { service: { defaultValue: "api", hint: "Service to inspect" } }, steps: [] }, {
      parameterValues: { service: "worker" },
      askBeforeRunning: true,
    });
    useStore.setState({ vault: vaultWith([saved]) });
    const run = vi.spyOn(api, "execRun").mockResolvedValue();
    const recorded = vi.spyOn(api, "snippetRanWithParameters").mockResolvedValue(saved);
    render(<PendingSnippetRun />);
    await act(async () => startSnippet(saved, { kind: "exec", hosts: [DB, WEB] }));
    const sheet = screen.getByRole("dialog");
    const input = within(sheet).getByRole("textbox", { name: /service/i });
    expect(input).toHaveValue("worker");
    fireEvent.change(input, { target: { value: "" } });
    expect(within(sheet).getByText("echo 'api'")).toBeInTheDocument();
    expect(within(sheet).getByText("Service to inspect")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "{{literal}}" } });
    expect(within(sheet).getByText("echo '{{literal}}'")).toBeInTheDocument();
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: /Run on 2 hosts/i }));
    expect(run).toHaveBeenCalledWith(expect.anything(), [DB.id, WEB.id], "echo '{{literal}}'", expect.anything());
    expect(recorded).toHaveBeenCalledWith(saved.id, [DB.id, WEB.id], { service: "{{literal}}" });
  });

  it("asks before running when an older picker row was saved as a recipe", async () => {
    const current = { ...DISK, runsOn: "chosenHosts" as const, hostIds: [WEB.id], plan: {
      parameters: {}, steps: [{ script: "uptime", requiresSuccess: true }],
    } };
    useStore.setState({ vault: vaultWith([current]) });
    const run = vi.spyOn(api, "recipeRun").mockResolvedValue();
    const tabId = openSession(DB);
    startSnippet(DISK, { kind: "session", tabId });
    expect(usePendingRun.getState().pending?.snippet).toEqual(current);
    expect(run).not.toHaveBeenCalled();
    expect(typed).toEqual([]);
  });

  it("leaves remembered parameters and the run untouched on cancel", async () => {
    const saved = way({ parameters: { service: { defaultValue: "", hint: "" } }, steps: [] });
    useStore.setState({ vault: vaultWith([saved]) });
    const ran = vi.spyOn(api, "snippetRanWithParameters").mockResolvedValue(saved);
    render(<PendingSnippetRun />);
    await act(async () => startSnippet(saved, { kind: "local" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("button", { name: /^Run/ })).toBeDisabled();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Cancel/ }));
    expect(ran).not.toHaveBeenCalled();
    expect(opened()).toEqual([]);
  });

  it("routes a recipe launched in a terminal to its chosen hosts and keeps step output", async () => {
    const saved = way({
      parameters: { service: { defaultValue: "api", hint: "" } },
      steps: [{ script: "uptime", requiresSuccess: true }],
    }, { runsOn: "chosenHosts", hostIds: [WEB.id] });
    useStore.setState({ vault: vaultWith([saved]) });
    const execute = vi.spyOn(api, "recipeRun").mockImplementation(async (_request, events) => {
      events.onmessage({ type: "stepStarted", index: 0, hostIds: [WEB.id] });
      events.onmessage({ type: "step", index: 0, event: { type: "output", host: WEB.id, text: "api", reset: false } });
      events.onmessage({ type: "step", index: 0, event: { type: "finished", host: WEB.id, ms: 12, outcome: { kind: "exited", exitCode: 0, signal: null, wantedInput: null } } });
      events.onmessage({ type: "step", index: 0, event: { type: "done", ms: 12 } });
      events.onmessage({ type: "stepStarted", index: 1, hostIds: [] });
      events.onmessage({ type: "step", index: 1, event: { type: "done", ms: 2 } });
      events.onmessage({ type: "done", ms: 14 });
    });
    const tabId = openSession(DB);
    startSnippet(saved, { kind: "session", tabId });
    confirmPendingRun({ service: "api" });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ hostIds: [WEB.id], values: { service: "api" } }), expect.anything());
    expect(typed).toEqual([]);
    const runId = useStore.getState().tabs.find((tab) => tab.kind === "run")!.id;
    const run = useRuns.getState().runs[runId];
    expect(run.recipe?.completed[0][0].output).toBe("api");
    expect(run.recipe?.completed[1][0].state).toBe("skipped");
    expect(run.finishedAt).not.toBeNull();
    await act(async () => {});
  });
});
