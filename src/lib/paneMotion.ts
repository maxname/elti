// Panes that come and go beside a list or a terminal: the sidebar, the
// inspector and the snippets (docs/ui-rules.md, section 15, "Панель"). A pane
// travels for 240 ms and what is beside it takes the room as it goes. A
// terminal beside it is not laid out again on every frame of that: it waits
// for the movement to end (`onPanesSettled`) and fits itself once.
//
// A pane that comes in is animated where it is. One that goes is already gone
// from React: an inert copy of it holds its place and travels out, as sheets
// leave (leaveAsGhost in motion.ts).

import { animates, inertCopy, reducedMotion, REDUCED_MS } from "./motion";

/** Shift: how long a pane takes to come or go (--t-shift). */
export const PANE_MS = 240;
/** Travel: between two places of rest (--ease-travel). */
export const EASE_TRAVEL = "cubic-bezier(0.45, 0, 0.25, 1)";

/** The edge of the window a pane lives at, and goes out past. */
export type PaneSide = "left" | "right";

// ---- at rest ----------------------------------------------------------------

let moving = 0;
const listeners = new Set<() => void>();

/** Whether a pane is on its way in or out right now. */
export function panesMoving(): boolean {
  return moving > 0;
}

/** Calls `settled` whenever the last pane in motion has come to rest. Returns the way to stop. */
export function onPanesSettled(settled: () => void): () => void {
  listeners.add(settled);
  return () => {
    listeners.delete(settled);
  };
}

/** One more pane in motion; the function returned says it has stopped (once, however often it is called). */
function begin(): () => void {
  moving += 1;
  let over = false;
  return () => {
    if (over) return;
    over = true;
    moving -= 1;
    if (moving === 0) for (const settled of [...listeners]) settled();
  };
}

/**
 * Holds the terminals at their size while something else changes the room
 * they have, a divider being dragged: they fit once, when the function
 * returned is called (once, however often it is called).
 */
export function holdPanes(): () => void {
  return begin();
}

// ---- asked for --------------------------------------------------------------

// A pane moves only when it was shown or hidden by itself. One that comes and
// goes with its screen (another section of the vault, a tab closed, the
// window just opened) is simply there or not.
const toggled = new Set<string>();

/** Pane `name` has just been asked to come or go: its arrival or departure in this commit moves. */
export function markToggled(name: string): void {
  toggled.add(name);
}

/** The commit that showed or hid pane `name` is over. */
export function clearToggled(name: string): void {
  toggled.delete(name);
}

export function isToggled(name: string): boolean {
  return toggled.has(name);
}

// ---- moving -----------------------------------------------------------------

type Margin = "marginLeft" | "marginRight";

function marginOf(side: PaneSide): Margin {
  return side === "left" ? "marginLeft" : "marginRight";
}

/** How far out a pane is pushed, in px: 0 where it rests, `-width` once it is out of sight. */
function offsetOf(node: HTMLElement, margin: Margin): number {
  const value = parseFloat(getComputedStyle(node)[margin]);
  return Number.isFinite(value) ? value : 0;
}

/** How long the rest of a journey takes, `distance` out of `width`. */
export function travelTime(distance: number, width: number): number {
  if (width <= 0) return 0;
  return Math.round(PANE_MS * Math.min(1, Math.max(0, distance / width)));
}

/** The copies of panes on their way out, by name: one taken back turns round where it got to. */
const leaving = new Map<string, { copy: HTMLElement; margin: Margin; stop(): void }>();

/**
 * Pane `node` has just appeared: it comes in from its edge while what is
 * beside it gives up the room. One that was on its way out comes back from
 * where it got to. Under Reduce Motion it only fades in.
 */
export function slideIn(node: HTMLElement, name: string, side: PaneSide): void {
  if (!animates()) return;
  const margin = marginOf(side);
  const width = node.offsetWidth;
  const going = leaving.get(name);
  const from = going && going.margin === margin && going.copy.isConnected ? Math.min(0, offsetOf(going.copy, margin)) : -width;
  const duration = reducedMotion() ? 0 : travelTime(-from, width);
  // Counted as moving before the copy it replaces stops, so that the terminal
  // does not take that moment for the end of all movement and fit halfway.
  const done = duration > 0 ? begin() : null;
  going?.stop();

  if (reducedMotion()) {
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: REDUCED_MS, easing: "linear" });
    return;
  }
  if (!done) return;
  const animation = node.animate([{ [margin]: `${from}px` }, { [margin]: "0px" }], { duration, easing: EASE_TRAVEL });
  animation.finished.then(done, done);
}

/**
 * Pane `node` is being taken away (call it from a layout effect's cleanup,
 * while it is still in the document). An inert copy of it takes its place and
 * goes out past its edge, then is removed; under Reduce Motion the copy fades
 * where it is.
 */
export function slideOut(node: HTMLElement, name: string, side: PaneSide): void {
  const parent = node.parentNode;
  const next = node.nextSibling;
  const previous = node.previousSibling;
  if (!parent || !animates() || !node.isConnected) return;
  const margin = marginOf(side);
  const width = node.offsetWidth;
  const at = Math.min(0, offsetOf(node, margin));
  if (width === 0) return;

  const copy = inertCopy(node);
  copy.classList.add("leaving");
  // Lists keep where they were scrolled to, the pane itself among them.
  const ownScroll = node.scrollTop;
  const scrolled: [number, number][] = [];
  node.querySelectorAll("*").forEach((element, index) => {
    if (element.scrollTop) scrolled.push([index, element.scrollTop]);
  });

  queueMicrotask(() => {
    // Still there after all, or going with everything around it: nothing to show.
    if (node.isConnected || !parent.isConnected) return;
    // In the pane's own place, as leaveAsGhost does: before the sibling that
    // followed it, or after the one before it, or first of all.
    const before =
      next && next.parentNode === parent ? next : previous && previous.parentNode === parent ? previous.nextSibling : parent.firstChild;
    parent.insertBefore(copy, before);
    const twins = copy.querySelectorAll("*");
    for (const [index, top] of scrolled) twins[index].scrollTop = top;
    if (ownScroll) copy.scrollTop = ownScroll;

    const done = begin();
    const animation = reducedMotion()
      ? copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: REDUCED_MS, easing: "linear", fill: "forwards" })
      : copy.animate([{ [margin]: `${at}px` }, { [margin]: `${-width}px` }], {
          duration: Math.max(1, travelTime(width + at, width)),
          easing: EASE_TRAVEL,
          fill: "forwards",
        });
    const entry = {
      copy,
      margin,
      stop: () => {
        if (leaving.get(name) === entry) leaving.delete(name);
        animation.cancel();
        copy.remove();
        done();
      },
    };
    leaving.get(name)?.stop();
    leaving.set(name, entry);
    animation.finished.then(entry.stop, entry.stop);
  });
}
