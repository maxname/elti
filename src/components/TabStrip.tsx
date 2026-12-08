// The tab strip under the title bar. The tabs share its width evenly down to
// TAB_MIN_WIDTH each; past that the strip scrolls (the wheel, the trackpad,
// the arrows at its ends) and a button lists every tab. A tab is dragged to
// another place with the pointer, or moved with Ctrl+Shift+Page Up and Page
// Down (docs/ui-rules.md, section 7). The arithmetic is in src/lib/tabStrip.ts.

import { Braces, Check, ChevronDown, ChevronLeft, ChevronRight, Logs, Plus, Search, ShipWheel, SquareTerminal, X } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { ALL_OF_IT } from "../lib/api";
import { hostColor } from "../lib/colors";
import { onAllTabs } from "../lib/commands";
import { hostOfEngine } from "../lib/environments";
import { enumerate, t } from "../lib/i18n";
import { reducedMotion } from "../lib/motion";
import { type Os, useOs } from "../lib/platform";
import { shortcutText } from "../lib/shortcuts";
import { HOME, type Tab, type TerminalTab, focusedPane, paneTitle, panesInOrder, tabColor, tabTarget, tabTitle, unsavedHost, useStore } from "../lib/store";
import { onTabMoved } from "../lib/tabKeys";
import { type ProgramKind, SEPARATOR } from "../lib/tabName";
import { DRAG_SLOP, TAB_MIN_WIDTH, TAB_SEARCH_FROM, matching, overflowOf, placeAt, scrollPage, scrollToShow } from "../lib/tabStrip";
import { type MenuPlace, isMenuKey } from "../lib/contextMenu";
import { tabMenu } from "../lib/tabActions";
import { pointOf, useContextMenu } from "./ContextMenu";
import { BLUR_GRACE_MS, ProfileMark, ProfileMenu } from "./ProfileMenu";
import { ProgramIcon, TabName, nameLines, paneName, usePaneName } from "./terminal/paneName";
import { AppMark, HostMark, cx } from "./ui";

/** A tab's name in the language spoken now; call it while rendering. */
export function tabLabel(tab: Tab): string {
  if (tab.kind === "kubeLogs") return t("kubernetes.logs.tab", { name: tab.title });
  if (tab.kind === "run") return t("snippetRun.tab", { name: tab.title, count: tab.hosts });
  if (tab.kind === "files") return t("tabs.files", { title: tabTitle(tab) });
  if (tab.kind === "terminal" && tab.panes.length > 1) {
    // A split tab is named after every host in it, once each: "web-01, web-02, db-primary".
    return enumerate([...new Set(panesInOrder(tab).map(paneTitle))]);
  }
  return tabTitle(tab);
}

/** What the strip calls a tab: a terminal of one pane by what runs in it, where (ui-rules, "Terminal tab names"). */
function stripLabel(tab: Tab, shows = ALL_OF_IT, home?: string): string {
  if (tab.kind !== "terminal" || tab.panes.length !== 1) return tabLabel(tab);
  const parts = paneName(focusedPane(tab), shows, home);
  return [parts.mains[0], ...parts.secondary].join(SEPARATOR);
}

