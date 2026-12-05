// Persistent sessions (Host › Persistent session): which tmux or screen
// session a pane attaches to, and how each kind is named.
//
// Every pane on a host with tmux or screen keeps the name of its session for
// as long as it lives (and across a restart of Elti), so that opening it
// again after a drop comes back to the same one: `elti` for the first pane on
// the host, `elti-2`, `elti-3` for panes open beside it.

import type { Host, PersistentSession } from "./api";
import { t } from "./i18n";

/** The kinds, in the order the editor offers them. */
export const PERSISTENT_KINDS: readonly PersistentSession[] = ["off", "tmux", "screen", "mosh", "eternalTerminal"];

/** The session a pane attaches to when no other pane on the host has it. */
export const DEFAULT_SESSION = "elti";

/** Whether the session lives on the host (tmux, screen) and Elti attaches to it again after a drop. */
export function onHost(kind: PersistentSession | null | undefined): kind is "tmux" | "screen" {
  return kind === "tmux" || kind === "screen";
}

/** Whether the kind runs a client on this computer (Mosh, ET), which reconnects and roams by itself. */
export function roams(kind: PersistentSession | null | undefined): kind is "mosh" | "eternalTerminal" {
  return kind === "mosh" || kind === "eternalTerminal";
}

/** The program's name, as its makers write it; "Off" for none. */
export function kindLabel(kind: PersistentSession | null | undefined): string {
  switch (kind) {
    case "tmux":
      return "tmux";
    case "screen":
      return "screen";
    case "mosh":
      return "Mosh";
    case "eternalTerminal":
      return "Eternal Terminal";
    default:
      return t("hostEditor.persistent.off");
  }
}

interface PaneSession {
  id: string;
  hostId: string | null;
  session?: string | null;
}

/**
 * The session `pane` attaches to: the one it has, or the first of `elti`,
 * `elti-2`, … that no other pane open on the same host has.
 */
export function sessionFor(pane: PaneSession, panes: readonly PaneSession[]): string {
  if (pane.session) return pane.session;
  const taken = new Set(panes.filter((other) => other.id !== pane.id && other.hostId === pane.hostId && other.session).map((other) => other.session));
  for (let n = 1; ; n++) {
    const name = n === 1 ? DEFAULT_SESSION : `${DEFAULT_SESSION}-${n}`;
    if (!taken.has(name)) return name;
  }
}

/** The error codes of a local client (mosh-client, et) that did not get going: not a lost connection to try again by itself. */
export function clientFailed(code: string | undefined): boolean {
  return code === "persistentClientFailed" || code === "exitedAtOnce";
}

/**
 * What a lost connection means for what ran in the shell: on a host with
 * tmux or screen the pane attaches to its session again and nothing in it
 * was stopped; otherwise a new shell starts.
 */
export function lostNote(pane: { session?: string | null }, host: Pick<Host, "persistentSession"> | undefined): string {
  const kind = host?.persistentSession;
  if (onHost(kind) && pane.session) return t("terminal.lost.noteAttached", { tool: kindLabel(kind), name: pane.session });
  return t("terminal.lost.note");
}
