// What the context menu of a tab does: close it, close the others or those to
// its right, open the same thing again beside it, split it. Closing goes the
// way the close button goes (`requestCloseTab`), so a tab with a running
// session or unsaved edits still asks.

import { type MenuAction, type MenuEntry, SEPARATOR } from "./contextMenu";
import { t } from "./i18n";
import { shortcutText } from "./shortcuts";
import { type Tab, focusedPane, useStore } from "./store";
import { askTerminal } from "./terminalRequests";

/** Stops the closing of several tabs that is under way, if any. */
let stopClosing: (() => void) | null = null;

/**
 * Closes tabs `ids`, in the order given. One that would ask first (a running
 * session, unsaved edits) asks, by its name, and the rest wait for the
 * answer: Cancel leaves that tab and every tab after it open.
 */
export function closeTabs(ids: readonly string[]): void {
  stopClosing?.();
  const queue = [...ids];
  let asked: string | null = null;
  let stopped = false;
  const step = () => {
    while (!stopped && queue.length > 0) {
      const state = useStore.getState();
      // Something else is being asked about: wait for its answer.
      if (state.closing) return;
      if (asked !== null) {
        // The answer to the last question was no: the tab is still there.
        const kept = state.tabs.some((tab) => tab.id === asked);
        asked = null;
        if (kept) break;
      }
      const id = queue.shift() as string;
      if (!state.tabs.some((tab) => tab.id === id)) continue;
      state.requestCloseTab(id);
      if (useStore.getState().closing) {
        asked = id;
        return;
      }
    }
    stop();
  };
  // The answer takes the question away first and closes the tab after: look once it has done both.
  const unsubscribe = useStore.subscribe((state, before) => {
    if (state.closing !== before.closing && !state.closing) queueMicrotask(step);
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    if (stopClosing === stop) stopClosing = null;
  };
  stopClosing = stop;
  step();
}

/**
 * Whether the same thing can be opened in another tab: a terminal on its
 * host (the pane with the keyboard's, in a split tab), a local shell, a pod.
 * Files have one tab per host, and a snippet's run is not run twice by this.
 */
export function canDuplicate(tab: Tab): boolean {
  if (tab.kind === "kubeLogs") return true;
  if (tab.kind !== "terminal") return false;
  const pane = focusedPane(tab);
  if (pane.kubernetes || pane.quickTarget || pane.hostId === null) return true;
  // A host deleted since cannot be connected to again.
  return useStore.getState().vault.hosts.some((host) => host.id === pane.hostId);
}

/** Opens what tab `id` shows in a new tab, right after it. A split tab gives a tab of the pane with the keyboard. */
export function duplicateTab(id: string): void {
  const state = useStore.getState();
  const at = state.tabs.findIndex((tab) => tab.id === id);
  const tab = state.tabs[at];
  if (!tab || !canDuplicate(tab)) return;
  if (tab.kind === "kubeLogs") state.openKubernetes(tab.kubernetes, "logs");
  else if (tab.kind === "terminal") {
    const pane = focusedPane(tab);
    const host = state.vault.hosts.find((h) => h.id === pane.hostId) ?? null;
    if (pane.kubernetes) state.openKubernetes(pane.kubernetes, "shell");
    else if (host) state.openTerminal(host);
    else if (pane.quickTarget) state.openQuickSsh(pane.quickTarget);
    else state.openEnvironment(pane.profileId ?? null);
  }
  const now = useStore.getState();
  // The new tab came to the front, at the end of the strip.
  if (now.tabs.length > state.tabs.length && now.activeTab !== id) now.moveTab(now.activeTab, at + 1);
}

/** Splits terminal tab `id` beside its pane with the keyboard, on the same host, as the split keys do. */
export function splitTab(id: string, direction: "right" | "down"): void {
  useStore.getState().activate(id);
  askTerminal({ tabId: id, kind: "split", direction });
}

/** What can be done with tab `id`, from its context menu. */
export function tabActions(id: string, mac: boolean): Record<"close" | "closeOthers" | "closeRight" | "duplicate" | "splitRight" | "splitDown", MenuAction> | null {
  const { tabs } = useStore.getState();
  const at = tabs.findIndex((tab) => tab.id === id);
  const tab = tabs[at];
  if (!tab) return null;
  const others = tabs.filter((other) => other.id !== id).map((other) => other.id);
  const right = tabs.slice(at + 1).map((other) => other.id);
  const terminal = tab.kind === "terminal";
  return {
    close: { id: "close", label: t("contextMenu.closeTab"), keys: shortcutText("closeTab", mac), run: () => useStore.getState().requestCloseTab(id) },
    closeOthers: { id: "closeOthers", label: t("contextMenu.closeOthers"), disabled: others.length === 0, run: () => closeTabs(others) },
    closeRight: { id: "closeRight", label: t("contextMenu.closeRight"), disabled: right.length === 0, run: () => closeTabs(right) },
    duplicate: { id: "duplicate", label: t("contextMenu.duplicateTab"), disabled: !canDuplicate(tab), run: () => duplicateTab(id) },
    splitRight: { id: "splitRight", label: t("contextMenu.splitRight"), keys: shortcutText("splitRight", mac), disabled: !terminal, run: () => splitTab(id, "right") },
    splitDown: { id: "splitDown", label: t("contextMenu.splitDown"), keys: shortcutText("splitDown", mac), disabled: !terminal, run: () => splitTab(id, "down") },
  };
}

/** The context menu of tab `id`; splitting is listed for a terminal only. */
export function tabMenu(id: string, mac: boolean): MenuEntry[] {
  const actions = tabActions(id, mac);
  if (!actions) return [];
  const terminal = !actions.splitRight.disabled;
  return [
    actions.close,
    actions.closeOthers,
    actions.closeRight,
    SEPARATOR,
    actions.duplicate,
    terminal && SEPARATOR,
    terminal && actions.splitRight,
    terminal && actions.splitDown,
  ];
}