function TabMark({ tab, active, kind }: { tab: Tab; active: boolean; kind?: ProgramKind | null }) {
  // A single local pane in a container has the container's cube.
  const box = useStore(
    (s) =>
      tab.kind === "terminal" &&
      tab.panes.length === 1 &&
      tab.panes[0].hostId === null &&
      s.environments?.profiles.find((p) => p.id === tab.panes[0].profileId)?.group === "container",
  );
  // On a host, the host's mark beside it.
  const boxHost = useStore((s) => {
    if (!box || tab.kind !== "terminal") return null;
    const host = hostOfEngine(s.environments?.profiles.find((p) => p.id === tab.panes[0].profileId)?.engine);
    return host ? (s.vault.hosts.find((h) => h.id === host) ?? null) : null;
  });
  const tone = active ? "text-ink2" : "text-ink3";
  if (tab.kind === "run") return <Braces size={13} className={tone} />;
  if (tab.kind === "kubeLogs") return <Logs size={13} className={tone} />;
  if (tab.kind === "terminal" && tab.panes.some((pane) => pane.kubernetes)) return <ShipWheel size={13} className={tone} />;
  const color = tabColor(tab);
  // A program with an icon of its own takes the place of the shell's; a host keeps its mark beside it.
  const program = kind ? <ProgramIcon kind={kind} className={tone} /> : null;
  if (!color && box && boxHost) {
    return (
      <span className="flex flex-none items-center gap-1">
        <HostMark color={hostColor(boxHost)} size={7} />
        {program ?? <ProfileMark group="container" size={13} className={tone} />}
      </span>
    );
  }
  if (!color && box) return program ?? <ProfileMark group="container" size={13} className={tone} />;
  if (!color) return program ?? <SquareTerminal size={13} className={tone} />;
  // A session that has ended keeps its colour but loses its fill; a split tab, once every pane has ended.
  const ended = tab.kind === "terminal" && tab.panes.every((pane) => pane.status === "closed" || pane.status === "failed");
  if (program) {
    return (
      <span className="flex flex-none items-center gap-[5px]">
        <HostMark color={color} size={8} hollow={ended} />
        {program}
      </span>
    );
  }
  return <HostMark color={color} size={8} hollow={ended} />;
}

/** What a tab needs of the strip to be dragged along it. */
interface Dragging {
  /** The tab being dragged, once the pointer has gone far enough. */
  id: string | null;
  /** A press on tab `id` that may become a drag. */
  press(id: string, event: React.PointerEvent): void;
  /** Whether the click that ends a drag is to be let pass (it is not: the tab was moved, not pressed). */
  clicked(): boolean;
}

/** A tab in the strip: its button, and the close button that shows on the active one and under the pointer. */
function TabItem({
  tab,
  active,
  label,
  title,
  drag,
  onMenu,
  children,
}: {
  tab: Tab;
  active: boolean;
  label: string;
  title: string;
  drag: Dragging;
  /** The tab's context menu is asked for: by a right click, or by the menu key or Shift+F10 on the tab. */
  onMenu(tab: Tab, label: string, at: MenuPlace, keyboard: boolean): void;
  children: ReactNode;
}) {
  const activate = useStore((s) => s.activate);
  const closeTab = useStore((s) => s.requestCloseTab);
  const bell = useStore((s) => s.bells[tab.id] !== undefined);
  const { t } = useTranslation();
  const unsaved = tab.kind === "terminal" && tab.panes.some(unsavedHost);
  const status = unsaved ? t("terminal.quick.unsaved") : undefined;
  return (
    <div
      data-tab-id={tab.id}
      className={cx("tab", active && "tab-active", bell && "tab-bell", drag.id === tab.id && "tab-dragging")}
      onContextMenu={(event) => onMenu(tab, label, pointOf(event), false)}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        aria-haspopup="menu"
        onKeyDown={(event) => {
          if (!isMenuKey(event)) return;
          event.preventDefault();
          onMenu(tab, label, event.currentTarget, true);
        }}
        aria-label={status ? `${label} · ${status}` : label}
        title={status ? `${title}\n${status}` : title}
        className="tab-button"
        onPointerDown={(event) => drag.press(tab.id, event)}
        onClick={() => drag.clicked() && activate(tab.id)}
        onAuxClick={(event) => event.button === 1 && closeTab(tab.id)}
      >
        {tab.kind === "terminal" && tab.panes.some((p) => p.status === "open" && p.recording) && (
          <span role="img" aria-label={t("terminal.cast.active")} className="text-bad">
            ●
          </span>
        )}
        {children}
        {status && <span className="shrink-0 text-[11px] text-ink2">{status}</span>}
      </button>
      <button type="button" aria-label={t("tabs.close", { label })} className="tab-close" onClick={() => closeTab(tab.id)}>
        <X size={12} style={{ strokeWidth: 2 }} />
      </button>
    </div>
  );
}

