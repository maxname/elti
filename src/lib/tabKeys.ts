// The keys of the window that go between tabs, move a tab along the strip
// and change the terminal's font size. App.tsx catches them before a
// terminal sees the keys; what they do is here, on the store alone.

import { DEFAULT_SETTINGS } from "./api";
import { type FontSizeStep, steppedFontSize } from "./fontSize";
import { type KeyLike, whichShortcut } from "./shortcuts";
import { HOME, useStore } from "./store";
import { stepped } from "./tabStrip";

/** Brings the tab at `index` to the front, Hosts being the first; nothing when there is none. */
export function showTab(index: number): void {
  const { tabs, activate } = useStore.getState();
  const ids = [HOME, ...tabs.map((tab) => tab.id)];
  if (ids[index]) activate(ids[index]);
}

/** Goes `by` tabs on from the one in front, round the ends. */
export function stepTab(by: number): void {
  const { tabs, activeTab, activate } = useStore.getState();
  activate(stepped([HOME, ...tabs.map((tab) => tab.id)], activeTab, by));
}

type Moved = (tabId: string) => void;
const movedListeners = new Set<Moved>();

/** Tells `listener` of every tab moved from the keyboard (the strip says where it is now); returns how to stop. */
export function onTabMoved(listener: Moved): () => void {
  movedListeners.add(listener);
  return () => void movedListeners.delete(listener);
}

/**
 * Moves the tab in front one place left (`by` -1) or right (1). The Hosts
 * tab stays first, and a tab at an end stays there.
 */
export function moveActiveTab(by: -1 | 1): void {
  const { tabs, activeTab, moveTab } = useStore.getState();
  const at = tabs.findIndex((tab) => tab.id === activeTab);
  if (at < 0) return;
  moveTab(activeTab, at + by);
  for (const listener of movedListeners) listener(activeTab);
}

/**
 * The terminal's font size from the keyboard: the size of Settings › Terminal,
 * for every terminal, kept as any setting is. Only with a terminal in front,
 * where the change is seen (false elsewhere: the key is not Elti's then); at
 * a limit the key does nothing.
 */
export function stepFontSize(step: FontSizeStep): boolean {
  const { tabs, activeTab, settings, saveSettings } = useStore.getState();
  if (tabs.find((tab) => tab.id === activeTab)?.kind !== "terminal") return false;
  const fontSize = steppedFontSize(settings.terminal.fontSize, step, DEFAULT_SETTINGS.terminal.fontSize);
  if (fontSize !== settings.terminal.fontSize) void saveSettings((now) => ({ ...now, terminal: { ...now.terminal, fontSize } }));
  return true;
}

/** Does what the key asks of the tabs or the font, if it is one of theirs; false when it is not. */
export function tabKey(event: KeyLike, mac: boolean): boolean {
  const which = whichShortcut(event, ["goToTab", "nextTab", "previousTab", "moveTabLeft", "moveTabRight", "fontBigger", "fontSmaller", "fontReset"], mac);
  if (which === "goToTab") showTab(Number((event.code ?? "").slice(5)) - 1);
  else if (which === "nextTab") stepTab(1);
  else if (which === "previousTab") stepTab(-1);
  else if (which === "moveTabLeft") moveActiveTab(-1);
  else if (which === "moveTabRight") moveActiveTab(1);
  // The web view's own zoom is off (Tauri's default), so these keys are free for the terminal's font.
  else if (which === "fontBigger") return stepFontSize("bigger");
  else if (which === "fontSmaller") return stepFontSize("smaller");
  else if (which === "fontReset") return stepFontSize("reset");
  else return false;
  return true;
}
