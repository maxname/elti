// The one way a snippet runs, wherever it was started from: the Snippets
// screen, a terminal's snippet panel or the command palette. A snippet marked
// "Ask before running" waits here for its question (drawn once for the
// window by `PendingSnippetRun`), and every run is noted in the vault. A run
// on several hosts at once asks once for all of them.
// Pasting a snippet without Enter is not a run and does not come here.

import { create } from "zustand";

import { type Host, type Id, type Snippet, api } from "./api";
import { beginRun } from "./runs";
import { effectiveValues, fieldsFor, hasRecipe, preparedScripts, type SnippetValues } from "./snippetParameters";
import { focusedPane, mutate, tabTitle, useStore } from "./store";
import { askTerminal } from "./terminalRequests";

/** Where a run goes. */
export type RunTarget =
  /** Typed into a terminal tab that is already open. */
  | { kind: "session"; tabId: string }
  /** A new session on each of these hosts. */
  | { kind: "hosts"; hosts: Host[] }
  /**
   * The command on all of these hosts at once, without a terminal, in a run
   * tab: the tab `tabId` of an earlier run when it is still open (Run
   * Again), a new one otherwise.
   */
  | { kind: "exec"; hosts: Host[]; tabId?: string }
  /** A new shell on this machine. */
  | { kind: "local" };

export interface PendingRun {
  snippet: Snippet;
  target: RunTarget;
  /**
   * For a session: the host label of its tab when the run was started, or
   * `null` for a local shell. The question keeps saying where the run was
   * meant to go even if the tab is closed meanwhile.
   */
  sessionOn?: string | null;
}

/** The run waiting for its question, if any. One at a time: a new one replaces it. */
export const usePendingRun = create<{ pending: PendingRun | null }>(() => ({ pending: null }));

/** Runs a snippet, asking first when it is marked so. */
export function startSnippet(snippet: Snippet, target: RunTarget) {
  const saved = savedSnippet(snippet.id);
  if (!saved) return;
  if (!snippet.askBeforeRunning && !saved.askBeforeRunning && fieldsFor(saved).length === 0 && !hasRecipe(saved)) {
    execute(saved, target);
    return;
  }
  let sessionOn: string | null | undefined;
  if (target.kind === "session") {
    const tab = useStore.getState().tabs.find((t) => t.id === target.tabId);
    sessionOn = tab?.kind === "terminal" && focusedPane(tab).hostId ? tabTitle(tab) : null;
  }
  usePendingRun.setState({ pending: { snippet: saved, target, sessionOn } });
}

/** The snippet as it is saved now; `null` once it has been deleted. */
export function savedSnippet(id: Id): Snippet | null {
  return useStore.getState().vault.snippets.find((s) => s.id === id) ?? null;
}

/** The question was answered with Run. */
export function confirmPendingRun(values: SnippetValues = {}) {
  const { pending } = usePendingRun.getState();
  usePendingRun.setState({ pending: null });
  if (pending) execute(pending.snippet, pending.target, values);
}

/** The question was answered with Cancel: nothing runs. */
export function cancelPendingRun() {
  usePendingRun.setState({ pending: null });
}

/** The session a run in tab `tabId` goes into (in a split tab, the pane with the keyboard), while it is there and open. */
export function openSession(tabId: string) {
  const tab = useStore.getState().tabs.find((t) => t.id === tabId);
  const pane = tab?.kind === "terminal" ? focusedPane(tab) : null;
  return pane?.status === "open" ? pane : null;
}

/** The hosts of a run that are still in the vault. */
export function hostsLeft(hosts: readonly Host[]): Host[] {
  const vault = useStore.getState().vault.hosts;
  return hosts.flatMap((host) => vault.find((h) => h.id === host.id) ?? []);
}

/** A recipe uses its chosen hosts from any entry point. Run Again can narrow those hosts. */
export function targetFor(snippet: Snippet, target: RunTarget): RunTarget {
  if (!hasRecipe(snippet)) return target;
  const hosts = useStore.getState().vault.hosts;
  const available = target.kind === "exec" ? new Set(target.hosts.map((host) => host.id)) : null;
  return {
    kind: "exec",
    hosts: snippet.hostIds.flatMap((id) => !available || available.has(id) ? hosts.find((host) => host.id === id) ?? [] : []),
    tabId: target.kind === "exec" ? target.tabId : undefined,
  };
}

/**
 * Runs it now. Things may have changed since the run was started, while its
 * question was up: the snippet runs as it is saved now (the question shows
 * that version too), a snippet deleted since does not run, a session that
 * closed takes nothing, and hosts deleted since are left out.
 */
function execute(started: Snippet, original: RunTarget, values: SnippetValues = {}) {
  const { openTerminal } = useStore.getState();
  const snippet = savedSnippet(started.id);
  if (!snippet) return;
  const target = targetFor(snippet, original);
  const fields = fieldsFor(snippet);
  const args = effectiveValues(snippet, values);
  const scripts = fields.length > 0 || hasRecipe(snippet) ? preparedScripts(snippet, args) : [snippet.script];
  if (!scripts) return;
  if (hasRecipe(snippet) && target.kind === "exec") {
    if (target.hosts.length > 0) beginRun(snippet, target.hosts, target.tabId, args);
    return;
  }
  const script = scripts[0];
  let ranOn: Id[];
  switch (target.kind) {
    case "session": {
      const pane = openSession(target.tabId);
      if (!pane) return;
      askTerminal({ tabId: target.tabId, kind: "type", script, run: true });
      ranOn = pane.hostId ? [pane.hostId] : [];
      break;
    }
    case "local":
      openTerminal(null, script);
      ranOn = [];
      break;
    case "hosts": {
      const hosts = hostsLeft(target.hosts);
      if (hosts.length === 0) return;
      for (const host of hosts) openTerminal(host, script);
      ranOn = hosts.map((host) => host.id);
      break;
    }
    case "exec": {
      const hosts = hostsLeft(target.hosts);
      if (hosts.length === 0) return;
      beginRun({ ...snippet, script }, hosts, target.tabId);
      ranOn = hosts.map((host) => host.id);
      break;
    }
  }
  void mutate(() => fields.length ? api.snippetRanWithParameters(snippet.id, ranOn, args) : api.snippetRan(snippet.id, ranOn));
}
