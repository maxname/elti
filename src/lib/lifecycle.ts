// A phone taking Elti off the screen and giving it back (src-tauri/src/mobile).
//
// iOS suspends Elti soon after it leaves the screen, and the system may drop
// its connections meanwhile; Android keeps them with a foreground service,
// but a network that changed on the way can still drop one. When Elti is
// back, every session whose connection was lost is reconnected at once, as
// "Reconnect" would: the retries counted down while Elti was suspended
// never ran.

import { type TerminalPane, type Tab, useStore } from "./store";

/** The panes on hosts whose connection went away and that are not trying again already. */
export function lostPanes(tabs: Tab[]): TerminalPane[] {
  return tabs
    .flatMap((tab) => (tab.kind === "terminal" ? tab.panes : []))
    .filter((pane) => (pane.hostId !== null || pane.quickTarget) && pane.lostAt !== null && pane.status === "failed");
}

/** Elti is on the screen again: the lost sessions reconnect. */
export function onForeground() {
  const store = useStore.getState();
  for (const pane of lostPanes(store.tabs)) store.reconnect(pane.id);
}
