// How a snippet run on several hosts goes, per run tab. The core runs the
// command on every host at once (`exec_run`) and says what happens; this
// keeps it for the tab (`src/views/SnippetRunView.tsx`). A run starts here
// only through `startSnippet` (src/lib/snippetRun.ts), so that a snippet
// marked "Ask before running" asks once for the whole run and every run is
// noted in the vault.

import { create } from "zustand";

import { Channel, type CoreError, type Host, type HostOutcome, type Id, type RecipeEvent, type RunEvent, type Snippet, api, asCoreError } from "./api";
import { errorText } from "./errors";
import { locale, t } from "./i18n";
import { compareText } from "./sort";
import { useStore } from "./store";
import { hasRecipe, interpolate, type SnippetValues } from "./snippetParameters";

/** How much of a host's output is kept: the end of it, as the core keeps it. */
export const OUTPUT_KEPT = 256 * 1024;

export interface HostRun {
  /** The host as it was when the run started. */
  host: Host;
  /**
   * "skipped": left out of this run (its box was unticked), kept as a row so
   * that it can be ticked for the next one.
   */
  state: "connecting" | "running" | "finished" | "skipped";
  dependencySkipped?: boolean;
  /** Both streams as they came, at most the last `OUTPUT_KEPT` characters. */
  output: string;
  /** The output stands still on a question: the command may be waiting for an answer it cannot get. */
  waiting: boolean;
  /** Since the run started, once the host is done. */
  ms: number | null;
  outcome: HostOutcome | null;
}

export interface Run {
  /** The core's name for the run, for `execStop`; a new one each time it runs. */
  id: string;
  /** The snippet as it ran. */
  snippet: Snippet;
  /** Every host of the tab, in the order they were chosen. */
  hosts: HostRun[];
  startedAt: number;
  /** When the last host was done; `null` while the run goes on. */
  finishedAt: number | null;
  /** How long the whole run took, by the core's clock. */
  ms: number | null;
  /** The hosts ticked for the next run. */
  include: Id[];
  /** The host whose output is shown. */
  selected: Id | null;
  /** Stop was asked for and the core has not finished yet. */
  stopping: boolean;
  error?: CoreError;
  recipe?: {
    current: number;
    targets: Id[];
    scripts: string[];
    completed: Record<number, HostRun[]>;
  };
}

/** The runs by the id of their tab. */
export const useRuns = create<{ runs: Record<string, Run> }>(() => ({ runs: {} }));

function update(tabId: string, runId: string, change: (run: Run) => Partial<Run>) {
  useRuns.setState((state) => {
    const run = state.runs[tabId];
    // Events of a run that has since been replaced by the next one are late: they are dropped.
    if (!run || run.id !== runId) return state;
    return { runs: { ...state.runs, [tabId]: { ...run, ...change(run) } } };
  });
}

function withHost(run: Run, host: Id, change: (row: HostRun) => Partial<HostRun>): Run {
  return {
    ...run,
    hosts: run.hosts.map((row) => (row.host.id === host && row.state !== "skipped" ? { ...row, ...change(row) } : row)),
  };
}

/** Trim only when the text grows well past the current buffer limit. */
function kept(text: string, limit: number): string {
  return text.length > limit * 1.25 ? text.slice(-limit) : text;
}

function outputLimit(run: Run): number {
  // Unlike a single command, a recipe keeps the live output of all its
  // steps. Share an aggregate buffer budget between them.
  return run.recipe
    ? Math.min(OUTPUT_KEPT, Math.floor(16 * 1024 * 1024 / (run.recipe.scripts.length * Math.max(1, run.recipe.targets.length))))
    : OUTPUT_KEPT;
}

/** A run with one more thing the core said about it taken in. */
function withEvent(run: Run, event: RunEvent): Run {
  switch (event.type) {
    case "running":
      return withHost(run, event.host, () => ({ state: "running" }));
    case "output":
      // More output: whatever it was waiting for, it went on.
      return withHost(run, event.host, (row) => ({ output: kept(event.reset ? event.text : row.output + event.text, outputLimit(run)), waiting: row.waiting && !event.text }));
    case "waiting":
      return withHost(run, event.host, (row) => ({ waiting: row.state === "running" }));
    case "finished":
      return withHost(run, event.host, () => ({ state: "finished", ms: event.ms, outcome: event.outcome }));
    case "done":
      return {
        ...run,
        finishedAt: Date.now(),
        ms: event.ms,
        stopping: false,
        // A host the core never spoke of (it cannot happen, but) is not left waiting.
        hosts: run.hosts.map((row) =>
          row.state === "connecting" || row.state === "running"
            ? { ...row, state: "finished", outcome: { kind: "stopped", sent: row.state === "running" } }
            : row,
        ),
      };
  }
}

