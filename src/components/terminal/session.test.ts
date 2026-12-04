// How a session is doing, and the lamp of a split tab in the status bar.

import { describe, expect, it } from "vitest";

import type { TerminalPane } from "../../lib/store";
import { RECONNECTING, STATE, sessionState, tabLamp } from "./session";

const DELAYS = [3, 5, 10];

function pane(patch: Partial<TerminalPane> = {}): TerminalPane {
  return {
    id: "p",
    hostId: "h",
    title: "web-01",
    target: "deploy@web-01",
    color: null,
    status: "open",
    note: null,
    attempt: 1,
    initialInput: null,
    opened: true,
    lostAt: null,
    failedAt: null,
    retries: 0,
    ...patch,
  };
}

describe("sessionState", () => {
  it("is connecting for the first time until a shell has been open", () => {
    const state = sessionState(pane({ status: "connecting", opened: false }), DELAYS);
    expect(state).toMatchObject({ connecting: true, stopped: false, lost: false, ended: false, lamp: STATE.connecting });
  });

  it("stops where a first connection did not come up", () => {
    expect(sessionState(pane({ status: "failed", opened: false }), DELAYS)).toMatchObject({ stopped: true, ended: false });
  });

  it("waits for its next attempt after a lost connection, and gives up after the last", () => {
    const lost = pane({ status: "failed", lostAt: 1000, failedAt: 2000, retries: 1 });
    expect(sessionState(lost, DELAYS)).toMatchObject({ lost: true, waiting: true, ended: false, lamp: RECONNECTING, due: 7000 });
    expect(sessionState({ ...lost, retries: 3 }, DELAYS)).toMatchObject({ waiting: false, ended: true, due: null, lamp: STATE.failed });
  });

  it("never waits for a local shell", () => {
    const local = pane({ hostId: null, status: "closed", lostAt: null });
    expect(sessionState(local, DELAYS)).toMatchObject({ remote: false, lost: false, ended: true });
  });
});

describe("tabLamp", () => {
  it("is good while every session is open", () => {
    expect(tabLamp([pane(), pane()], DELAYS)).toEqual({ lamp: STATE.open, connected: 2, pulse: null });
  });

  it("shows the worst of the others and counts the open ones", () => {
    const lost = pane({ status: "failed", lostAt: 5000, failedAt: 5000 });
    expect(tabLamp([pane(), lost, pane({ status: "connecting", opened: false })], DELAYS)).toEqual({
      lamp: RECONNECTING,
      connected: 1,
      pulse: 5000,
    });
    expect(tabLamp([pane(), pane({ status: "failed", opened: false })], DELAYS).lamp).toBe(STATE.failed);
  });

  it("pulses for the latest connection lost", () => {
    const a = pane({ status: "failed", lostAt: 1000, failedAt: 1000 });
    const b = pane({ status: "failed", lostAt: 9000, failedAt: 9000 });
    expect(tabLamp([a, b], DELAYS).pulse).toBe(9000);
  });
});
