// Movement that CSS cannot do by itself (docs/ui-rules.md, section 15): a
// layer that React has already taken away playing its way out, and a group of
// rows opening and closing under its header. Everything here only moves
// pixels: the state it shows has already changed, so the keyboard and the
// pointer never wait for it.

/** Easing for what appears or grows: --ease-arrive in styles.css. */
export const EASE_ARRIVE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Change: a switch, a segment, a group opening (--t-change). */
export const CHANGE_MS = 150;
/** Under Reduce Motion a slide becomes a fade this long. */
export const REDUCED_MS = 100;
/** A group longer than this opens and closes at once: rows that far down are not watched. */
export const LONG_GROUP = 30;

/** Whether this engine animates at all. jsdom does not, and there is nothing to watch there. */
export function animates(): boolean {
  return typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.animate === "function";
}

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Plays a one-off CSS animation again, even if its class is already there. */
export function replay(node: HTMLElement, className: string): void {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/**
 * A copy of `node` that only looks like it: nobody can find it by role, focus
 * it, click it or take it for the real thing by its id.
 */
export function inertCopy(node: HTMLElement): HTMLElement {
  const copy = node.cloneNode(true) as HTMLElement;
  // What a field holds is not an attribute, so the clone would show it empty.
  const fields = node.querySelectorAll<Field>("input, textarea, select");
  const twins = copy.querySelectorAll<Field>("input, textarea, select");
  fields.forEach((field, index) => {
    const twin = twins[index];
    if (!twin) return;
    twin.value = field.value;
    if (field instanceof HTMLInputElement && twin instanceof HTMLInputElement) twin.checked = field.checked;
  });
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of ["id", "role", "aria-modal", "data-row", "data-autofocus", "data-tauri-drag-region"]) element.removeAttribute(name);
  }
  copy.setAttribute("aria-hidden", "true");
  copy.setAttribute("inert", "");
  return copy;
}

/**
 * A layer that has just been closed leaves as an inert copy of itself: the
 * real one is gone at once, the keyboard is already back where it was, and
 * what is typed goes there. The copy carries `leaving`; styles.css says how it
 * goes, and it is removed after `ms`.
 *
 * Call it while React takes the layer down (a layout effect's cleanup), when
 * `node` is still in the document. A layer that turns out to stay, or one
 * that was hidden behind another tab, leaves nothing behind.
 */
export function leaveAsGhost(node: HTMLElement, ms: number): void {
  const parent = node.parentNode;
  const next = node.nextSibling;
  const previous = node.previousSibling;
  if (!parent || !animates() || node.classList.contains("hidden")) return;

  const ghost = inertCopy(node);
  ghost.classList.add("leaving");
  // Lists keep where they were scrolled to.
  const all = node.querySelectorAll("*");
  const scrolled: [number, number][] = [];
  all.forEach((element, index) => {
    if (element.scrollTop) scrolled.push([index, element.scrollTop]);
  });

  queueMicrotask(() => {
    if (node.isConnected) return;
    // Back in its own place, under whatever opened in the same moment: the new
    // thing is on top. React adds that after taking this one away, so a layer
    // that was last is put back after the sibling it had, or first of all.
    const before =
      next && next.parentNode === parent ? next : previous && previous.parentNode === parent ? previous.nextSibling : parent.firstChild;
    parent.insertBefore(ghost, before);
    const twins = ghost.querySelectorAll("*");
    for (const [index, top] of scrolled) twins[index].scrollTop = top;
    setTimeout(() => ghost.remove(), ms);
  });
}

// ---- groups ----------------------------------------------------------------

function displayed(element: Element): string {
  return getComputedStyle(element).display;
}

/** The boxes laid out one under another in `container`, looking through wrappers with `display: contents`. */
function flow(container: Element, out: HTMLElement[] = []): HTMLElement[] {
  for (const child of container.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (displayed(child) === "contents") flow(child, out);
    else out.push(child);
  }
  return out;
}

/**
 * The rows of the group under `header`, and every box after them. The rows
 * are what follows the header up to the next group header (`.gr`), the
 * stripes at the bottom (`.filler`) or, when the header is wrapped with its
 * rows, the end of the wrapper.
 */
