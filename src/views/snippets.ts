// What the snippet screens work out about a snippet: where it runs, how its
// last run reads, and what pressing Run does. Kept apart from the views so
// that it can be tested without rendering them.

import type { Group, Host, Id, Snippet } from "../lib/api";
import { formatWhen } from "../lib/format";
import { locale, t } from "../lib/i18n";

/** The chosen hosts that are still in the vault, in the snippet's order. */
export function chosenHosts(snippet: Pick<Snippet, "hostIds">, hosts: readonly Host[]): Host[] {
  return snippet.hostIds.flatMap((id) => hosts.find((host) => host.id === id) ?? []);
}

/**
 * What Run does with a snippet from the Snippets screen:
 * - "pick": it runs in a terminal, and there is none in front, so a host is picked first;
 * - "hosts": it opens a session on each chosen host;
 * - "choose": it is for chosen hosts, but none is left, so the editor opens.
 */
export type RunPlan = { kind: "pick" } | { kind: "hosts"; hosts: Host[] } | { kind: "choose" };

export function runPlan(snippet: Snippet, hosts: readonly Host[]): RunPlan {
  if (snippet.runsOn !== "chosenHosts") return { kind: "pick" };
  const chosen = chosenHosts(snippet, hosts);
  return chosen.length > 0 ? { kind: "hosts", hosts: chosen } : { kind: "choose" };
}

/** The inspector's Run button: where pressing it takes the snippet. */
export function runLabel(snippet: Snippet, hosts: readonly Host[]): string {
  const plan = runPlan(snippet, hosts);
  if (plan.kind === "pick") return t("snippets.runEllipsis");
  if (plan.kind === "choose") return t("snippets.chooseHostsEllipsis");
  if (plan.hosts.length === 1) return t("snippets.runOnHost", { host: plan.hosts[0].label });
  return t("snippets.runOnHosts", { count: plan.hosts.length });
}

/** The "Runs on" column: the current terminal, the one host, how many hosts, or none left. */
export type RunsOn = { kind: "current" } | { kind: "host"; host: Host } | { kind: "hosts"; count: number } | { kind: "none" };

export function runsOn(snippet: Snippet, hosts: readonly Host[]): RunsOn {
  if (snippet.runsOn !== "chosenHosts") return { kind: "current" };
  const chosen = chosenHosts(snippet, hosts);
  if (chosen.length === 0) return { kind: "none" };
  if (chosen.length === 1) return { kind: "host", host: chosen[0] };
  return { kind: "hosts", count: chosen.length };
}

function clock(date: Date): string {
  return date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Whether a time falls today or yesterday here, or earlier (or later). */
function dayOf(timestamp: number, now: number): "today" | "yesterday" | null {
  const date = new Date(timestamp);
  if (sameDay(date, new Date(now))) return "today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return sameDay(date, yesterday) ? "yesterday" : null;
}

/**
 * The day and month (with the year when it is another one) of a time before
 * yesterday. A time ahead of the clock on another day reads the same way
 * rather than as "just now".
 */
function earlier(timestamp: number, now: number): string {
  return formatWhen(timestamp, timestamp > now ? timestamp + 2 * 86_400_000 : now);
}

/** "today at 23:02", "yesterday at 17:20", "18 Nov". */
function whenRan(timestamp: number, now: number): string {
  const day = dayOf(timestamp, now);
  if (day === null) return earlier(timestamp, now);
  return t(day === "today" ? "snippets.lastRun.today" : "snippets.lastRun.yesterday", { time: clock(new Date(timestamp)) });
}

/** The inspector's line under the name: "Last run today at 23:02 on 6 hosts". */
export function lastRunLine(snippet: Snippet, hosts: readonly Host[], now = Date.now()): string {
  if (snippet.lastRunAt === null) return t("snippets.lastRun.never");
  const when = whenRan(snippet.lastRunAt, now);
  const ran = snippet.lastRunHostIds;
  if (ran.length === 0) return t("snippets.lastRun.local", { when });
  if (ran.length === 1) {
    const host = hosts.find((h) => h.id === ran[0]);
    if (host) return t("snippets.lastRun.onHost", { when, host: host.label });
  }
  return t("snippets.lastRun.onHosts", { when, count: ran.length });
}

/** The "Last run" column, as the mockup writes it: "Today, 22:58", "Yesterday, 17:20", "18 Nov", or "Never". */
export function lastRunCell(snippet: Snippet, now = Date.now()): string {
  if (snippet.lastRunAt === null) return t("common.never");
  const day = dayOf(snippet.lastRunAt, now);
  if (day === null) return earlier(snippet.lastRunAt, now);
  return t(day === "today" ? "when.today" : "when.yesterday", { time: clock(new Date(snippet.lastRunAt)) });
}

/** Hosts in the order the vault shows them: group by group as the user made them, then those in none. */
export function hostsInOrder(hosts: readonly Host[], groups: readonly Group[]): Host[] {
  const known = new Set(groups.map((group) => group.id));
  return [
    ...groups.flatMap((group) => hosts.filter((host) => host.groupId === group.id)),
    ...hosts.filter((host) => !host.groupId || !known.has(host.groupId)),
  ];
}

/** Ticks or unticks a host, keeping the others in the order they were ticked. */
export function toggleHost(ids: readonly Id[], id: Id, on: boolean): Id[] {
  const rest = ids.filter((other) => other !== id);
  return on ? [...rest, id] : rest;
}
