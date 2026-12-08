// The context menu: what a right click on a row, a tab or the terminal
// opens, and what the menu key and Shift+F10 open at the selected row. One
// component for all of them (docs/ui-rules.md, section 9). On a phone the
// same actions come up from the bottom as a sheet, after a long press; on a
// tablet a long press (or a mouse's right button) opens the menu itself.
//
// The actions are the view's own: the ones its inspector and toolbar call
// (src/lib/contextMenu.ts). Choosing one closes the menu, gives the keyboard
// back to where it was, and only then runs it, so that a sheet the action
// opens returns the keyboard to the list when it closes.

import { Check } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import {
  LONG_PRESS_MS,
  LONG_PRESS_SLOP,
  type MenuAction,
  type MenuEntry,
  type MenuPlace,
  SEPARATOR,
  actionByLetter,
  menuItems,
  nextAction,
  placeMenu,
} from "../lib/contextMenu";
import { useBack } from "../lib/back";
import { isMobileOs, useIsPhoneLayout } from "../lib/layout";
import { useOs } from "../lib/platform";
import { cx } from "./ui";

/** How long the window may be away before the menu takes it as Elti going to the back (as ProfileMenu). */
const BLUR_GRACE_MS = 250;

export interface ContextMenuProps {
  /** What the menu is of, for a screen reader: "web-01". */
  label: string;
  at: MenuPlace;
  entries: readonly MenuEntry[];
  /** Opened from the keyboard: the first action is lit at once. */
  keyboard?: boolean;
  onClose(): void;
}

export function ContextMenu({ label, at, entries, keyboard, onClose }: ContextMenuProps) {
  const { t } = useTranslation();
  // A tablet has the menu a computer has, at the finger or the pointer; the sheet is a phone's.
  const os = useOs();
  const sheet = useIsPhoneLayout(os);
  // There its rows are a finger tall (docs/ui-rules.md, section 13).
  const touch = isMobileOs(os) && !sheet;
  const items = useMemo(() => menuItems(entries), [entries]);
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; height: number } | null>(null);
  const [on, setOn] = useState(() => (keyboard ? nextAction(items, -1, 1) : -1));
  // Where the keyboard was: it goes back there, whichever way the menu closes.
  const [back] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));

  const close = useCallback(() => {
    onClose();
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, [back, onClose]);

  const choose = (action: MenuAction) => {
    if (action.disabled) return;
    close();
    action.run();
  };

  // On a phone the system's Back closes the sheet, as its Cancel does.
  useBack(box, close, sheet);

  // Measured, then placed: whole inside the window, whatever its size.
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || sheet) return;
    const size = { width: node.offsetWidth, height: node.scrollHeight + 2 };
    // At a row, a little in from its left edge, as a menu hangs from a name.
    const row = at instanceof Element ? at.getBoundingClientRect() : null;
    const where = row ? { left: row.left + 12, top: row.top, right: row.right, bottom: row.bottom } : (at as { x: number; y: number });
    setPlace(placeMenu(where, size, { width: window.innerWidth, height: window.innerHeight }));
  }, [at, items, sheet]);

  // The keyboard is in the menu while it is open: on the lit action, or on the menu itself.
  const placed = place !== null || sheet;
  useLayoutEffect(() => {
    if (!placed) return;
    const row = on >= 0 ? box.current?.querySelector<HTMLElement>(`[data-item="${on}"]`) : null;
    (row ?? box.current)?.focus({ preventScroll: true });
    if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [on, placed]);

  // A press anywhere else closes it; so do the window resizing, something
  // scrolling under it, and Elti going to the back.
  useEffect(() => {
    const away = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) close();
    };
    const scrolled = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) close();
    };
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const blur = () => {
      clearTimeout(leaving);
      leaving = setTimeout(() => {
        if (!document.hasFocus()) close();
      }, BLUR_GRACE_MS);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("mousedown", away, true);
    window.addEventListener("wheel", scrolled, { capture: true, passive: true });
    window.addEventListener("resize", close);
    window.addEventListener("blur", blur);
    return () => {
      clearTimeout(leaving);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("wheel", scrolled, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", blur);
    };
  }, [close]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const item = on >= 0 ? items[on] : undefined;
    if (event.key === "Escape" || event.key === "Tab") close();
    else if (event.key === "ArrowDown") setOn(nextAction(items, on, 1));
    else if (event.key === "ArrowUp") setOn(nextAction(items, on < 0 ? 0 : on, -1));
    else if (event.key === "Home") setOn(nextAction(items, -1, 1));
    else if (event.key === "End") setOn(nextAction(items, 0, -1));
    else if (event.key === "Enter" || event.key === " ") {
      if (item && item !== SEPARATOR) choose(item);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // A letter goes to the next action that starts with it.
      const found = actionByLetter(items, on, event.key);
      if (found >= 0) setOn(found);
    } else return;
    // The keys are the menu's: nothing under it hears them.
    event.preventDefault();
    event.stopPropagation();
  };

  const rows = items.map((item, index) =>
    item === SEPARATOR ? (
      <div key={`rule-${index}`} role="separator" className={sheet ? "menu-sheet-rule" : "mx-3 my-1 border-t border-edge"} />
    ) : (
      <div
        key={item.id}
        role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
        aria-checked={item.checked}
        data-item={index}
        tabIndex={-1}
        aria-disabled={item.disabled || undefined}
        className={cx(
          sheet ? "menu-sheet-row" : cx("palette-row !mx-1 flex-none !gap-4 outline-0", touch ? "!h-11 !px-3" : "!h-6 !px-2"),
          !sheet && index === on && "palette-row-on",
          item.disabled ? "text-ink3" : item.danger && "text-bad",
        )}
        onPointerMove={() => !sheet && !item.disabled && index !== on && setOn(index)}
        onPointerLeave={() => !sheet && index === on && setOn(-1)}
        onClick={() => choose(item)}
      >
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.checked !== undefined && <Check size={14} aria-hidden className={cx("flex-none", !item.checked && "invisible")} />}
        {item.keys && !sheet && <kbd aria-hidden className={cx("kbd flex-none", item.disabled && "opacity-50")}>{item.keys}</kbd>}
      </div>
    ),
  );

  // Nothing to choose from: no menu.
  const none = items.length === 0;
  useEffect(() => {
    if (none) onClose();
  }, [none, onClose]);
  if (none) return null;

  if (sheet) {
    return createPortal(
      <div className="menu-sheet-layer" onContextMenu={(event) => event.preventDefault()}>
        <div aria-hidden className="menu-sheet-scrim" />
        <div ref={box} role="menu" aria-label={label} tabIndex={-1} className="menu-sheet" onKeyDown={onKeyDown}>
          <p aria-hidden className="menu-sheet-title">
            {label}
          </p>
          {rows}
          <div role="separator" className="menu-sheet-rule" />
          <div role="menuitem" tabIndex={-1} className="menu-sheet-row font-semibold" onClick={close}>
            <span className="min-w-0 flex-1 truncate">{t("common.cancel")}</span>
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={box}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      data-touch={touch || undefined}
      className={cx(
        "fixed z-50 flex flex-col overflow-y-auto bg-float py-1 text-ink shadow-[var(--float-bezel-small)] outline-0",
        touch ? "max-w-[min(360px,calc(100vw-8px))] min-w-[240px] rounded-[12px] text-[16px]" : "max-w-[min(320px,calc(100vw-8px))] min-w-[180px] rounded-[8px] text-[13px]",
      )}
      style={place ? { left: place.left, top: place.top, maxHeight: place.height } : { left: 0, top: 0, visibility: "hidden" }}
      onKeyDown={onKeyDown}
      // A right click inside the menu is the menu's, not the system's.
      onContextMenu={(event) => event.preventDefault()}
    >
      {rows}
    </div>,
    document.body,
  );
}

