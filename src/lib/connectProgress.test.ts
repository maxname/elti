import { afterEach, describe, expect, it } from "vitest";

import type { ConnectLogLine, ConnectStep, CoreError } from "./api";
import {
  LOG_LIMIT,
  NOT_STARTED,
  applyConnectEvent,
  failedStep,
  failureText,
  isConnectEvent,
  logMessage,
  logText,
  positionText,
  stepDetail,
  stepLabel,
  stepPosition,
} from "./connectProgress";
import { applyLanguageSetting } from "./i18n";

function step(patch: Partial<ConnectStep>): ConnectStep {
  return {
    kind: "reach",
    host: "web-01",
    address: "10.0.4.21",
    port: 22,
    user: "deploy",
    via: null,
    target: true,
    state: "pending",
    ms: null,
    outcome: null,
    error: null,
    ...patch,
  };
}

const timeout: CoreError = { code: "timeout", args: { target: "deploy@10.0.4.21:22" }, message: "connection to deploy@10.0.4.21:22 timed out" };

/** The failed attempt of the mock-up: through bastion, stopped reaching web-01. */
function throughBastion(): ConnectStep[] {
  const bastion = { host: "bastion", address: "203.0.113.10", user: "ops", target: false };
  return [
    step({ ...bastion, kind: "reach", state: "done", ms: 41 }),
    step({ ...bastion, kind: "hostKey", state: "done", outcome: { kind: "matched" } }),
    step({ ...bastion, kind: "signIn", state: "done", outcome: { kind: "key", name: "ops-ed25519" } }),
    step({ kind: "reach", via: "bastion", state: "failed", ms: 10_020, error: timeout }),
    step({ kind: "hostKey" }),
    step({ kind: "signIn" }),
    step({ kind: "shell" }),
  ];
}

afterEach(() => applyLanguageSetting("en"));

describe("the steps of connecting", () => {
  it("read like the mock-up of a connection that stopped behind a jump host", () => {
    applyLanguageSetting("en");
    const steps = throughBastion();
    expect(steps.map((s) => stepLabel(s, steps))).toEqual([
      "Reached bastion at 203.0.113.10 on port 22",
      "The host key of bastion matches",
      "Signed in to bastion as ops",
      "Reaching 10.0.4.21 on port 22 through bastion",
      "Checking the host key of web-01",
      "Signing in as deploy",
      "Opening a shell",
    ]);
    expect(steps.map(stepDetail)).toEqual(["41 ms", null, "ops-ed25519", "no answer in 10 s", null, null, null]);
    expect(positionText(steps, true)).toBe("Stopped at step 4 of 7");
    expect(failureText(failedStep(steps), timeout)).toBe(
      "bastion accepted the connection but got no answer from 10.0.4.21 in 10 s. The host may be down, its address may have changed, or a firewall between the two drops port 22.",
    );
  });

  it("leave out the host's name when there is no jump host", () => {
    applyLanguageSetting("en");
    const steps = [
      step({ address: "192.0.2.61", port: 2222, state: "done", ms: 12 }),
      step({ kind: "hostKey", state: "running" }),
      step({ kind: "signIn", user: "root" }),
      step({ kind: "shell" }),
    ];
    expect(steps.map((s) => stepLabel(s, steps))).toEqual([
      "Reached 192.0.2.61 on port 2222",
      "Checking the host key",
      "Signing in as root",
      "Opening a shell",
    ]);
    expect(stepPosition(steps)).toEqual({ at: 2, count: 4 });
    expect(positionText(steps, false)).toBe("Step 2 of 4");
  });

  it("say how the key was trusted and that the server asked a question", () => {
    applyLanguageSetting("en");
    const steps = [
      step({ host: "bastion", kind: "hostKey", state: "done", outcome: { kind: "trustedOnce" } }),
      step({ host: "bastion", kind: "signIn", state: "done", outcome: { kind: "keyThenQuestion", name: "ops-ed25519" } }),
      step({ host: "bastion", kind: "question", state: "running" }),
    ];
    expect(steps.map((s) => stepLabel(s, steps))).toEqual([
      "The host key of bastion is trusted for this connection",
      "The server accepted the key ops-ed25519",
      "Answering the server’s question",
    ]);
  });

  it("say the same in Russian", () => {
    applyLanguageSetting("ru");
    const steps = throughBastion();
    expect(stepLabel(steps[3], steps)).toBe("Соединение с 10.0.4.21 по порту 22 через bastion");
    expect(stepDetail(steps[3])).toBe("нет ответа 10 с");
    expect(positionText(steps, true)).toBe("Остановлено на шаге 4 из 7");
    expect(failureText(failedStep(steps), timeout)).toMatch(/^bastion принял подключение, но 10\.0\.4\.21 не ответил ему за 10 с\./);
  });

  it("explain each way an attempt stops, and fall back to the core's words", () => {
    applyLanguageSetting("en");
    const refused = { code: "io.connectionRefused", args: { detail: "Connection refused (os error 111)" }, message: "Connection refused (os error 111)" };
    expect(failureText(step({ state: "failed", error: refused }), refused)).toBe(
      "10.0.4.21 refused the connection on port 22. The SSH server there may not be running, or it listens on another port.",
    );
    const channel = { code: "ssh.other", args: { detail: "Failed to open channel (ConnectFailed)" }, message: "Failed to open channel (ConnectFailed)" };
    const behind = step({ via: "bastion", state: "failed", error: channel });
    expect(stepDetail(behind)).toBe("refused");
    expect(failureText(behind, channel)).toBe(
      "bastion could not connect to 10.0.4.21 on port 22. The host may be down, or nothing listens on port 22 there.",
    );
    const forbidden = { ...channel, args: { detail: "Failed to open channel (AdministrativelyProhibited)" } };
    expect(stepDetail(step({ via: "bastion", state: "failed", error: forbidden }))).toBe("not allowed");
    expect(failureText(behind, forbidden)).toMatch(/AllowTcpForwarding/);
    const auth = { code: "authFailed", args: { user: "deploy", host: "10.0.4.21" }, message: "authentication failed for deploy@10.0.4.21" };
    expect(failureText(step({ kind: "signIn", state: "failed", error: auth }), auth)).toMatch(/^web-01 did not accept any way/);
    const cancelled = { code: "cancelled", args: {}, message: "cancelled" };
    expect(failureText(step({ kind: "signIn", state: "failed", error: cancelled }), cancelled)).toBe(
      "Connecting was cancelled. Nothing more was sent to web-01.",
    );
    const changed = { code: "hostKeyChanged", args: {}, message: "changed" };
    expect(stepDetail(step({ kind: "hostKey", state: "failed", error: changed }))).toBe("key changed");
    expect(stepLabel(step({ kind: "hostKey", state: "failed", error: changed }), [])).toBe("The host key does not match the saved one");
    const replaced = step({ kind: "hostKey", state: "done", outcome: { kind: "replaced" } });
    expect(stepLabel(replaced, [replaced])).toBe("The host key of web-01 is replaced and saved");
    // No step to pin it on (the host is gone from the vault): the error as it is.
    const missing = { code: "notFound.host", args: {}, message: "host not found" };
    // Said on its own, as a sentence.
    expect(failureText(null, missing)).toBe("Host not found.");
    // A code nobody has words for: its English message.
    const odd = { code: "ssh.fromANewerCore", args: { detail: "Channel open failure" }, message: "Channel open failure" };
    expect(failureText(step({ kind: "shell", state: "failed", error: odd }), odd)).toBe(
      "web-01 let you sign in but did not open a shell: Channel open failure",
    );
  });

  it("have no position before the core reports any, nor once all are done", () => {
    expect(stepPosition([])).toBeNull();
    expect(positionText([], false)).toBeNull();
    expect(stepPosition([step({ state: "done" }), step({ kind: "shell", state: "done" })])).toBeNull();
    // Before the first step begins, the first is where it is.
    expect(stepPosition([step({}), step({ kind: "hostKey" })])).toEqual({ at: 1, count: 2 });
  });
});