/** Takes in what the core said about a run, all of it in one change of the state. */
export function applyRunEvents(tabId: string, runId: string, events: readonly RunEvent[]) {
  if (events.length === 0) return;
  update(tabId, runId, (run) => events.reduce(withEvent, run));
}

/** Takes in one thing the core says about a run. */
export function applyRunEvent(tabId: string, runId: string, event: RunEvent) {
  applyRunEvents(tabId, runId, [event]);
}

/** How long new output waits to be taken in with whatever else comes meanwhile. */
export const OUTPUT_BATCH_MS = 50;

/**
 * What to do with the core's events for one run: output is gathered for a
 * moment and taken in at once (every host sends some ten times a second, and
 * each change draws the table again); anything else is taken in at once,
 * with the output gathered before it, so the order holds.
 */
export function runEventSink(tabId: string, runId: string): (event: RunEvent) => void {
  return batchOutput(
    (event) => event.type === "output",
    (events) => applyRunEvents(tabId, runId, events),
  );
}

function batchOutput<Event>(isOutput: (event: Event) => boolean, apply: (events: Event[]) => void): (event: Event) => void {
  let waiting: Event[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const batch = waiting;
    waiting = [];
    apply(batch);
  };
  return (event) => {
    waiting.push(event);
    if (!isOutput(event)) flush();
    else if (timer === null) timer = setTimeout(flush, OUTPUT_BATCH_MS);
  };
}

/** The run could not start or broke off: every host still waiting is said to be out of reach, with why. */
function failRun(tabId: string, runId: string, error: CoreError) {
  update(tabId, runId, (run) => ({
    finishedAt: Date.now(),
    ms: Date.now() - run.startedAt,
    stopping: false,
    error,
    hosts: run.hosts.map((row) =>
      row.state === "connecting" || row.state === "running"
        ? { ...row, state: "finished", ms: Date.now() - run.startedAt, outcome: { kind: "notReached", error } }
        : row,
    ),
  }));
}

function withRecipeEvent(run: Run, message: RecipeEvent): Partial<Run> {
  const recipe = run.recipe;
  if (!recipe) return {};
  switch (message.type) {
    case "stepStarted": {
      const active = new Set(message.hostIds);
      return {
        recipe: { ...recipe, current: message.index },
        hosts: run.hosts.map((row) => ({
          host: row.host,
          state: active.has(row.host.id) ? "connecting" : "skipped",
          dependencySkipped: !active.has(row.host.id) && recipe.targets.includes(row.host.id),
          output: "", waiting: false, ms: null, outcome: null,
        })),
      };
    }
    case "step": {
      if (message.index !== recipe.current) return {};
      const next = withEvent(run, message.event);
      return message.event.type === "done"
        ? { hosts: next.hosts, recipe: { ...recipe, completed: { ...recipe.completed, [message.index]: next.hosts } } }
        : { hosts: next.hosts };
    }
    case "done":
      return withEvent(run, { type: "done", ms: message.ms });
  }
}

/**
 * Runs `snippet` on `hosts` at once in a run tab, in front: in tab `tabId`
 * when it is still open (Run Again), in a new one otherwise. Returns the
 * tab's id. Rows of the tab that are not in `hosts` stay, unticked.
 */
