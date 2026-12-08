// How a terminal session is doing, as its pane, its banner and the status bar
// tell it: connecting for the first time, open, lost and being tried again,
// or ended.

import type { TerminalPane } from "../../lib/store";

/** The lamp and the word of each state of a session. */
export const STATE = {
  connecting: { tone: "warn", hollow: true, word: "connecting" },
  open: { tone: "good", hollow: false, word: "connected" },
  closed: { tone: "off", hollow: true, word: "ended" },
  failed: { tone: "bad", hollow: false, word: "notConnected" },
} as const;
export const RECONNECTING = { tone: "warn", hollow: true, word: "reconnecting" } as const;
/** Reopened from last time and waiting for Connect. */
export const HELD = { tone: "off", hollow: true, word: "notConnected" } as const;

export type Lamp = (typeof STATE)[keyof typeof STATE] | typeof RECONNECTING | typeof HELD;

/** How quickly the server answers keep-alives: the last round trip, when it came, and how long the one in flight has gone unanswered. */
export interface Heard {
  ms: number | null;
  at: number | null;
  silent: number | null;
}

export const NOTHING_HEARD: Heard = { ms: null, at: null, silent: null };

export interface SessionState {
  remote: boolean;
  /** A first connection being made: there is no output yet, only the connection. */
  connecting: boolean;
  /** A first connection that did not come up: it shows where it stopped. */
  stopped: boolean;
  /** An open connection went away underneath the shell, and it is not back. */
  lost: boolean;
  /** Lost, and waiting for the next attempt of its own. */
  waiting: boolean;
  /** Lost, and an attempt is under way. */
  retrying: boolean;
  /** Over, and not trying again by itself: the banner offers what can be done. */
  ended: boolean;
  lamp: Lamp;
  /** When the next attempt of its own is due; `null` when none is. */
  due: number | null;
}

/** How `pane` is doing, given the waits between attempts after a lost connection (`reconnectDelays`). */
export function sessionState(pane: TerminalPane, delays: readonly number[]): SessionState {
  const remote = pane.hostId !== null || !!pane.quickTarget || !!pane.kubernetes;
  const connecting = pane.status === "connecting" && remote && !pane.opened;
  const stopped = pane.status === "failed" && remote && !pane.opened;
  const lost = remote && pane.lostAt !== null && pane.status !== "open";
  const waiting = lost && !pane.kubernetes && pane.status === "failed" && pane.retries < delays.length;
  const retrying = lost && pane.status === "connecting";
  const ended = (pane.status === "closed" || pane.status === "failed") && !waiting && !stopped;
  const lamp = pane.held ? HELD : waiting || retrying ? RECONNECTING : STATE[pane.status];
  const due = waiting && pane.failedAt !== null ? pane.failedAt + delays[pane.retries] * 1000 : null;
  return { remote, connecting, stopped, lost, waiting, retrying, ended, lamp, due };
}

/**
 * The lamp of a split tab in the status bar: good while every session is
 * open, the worst of the others otherwise, and the time of the latest lost
 * connection so that every drop pulses it once.
 */
export function tabLamp(panes: readonly TerminalPane[], delays: readonly number[]): { lamp: Lamp; connected: number; pulse: number | null } {
  const states = panes.map((pane) => sessionState(pane, delays));
  const connected = panes.filter((pane) => pane.status === "open").length;
  const rank = (lamp: Lamp) => (lamp.tone === "bad" ? 3 : lamp.tone === "warn" ? 2 : lamp.tone === "off" ? 1 : 0);
  const lamp = states.map((state) => state.lamp).reduce((worst, next) => (rank(next) > rank(worst) ? next : worst), STATE.open as Lamp);
  const lostAt = panes.map((pane) => pane.lostAt ?? 0);
  const latest = Math.max(0, ...lostAt);
  return { lamp, connected, pulse: latest > 0 ? latest : null };
}
