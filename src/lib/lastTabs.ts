// The tabs of last time (Settings › General › When Elti starts): what is
// kept of them when they change, and how they come back at the start. Only
// where they were and how they were laid out is kept, never what was in them:
// no output, no snippet that was run, nothing typed.

import type { ConnectStep, Host, Id, Vault } from "./api";
import { hostColor } from "./colors";
import { hostTarget } from "./format";
import {
  type FilesTab,
  HOME,
  type PaneLayout,
  type Tab,
  type TerminalPane,
  type TerminalTab,
  layoutOrder,
  newPane,
  removeFromLayout,
  sharesOf,
  unsavedHost,
} from "./store";

const KEY = "elti.lastTabs";
const VERSION = 1;

interface SavedPane {
  id: string;
  /** `null` for a shell on this computer. */
  hostId: Id | null;
  /** The profile a local pane ran, and its name then (the list may come after the tabs). */
  profileId?: Id;
  title?: string;
  /** The tmux or screen session a pane on a host attached to. */
  session?: string;
}

type SavedTab = { kind: "terminal"; layout: PaneLayout; panes: SavedPane[]; focus: string } | { kind: "files"; hostId: Id };

export interface SavedTabs {
  version: number;
  tabs: SavedTab[];
  /** Which of `tabs` was in front; -1 for the hosts. */
  active: number;
}

function savePane(pane: TerminalPane): SavedPane {
  if (pane.hostId === null && pane.profileId) return { id: pane.id, hostId: null, profileId: pane.profileId, title: pane.title };
  if (pane.hostId !== null && pane.session) return { id: pane.id, hostId: pane.hostId, session: pane.session };
  return { id: pane.id, hostId: pane.hostId };
}

/** What is kept of the tabs open now. */
export function snapshotTabs(tabs: readonly Tab[], activeTab: string): SavedTabs {
  const kept: SavedTab[] = [];
  let active = -1;
  for (const tab of tabs) {
    if (tab.kind === "terminal") {
      // Reopening a direct SSH target requires typing it again. Kubernetes
      // may execute a credential plugin and is also opened explicitly.
      const canReopen = (pane: TerminalPane) => !pane.kubernetes && !unsavedHost(pane);
      const panes = tab.panes.filter(canReopen);
      if (panes.length === 0) continue;
      const layout = tab.panes.filter((pane) => !canReopen(pane))
        .reduce<PaneLayout | null>((layout, pane) => layout && removeFromLayout(layout, pane.id), tab.layout);
      if (layout) kept.push({ kind: "terminal", layout, panes: panes.map(savePane), focus: layoutOrder(layout).includes(tab.focus) ? tab.focus : layoutOrder(layout)[0] });
    } else if (tab.kind === "files") {
      kept.push({ kind: "files", hostId: tab.hostId });
    } else {
      // A kind of tab this does not know how to bring back.
      continue;
    }
    if (tab.id === activeTab) active = kept.length - 1;
  }
  return { version: VERSION, tabs: kept, active };
}

/** Keeps the tabs for next time; returns what was written, to skip writing it again. */
export function saveTabs(saved: SavedTabs, last?: string): string {
  const text = JSON.stringify(saved);
  if (text === last) return text;
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // Not being able to remember the tabs is not worth a word: they start empty next time.
  }
  return text;
}

/** The tabs kept last time; `null` when there are none, or what is there cannot be read. */
export function loadTabs(): SavedTabs | null {
  let text: string | null = null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    const saved = JSON.parse(text) as SavedTabs;
    if (saved?.version !== VERSION || !Array.isArray(saved.tabs)) return null;
    return saved;
  } catch {
    return null;
  }
}

/** The host and the jump hosts it is reached through, target first; a loop stops at the first repeat. */
function chainOf(host: Host, vault: Vault): Host[] {
  const chain = [host];
  let next = host.jumpHostId;
  while (next) {
    const jump = vault.hosts.find((h) => h.id === next);
    if (!jump || chain.includes(jump)) break;
    chain.push(jump);
    next = jump.jumpHostId;
  }
  return chain;
}

/**
 * Whether connecting to `host` would most likely ask something: a host key
 * that is not in Known Hosts (of it or of a jump host on the way), or a
 * sign-in with neither a saved password nor a vault key that opens without a
 * passphrase. The SSH agent may well sign in, but that cannot be known.
 */
export function wouldAsk(host: Host, vault: Vault): boolean {
  return chainOf(host, vault).some((hop) => {
    const known = vault.knownHosts.some((entry) => entry.host === hop.address && entry.port === hop.port);
    if (!known) return true;
    if (hop.hasPassword) return false;
    const key = vault.keys.find((k) => k.id === hop.keyId);
    return !key || (key.encrypted && !key.hasPassphrase);
  });
}

/**
 * The layout over `ids` (the panes that came back): the one saved, without
 * the panes that did not; all of them side by side when it does not hold
 * together any more.
 */