export function beginRun(snippet: Snippet, hosts: Host[], tabId?: string, values: SnippetValues = {}): string {
  const store = useStore.getState();
  const open = tabId ? store.tabs.find((tab) => tab.id === tabId && tab.kind === "run") : undefined;
  const id = open?.id ?? crypto.randomUUID();
  const previous = open ? useRuns.getState().runs[id] : undefined;
  if (previous && previous.finishedAt === null) void api.execStop(previous.id).catch(() => undefined);

  // The rows: those of the last run whose hosts are still there, as they are now, then any new ones.
  const vault = store.vault.hosts;
  const running = new Set(hosts.map((host) => host.id));
  const rows: Host[] = [];
  for (const row of previous?.hosts ?? []) {
    const now = vault.find((host) => host.id === row.host.id);
    if (now) rows.push(now);
  }
  for (const host of hosts) if (!rows.some((row) => row.id === host.id)) rows.push(host);

  const run: Run = {
    id: crypto.randomUUID(),
    snippet,
    hosts: rows.map((host) => ({
      host,
      state: running.has(host.id) ? "connecting" : "skipped",
      output: "",
      waiting: false,
      ms: null,
      outcome: null,
    })),
    startedAt: Date.now(),
    finishedAt: null,
    ms: null,
    include: rows.filter((host) => running.has(host.id)).map((host) => host.id),
    selected: previous?.selected && rows.some((host) => host.id === previous.selected) ? previous.selected : (hosts[0]?.id ?? null),
    stopping: false,
    recipe: hasRecipe(snippet) ? {
      current: 0,
      targets: [...running],
      scripts: [snippet.script, ...(snippet.plan?.steps.map((step) => step.script) ?? [])].map((script) => interpolate(script, values)),
      completed: {},
    } : undefined,
  };
  useRuns.setState((state) => ({ runs: { ...state.runs, [id]: run } }));
  store.openRun(id, snippet, hosts.length);

  if (run.recipe) {
    const events = new Channel<RecipeEvent>();
    events.onmessage = batchOutput(
      (event) => event.type === "step" && event.event.type === "output",
      (batch) => update(id, run.id, (now) =>
        batch.reduce((current, event) => ({ ...current, ...withRecipeEvent(current, event) }), now),
      ),
    );
    void api.recipeRun({
      runId: run.id,
      snippetId: snippet.id,
      revision: snippet.updatedAt,
      hostIds: hosts.map((host) => host.id),
      values,
    }, events)
      .catch((error) => failRun(id, run.id, asCoreError(error)))
      .finally(() => void useStore.getState().refreshVault());
    return id;
  }
  const events = new Channel<RunEvent>();
  events.onmessage = runEventSink(id, run.id);
  api
    .execRun(
      run.id,
      hosts.map((host) => host.id),
      snippet.script,
      events,
    )
    .catch((error) => failRun(id, run.id, asCoreError(error)));
  return id;
}

/** Stops the run in tab `tabId`, if it is still going. */
export function stopRun(tabId: string) {
  const run = useRuns.getState().runs[tabId];
  if (!run || run.finishedAt !== null || run.stopping) return;
  update(tabId, run.id, () => ({ stopping: true }));
  void api.execStop(run.id).catch(() => undefined);
}

/** Ticks or unticks a host for the next run. */
export function includeHost(tabId: string, host: Id, include: boolean) {
  const run = useRuns.getState().runs[tabId];
  if (!run) return;
  update(tabId, run.id, (now) => ({
    include: include ? [...new Set([...now.include, host])] : now.include.filter((id) => id !== host),
  }));
}

/** Shows the output of `host`. */
export function selectHost(tabId: string, host: Id | null) {
  const run = useRuns.getState().runs[tabId];
  if (run) update(tabId, run.id, () => ({ selected: host }));
}

// A run tab that closes stops its run and is forgotten. Locking the vault
// closes the tabs, and so stops the runs too.
useStore.subscribe((state, previous) => {
  if (state.tabs === previous.tabs) return;
  const { runs } = useRuns.getState();
  const gone = Object.keys(runs).filter((tabId) => !state.tabs.some((tab) => tab.id === tabId));
  if (gone.length === 0) return;
  for (const tabId of gone) {
    const run = runs[tabId];
    if (run.finishedAt === null) void api.execStop(run.id).catch(() => undefined);
  }
  useRuns.setState((now) => ({ runs: Object.fromEntries(Object.entries(now.runs).filter(([tabId]) => !gone.includes(tabId))) }));
});

// ---- reading the output ----------------------------------------------------------