/** A terminal tab of one pane: named after what runs in it, where (ui-rules, "Terminal tab names"). */
function PaneTab({ tab, active, os, drag, onMenu }: { tab: TerminalTab; active: boolean; os: Os; drag: Dragging; onMenu(tab: Tab, label: string, at: MenuPlace, keyboard: boolean): void }) {
  const pane = focusedPane(tab);
  const parts = usePaneName(pane);
  const label = [parts.mains[0], ...parts.secondary].join(SEPARATOR);
  return (
    <TabItem tab={tab} active={active} label={label} title={nameLines(parts, tabTarget(tab, os))} drag={drag} onMenu={onMenu}>
      <TabMark tab={tab} active={active} kind={parts.kind} />
      <TabName parts={parts} />
    </TabItem>
  );
}

/** Where tab `id` is now, in words: "web-01: tab 3 of 14", counting Hosts as the first. */
function placeSaid(id: string): string {
  const { tabs, settings, info } = useStore.getState();
  const at = tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return "";
  return t("tabs.moved", { label: stripLabel(tabs[at], settings.terminal.tabShows ?? ALL_OF_IT, info?.home), place: at + 2, count: tabs.length + 1 });
}

/** The pointer this close to an end of the strip scrolls it while a tab is dragged. */
const DRAG_EDGE = 28;
const DRAG_SCROLL = 14;

