// The system's Back on a phone: Android's back button or gesture, and on an
// iPhone a swipe in from the left edge. Each opens nothing of its own; it
// goes back from whatever is on top, as the Back in its bar or the sheet's
// Cancel would.
//
// What can be gone back from says so while it is on the screen (useBack):
// a pushed page's bar (PhoneNav), a sheet, Back to the sections. The top one
// is the last of them in the page: sheets are drawn in #overlay after
// everything, and a page pushed over another comes after it. One in a layer
// out of sight (another tab, a pane not shown, the lock screen up) does not
// count. With nothing to go back from, the shell decides (PhoneShell): to
// Hosts from another section, and from Hosts out of the way, as the system
// would, without closing a connection.

import { onBackButtonPress } from "@tauri-apps/api/app";
import { type RefObject, useEffect, useRef } from "react";

import { useLayerActive } from "../components/ui";

type Entry = { element: RefObject<Element | null>; back: RefObject<() => void> };

const entries = new Set<Entry>();

/**
 * While the component is on the screen (its layer in front, `enabled`), the
 * system's Back runs `back` if `element` is the last such thing in the page.
 */
export function useBack(element: RefObject<Element | null>, back: () => void, enabled = true) {
  const active = useLayerActive();
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    if (!active || !enabled) return;
    const entry: Entry = { element, back: latest };
    entries.add(entry);
    return () => {
      entries.delete(entry);
    };
  }, [active, enabled, element]);
}

/** The thing Back would go back from: the last in the page, or null. */
function top(): Entry | null {
  let found: Entry | null = null;
  for (const entry of entries) {
    const node = entry.element.current;
    if (!node?.isConnected || node.closest("[inert]")) continue;
    const here = found?.element.current;
    if (!here || here.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) found = entry;
  }
  return found;
}

/** Goes back from what is on top; false when there was nothing to go back from. */
export function goBack(): boolean {
  const entry = top();
  if (!entry) return false;
  entry.back.current();
  return true;
}

/** How far in from the left edge a swipe back starts, and how far it must go. */
export const BACK_EDGE = 24;
const EDGE = BACK_EDGE;
const DISTANCE = 64;

/**
 * Calls `back` on a swipe from the left edge to the right (iOS's own
 * gesture for Back, which a web view does not make), and keeps that touch
 * from whatever is under it (the session's header switches shells on a
 * swipe).
 */
export function listenForEdgeSwipe(target: Window, back: () => void): () => void {
  let start: { x: number; y: number; id: number } | null = null;
  const begin = (event: TouchEvent) => {
    const point = event.touches[0];
    start = event.touches.length === 1 && point && point.clientX <= EDGE ? { x: point.clientX, y: point.clientY, id: point.identifier } : null;
  };
  const end = (event: TouchEvent) => {
    const from = start;
    start = null;
    if (!from) return;
    const point = [...event.changedTouches].find((touch) => touch.identifier === from.id);
    if (!point) return;
    const dx = point.clientX - from.x;
    const dy = Math.abs(point.clientY - from.y);
    if (dx < DISTANCE || dy > dx / 2) return;
    event.stopPropagation();
    back();
  };
  const cancel = () => {
    start = null;
  };
  target.addEventListener("touchstart", begin, { capture: true, passive: true });
  target.addEventListener("touchend", end, { capture: true });
  target.addEventListener("touchcancel", cancel, { capture: true, passive: true });
  return () => {
    target.removeEventListener("touchstart", begin, { capture: true });
    target.removeEventListener("touchend", end, { capture: true });
    target.removeEventListener("touchcancel", cancel, { capture: true });
  };
}

/**
 * The system's Back on `os`: Android's button and gesture (taken over from
 * the web view, which would otherwise close the app), an edge swipe on an
 * iPhone. `atRoot` runs when nothing on the screen goes back.
 */
export function listenForSystemBack(os: string, atRoot: () => void): () => void {
  const back = () => {
    if (!goBack()) atRoot();
  };
  if (os === "ios") return listenForEdgeSwipe(window, back);
  if (os !== "android") return () => undefined;
  let live = true;
  let stop: (() => void) | undefined;
  onBackButtonPress(back).then(
    (listener) => {
      if (live) stop = () => void listener.unregister();
      else void listener.unregister();
    },
    () => undefined,
  );
  return () => {
    live = false;
    stop?.();
  };
}
