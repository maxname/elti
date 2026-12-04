// The steps of connecting, as the core reports them (`ssh::progress`), and
// their words: what each step says, the detail beside it, why the attempt
// stopped and the lines of the log.

import type { ConnectEvent, ConnectLogLine, ConnectStep, CoreError } from "./api";
import { errorMessage } from "./api";
import { errorText } from "./errors";
import { formatAlgorithm, shortFingerprint } from "./format";
import { locale, t } from "./i18n";

/** What a view keeps of an attempt to connect. */
export interface Connecting {
  steps: ConnectStep[];
  log: ConnectLogLine[];
}

export const NOT_STARTED: Connecting = { steps: [], log: [] };

/** The log keeps this many lines; a long one loses its oldest. */
export const LOG_LIMIT = 500;

/** The attempt with one more event from the core; events about an open connection change nothing here. */
export function applyConnectEvent(state: Connecting, event: ConnectEvent): Connecting {
  switch (event.type) {
    case "steps":
      return { ...state, steps: event.steps };
    case "log": {
      const log = [...state.log, event.line];
      return { ...state, log: log.length > LOG_LIMIT ? log.slice(log.length - LOG_LIMIT) : log };
    }
    default:
      return state;
  }
}

/** Whether a message on a terminal's channel is about connecting or how quickly the server answers. */
export function isConnectEvent(message: unknown): message is ConnectEvent {
  if (typeof message !== "object" || message === null || !("type" in message)) return false;
  const type = (message as { type: unknown }).type;
  return type === "steps" || type === "log" || type === "latency" || type === "noReply";
}

/** The step that failed, if one did. */
export function failedStep(steps: ConnectStep[]): ConnectStep | null {
  return steps.find((step) => step.state === "failed") ?? null;
}

/**
 * Where the attempt is: the step under way (or the one it stopped at), from 1,
 * out of how many. Null when there are no steps or all are done.
 */
export function stepPosition(steps: ConnectStep[]): { at: number; count: number } | null {
  let index = steps.findIndex((step) => step.state === "running" || step.state === "failed");
  if (index < 0) index = steps.findIndex((step) => step.state === "pending");
  return index < 0 ? null : { at: index + 1, count: steps.length };
}

/** "Step 2 of 4" while connecting, "Stopped at step 4 of 7" once stopped; null without steps. */
export function positionText(steps: ConnectStep[], stopped: boolean): string | null {
  const position = stepPosition(steps);
  if (!position) return null;
  return stopped ? t("connect.stoppedAt", position) : t("connect.stepOf", position);
}

/** Whether any step goes through a jump host: then every step names its host. */
function jumped(steps: ConnectStep[]): boolean {
  return steps.some((step) => !step.target);
}

/** What a step says. A step that failed says what it was trying to do. */
export function stepLabel(step: ConnectStep, steps: ConnectStep[]): string {
  const done = step.state === "done";
  const values = { host: step.host, address: step.address, port: step.port, user: step.user, via: step.via ?? "" };
  const named = jumped(steps);
  switch (step.kind) {
    case "reach":
      if (step.via) return done ? t("connect.step.reachedVia", values) : t("connect.step.reachingVia", values);
      if (named) return done ? t("connect.step.reachedNamed", values) : t("connect.step.reachingNamed", values);
      return done ? t("connect.step.reached", values) : t("connect.step.reaching", values);
    case "hostKey":
      if (done && step.outcome?.kind === "trusted") return t("connect.step.hostKeyTrusted", values);
      if (done && step.outcome?.kind === "trustedOnce") return t("connect.step.hostKeyOnce", values);
      if (done && step.outcome?.kind === "replaced") return t("connect.step.hostKeyReplaced", values);
      if (step.state === "failed" && step.error?.code === "hostKeyChanged") {
        return named ? t("connect.step.hostKeyChangedOf", values) : t("connect.step.hostKeyChanged");
      }
      if (done) return t("connect.step.hostKeyMatches", values);
      return named ? t("connect.step.checkingHostKeyOf", values) : t("connect.step.checkingHostKey");
    case "signIn":
      if (done && step.outcome?.kind === "keyThenQuestion") {
        const key = { ...values, key: step.outcome.name };
        return step.target ? t("connect.step.keyAccepted", key) : t("connect.step.keyAcceptedBy", key);
      }
      if (step.target) return done ? t("connect.step.signedIn", values) : t("connect.step.signingIn", values);
      return done ? t("connect.step.signedInTo", values) : t("connect.step.signingInTo", values);
    case "question":
      if (step.target) return done ? t("connect.step.answered") : t("connect.step.answering");
      return done ? t("connect.step.answeredFrom", values) : t("connect.step.answeringFrom", values);
    case "shell":
      return done ? t("connect.step.shellOpen") : t("connect.step.openingShell");
    case "files":
      return done ? t("connect.step.filesOpen") : t("connect.step.openingFiles");
  }
}

/**
 * Why a jump host would not open a channel: by its code from the core, or, from
 * an older core, as the library names the server's reason ("Failed to open
 * channel (ConnectFailed)").
 */