export function TabStrip() {
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const activate = useStore((s) => s.activate);
  const localTerminal = useStore((s) => s.info?.capabilities.localTerminal);
  const [menu, setMenu] = useState(false);
  const [list, setList] = useState(false);
  const [room, setRoom] = useState({ overflows: false, before: false, after: false });
  const [dragging, setDragging] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const nav = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const all = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  const closeList = useCallback(() => setList(false), []);
  // View › Show All Tabs and the palette ask for the list too, whether or not the strip is full.
  useEffect(() => onAllTabs(() => setList(true)), []);
  const os = useOs();
  const mac = os === "macos";
  const { t } = useTranslation();
  const count = tabs.length + 1;
  const tabMenuOf = useContextMenu();
  const openMenu = (tab: Tab, label: string, at: MenuPlace, keyboard: boolean) =>
    tabMenuOf.open(t("contextMenu.tab", { name: label }), at, tabMenu(tab.id, mac), keyboard);

  useEffect(() => onTabMoved((id) => setSaid(placeSaid(id))), []);

  // Whether the tabs fit is arithmetic, not a measure of the scroller: the
  // arrows and the list button take room themselves, and a strip that asked
  // itself would flicker between having them and not.
  const measure = useCallback(() => {
    const strip = scroller.current;
    const bar = nav.current;
    if (!strip || !bar) return;
    const overflows = count * TAB_MIN_WIDTH > bar.clientWidth - (plus.current?.offsetWidth ?? 0);
    const ends = overflowOf({ left: strip.scrollLeft, view: strip.clientWidth, width: strip.scrollWidth });
    setRoom((was) => {
      const now = { overflows, before: overflows && ends.before, after: overflows && ends.after };
      return was.overflows === now.overflows && was.before === now.before && was.after === now.after ? was : now;
    });
  }, [count]);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (nav.current) observer.observe(nav.current);
    if (scroller.current) observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [measure]);

  // The tab in front is in sight: when another comes to the front, when tabs
  // open, close or move, and when the strip starts or stops scrolling.
  useLayoutEffect(() => {
    const strip = scroller.current;
    const tab = Array.from(strip?.children ?? []).find((child): child is HTMLElement => child instanceof HTMLElement && child.dataset.tabId === activeTab);
    if (!strip || !tab) return;
    const left = scrollToShow({ left: strip.scrollLeft, view: strip.clientWidth, width: strip.scrollWidth }, tab.offsetLeft, tab.offsetWidth);
    if (left !== strip.scrollLeft) strip.scrollLeft = left;
    measure();
  }, [activeTab, tabs, room.overflows, measure]);

  // No tabs out of sight, no list of them.
  useEffect(() => {
    if (!room.overflows) setList(false);
  }, [room.overflows]);

  const page = (by: -1 | 1) => {
    const strip = scroller.current;
    if (!strip) return;
    const left = scrollPage({ left: strip.scrollLeft, view: strip.clientWidth, width: strip.scrollWidth }, by);
    // Under Reduce Motion the strip is there at once.
    if (typeof strip.scrollTo === "function" && !reducedMotion()) strip.scrollTo({ left, behavior: "smooth" });
    else strip.scrollLeft = left;
    measure();
  };

  // A wheel that only turns up and down scrolls the strip along; a trackpad's sideways swipe does by itself.
  const onWheel = (event: React.WheelEvent) => {
    const strip = scroller.current;
    if (!strip || !room.overflows || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    strip.scrollLeft += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
  };

  // Dragging a tab: it takes the place the pointer is over as it goes, so
  // the strip always shows the order a release would leave. Esc, or the
  // system taking the pointer away, puts it back where it was.
  const stopDrag = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  useEffect(() => () => stopDrag.current?.(), []);
  const drag: Dragging = {
    id: dragging,
    clicked: () => !dragged.current,
    press: (id, event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      stopDrag.current?.();
      const from = useStore.getState().tabs.findIndex((tab) => tab.id === id);
      const startX = event.clientX;
      const pointer = event.pointerId;
      let started = false;
      const places = () =>
        Array.from(scroller.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? [])
          .filter((element) => element.dataset.tabId !== HOME)
          .map((element) => element.getBoundingClientRect());
      const move = (moved: PointerEvent) => {
        if (moved.pointerId !== pointer) return;
        if (!started) {
          if (Math.abs(moved.clientX - startX) < DRAG_SLOP) return;
          started = true;
          dragged.current = true;
          setDragging(id);
          useStore.getState().activate(id);
        }
        const strip = scroller.current;
        if (strip) {
          const box = strip.getBoundingClientRect();
          if (moved.clientX < box.left + DRAG_EDGE) strip.scrollLeft -= DRAG_SCROLL;
          else if (moved.clientX > box.right - DRAG_EDGE) strip.scrollLeft += DRAG_SCROLL;
        }
        const now = useStore.getState().tabs.findIndex((tab) => tab.id === id);
        const place = placeAt(moved.clientX, places());
        if (now >= 0 && place >= 0 && place !== now) useStore.getState().moveTab(id, place);
      };
      const end = (put: boolean) => {
        stopDrag.current = null;
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", cancel, true);
        window.removeEventListener("keydown", key, true);
        if (!started) return;
        setDragging(null);
        if (!put) useStore.getState().moveTab(id, from);
        else if (useStore.getState().tabs.findIndex((tab) => tab.id === id) !== from) setSaid(placeSaid(id));
        // The click that follows a release belongs to the drag.
        setTimeout(() => (dragged.current = false), 0);
      };
      const up = (released: PointerEvent) => released.pointerId === pointer && end(true);
      const cancel = (lost: PointerEvent) => lost.pointerId === pointer && end(false);
      const key = (pressed: KeyboardEvent) => {
        if (pressed.key !== "Escape" || !started) return;
        pressed.preventDefault();
        pressed.stopPropagation();
        end(false);
      };
      stopDrag.current = () => end(false);
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("keydown", key, true);
    },
  };

  const arrow = "flex h-[27px] w-[22px] flex-none items-center justify-center text-ink2 hover:text-ink disabled:text-ink3 disabled:opacity-50";
  const moveKeys = `${shortcutText("moveTabLeft", mac)}, ${shortcutText("moveTabRight", mac)}`;
  return (
    <nav
      ref={nav}
      aria-label={t("tabs.label")}
      aria-describedby="tabs-reorder-hint"
      data-overflow={room.overflows || undefined}
      className="tabs flex flex-none items-stretch border-b border-edge bg-strip"
    >
      {room.overflows && (
        <button type="button" aria-label={t("tabs.scrollBack")} title={t("tabs.scrollBack")} disabled={!room.before} className={cx(arrow, "border-r border-edge")} onClick={() => page(-1)}>
          <ChevronLeft size={14} style={{ strokeWidth: 1.9 }} />
        </button>
      )}
      <div ref={scroller} className="tabs-scroll" onScroll={measure} onWheel={onWheel}>
        <div data-tab-id={HOME} className={cx("tab", activeTab === HOME && "tab-active")}>
          <button type="button" aria-current={activeTab === HOME ? "page" : undefined} title={t("tabs.hosts")} className="tab-button" onClick={() => activate(HOME)}>
            <AppMark size={12} className={cx("flex-none", activeTab === HOME ? "text-accent-ink" : "text-ink3")} />
            <span className="truncate">{t("tabs.hosts")}</span>
          </button>
        </div>
        {tabs.map((tab) => {
          const active = tab.id === activeTab;
          if (tab.kind === "terminal" && tab.panes.length === 1) return <PaneTab key={tab.id} tab={tab} active={active} os={os} drag={drag} onMenu={openMenu} />;
          const label = tabLabel(tab);
          return (
            <TabItem key={tab.id} tab={tab} active={active} label={label} title={`${label} (${tabTarget(tab, os)})`} drag={drag} onMenu={openMenu}>
              <TabMark tab={tab} active={active} />
              <span className="truncate">{label}</span>
            </TabItem>
          );
        })}
      </div>
      {room.overflows && (
        <>
          <button type="button" aria-label={t("tabs.scrollOn")} title={t("tabs.scrollOn")} disabled={!room.after} className={arrow} onClick={() => page(1)}>
            <ChevronRight size={14} style={{ strokeWidth: 1.9 }} />
          </button>
          <button
            ref={all}
            type="button"
            aria-label={t("tabs.all")}
            title={t("tabs.all")}
            aria-haspopup="dialog"
            aria-expanded={list}
            className={cx("flex h-[27px] w-[28px] flex-none items-center justify-center border-l border-edge text-ink2 hover:text-ink", list && "text-ink")}
            onClick={() => setList(!list)}
          >
            <ChevronDown size={14} style={{ strokeWidth: 1.9 }} />
          </button>
        </>
      )}
      {localTerminal && (
        <button
          ref={plus}
          type="button"
          aria-label={t("tabs.newLocalTerminal")}
          title={t("tabs.newLocalTerminal")}
          aria-haspopup="menu"
          aria-expanded={menu}
          className={cx("flex h-[27px] w-[34px] flex-none items-center justify-center text-ink2 hover:text-ink", room.overflows && "border-l border-edge", menu && "text-ink")}
          onClick={() => setMenu(!menu)}
        >
          <Plus size={14} style={{ strokeWidth: 1.9 }} />
        </button>
      )}
      {menu && <ProfileMenu anchor={plus} onClose={closeMenu} />}
      {list && <TabList anchor={all} onClose={closeList} />}
      {tabMenuOf.element}
      <span id="tabs-reorder-hint" hidden>
        {t("tabs.reorderHint", { keys: moveKeys })}
      </span>
      {/* For screen readers: where a tab that was moved is now. */}
      <p aria-live="polite" className="sr-only">
        {said}
      </p>
    </nav>
  );
}