interface Open {
  label: string;
  at: MenuPlace;
  entries: readonly MenuEntry[];
  keyboard: boolean;
}

export interface ContextMenuHandle {
  /** Opens the menu of `label` at `at`; `keyboard` when a key asked for it. */
  open(label: string, at: MenuPlace, entries: readonly MenuEntry[], keyboard?: boolean): void;
  close(): void;
  readonly isOpen: boolean;
  /** The open menu; the view renders it anywhere (it draws itself over the window). */
  readonly element: ReactNode;
}

/** The context menu of a view: one at a time. */
export function useContextMenu(): ContextMenuHandle {
  const [open, setOpen] = useState<Open | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const show = useCallback(
    (label: string, at: MenuPlace, entries: readonly MenuEntry[], keyboard = false) => setOpen({ label, at, entries, keyboard }),
    [],
  );
  return {
    open: show,
    close,
    isOpen: open !== null,
    // A new place is a new menu: it measures itself and takes the keyboard again.
    element: open ? <ContextMenu key={placeKey(open.at)} label={open.label} at={open.at} entries={open.entries} keyboard={open.keyboard} onClose={close} /> : null,
  };
}

let places = 0;
const seen = new WeakMap<Element, number>();
function placeKey(at: MenuPlace): string {
  if (!(at instanceof Element)) return `${at.x}:${at.y}`;
  if (!seen.has(at)) seen.set(at, ++places);
  return `element-${seen.get(at)}`;
}

/** What a right click gives a menu: the point, and the system's own menu kept away. */
export function pointOf(event: { clientX: number; clientY: number; preventDefault(): void }): { x: number; y: number } {
  event.preventDefault();
  return { x: event.clientX, y: event.clientY };
}

/**
 * A long press on a phone's row: `onLongPress` after LONG_PRESS_MS of a
 * finger at rest, and the tap that would follow is swallowed. A web view
 * that says "contextmenu" for a long press by itself (Android's) is heard
 * too, once.
 */
export function useLongPress(onLongPress: ((at: { x: number; y: number }) => void) | undefined) {
  const state = useRef<{ timer: ReturnType<typeof setTimeout> | undefined; x: number; y: number; fired: boolean }>({ timer: undefined, x: 0, y: 0, fired: false });
  useEffect(() => () => clearTimeout(state.current.timer), []);
  if (!onLongPress) return {};
  const stop = () => {
    clearTimeout(state.current.timer);
    state.current.timer = undefined;
  };
  return {
    onPointerDown: (event: React.PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      stop();
      const at = { x: event.clientX, y: event.clientY };
      state.current = {
        ...at,
        fired: false,
        timer: setTimeout(() => {
          state.current.fired = true;
          state.current.timer = undefined;
          onLongPress(at);
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (event: React.PointerEvent) => {
      const { x, y, timer } = state.current;
      if (timer && Math.hypot(event.clientX - x, event.clientY - y) > LONG_PRESS_SLOP) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      const waiting = state.current.timer !== undefined;
      stop();
      if (state.current.fired) return;
      // The web view was first, or this is a mouse's right button.
      if (waiting || event.button === 2) {
        state.current.fired = true;
        onLongPress({ x: event.clientX, y: event.clientY });
      }
    },
    /** The click that ends a long press is not a tap. */
    onClickCapture: (event: React.MouseEvent) => {
      if (!state.current.fired) return;
      state.current.fired = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
