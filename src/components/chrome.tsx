// The window around the panes: the title bar, the tab strip under it and the
// source list of the vault.

import {
  ArrowLeftRight,
  Braces,
  Folder,
  KeyRound,
  Lock,
  Logs,
  Plus,
  Search,
  Server,
  ShieldCheck,
  ShipWheel,
  SquareTerminal,
  Tag as TagIcon,
  TriangleAlert,
  UsersRound,
  X,
} from "lucide-react";
import { type MouseEvent, type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { getCurrentWindow } from "@tauri-apps/api/window";

import { type Host, api } from "../lib/api";
import { ACCOUNT } from "../lib/features";
import { hostColor } from "../lib/colors";
import { GROUP_ORDER, groupLabel, hostOfEngine } from "../lib/environments";
import { enumerate, t } from "../lib/i18n";
import { type Os, drawsWindowButtons, onThisMachine, useOs } from "../lib/platform";
import { ariaShortcut, isShortcut, shortcutText } from "../lib/shortcuts";
import { HOME, type Section, type Tab, type TerminalTab, allPanes, focusedPane, paneTitle, panesInOrder, tabColor, tabTarget, tabTitle, unsavedHost, useStore } from "../lib/store";
import { type ProgramKind, SEPARATOR } from "../lib/tabName";
import { ProgramIcon, TabName, nameLines, usePaneName } from "./terminal/paneName";
import { StatusItem } from "./panes";
import { ProfileMark, ProfileMenu } from "./ProfileMenu";
import { AppMark, HostMark, Lamp, cx, useLayerActive } from "./ui";

// ---- title bar ---------------------------------------------------------------

interface Slots {
  lead: HTMLElement | null;
  title: HTMLElement | null;
  tools: HTMLElement | null;
}

const SlotContext = createContext<Slots>({ lead: null, title: null, tools: null });

/**
 * The title bar, and the places in it that the view in front fills: tools on
 * the left, what the window shows in the middle, tools on the right.
 *
 * On a Mac the traffic lights sit over its left end and the title is in the
 * middle. On Windows the bar is the window's whole frame (WinHosts.dc.html):
 * the title follows the tools on the left, and the window's own Minimize,
 * Maximize and Close buttons end it on the right. Dragging the bar moves the
 * window and a double click maximizes it, as with the system's title bar
 * (`data-tauri-drag-region`).
 */
export function WindowChrome({ os: system, mac, children }: { os?: Os; /** Short for `os="macos"`. */ mac?: boolean; children: ReactNode }) {
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ lead, title, tools }), [lead, title, tools]);
  const os = system ?? (mac ? "macos" : "linux");
  const frame = drawsWindowButtons(os);
  const menu = useSystemMenu(frame);

  return (
    <SlotContext.Provider value={slots}>
      {frame ? (
        <header ref={menu.bar} data-tauri-drag-region className="bar flex h-10 flex-none items-center gap-2 pl-2" onContextMenu={menu.onContextMenu}>
          <div ref={setLead} data-tauri-drag-region className="flex flex-none items-center gap-0.5 empty:hidden" />
          <div ref={setTitle} className="pointer-events-none flex min-w-0 items-center gap-2 overflow-hidden px-1.5 whitespace-nowrap" />
          <div data-tauri-drag-region className="min-w-0 flex-1" />
          <div ref={setTools} data-tauri-drag-region className="flex flex-none items-center justify-end gap-1.5" />
          <WindowButtons />
        </header>
      ) : (
        <header
          data-tauri-drag-region
          className="bar grid h-10 flex-none items-center gap-2 pr-2.5"
          style={{
            // The traffic lights of a Mac window sit over the left end of the bar and end 70px in.
            paddingLeft: os === "macos" ? 80 : 10,
            gridTemplateColumns: "minmax(max-content, 1fr) minmax(0, auto) minmax(max-content, 1fr)",
          }}
        >
          <div ref={setLead} data-tauri-drag-region className="flex items-center gap-0.5" />
          <div ref={setTitle} className="pointer-events-none flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap" />
          <div ref={setTools} data-tauri-drag-region className="flex min-w-0 items-center justify-end gap-1.5" />
        </header>
      )}
      {children}
    </SlotContext.Provider>
  );
}