/** A row of the list of all tabs. */
function TabRow({ tab }: { tab: Tab }) {
  const pane = tab.kind === "terminal" && tab.panes.length === 1 ? focusedPane(tab) : null;
  const shows = useStore((s) => s.settings.terminal.tabShows ?? ALL_OF_IT);
  const home = useStore((s) => s.info?.home);
  const kind = pane ? paneName(pane, shows, home).kind : null;
  return <TabMark tab={tab} active kind={kind} />;
}

/**
 * Every tab by its whole name, under the button that ends a strip too full
 * to show them: a click or Return brings one to the front. With many tabs a
 * field on top narrows the list as it is typed in.
 */
export function TabList({ anchor, onClose }: { anchor: RefObject<HTMLElement | null>; onClose(): void }) {
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const activate = useStore((s) => s.activate);
  const shows = useStore((s) => s.settings.terminal.tabShows ?? ALL_OF_IT);
  const home = useStore((s) => s.info?.home);
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const [query, setQuery] = useState("");

  const everything: { id: string; label: string; tab: Tab | null }[] = [
    { id: HOME, label: t("tabs.hosts"), tab: null },
    ...tabs.map((tab) => ({ id: tab.id, label: stripLabel(tab, shows, home), tab })),
  ];
  const searchable = everything.length >= TAB_SEARCH_FROM;
  const found = matching(everything, searchable ? query : "");
  const [at, setAt] = useState(() => Math.max(0, everything.findIndex((entry) => entry.id === activeTab)));
  const on = Math.min(at, found.length - 1);

  // Under its button, its right edge on the button's.
  useLayoutEffect(() => {
    // Without its button (the strip has room for every tab) it hangs from the end of the strip.
    const button = (anchor.current ?? document.querySelector<HTMLElement>("nav.tabs"))?.getBoundingClientRect();
    if (button) setPlace({ top: button.bottom + 2, right: Math.max(4, window.innerWidth - button.right) });
  }, [anchor]);
  const placed = place !== null;
  useLayoutEffect(() => {
    if (placed) (field.current ?? rows.current)?.focus();
  }, [placed]);
  // The row the keys are on is in sight.
  useLayoutEffect(() => {
    const row = rows.current?.children[on];
    if (row instanceof HTMLElement && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [on, placed]);

  // A click anywhere else closes it, and so does Elti going to the back.
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const blur = () => {
      clearTimeout(leaving);
      leaving = setTimeout(() => {
        if (!document.hasFocus()) onClose();
      }, BLUR_GRACE_MS);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", blur);
    return () => {
      clearTimeout(leaving);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", blur);
    };
  }, [anchor, onClose]);

  const show = (id: string) => {
    onClose();
    activate(id);
  };
  const dismiss = () => {
    onClose();
    anchor.current?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    // Composing a word (an input method) is not choosing a row.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      // The focus goes on its way, and the list with it.
      onClose();
      return;
    }
    if (event.key === "Escape") dismiss();
    else if (found.length === 0) return;
    else if (event.key === "ArrowDown") setAt((on + 1) % found.length);
    else if (event.key === "ArrowUp") setAt((on - 1 + found.length) % found.length);
    else if (event.key === "Home" && !searchable) setAt(0);
    else if (event.key === "End" && !searchable) setAt(found.length - 1);
    else if (event.key === "Enter") show(found[on].id);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  if (!place) return null;
  const option = (id: string) => `tab-list-${id}`;
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={t("tabs.all")}
      className="fixed z-40 flex max-h-[70vh] w-[340px] max-w-[calc(100vw-8px)] flex-col rounded-[8px] bg-float text-[13px] text-ink shadow-[var(--float-bezel-small)]"
      style={{ top: place.top, right: place.right }}
      onKeyDown={onKeyDown}
    >
      {searchable && (
        <label className="flex h-8 flex-none items-center gap-2 border-b border-edge px-3 text-ink3">
          <Search size={13} className="flex-none" />
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-expanded
            aria-controls="tab-list"
            aria-activedescendant={found[on] ? option(found[on].id) : undefined}
            aria-label={t("tabs.search")}
            placeholder={t("tabs.search")}
            autoComplete="off"
            spellCheck={false}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-ink outline-0 placeholder:text-ink3"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(0);
            }}
          />
        </label>
      )}
      <div
        ref={rows}
        id="tab-list"
        role="listbox"
        aria-label={t("tabs.label")}
        aria-activedescendant={!searchable && found[on] ? option(found[on].id) : undefined}
        tabIndex={-1}
        className="flex min-h-0 flex-col overflow-y-auto py-1 outline-0"
      >
        {found.map((entry, index) => (
          <div
            key={entry.id}
            id={option(entry.id)}
            role="option"
            aria-selected={index === on}
            aria-current={entry.id === activeTab ? "page" : undefined}
            title={entry.label}
            className={cx("palette-row !mx-1 !h-6 flex-none !gap-2 !px-2", index === on && "palette-row-on")}
            onPointerMove={() => setAt(index)}
            onClick={() => show(entry.id)}
          >
            <span className="flex w-[22px] flex-none items-center justify-center">
              {entry.tab ? <TabRow tab={entry.tab} /> : <AppMark size={12} className="text-accent-ink" />}
            </span>
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {entry.id === activeTab && <Check size={13} aria-hidden className="flex-none text-ink2" style={{ strokeWidth: 2 }} />}
          </div>
        ))}
      </div>
      {found.length === 0 && <p className="flex-none px-3 pt-1 pb-3 text-ink3">{t("tabs.noneFound", { query: query.trim() })}</p>}
    </div>,
    document.body,
  );
}