function channelRefusal(error: CoreError | null): "refused" | "prohibited" | null {
  if (error?.code === "ssh.channelRefused") return "refused";
  if (error?.code === "ssh.channelProhibited") return "prohibited";
  if (error?.code !== "ssh.other") return null;
  const detail = error.args.detail ?? error.message;
  if (detail.includes("ConnectFailed")) return "refused";
  if (detail.includes("AdministrativelyProhibited")) return "prohibited";
  return null;
}

/** Seconds a step took, rounded, for "no answer in 10 s". */
function seconds(step: ConnectStep): number {
  return Math.max(1, Math.round((step.ms ?? 0) / 1000));
}

/** The short note at the end of a step's row: how long, with which key, or what went wrong. */
export function stepDetail(step: ConnectStep): string | null {
  if (step.state === "failed") {
    switch (step.error?.code) {
      case "timeout":
      case "io.timedOut":
      case "ssh.timeout":
        return t("connect.detail.noAnswer", { count: seconds(step) });
      case "io.connectionRefused":
        return t("connect.detail.refused");
      case "io.hostUnreachable":
      case "io.networkUnreachable":
        return t("connect.detail.unreachable");
      case "authFailed":
        return t("connect.detail.notAccepted");
      case "hostKeyChanged":
        return t("connect.detail.keyChanged");
      case "hostKeyRejected":
        return t("connect.detail.notTrusted");
      case "cancelled":
        return t("connect.detail.cancelled");
      case "ssh.channelRefused":
      case "ssh.channelProhibited":
      case "ssh.other": {
        const refusal = channelRefusal(step.error);
        return refusal === "refused" ? t("connect.detail.refused") : refusal === "prohibited" ? t("connect.detail.notAllowed") : null;
      }
      default:
        return null;
    }
  }
  if (step.state !== "done") return null;
  if (step.kind === "reach" && step.ms !== null) return t("connect.detail.ms", { ms: step.ms });
  switch (step.outcome?.kind) {
    case "key":
      return step.outcome.name;
    case "password":
      return t("connect.detail.password");
    case "agent":
      return t("connect.detail.agent");
    default:
      return null;
  }
}

/** Codes that mean the connection went away in the middle of a step. */
const DROPPED = new Set(["ssh.disconnected", "io.connectionReset"]);

/** Why the attempt stopped and what to look at, for the paragraph under the steps. */
export function failureText(step: ConnectStep | null, error: CoreError | null): string {
  if (!error) return "";
  const reason = errorMessage(error);
  if (!step) return errorText(error);
  const values = {
    host: step.host,
    address: step.address,
    port: step.port,
    user: step.user,
    via: step.via ?? "",
    count: seconds(step),
    reason,
  };
  const code = error.code;
  if (code === "cancelled") return t("connect.why.cancelled", values);
  if (DROPPED.has(code)) return t("connect.why.dropped", values);
  switch (step.kind) {
    case "reach":
      if (step.via) {
        if (code === "timeout") return t("connect.why.viaNoAnswer", values);
        const refusal = channelRefusal(error);
        if (refusal === "refused") return t("connect.why.viaRefused", values);
        if (refusal === "prohibited") return t("connect.why.viaProhibited", values);
        return t("connect.why.viaFailed", values);
      }
      if (code === "timeout" || code === "io.timedOut") return t("connect.why.noAnswer", values);
      if (code === "io.connectionRefused") return t("connect.why.refused", values);
      if (code === "io.hostUnreachable" || code === "io.networkUnreachable") return t("connect.why.unreachable", values);
      return t("connect.why.reachFailed", values);
    case "hostKey":
      if (code === "hostKeyChanged") return t("connect.why.hostKeyChanged", values);
      if (code === "hostKeyRejected") return t("connect.why.hostKeyRejected", values);
      if (code === "timeout") return t("connect.why.handshakeTimeout", values);
      return t("connect.why.handshakeFailed", values);
    case "signIn":
    case "question":
      if (code === "authFailed") return t("connect.why.authFailed", values);
      return t("connect.why.signInFailed", values);
    case "shell":
      return t("connect.why.shellFailed", values);
    case "files":
      return t("connect.why.filesFailed", values);
  }
}

/** "23:06:41", in the language spoken. */
export function logTime(at: number): string {
  return new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(at);
}

/** A line of the log without its time. */
export function logMessage(line: ConnectLogLine): string {
  if (line.code === "failed") return line.error ? errorMessage(line.error) : t("connect.log.failed");
  const values: Record<string, string> = { ...line.args };
  if (line.args.algorithm) values.type = formatAlgorithm(line.args.algorithm);
  if (line.args.fingerprint) values.fingerprint = shortFingerprint(line.args.fingerprint);
  const key = `connect.log.${line.code}`;
  const text: unknown = t(key as never, values);
  // A line from a newer core than these words: its code is better than nothing.
  return typeof text === "string" && text !== key ? text : line.code;
}

/** The whole log as text, a line each, for the clipboard. */
export function logText(log: ConnectLogLine[]): string {
  return log.map((line) => `${logTime(line.at)}  ${logMessage(line)}`).join("\n");
}