export function groupRows(header: HTMLElement): { own: HTMLElement[]; below: HTMLElement[] } {
  let container = header.parentElement;
  while (container && displayed(container) === "contents") container = container.parentElement;
  if (!container) return { own: [], below: [] };
  const items = flow(container);
  const at = items.indexOf(header);
  if (at < 0) return { own: [], below: [] };
  const wrapper = header.parentElement;
  const wrapped = wrapper !== container;
  let end = at + 1;
  while (end < items.length) {
    const item = items[end];
    if (item.classList.contains("gr") || item.classList.contains("filler") || (wrapped && item.parentElement !== wrapper)) break;
    end += 1;
  }
  return { own: items.slice(at + 1, end), below: items.slice(end) };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function px(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded === 0 ? 0 : rounded}px`;
}

/**
 * Keyframes for one row of a group that opens (or, with `closing`, folds
 * back): the rows come out from under the header as one block `total` px
 * tall, and the header hides what has not come out yet. The row sits `top`
 * px below the header and is `height` tall. The offsets are in eased
 * progress, so the animation's easing moves the whole block together.
 */
export function rowFrames(top: number, height: number, total: number, closing: boolean): Keyframe[] {
  const frame = (p: number): Keyframe => ({
    offset: p,
    transform: `translateY(${px(-(1 - p) * total)})`,
    clipPath: `inset(${px(clamp((1 - p) * total - top, 0, height))} 0 0 0)`,
  });
  const out = clamp(1 - (top + height) / total, 0, 1);
  const shown = clamp(1 - top / total, 0, 1);
  const frames = [frame(0), frame(out), frame(shown), frame(1)];
  if (!closing) return frames;
  return frames.reverse().map((f) => ({ ...f, offset: 1 - (f.offset as number) }));
}

interface Running {
  animations: Animation[];
  ghosts: Element[];
}
const running = new WeakMap<HTMLElement, Running>();

/** Ends whatever the group under `header` is doing, at once, in its final state. */
export function settle(header: HTMLElement): void {
  const now = running.get(header);
  if (!now) return;
  running.delete(header);
  for (const animation of now.animations) animation.cancel();
  for (const ghost of now.ghosts) ghost.remove();
}

function track(header: HTMLElement, animations: Animation[], ghosts: Element[] = []): void {
  const now: Running = { animations, ghosts };
  running.set(header, now);
  const last = animations[animations.length - 1];
  last?.finished.then(
    () => {
      if (running.get(header) === now) settle(header);
    },
    () => {},
  );
}

/** The boxes in `below` that can be seen at some point while they move up or down by `total`. */
function onScreen(header: HTMLElement, below: HTMLElement[], total: number): HTMLElement[] {
  let scroller: HTMLElement | null = header.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const bottom = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight;
  const seen: HTMLElement[] = [];
  for (const box of below) {
    if (box.getBoundingClientRect().top - total >= bottom) break;
    seen.push(box);
  }
  return seen;
}

/** A closed group's rows, taken just before they go, so that they can fold away. */
export interface Folding {
  rows: { copy: HTMLElement; height: number }[];
}

/** Takes the rows of the open group under `header` before it closes; `null` when it should close at once. */
export function foldingOf(header: HTMLElement): Folding | null {
  if (!animates() || reducedMotion()) return null;
  const { own } = groupRows(header);
  if (own.length === 0 || own.length > LONG_GROUP) return null;
  return { rows: own.map((row) => ({ copy: inertCopy(row), height: row.offsetHeight })) };
}

/** The group under `header` has just opened: its rows come out from under it and the rows below make room. */
export function openGroup(header: HTMLElement): void {
  settle(header);
  if (!animates()) return;
  const { own, below } = groupRows(header);
  if (own.length === 0 || own.length > LONG_GROUP) return;

  if (reducedMotion()) {
    track(
      header,
      own.map((row) => row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: REDUCED_MS, easing: "linear" })),
    );
    return;
  }

  const heights = own.map((row) => row.offsetHeight);
  const total = heights.reduce((sum, height) => sum + height, 0);
  if (total === 0) return;
  const timing: KeyframeAnimationOptions = { duration: CHANGE_MS, easing: EASE_ARRIVE };
  const animations: Animation[] = [];
  let top = 0;
  own.forEach((row, index) => {
    animations.push(row.animate(rowFrames(top, heights[index], total, false), timing));
    top += heights[index];
  });
  for (const box of onScreen(header, below, total)) {
    animations.push(box.animate([{ transform: `translateY(${-total}px)` }, { transform: "none" }], timing));
  }
  track(header, animations);
}

/**
 * The group under `header` has just closed and its rows are gone. Their copies
 * fold back under the header while the rows below take the room back; then the
 * copies go.
 */
export function closeGroup(header: HTMLElement, folding: Folding | null): void {
  settle(header);
  if (!folding || folding.rows.length === 0 || !animates() || !header.isConnected) return;
  const total = folding.rows.reduce((sum, row) => sum + row.height, 0);
  if (total === 0) return;

  const ghosts = folding.rows.map((row) => row.copy);
  header.after(...ghosts);
  const { below } = groupRows(header);
  const timing: KeyframeAnimationOptions = { duration: CHANGE_MS, easing: EASE_ARRIVE, fill: "forwards" };
  const animations: Animation[] = [];
  let top = 0;
  folding.rows.forEach((row) => {
    animations.push(row.copy.animate(rowFrames(top, row.height, total, true), timing));
    top += row.height;
  });
  for (const box of onScreen(header, below, total)) {
    animations.push(box.animate([{ transform: "none" }, { transform: `translateY(${-total}px)` }], timing));
  }
  track(header, animations, ghosts);
}