/** Escape sequences (colours, cursor moves, titles): output without a terminal rarely has them, but some programs send them anyway. */
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/**
 * One line as a terminal would leave it: without escape sequences, and with
 * what a carriage return went back over written over (a progress counter
 * shows its last state).
 */
function plainLine(line: string): string {
  const parts = line.replace(ESCAPES, "").split("\r");
  let shown = "";
  for (const part of parts) shown = part + shown.slice(part.length);
  return shown;
}

/** The output as text to read: escape sequences gone, carriage returns applied. */
export function plainText(output: string): string {
  return output
    .split("\n")
    .map((line) => plainLine(line))
    .join("\n");
}

/** The last line of the output with something on it; "" when there is none. */
export function lastLine(output: string): string {
  let end = output.length;
  while (end > 0) {
    const start = output.lastIndexOf("\n", end - 1) + 1;
    const line = plainLine(output.slice(start, end)).trimEnd();
    if (line.trim()) return line;
    end = start - 1;
  }
  return "";
}

// ---- words -------------------------------------------------------------------------

/** What the Result column says of a host, and in which tone. */
export type ResultKind = "connecting" | "running" | "waiting" | "done" | "failed" | "notReached" | "stopped" | "skipped";

export function resultOf(row: HostRun): ResultKind {
  if (row.state === "running" && row.waiting) return "waiting";
  if (row.state !== "finished" || !row.outcome) return row.state === "finished" ? "stopped" : row.state;
  switch (row.outcome.kind) {
    case "exited":
      return row.outcome.exitCode === 0 ? "done" : "failed";
    case "failed":
      return "failed";
    case "notReached":
      return "notReached";
    case "stopped":
      return "stopped";
  }
}

/** Why the command never went to a host, in a sentence. */
export function notSent(error: CoreError): string {
  switch (error.code) {
    case "hostKeyChanged":
    case "hostKeyRejected":
    case "authFailed":
    case "locked":
      return t(`snippetRun.notSent.${error.code}`);
    default:
      return t("snippetRun.notSent.other", { reason: errorText(error) });
  }
}

/**
 * The Exit column: the exit code, the signal that ended the command, or a
 * dash when there is neither; nothing while the host has not finished.
 */
export function exitOf(row: HostRun): string {
  if (row.state === "skipped" || row.state !== "finished") return "";
  if (row.outcome?.kind !== "exited") return "–";
  if (row.outcome.exitCode !== null) return String(row.outcome.exitCode);
  return row.outcome.signal ?? "–";
}

/** What the Last line column says of a host: its words, how they are set and coloured. */
export interface LineOf {
  text: string;
  mono: boolean;
  tone: "plain" | "faint" | "warn" | "bad";
  /** The command wanted input a run cannot give: the row offers Open Terminal. */
  input?: boolean;
}

/**
 * The Last line column: the last line of output with something on it, or
 * why there is none. A tone of trouble says what went wrong; a command that
 * wanted input it could not get is said so in plain words, with the way out.
 */
export function lineOf(row: HostRun): LineOf {
  const last = lastLine(row.output);
  const output = { text: last, mono: true, tone: "plain" as const };
  switch (row.state) {
    case "skipped":
      return { text: t(row.dependencySkipped ? "snippetRecipe.dependencySkipped" : "snippetRun.leftOut"), mono: false, tone: "faint" };
    case "connecting":
      return { text: "", mono: false, tone: "faint" };
    case "running":
      if (row.waiting) return { text: t("snippetRun.wanted.waiting"), mono: false, tone: "warn", input: true };
      return last ? output : { text: t("snippetRun.waiting"), mono: false, tone: "faint" };
  }
  const outcome = row.outcome;
  if (!outcome) return { text: "", mono: false, tone: "faint" };
  switch (outcome.kind) {
    case "notReached":
      return { text: notSent(outcome.error), mono: false, tone: "bad" };
    case "failed":
      return { text: errorText(outcome.error), mono: false, tone: "bad" };
    case "stopped":
      if (row.waiting) return { text: t("snippetRun.wanted.stoppedWaiting"), mono: false, tone: "faint", input: true };
      if (last) return output;
      return { text: t(outcome.sent ? "snippetRun.stoppedWhile" : "snippetRun.stoppedBefore"), mono: false, tone: "faint" };
    case "exited":
      if (outcome.wantedInput) return { text: t(`snippetRun.wanted.${outcome.wantedInput}`), mono: false, tone: "bad", input: true };
      if (last) return output;
      if (outcome.signal) return { text: t("snippetRun.signal", { signal: outcome.signal }), mono: false, tone: "faint" };
      if (outcome.exitCode === null) return { text: t("snippetRun.noStatus"), mono: false, tone: "faint" };
      return { text: t("snippetRun.noOutput"), mono: false, tone: "faint" };
  }
}