/**
 * The phone shell's bar: the same places as the title bar's (tools on the
 * left, what is shown, tools on the right) for the views to fill, under the
 * status bar and the notch (`env(safe-area-inset-*)`). Nothing here moves a
 * window: a phone has one, the whole screen.
 */
export function PhoneChrome({ children }: { children: ReactNode }) {
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ lead, title, tools }), [lead, title, tools]);
  return (
    <SlotContext.Provider value={slots}>
      <header className="bar phone-bar grid flex-none items-center gap-2 px-2.5" style={{ gridTemplateColumns: "auto minmax(0, 1fr) auto" }}>
        <div ref={setLead} className="flex items-center gap-0.5" />
        <div ref={setTitle} className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap" />
        <div ref={setTools} className="flex min-w-0 items-center justify-end gap-1.5" />
      </header>
      {children}
    </SlotContext.Provider>
  );
}

/**
 * How long the pointer rests on Maximize before Snap Layouts come up, as they
 * do over the system's own button.
 */
export const SNAP_LAYOUTS_AFTER_MS = 500;

/** How long a resize is quiet before the bar asks whether the window is maximized. */
export const RESIZE_SETTLES_MS = 100;

/** Alt+Space, the system's key for a window's system menu. */
export function isSystemMenuKey(event: KeyboardEvent): boolean {
  return event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === "Space";
}

/**
 * The window's system menu (Restore, Move, Size, Minimize, Maximize, Close)
 * for a title bar the page draws, as the system offers it on its own: a right
 * click on the bar opens it where the pointer is, Alt+Space under the bar's
 * left end. A right click on what the bar holds (a button, the search field)
 * is that thing's own. Alt+Space is caught before anything else on the page
 * hears it, the terminal included, as the system catches it before a window.
 * `on` is whether the page draws the bar (on Windows).
 */
export function useSystemMenu(on: boolean) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!on) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isSystemMenuKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const below = bar.current?.getBoundingClientRect().bottom ?? 0;
      void api.windowSystemMenu(0, below).catch(() => undefined);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [on]);
  const onContextMenu = (event: MouseEvent) => {
    // The bar's own ground moves the window; the menu belongs there and nowhere else.
    if (!on || !(event.target instanceof Element) || !event.target.hasAttribute("data-tauri-drag-region")) return;
    event.preventDefault();
    void api.windowSystemMenu(event.clientX, event.clientY).catch(() => undefined);
  };
  return { bar, onContextMenu };
}

/**
 * Minimize, Maximize (Restore Down when maximized) and Close, at the system's
 * size, 46 × 40; a window that can do neither of the first two (Settings) has
 * Close alone, as the system draws it. Like the system's they are not in the
 * Tab order: the keys are the system's (Win+Down, Win+Up, Alt+F4). Resting on
 * Maximize brings up Snap Layouts on Windows 11. A window that is not in front
 * draws them dimmed.
 */