describe("the events of connecting", () => {
  it("replace the steps, add to the log and leave the rest alone", () => {
    const steps = throughBastion();
    let state = applyConnectEvent(NOT_STARTED, { type: "steps", steps });
    expect(state.steps).toBe(steps);
    const line: ConnectLogLine = { at: 0, code: "connecting", args: { address: "203.0.113.10", port: "22" } };
    state = applyConnectEvent(state, { type: "log", line });
    expect(state.log).toEqual([line]);
    expect(applyConnectEvent(state, { type: "latency", ms: 24 })).toBe(state);
    expect(applyConnectEvent(state, { type: "noReply", seconds: 4 })).toBe(state);
    expect(NOT_STARTED.log).toEqual([]);
  });

  it("keep a long log to its last lines", () => {
    let state = NOT_STARTED;
    for (let i = 0; i < LOG_LIMIT + 20; i++) {
      state = applyConnectEvent(state, { type: "log", line: { at: i, code: "connecting", args: {} } });
    }
    expect(state.log).toHaveLength(LOG_LIMIT);
    expect(state.log[0].at).toBe(20);
  });

  it("are told apart from terminal output and the end of a session", () => {
    expect(isConnectEvent({ type: "steps", steps: [] })).toBe(true);
    expect(isConnectEvent({ type: "latency", ms: 3 })).toBe(true);
    expect(isConnectEvent({ type: "closed", exitCode: 0, error: null })).toBe(false);
    expect(isConnectEvent(new ArrayBuffer(2))).toBe(false);
    expect(isConnectEvent(null)).toBe(false);
  });
});

describe("the log", () => {
  it("reads as lines with the time, key types and short fingerprints", () => {
    applyLanguageSetting("en");
    const at = new Date(2026, 11, 2, 23, 6, 41).getTime();
    const log: ConnectLogLine[] = [
      { at, code: "connecting", args: { address: "203.0.113.10", port: "22" } },
      {
        at,
        code: "hostKeyMatches",
        args: { algorithm: "ssh-ed25519", fingerprint: "SHA256:pT4cW8nLq9TzW4bVr8YkE1sJd7GaF3uMiKx2LkQ9" },
      },
      { at: at + 1000, code: "signedInKey", args: { user: "ops", key: "ops-ed25519" } },
      { at: at + 11_000, code: "failed", args: {}, error: timeout },
    ];
    expect(logText(log)).toBe(
      [
        "23:06:41  connecting to 203.0.113.10:22",
        "23:06:41  host key ED25519 SHA256:pT4cW8n…x2LkQ9 matches Known Hosts",
        "23:06:42  signed in as ops with the key ops-ed25519",
        "23:06:52  connection to deploy@10.0.4.21:22 timed out",
      ].join("\n"),
    );
    applyLanguageSetting("ru");
    expect(logMessage(log[2])).toBe("вход как ops по ключу ops-ed25519");
  });

  it("shows a line it has no words for by its code", () => {
    expect(logMessage({ at: 0, code: "somethingNew", args: {} })).toBe("somethingNew");
  });
});