/** "0.41 s", "12.3 s", "2 min 05 s". */
export function runTime(ms: number, digits?: number): string {
  if (ms < 60_000) {
    const fraction = digits ?? (ms < 10_000 ? 2 : 1);
    const value = new Intl.NumberFormat(locale(), { minimumFractionDigits: fraction, maximumFractionDigits: fraction }).format(ms / 1000);
    return t("snippetRun.seconds", { value });
  }
  const seconds = Math.floor(ms / 1000);
  return t("snippetRun.minutes", { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, "0") });
}

/** The time of day with seconds: "23:02:14". */
export function clockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** How many hosts of the run ended each way. */
export function tally(run: Run): Record<ResultKind, number> {
  const counts: Record<ResultKind, number> = { connecting: 0, running: 0, waiting: 0, done: 0, failed: 0, notReached: 0, stopped: 0, skipped: 0 };
  for (const row of run.hosts) counts[resultOf(row)] += 1;
  return counts;
}

/** The run's outcome in a line: "5 succeeded · 1 not reached · Finished at 23:02:14". */
export function summaryOf(run: Run): string[] {
  const counts = tally(run);
  const ran = run.hosts.length - counts.skipped;
  if (run.finishedAt === null) {
    const done = ran - counts.connecting - counts.running - counts.waiting;
    return [
      run.stopping ? t("snippetRun.summary.stopping") : t("snippetRun.summary.running", { count: ran }),
      t("snippetRun.summary.progress", { done, count: ran }),
    ];
  }
  const parts: string[] = [];
  if (counts.done) parts.push(t("snippetRun.summary.succeeded", { count: counts.done }));
  if (counts.failed) parts.push(t("snippetRun.summary.failed", { count: counts.failed }));
  if (counts.notReached) parts.push(t("snippetRun.summary.notReached", { count: counts.notReached }));
  if (counts.stopped) parts.push(t("snippetRun.summary.stopped", { count: counts.stopped }));
  parts.push(t("snippetRun.summary.finishedAt", { time: clockTime(run.finishedAt) }));
  return parts;
}

/** The results as text for the clipboard: a line about the snippet, a tab-separated table, the summary. */
export function runReport(run: Run): string {
  const columns = ["host", "result", "exit", "time", "lastLine"] as const;
  const head = columns.map((column) => t(`snippetRun.columns.${column}`));
  const lines = sortedRows(run).map((row) =>
    [
      row.host.label,
      t(row.dependencySkipped ? "snippetRecipe.result.skipped" : `snippetRun.state.${resultOf(row)}`),
      exitOf(row),
      row.ms === null ? "" : runTime(row.ms),
      lineOf(row).text,
    ]
      .map((cell) => cell.replace(/[\t\n]/g, " "))
      .join("\t"),
  );
  if (run.recipe) {
    const recipe = run.recipe;
    return [
      run.snippet.name,
      ...recipe.scripts.slice(0, recipe.current + 1).map((_, index) =>
        t("snippetRecipe.step", { index: index + 1 }) + "\n" + runReport({
          ...run,
          recipe: undefined,
          snippet: { ...run.snippet, script: recipe.scripts[index] },
          hosts: recipe.completed[index] ?? run.hosts,
        }),
      ),
    ].join("\n\n");
  }
  const command = run.snippet.script.trim();
  return [`${run.snippet.name}: ${command.includes("\n") ? `\n${command}` : command}`, "", head.join("\t"), ...lines, "", summaryOf(run).join(" · "), ""].join("\n");
}

/** The rows by host name, as the copied report lists them (the table may be sorted otherwise). */
export function sortedRows(run: Run): HostRun[] {
  return [...run.hosts].sort((a, b) => compareText(a.host.label, b.host.label));
}