export function WindowButtons({ closeOnly = false }: { closeOnly?: boolean }) {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  const [inFront, setInFront] = useState(true);
  const snap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const window = getCurrentWindow();
    let live = true;
    const stops: (() => unknown)[] = [];
    // A window on its way out may refuse to stop listening; there is nothing left to stop then.
    const end = (stop: () => unknown) => void Promise.resolve().then(stop).catch(() => undefined);
    const keep = (listening: Promise<() => unknown>) =>
      void listening.then((stop) => (live ? stops.push(stop) : end(stop))).catch(() => undefined);
    // Maximized or not shows in the button; the window is resized either way, by the button, a double click, a drag or the keys.
    const check = () =>
      void window
        .isMaximized()
        .then((now) => live && setMaximized(now))
        .catch(() => undefined);
    // A drag by the edge resizes many times a second: ask once it has settled.
    let settling: ReturnType<typeof setTimeout> | undefined;
    const resized = () => {
      clearTimeout(settling);
      settling = setTimeout(check, RESIZE_SETTLES_MS);
    };
    check();
    keep(window.onResized(resized));
    keep(window.onFocusChanged(({ payload }) => live && setInFront(payload)));
    return () => {
      live = false;
      clearTimeout(settling);
      clearTimeout(snap.current);
      stops.forEach(end);
    };
  }, []);

  const forgetSnap = () => {
    clearTimeout(snap.current);
    snap.current = undefined;
  };
  const restLabel = maximized ? t("window.restore") : t("window.maximize");

  return (
    <div className={cx("ml-1.5 flex flex-none self-stretch", !inFront && "caption-away")}>
      {!closeOnly && (
        <>
          <button
            type="button"
            tabIndex={-1}
            className="caption-btn"
            aria-label={t("window.minimize")}
            title={t("window.minimize")}
            onClick={() => void getCurrentWindow().minimize()}
          >
            <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className="caption-glyph">
              <path d="M0 5.5h10" />
            </svg>
          </button>
          <button
            type="button"
            tabIndex={-1}
            className="caption-btn"
            aria-label={restLabel}
            // No tooltip: Snap Layouts come up here instead, as over the system's button.
            onPointerEnter={(event) => {
              forgetSnap();
              // A finger does not rest on a button; Snap Layouts are for the pointer.
              if (event.pointerType === "touch") return;
              snap.current = setTimeout(() => {
                snap.current = undefined;
                void api.windowSnapLayouts().catch(() => undefined);
              }, SNAP_LAYOUTS_AFTER_MS);
            }}
            onPointerLeave={forgetSnap}
            onPointerDown={forgetSnap}
            onClick={() => void getCurrentWindow().toggleMaximize()}
          >
            <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className="caption-glyph">
              {maximized ? (
                <>
                  <rect x="0.5" y="2.5" width="7" height="7" rx="1.2" />
                  <path d="M2.5 2.5V1.7a1.2 1.2 0 0 1 1.2-1.2h4.6a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-1.2 1.2h-0.8" />
                </>
              ) : (
                <rect x="0.5" y="0.5" width="9" height="9" rx="1.2" />
              )}
            </svg>
          </button>
        </>
      )}
      <button
        type="button"
        tabIndex={-1}
        className="caption-btn caption-close"
        aria-label={t("window.close")}
        title={t("window.close")}
        onClick={() => void getCurrentWindow().close()}
      >
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className="caption-glyph">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}

function Slot({ name, children }: { name: keyof Slots; children: ReactNode }) {
  const node = useContext(SlotContext)[name];
  const active = useLayerActive();
  return active && node ? createPortal(children, node) : null;
}

/** Tools at the left end of the title bar, drawn only while this view is in front. */
export function TitleLead({ children }: { children: ReactNode }) {
  return <Slot name="lead">{children}</Slot>;
}

/** Tools at the right end of the title bar. */
export function TitleTools({ children }: { children: ReactNode }) {
  return <Slot name="tools">{children}</Slot>;
}

/** What the window shows: a name, and for a session its host label and address. */
export function Title({ mark, detail, mono = true, children }: { mark?: ReactNode; detail?: ReactNode; mono?: boolean; children: ReactNode }) {
  return (
    <Slot name="title">
      {mark}
      {/* Short of room, the detail gives way first, then the name, each with an ellipsis. */}
      <h1 className="min-w-0 shrink-[0.01] truncate text-[13px] leading-4 font-semibold">{children}</h1>
      {detail && <span className={cx("truncate text-[12px] text-ink3", mono && "font-mono")}>{detail}</span>}
    </Slot>
  );
}

/** The search field of the title bar: it narrows the list in front. Cmd/Ctrl+F puts the keyboard in it. */
export function SearchField({ placeholder }: { placeholder: string }) {
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
  const input = useRef<HTMLInputElement>(null);
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isShortcut(event, "searchList", mac)) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);

  return (
    <label className="search">
      <Search size={13} style={{ strokeWidth: 2 }} />
      <input
        ref={input}
        type="text"
        value={query}
        placeholder={placeholder}
        aria-label={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          setQuery("");
          event.currentTarget.blur();
        }}
      />
      {query ? (
        <button type="button" aria-label={t("chrome.clearSearch")} className="flex size-4 flex-none items-center justify-center text-ink3 hover:text-ink" onClick={() => setQuery("")}>
          <X size={12} style={{ strokeWidth: 2 }} />
        </button>
      ) : (
        <kbd className="kbd">{shortcutText("searchList", mac)}</kbd>
      )}
    </label>
  );
}

