// Dragging rows with the pointer: hosts onto a group, files onto the other
// pane. Pointer events, not the web's drag and drop: the window's own drop
// handling (files from Finder or Explorer, src/views/FilesView.tsx) takes
// that over in Tauri's web view on Windows, and a pointer drag is the same on
// every system.
//
// A press becomes a drag once the pointer has gone DRAG_SLOP away. A small
// label follows the pointer and says what is carried; whatever can take it
// (`data-drop` names the kinds it takes) is ringed while the pointer is over
// it. Releasing there drops; releasing anywhere else, Esc, and the window
// losing the pointer or the keyboard all cancel, and nothing changes.

/** How far the pointer goes before a press is a drag, in px. */
export const DRAG_SLOP = 5;

export interface RowDrag {
  /** What is dragged: a place takes it when its `data-drop` lists this word. */
  kind: string;
  /** What the label by the pointer says: a name, or "5 hosts". */
  label: string;
  /** Whether this place, which takes the kind, takes this drag too: a group the hosts are already in does not. */
  accepts?(place: HTMLElement): boolean;
  /** Released over a place that takes it. */
  onDrop(place: HTMLElement): void;
  /** Released without having been dragged: a plain click. */
  onTap?(): void;
}

type Press = Pick<PointerEvent, "button" | "isPrimary" | "pointerType" | "pointerId" | "clientX" | "clientY">;

let stop: (() => void) | null = null;

/** Whether rows are being dragged now. */
export function isDraggingRows(): boolean {
  return document.documentElement.hasAttribute("data-dragging");
}

/** Ends the drag in progress, if there is one, dropping nothing. */
export function cancelRowDrag(): void {
  stop?.();
}

/**
 * Takes a press on a row as the possible start of a drag, and says whether it
 * did: only then does `onTap` or `onDrop` follow. A finger does not drag: it
 * scrolls, and a long press opens the row's menu.
 */
export function startRowDrag(press: Press, drag: RowDrag): boolean {
  if (press.button !== 0 || !press.isPrimary || press.pointerType === "touch") return false;
  stop?.();
  const { pointerId, clientX: startX, clientY: startY } = press;
  let ghost: HTMLDivElement | null = null;
  let over: HTMLElement | null = null;

  const placeUnder = (target: EventTarget | null): HTMLElement | null => {
    for (let node = target instanceof Element ? target.closest<HTMLElement>("[data-drop]") : null; node; node = node.parentElement?.closest<HTMLElement>("[data-drop]") ?? null) {
      if ((node.dataset.drop ?? "").split(" ").includes(drag.kind) && (drag.accepts?.(node) ?? true)) return node;
    }
    return null;
  };
  const setOver = (place: HTMLElement | null) => {
    if (place === over) return;
    over?.removeAttribute("data-drop-over");
    over = place;
    over?.setAttribute("data-drop-over", "");
  };

  const move = (moved: PointerEvent) => {
    if (moved.pointerId !== pointerId) return;
    if (!ghost) {
      if (Math.hypot(moved.clientX - startX, moved.clientY - startY) < DRAG_SLOP) return;
      ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.textContent = drag.label;
      document.body.append(ghost);
      document.documentElement.setAttribute("data-dragging", drag.kind);
    }
    ghost.style.transform = `translate(${moved.clientX + 12}px, ${moved.clientY + 14}px)`;
    setOver(placeUnder(moved.target));
  };

  const end = (put: boolean, at?: EventTarget | null) => {
    stop = null;
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", away);
    if (!ghost) {
      if (put) drag.onTap?.();
      return;
    }
    const place = put ? (placeUnder(at ?? null) ?? over) : null;
    ghost.remove();
    setOver(null);
    document.documentElement.removeAttribute("data-dragging");
    // The click that follows a release belongs to the drag.
    const swallow = (click: Event) => {
      click.preventDefault();
      click.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    if (place) drag.onDrop(place);
  };
  const up = (released: PointerEvent) => {
    if (released.pointerId === pointerId) end(true, released.target);
  };
  const cancel = (lost: PointerEvent) => {
    if (lost.pointerId === pointerId) end(false);
  };
  const away = () => end(false);
  const key = (pressed: KeyboardEvent) => {
    if (pressed.key !== "Escape" || !ghost) return;
    pressed.preventDefault();
    pressed.stopPropagation();
    end(false);
  };

  stop = () => end(false);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
  window.addEventListener("blur", away);
  return true;
}
