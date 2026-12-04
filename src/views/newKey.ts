// Installing a new key on the hosts picked in the New Key sheet, and the one
// line the status bar says about it afterwards.

import { type Host, type Id, errorMessage } from "../lib/api";
import { locale, t } from "../lib/i18n";

export type Installed = "added" | "alreadyThere";

export interface Outcome {
  host: Host;
  /** How it went on this host, or why it did not. */
  result: { ok: true; installed: Installed } | { ok: false; error: unknown };
}

/**
 * Installs the key on each host in turn, never two at once: signing in may
 * ask about a host key or a password, and those questions come one sheet at
 * a time. A host that fails, or whose question is cancelled, is noted and the
 * next one is tried all the same.
 */
export async function installOnHosts(
  keyId: Id,
  hosts: readonly Host[],
  install: (keyId: Id, hostId: Id) => Promise<Installed>,
  onStart?: (host: Host, index: number) => void,
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const [index, host] of hosts.entries()) {
    onStart?.(host, index);
    try {
      outcomes.push({ host, result: { ok: true, installed: await install(keyId, host.id) } });
    } catch (error) {
      outcomes.push({ host, result: { ok: false, error } });
    }
  }
  return outcomes;
}

/** The status bar's line once a new key is made and, where asked, installed. */
export function installSummary(name: string, outcomes: readonly Outcome[]): { text: string; tone: "info" | "error" } {
  const count = outcomes.length;
  if (count === 0) return { text: t("keys.new.created", { name }), tone: "info" };

  const failed = outcomes.filter((outcome) => !outcome.result.ok);
  if (failed.length === 0) {
    const text = count === 1 ? t("keys.new.installedOne", { name, host: outcomes[0].host.label }) : t("keys.new.installed", { name, count });
    return { text, tone: "info" };
  }

  const first = failed[0];
  const reason = first.result.ok ? "" : errorMessage(first.result.error);
  const host = first.host.label;
  const done = count - failed.length;
  if (count === 1) return { text: t("keys.new.notInstalled", { name, host, reason }), tone: "error" };
  if (failed.length === 1) return { text: t("keys.new.failedOne", { name, done, count, host, reason }), tone: "error" };
  const hosts = new Intl.ListFormat(locale(), { type: "conjunction" }).format(failed.map((outcome) => outcome.host.label));
  return { text: t("keys.new.failedSeveral", { name, done, count, hosts, host, reason }), tone: "error" };
}