/**
 * Where a session tab has no list to narrow: the title bar's search opens the
 * command palette instead, as Cmd+K does.
 */
export function PaletteButton() {
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="search cursor-default"
      // The Windows keys take more room than Cmd+K.
      style={mac ? undefined : { flexBasis: 260 }}
      aria-haspopup="dialog"
      aria-keyshortcuts={ariaShortcut("palette", mac)}
      onClick={() => setPaletteOpen(true)}
    >
      <Search size={13} style={{ strokeWidth: 2 }} />
      <span className="min-w-0 flex-1 truncate text-left text-[13px]">{t("chrome.searchOrJump")}</span>
      <kbd className="kbd">{shortcutText("palette", mac)}</kbd>
    </button>
  );
}

// ---- tabs --------------------------------------------------------------------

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

/** A tab in the strip: its button, and the close button that shows on the active one and under the pointer. */
function TabItem({ tab, active, label, title, children }: { tab: Tab; active: boolean; label: string; title: string; children: ReactNode }) {
  const activate = useStore((s) => s.activate);
  const closeTab = useStore((s) => s.requestCloseTab);
  const bell = useStore((s) => s.bells[tab.id] !== undefined);
  const { t } = useTranslation();
  const unsaved = tab.kind === "terminal" && tab.panes.some(unsavedHost);
  const status = unsaved ? t("terminal.quick.unsaved") : undefined;
  return (
    <div className={cx("tab", active && "tab-active", bell && "tab-bell")}>
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        aria-label={status ? `${label} · ${status}` : label}
        title={status ? `${title}\n${status}` : title}
        className="flex min-w-0 flex-1 items-center justify-center gap-[7px] px-[26px]"
        onClick={() => activate(tab.id)}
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
function PaneTab({ tab, active, os }: { tab: TerminalTab; active: boolean; os: Os }) {
  const pane = focusedPane(tab);
  const parts = usePaneName(pane);
  const label = [parts.mains[0], ...parts.secondary].join(SEPARATOR);
  return (
    <TabItem tab={tab} active={active} label={label} title={nameLines(parts, tabTarget(tab, os))}>
      <TabMark tab={tab} active={active} kind={parts.kind} />
      <TabName parts={parts} />
    </TabItem>
  );
}

export function TabStrip() {
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const activate = useStore((s) => s.activate);
  const localTerminal = useStore((s) => s.info?.capabilities.localTerminal);
  const [menu, setMenu] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  const os = useOs();
  const { t } = useTranslation();

  return (
    <nav aria-label={t("tabs.label")} className="flex flex-none items-stretch border-b border-edge bg-strip">
      <div className={cx("tab", activeTab === HOME && "tab-active")}>
        <button
          type="button"
          aria-current={activeTab === HOME ? "page" : undefined}
          className="flex min-w-0 flex-1 items-center justify-center gap-[7px] px-[26px]"
          onClick={() => activate(HOME)}
        >
          <AppMark size={12} className={activeTab === HOME ? "text-accent-ink" : "text-ink3"} />
          <span className="truncate">{t("tabs.hosts")}</span>
        </button>
      </div>
      {tabs.map((tab) => {
        const active = tab.id === activeTab;
        if (tab.kind === "terminal" && tab.panes.length === 1) return <PaneTab key={tab.id} tab={tab} active={active} os={os} />;
        const label = tabLabel(tab);
        return (
          <TabItem key={tab.id} tab={tab} active={active} label={label} title={`${label} (${tabTarget(tab, os)})`}>
            <TabMark tab={tab} active={active} />
            <span className="truncate">{label}</span>
          </TabItem>
        );
      })}
      {localTerminal && (
        <button
          ref={plus}
          type="button"
          aria-label={t("tabs.newLocalTerminal")}
          title={t("tabs.newLocalTerminal")}
          aria-haspopup="menu"
          aria-expanded={menu}
          className={cx("flex h-[27px] w-[34px] flex-none items-center justify-center text-ink2 hover:text-ink", menu && "text-ink")}
          onClick={() => setMenu(!menu)}
        >
          <Plus size={14} style={{ strokeWidth: 1.9 }} />
        </button>
      )}
      {menu && <ProfileMenu anchor={plus} onClose={closeMenu} />}
    </nav>
  );
}

// ---- source list -------------------------------------------------------------

function SideHeader({ children }: { children: ReactNode }) {
  return <h2 className="flex-none px-2 pt-3.5 pb-[5px] text-[11px] leading-[14px] font-semibold text-ink3">{children}</h2>;
}

function SideItem({
  icon,
  label,
  count,
  lamp,
  warn,
  warnTone = "warn",
  active,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  /** Says what is running, when something is. */
  lamp?: string | false;
  /** Says what is wrong, when something is: an engine that does not answer. */
  warn?: string | false;
  /** Red for what the user has to fix (no access), yellow for a wait. */
  warnTone?: "warn" | "bad";
  active: boolean;
  onClick(): void;
}) {
  return (
    <button type="button" aria-current={active ? "page" : undefined} className="side-item" onClick={onClick}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {warn && (
        <span role="img" aria-label={warn} title={warn} className={cx("flex", warnTone === "bad" ? "text-bad" : "text-warn")}>
          <TriangleAlert size={12} />
        </span>
      )}
      {lamp && (
        <span role="img" aria-label={lamp} title={lamp} className="flex">
          <Lamp tone="good" />
        </span>
      )}
      {count > 0 && <span className="tnum text-[11px] text-ink3">{count}</span>}
    </button>
  );
}

/**
 * Each tag with the number of hosts that carry it, most used first. Ties keep
 * the order the tags first came up in the vault, which keeps hosts in the
 * order they were made.
 */
export function tagsByUse(hosts: readonly Pick<Host, "tags">[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const host of hosts) for (const tag of new Set(host.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  // The sort is stable: equal counts stay in the order the map met them.
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/** The source list: the vault's sections, then the host groups and tags. */
export function Sidebar() {
  const vault = useStore((s) => s.vault);
  const section = useStore((s) => s.section);
  const filter = useStore((s) => s.hostFilter);
  const setSection = useStore((s) => s.setSection);
  const setHostFilter = useStore((s) => s.setHostFilter);
  const environments = useStore((s) => s.environments);
  const environmentFilter = useStore((s) => s.environmentFilter);
  const vaultHosts = useStore((s) => s.vault.hosts);
  const setEnvironmentFilter = useStore((s) => s.setEnvironmentFilter);
  const showEnvironments = useStore((s) => s.info?.capabilities.environments ?? false);
  const os = useStore((s) => s.info?.capabilities.os);
  const showKubernetes = showEnvironments && os !== "ios" && os !== "android";
  const running = useStore((s) => Object.values(s.forwardStatus).filter((status) => status.state === "active").length);
  const { t } = useTranslation();

  // Groups stay in the order they were made: the vault keeps them that way.
  const groups = useMemo(
    () => vault.groups.map((group) => ({ group, count: vault.hosts.filter((host) => host.groupId === group.id).length })),
    [vault],
  );
  const tags = useMemo(() => tagsByUse(vault.hosts), [vault]);
  // Within Environments: where the profiles come from, one filter each (Visual Studio installations as one).
  const sources = useMemo(
    () =>
      GROUP_ORDER.flatMap((group) => {
        const profiles = (environments?.profiles ?? []).filter((p) => p.group === group && !p.hidden);
        if (profiles.length === 0) return [];
        const labels = new Set(profiles.map((p) => p.groupLabel));
        return [{ key: group, group, label: groupLabel(group, os, labels.size === 1 ? profiles[0].groupLabel : null), profiles }];
      }),
    [environments, os],
  );

  const sections: { id: Section; label: string; icon: ReactNode; count: number; lamp?: string | false }[] = [
    { id: "hosts", label: t("sidebar.allHosts"), icon: <Server size={15} />, count: vault.hosts.length },
    ...(showEnvironments
      ? [
          {
            id: "environments" as const,
            label: t("sidebar.environments"),
            icon: <SquareTerminal size={15} />,
            count: environments?.profiles.filter((p) => !p.hidden).length ?? 0,
          },
        ]
      : []),
    {
      id: "forwards",
      label: t("sidebar.forwards"),
      icon: <ArrowLeftRight size={15} />,
      count: vault.forwards.length,
      lamp: running > 0 && t("sidebar.rulesRunning", { count: running }),
    },
    { id: "snippets", label: t("sidebar.snippets"), icon: <Braces size={15} />, count: vault.snippets.length },
    { id: "keys", label: t("sidebar.keys"), icon: <KeyRound size={15} />, count: vault.keys.length },
    { id: "knownHosts", label: t("sidebar.knownHosts"), icon: <ShieldCheck size={15} />, count: vault.knownHosts.length },
  ];

  return (
    <nav aria-label={t("sidebar.vault")} className="flex min-h-0 flex-col gap-px overflow-y-auto border-r border-edge bg-panel px-2 pb-4">
      <SideHeader>{t("sidebar.vault")}</SideHeader>
      {sections.map((item) => (
        <SideItem
          key={item.id}
          icon={item.icon}
          label={item.label}
          count={item.count}
          lamp={item.lamp}
          active={
            section === item.id && (item.id !== "hosts" || filter.kind === "all") && (item.id !== "environments" || environmentFilter === "all")
          }
          onClick={() => setSection(item.id)}
        />
      ))}
      {section === "environments" && (sources.length > 0 || showKubernetes) && (
        <>
          <SideHeader>{t("sidebar.sources")}</SideHeader>
          {sources.map((source) => (
            <SideItem
              key={source.key}
              icon={<ProfileMark group={source.group} size={15} className="" />}
              label={source.label}
              count={source.profiles.length}
              active={environmentFilter === source.group}
              onClick={() => setEnvironmentFilter(source.group)}
            />
          ))}
          {showKubernetes && (
            <SideItem
              icon={<ShipWheel size={15} />}
              label={t("kubernetes.title")}
              count={0}
              active={environmentFilter === "kubernetes"}
              onClick={() => setEnvironmentFilter("kubernetes")}
            />
          )}
        </>
      )}
      {section === "environments" && ((environments?.engines.length ?? 0) > 0 || (environments?.hosts.length ?? 0) > 0) && (
        <>
          <SideHeader>{t("containers.heading")}</SideHeader>
          <SideItem
            icon={<ProfileMark group="container" size={15} className="" />}
            label={t("containers.all")}
            count={environments?.profiles.filter((p) => p.group === "container" && !p.hidden).length ?? 0}
            active={environmentFilter === "container"}
            onClick={() => setEnvironmentFilter("container")}
          />
          {environments?.engines.filter((engine) => !engine.host).map((engine) => (
            <SideItem
              key={engine.id}
              icon={<ProfileMark group="container" size={15} className={engine.problem ? "text-ink3" : ""} />}
              label={engine.name}
              count={environments.profiles.filter((p) => p.group === "container" && p.engine === engine.id && !p.hidden).length}
              warn={
                engine.problem !== null &&
                t(`containers.short.${engine.problem.reason.code}` as "containers.short.engineFailed", { ...engine.problem.reason.args, name: engine.name })
              }
              warnTone={engine.problem?.reason.code.startsWith("engineNoAccess") || engine.problem?.reason.code === "engineFailed" ? "bad" : "warn"}
              active={environmentFilter === `engine:${engine.id}`}
              onClick={() => setEnvironmentFilter(`engine:${engine.id}`)}
            />
          ))}
          {environments?.hosts.map((host) => {
            const saved = vaultHosts.find((h) => h.id === host.host);
            const trouble = environments.engines.find((e) => e.host === host.host && e.problem)?.problem ?? null;
            return (
              <SideItem
                key={host.host}
                icon={saved ? <HostMark color={hostColor(saved)} size={8} /> : <ProfileMark group="container" size={15} className="" />}
                label={host.label}
                count={environments.profiles.filter((p) => p.group === "container" && hostOfEngine(p.engine) === host.host && !p.hidden).length}
                warn={
                  host.state === "failed"
                    ? t("containers.hosts.failed", { host: host.label })
                    : trouble !== null && t(`containers.short.${trouble.reason.code}` as "containers.short.engineFailed", { ...trouble.reason.args, name: trouble.reason.args.name ?? "" })
                }
                warnTone={trouble?.reason.code === "hostNoAccessGroup" || trouble?.reason.code.endsWith("SudoRefused") ? "bad" : "warn"}
                active={environmentFilter === `host:${host.host}`}
                onClick={() => setEnvironmentFilter(`host:${host.host}`)}
              />
            );
          })}
        </>
      )}
      {ACCOUNT && <SideItem
        icon={<UsersRound size={15} />}
        label={t("team.hostSource")}
        count={0}
        active={section === "hosts" && filter.kind === "team"}
        onClick={() => setHostFilter({ kind: "team" })}
      />}
      {section !== "environments" && groups.length > 0 && (
        <>
          <SideHeader>{t("sidebar.groups")}</SideHeader>
          {groups.map(({ group, count }) => (
            <SideItem
              key={group.id}
              icon={<Folder size={15} />}
              label={group.name}
              count={count}
              active={section === "hosts" && filter.kind === "group" && filter.id === group.id}
              onClick={() => setHostFilter({ kind: "group", id: group.id })}
            />
          ))}
        </>
      )}
      {section !== "environments" && tags.length > 0 && (
        <>
          <SideHeader>{t("sidebar.tags")}</SideHeader>
          {tags.map(([tag, count]) => (
            <SideItem
              key={tag}
              icon={<TagIcon size={15} />}
              label={tag}
              count={count}
              active={section === "hosts" && filter.kind === "tag" && filter.tag === tag}
              onClick={() => setHostFilter({ kind: "tag", tag })}
            />
          ))}
        </>
      )}
    </nav>
  );
}

// ---- pieces of the vault's window ---------------------------------------------

/** The panes of a vault section, side by side and divided by hard lines. */
export function Panes({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 min-w-0">{children}</div>;
}

/** The row under the source list and the panes, where the status bar goes. */
export function StatusRow({ children }: { children: ReactNode }) {
  return <div className="col-span-full min-w-0">{children}</div>;
}

/** Where everything is kept. It closes the status bar of every vault section. */
export function VaultNote() {
  const os = useOs();
  const { t } = useTranslation();
  return (
    <StatusItem>
      <Lock size={12} className="text-ink3" style={{ strokeWidth: 2 }} />
      <span>
        {onThisMachine(os, { mac: t("status.vaultEncryptedMac"), windows: t("status.vaultEncryptedWindows"), other: t("status.vaultEncrypted") })}
      </span>
    </StatusItem>
  );
}

/** How many sessions are open and tunnels running, for the status bar. */
export function useActivity(): { sessions: number; tunnels: number } {
  const sessions = useStore((s) => allPanes(s.tabs).filter((pane) => pane.status === "open").length);
  const tunnels = useStore((s) => Object.values(s.forwardStatus).filter((status) => status.state === "active").length);
  return { sessions, tunnels };
}

/** For the status bar of a view that speaks the current language (it uses `useTranslation`). */
export function sessionsItem(count: number): ReactNode {
  if (count === 0) return null;
  return (
    <StatusItem>
      <Lamp tone="good" />
      <span>{t("status.sessionsOpen", { count })}</span>
    </StatusItem>
  );
}

export function tunnelsItem(count: number): ReactNode {
  if (count === 0) return null;
  return (
    <StatusItem>
      <Lamp tone="good" />
      <span>{t("status.tunnelsRunning", { count })}</span>
    </StatusItem>
  );
}