function layoutFor(saved: PaneLayout, savedIds: string[], ids: Map<string, string>): PaneLayout | null {
  let layout: PaneLayout | null = saved;
  const order = valid(saved) ? layoutOrder(saved) : null;
  const same = order && order.length === savedIds.length && order.every((id) => savedIds.includes(id));
  if (!same) layout = savedIds.length > 1 ? { split: "right", parts: savedIds.map((pane) => ({ pane })) } : savedIds[0] ? { pane: savedIds[0] } : null;
  for (const id of savedIds) if (!ids.has(id) && layout) layout = removeFromLayout(layout, id);
  return layout && renamed(layout, ids);
}

function valid(layout: unknown): layout is PaneLayout {
  if (!layout || typeof layout !== "object") return false;
  if ("pane" in layout) return typeof layout.pane === "string";
  if (!("split" in layout) || !("parts" in layout)) return false;
  const { split, parts } = layout as { split: unknown; parts: unknown };
  return (split === "right" || split === "down") && Array.isArray(parts) && parts.length > 0 && parts.every(valid);
}

function renamed(layout: PaneLayout, ids: Map<string, string>): PaneLayout {
  if ("pane" in layout) return { pane: ids.get(layout.pane) ?? layout.pane };
  const parts = layout.parts.map((part) => renamed(part, ids));
  // Shares that do not add up are put right; ones that cannot be are evened out.
  const shares = sharesOf(layout);
  const even = shares.every((share) => Math.abs(share - shares[0]) < 1e-9);
  return even ? { split: layout.split, parts } : { split: layout.split, parts, sizes: shares };
}

/**
 * The tabs of last time, as they come back: hosts that were deleted since,
 * and local shells where there are none, are left out; panes on a host that
 * would ask something wait for Connect (`held`), and files on such a host
 * are not opened. Every tab and pane gets a new id.
 */
export function restoreTabs(
  saved: SavedTabs,
  vault: Vault,
  options: { localTerminal: boolean },
): { tabs: Tab[]; activeTab: string } {
  const tabs: Tab[] = [];
  let activeTab = HOME;
  saved.tabs.forEach((kept, index) => {
    let tab: Tab | null = null;
    if (kept?.kind === "terminal" && Array.isArray(kept.panes)) {
      const ids = new Map<string, string>();
      const panes: TerminalPane[] = [];
      for (const savedPane of kept.panes) {
        if (typeof savedPane?.id !== "string" || ids.has(savedPane.id)) continue;
        const host = savedPane.hostId === null ? null : vault.hosts.find((h) => h.id === savedPane.hostId);
        if (host === undefined || (host === null && !options.localTerminal)) continue;
        const profile =
          host === null && typeof savedPane.profileId === "string"
            ? { id: savedPane.profileId, name: typeof savedPane.title === "string" ? savedPane.title : "" }
            : null;
        const pane = newPane(crypto.randomUUID(), host, null, profile);
        if (host && wouldAsk(host, vault)) pane.held = true;
        if (host && typeof savedPane.session === "string" && savedPane.session) pane.session = savedPane.session;
        ids.set(savedPane.id, pane.id);
        panes.push(pane);
      }
      const layout = panes.length > 0 ? layoutFor(kept.layout, kept.panes.map((pane) => pane?.id).filter((id): id is string => typeof id === "string"), ids) : null;
      if (layout) {
        // A tab's first pane has the tab's id.
        const first = layoutOrder(layout)[0];
        const terminal: TerminalTab = {
          id: first,
          kind: "terminal",
          panes,
          layout,
          focus: ids.get(kept.focus) ?? first,
          broadcast: null,
        };
        tab = terminal;
      }
    } else if (kept?.kind === "files") {
      // Files connect as soon as they are shown and have no steps to wait on:
      // a host that would ask something is left for the user to open.
      const host = vault.hosts.find((h) => h.id === kept.hostId);
      if (host && !wouldAsk(host, vault)) {
        const files: FilesTab = {
          id: crypto.randomUUID(),
          kind: "files",
          hostId: host.id,
          title: host.label,
          target: hostTarget(host),
          color: hostColor(host),
        };
        tab = files;
      }
    }
    if (!tab) return;
    tabs.push(tab);
    if (index === saved.active) activeTab = tab.id;
  });
  return { tabs, activeTab };
}

/**
 * The steps connecting to `host` will take, none of them started: what a
 * pane waiting for Connect shows. Outermost jump host first, as the core
 * plans them.
 */
export function plannedSteps(host: Host, vault: Vault): ConnectStep[] {
  const chain = chainOf(host, vault).reverse();
  const steps: ConnectStep[] = [];
  chain.forEach((hop, index) => {
    const base = {
      host: hop.label,
      address: hop.address,
      port: hop.port,
      user: hop.username,
      via: index > 0 ? chain[index - 1].label : null,
      target: hop === host,
      state: "pending" as const,
      ms: null,
      outcome: null,
      error: null,
    };
    steps.push({ ...base, kind: "reach" }, { ...base, kind: "hostKey" }, { ...base, kind: "signIn" });
  });
  const last = chain[chain.length - 1];
  steps.push({
    kind: "shell",
    host: last.label,
    address: last.address,
    port: last.port,
    user: last.username,
    via: null,
    target: true,
    state: "pending",
    ms: null,
    outcome: null,
    error: null,
  });
  return steps;
}
