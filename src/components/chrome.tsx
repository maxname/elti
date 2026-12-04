// The window around the panes: the title bar, the tab strip under it and the
// source list of the vault.

import {
  ArrowLeftRight,
  Braces,
  Folder,
  KeyRound,
  Lock,
  Plus,
  Search,
  Server,
  ShieldCheck,
  SquareTerminal,
  Tag as TagIcon,
  X,
} from "lucide-react";
import { type ReactNode, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { Host } from "../lib/api";
import { t } from "../lib/i18n";
import { HOME, type Section, type Tab, allPanes, paneTitle, panesInOrder, tabColor, tabTarget, tabTitle, useStore } from "../lib/store";
import { StatusItem } from "./panes";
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
 */
export function WindowChrome({ mac, children }: { mac: boolean; children: ReactNode }) {
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ lead, title, tools }), [lead, title, tools]);

  return (
    <SlotContext.Provider value={slots}>
      <header
        data-tauri-drag-region
        className="bar grid h-10 flex-none items-center gap-2 pr-2.5"
        style={{
          // The traffic lights of a Mac window sit over the left end of the bar and end 70px in.
          paddingLeft: mac ? 80 : 10,
          gridTemplateColumns: "minmax(max-content, 1fr) minmax(0, auto) minmax(max-content, 1fr)",
        }}
      >
        <div ref={setLead} data-tauri-drag-region className="flex items-center gap-0.5" />
        <div ref={setTitle} className="pointer-events-none flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap" />
        <div ref={setTools} data-tauri-drag-region className="flex min-w-0 items-center justify-end gap-1.5" />
      </header>
      {children}
    </SlotContext.Provider>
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
      <h1 className="flex-none text-[13px] leading-4 font-semibold">{children}</h1>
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
      const modifier = mac ? event.metaKey : event.ctrlKey;
      if (!modifier || event.shiftKey || event.altKey || event.key.toLowerCase() !== "f") return;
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
        <kbd className="kbd">{mac ? "⌘F" : "Ctrl+F"}</kbd>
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
      aria-keyshortcuts={mac ? "Meta+K" : "Control+Shift+P"}
      onClick={() => setPaletteOpen(true)}
    >
      <Search size={13} style={{ strokeWidth: 2 }} />
      <span className="min-w-0 flex-1 truncate text-left text-[13px]">{t("chrome.searchOrJump")}</span>
      <kbd className="kbd">{mac ? "⌘K" : "Ctrl+Shift+P"}</kbd>
    </button>
  );
}

// ---- tabs --------------------------------------------------------------------

/** A tab's name in the language spoken now; call it while rendering. */
export function tabLabel(tab: Tab): string {
  if (tab.kind === "run") return t("snippetRun.tab", { name: tab.title, count: tab.hosts });
  if (tab.kind === "files") return t("tabs.files", { title: tabTitle(tab) });
  if (tab.kind === "terminal" && tab.panes.length > 1) {
    // A split tab is named after every host in it, once each: "web-01, web-02, db-primary".
    return [...new Set(panesInOrder(tab).map(paneTitle))].join(", ");
  }
  return tabTitle(tab);
}

function TabMark({ tab, active }: { tab: Tab; active: boolean }) {
  if (tab.kind === "run") return <Braces size={13} className={active ? "text-ink2" : "text-ink3"} />;
  const color = tabColor(tab);
  if (!color) return <SquareTerminal size={13} className={active ? "text-ink2" : "text-ink3"} />;
  // A session that has ended keeps its colour but loses its fill; a split tab, once every pane has ended.
  const ended = tab.kind === "terminal" && tab.panes.every((pane) => pane.status === "closed" || pane.status === "failed");
  return <HostMark color={color} size={8} hollow={ended} />;
}

export function TabStrip() {
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const activate = useStore((s) => s.activate);
  const closeTab = useStore((s) => s.requestCloseTab);
  const bells = useStore((s) => s.bells);
  const openTerminal = useStore((s) => s.openTerminal);
  const localTerminal = useStore((s) => s.info?.capabilities.localTerminal);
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
        const label = tabLabel(tab);
        return (
          <div key={tab.id} className={cx("tab", active && "tab-active", bells[tab.id] !== undefined && "tab-bell")}>
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              title={`${label} (${tabTarget(tab)})`}
              className="flex min-w-0 flex-1 items-center justify-center gap-[7px] px-[26px]"
              onClick={() => activate(tab.id)}
              onAuxClick={(event) => event.button === 1 && closeTab(tab.id)}
            >
              <TabMark tab={tab} active={active} />
              <span className="truncate">{label}</span>
            </button>
            <button type="button" aria-label={t("tabs.close", { label })} className="tab-close" onClick={() => closeTab(tab.id)}>
              <X size={12} style={{ strokeWidth: 2 }} />
            </button>
          </div>
        );
      })}
      {localTerminal && (
        <button
          type="button"
          aria-label={t("tabs.newLocalTerminal")}
          title={t("tabs.newLocalTerminal")}
          className="flex h-[27px] w-[34px] flex-none items-center justify-center text-ink2 hover:text-ink"
          onClick={() => openTerminal(null)}
        >
          <Plus size={14} style={{ strokeWidth: 1.9 }} />
        </button>
      )}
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
  active,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  /** Says what is running, when something is. */
  lamp?: string | false;
  active: boolean;
  onClick(): void;
}) {
  return (
    <button type="button" aria-current={active ? "page" : undefined} className="side-item" onClick={onClick}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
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
  const running = useStore((s) => Object.values(s.forwardStatus).filter((status) => status.state === "active").length);
  const { t } = useTranslation();

  // Groups stay in the order they were made: the vault keeps them that way.
  const groups = useMemo(
    () => vault.groups.map((group) => ({ group, count: vault.hosts.filter((host) => host.groupId === group.id).length })),
    [vault],
  );
  const tags = useMemo(() => tagsByUse(vault.hosts), [vault]);

  const sections: { id: Section; label: string; icon: ReactNode; count: number; lamp?: string | false }[] = [
    { id: "hosts", label: t("sidebar.allHosts"), icon: <Server size={15} />, count: vault.hosts.length },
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
          active={section === item.id && (item.id !== "hosts" || filter.kind === "all")}
          onClick={() => setSection(item.id)}
        />
      ))}
      {groups.length > 0 && (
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
      {tags.length > 0 && (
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
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
  const { t } = useTranslation();
  return (
    <StatusItem>
      <Lock size={12} className="text-ink3" style={{ strokeWidth: 2 }} />
      <span>{mac ? t("status.vaultEncryptedMac") : t("status.vaultEncrypted")}</span>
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
