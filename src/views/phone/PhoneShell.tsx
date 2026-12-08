// The main window on a phone: the section in front, and the sections in a
// bar at the bottom (Hosts, Environments where there are shells, Snippets,
// Port Forwarding, Settings). A session takes the whole screen, with Back to the sections;
// the others stay open behind it, a tap away on the strip over the bar.
// A phone has no status bar: how the last action went is said in a strip at
// the bottom of the page in front (components/Notice.tsx).
//
// Everything is kept to the part of the screen the keyboard leaves, and off
// the notch and the home indicator (the safe areas, styles.css `.phone`).
// The sheets the desktop has come up as pages of their own.
//
// On a tablet (`tablet`, chosen by src/lib/layout.ts) the same pages stand in
// two columns: the section and its bar on the left, and on the right the
// sessions under a strip of their tabs, a terminal split into panes as on a
// computer. Both are drawn from one tree, told apart by the stylesheet
// (`.tablet`), so that turning the tablet or taking it into Split View moves
// between them with every session still open: a screen that is drawn again
// would close its connection.

import { listen } from "@tauri-apps/api/event";
import { ArrowLeftRight, ChevronLeft, Code, FolderOpen, PanelLeft, Play, Server, Settings as SettingsIcon, SquareTerminal, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PhoneChrome, TitleLead } from "../../components/chrome";
import { NoticeSlot, PhoneNoticeProvider } from "../../components/Notice";
import { HostMark, Lamp, LayerProvider, Sheet, SheetTitle, cx } from "../../components/ui";
import { api } from "../../lib/api";
import { listenForSystemBack, useBack } from "../../lib/back";
import { type PhoneSection, phoneSections, useHardwareKeyboard, usePhoneViewport } from "../../lib/layout";
import { currentOs } from "../../lib/platform";
import { HOME, type Tab, allPanes, tabColor, tabTitle, useStore } from "../../lib/store";
import { FilesView } from "../FilesView";
import { ForwardsView } from "../ForwardsView";
import { SnippetRunView } from "../SnippetRunView";
import { PhoneEnvironments } from "./PhoneEnvironments";
import { PhoneHosts } from "./PhoneHosts";
import { PhoneSettings, type SettingsPage } from "./PhoneSettings";
import { PhoneSnippets } from "./PhoneSnippets";
import { PhoneTerminal } from "./PhoneTerminal";
import { type PhonePage, PhonePageContext, TabletDetail } from "./parts";

const ICONS: Record<PhoneSection, typeof Server> = {
  hosts: Server,
  environments: SquareTerminal,
  snippets: Code,
  forwards: ArrowLeftRight,
  settings: SettingsIcon,
};

/** Port Forwarding as a section: its list under a large title, with no Back. */
const SECTION_PAGE: PhonePage = { root: true };

/**
 * `ready` once the core has said what it can do; `failure` instead of
 * everything when the vault would not open; `children` are drawn over it all
 * (the sheets).
 */
export function PhoneShell(props: Parameters<typeof Shell>[0]) {
  // The pages under it, sheets included, have a place for the strip that says how the last action went.
  return (
    <PhoneNoticeProvider value={true}>
      <Shell {...props} />
    </PhoneNoticeProvider>
  );
}

function Shell({
  ready,
  locked,
  lockScreen,
  failure,
  tablet = false,
  children,
}: {
  ready: boolean;
  locked: boolean;
  /** Two columns, as wide as a tablet (src/lib/layout.ts). */
  tablet?: boolean;
  lockScreen: ReactNode;
  failure?: ReactNode;
  children?: ReactNode;
}) {
  const info = useStore((s) => s.info);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const sections = phoneSections(info?.capabilities);
  const [chosen, setChosen] = useState<PhoneSection>("hosts");
  // Settings asked for from elsewhere comes up afresh, on its list, or on the page asked for.
  const [settingsKey, setSettingsKey] = useState(0);
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null);
  const section = sections.includes(chosen) ? chosen : sections[0];
  const inSession = activeTab !== HOME && tabs.some((tab) => tab.id === activeTab);
  const terminalInFront = tabs.some((tab) => tab.id === activeTab && tab.kind === "terminal");
  const keyboard = usePhoneViewport(true);
  // A tablet's column of sections can be put away, to give a session the whole screen.
  const sideOpen = useStore((s) => s.sidebarOpen);
  const toggleSide = useStore((s) => s.toggleSidebar);
  const hardware = useHardwareKeyboard(tablet, keyboard);
  const [detail, setDetail] = useState<HTMLElement | null>(null);

  // Settings asked for from elsewhere (the palette): its section, in front.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void listen("show-settings", () => {
      setChosen("settings");
      setSettingsPage(null);
      setSettingsKey((key) => key + 1);
      useStore.getState().activate(HOME);
    }).then((unlisten) => (live ? (stop = unlisten) : unlisten()));
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  // A section asked for from elsewhere (the palette's Go to Port Forwarding,
  // an error's Show in Known Hosts, a rule saved from a pod): it comes in
  // front, each time it is asked for, also when the store already had it
  // (Settings is not a section of the store's, so the one before it stays
  // there). Keys and Known Hosts are pages of Settings here.
  const askedTimes = useStore((s) => s.sectionAsked);
  const heard = useRef(askedTimes);
  useEffect(() => {
    if (heard.current === askedTimes) return;
    heard.current = askedTimes;
    const asked = useStore.getState().section;
    if (asked === "keys" || asked === "knownHosts") {
      setChosen("settings");
      setSettingsPage(asked);
      setSettingsKey((key) => key + 1);
    } else setChosen(asked);
  }, [askedTimes]);

  // The store's section follows, for what the views read of it.
  useEffect(() => {
    const store = useStore.getState();
    if (section !== "settings" && store.section !== section) {
      const front = store.activeTab;
      store.setSection(section);
      // The store brings the vault to the front with a section; on a tablet the session stays beside it.
      if (tablet && front !== HOME) store.activate(front);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const choose = (next: PhoneSection) => {
    if (next === "settings") {
      setSettingsPage(null);
      if (next === section) setSettingsKey((key) => key + 1);
    }
    setChosen(next);
    // What was searched for in one section (Port Forwarding keeps it in the store) is not searched for in the next.
    if (next !== section) useStore.getState().setQuery("");
    // On a tablet the session stays where it is, beside the section.
    if (!tablet) useStore.getState().activate(HOME);
  };

  // The system's Back with nothing on the screen to go back from: to the
  // first section from another, and from there out of the way. On Android
  // the app goes to the background, as the system's own Back does from an
  // app's first screen since Android 12, so sessions and tunnels stay open
  // (the foreground service keeps them); an iPhone has no Back there.
  const os = currentOs(info);
  const atRoot = useRef(() => undefined as void);
  atRoot.current = () => {
    const away = () => void (os === "android" && api.phoneToBackground().catch(() => undefined));
    if (locked) return away();
    if (inSession && !tablet) return useStore.getState().activate(HOME);
    if (section !== sections[0]) return choose(sections[0]);
    away();
  };
  useEffect(() => listenForSystemBack(os, () => atRoot.current()), [os]);

  const sessions = tabs.filter((tab) => tab.kind !== "kubeLogs");

  return (
    <div
      className={cx("window phone flex flex-col overflow-hidden", tablet && "tablet")}
      data-shell={tablet ? "tablet" : "phone"}
      data-keyboard={keyboard || undefined}
      data-hardware-keyboard={hardware || undefined}
    >
      <div className="sand" />
      {failure ? (
        <PhoneChrome>
          <div className="relative flex min-h-0 flex-1 flex-col">{failure}</div>
        </PhoneChrome>
      ) : (
        ready && (
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* One tree for the phone and the tablet: the stylesheet puts the column and the room over one another or side by side. */}
            <div
              inert={locked}
              aria-hidden={locked || undefined}
              className={cx("phone-stage min-h-0 flex-1", locked && "invisible")}
              data-side={tablet && !sideOpen ? "hidden" : undefined}
            >
              <div className={cx("phone-side", !tablet && inSession && "invisible")}>
                <TabletDetail.Provider value={tablet ? detail : null}>
                  <Layer active={!locked && (tablet ? sideOpen : !inSession)}>
                    {section === "hosts" && <PhoneHosts />}
                    {section === "environments" && <PhoneEnvironments />}
                    {section === "snippets" && <PhoneSnippets />}
                    {section === "forwards" && (
                      <PhonePageContext.Provider value={SECTION_PAGE}>
                        <ForwardsView />
                      </PhonePageContext.Provider>
                    )}
                    {section === "settings" && <PhoneSettings key={settingsKey} initial={settingsPage} />}
                  </Layer>
                </TabletDetail.Provider>
              </div>
              <main className={cx("phone-main", !tablet && !inSession && "invisible")}>
                {tablet && <TabletTabs tabs={sessions} activeTab={activeTab} sideOpen={sideOpen} onToggleSide={toggleSide} />}
                <div className="phone-room">
                  {tablet && !inSession && <TabletEmpty />}
                  {sessions.map((tab) => {
                    const active = !locked && activeTab === tab.id;
                    return (
                      <Layer key={tab.id} active={active}>
                        {tab.kind === "terminal" ? (
                          <PhoneTerminal tab={tab} active={active} tablet={tablet} />
                        ) : tab.kind === "files" ? (
                          <FilesView tab={tab} active={active} phone onBack={() => {
                            const state = useStore.getState();
                            state.activate(state.tabs.some((item) => item.id === tab.returnTo) ? tab.returnTo! : HOME);
                          }} />
                        ) : (
                          <PhoneChrome>
                            <BackToSections section={section} />
                            <SnippetRunView tab={tab} />
                          </PhoneChrome>
                        )}
                      </Layer>
                    );
                  })}
                  {/* A page of the column's that needs the room (a tablet's Settings) is drawn here, over the sessions. */}
                  <div ref={setDetail} className="tablet-detail" />
                </div>
                {/* A tablet says how the last action went under the room, where a computer has its status bar. */}
                {tablet && <NoticeSlot active={!locked} edge />}
              </main>
              {/* How the last action went: over the bars here, under a page that fills the screen; a terminal has it over its keys. */}
              {!tablet && <NoticeSlot active={!locked && !terminalInFront} edge={inSession} />}
              {!tablet && !inSession && tabs.length > 0 && <SessionsStrip tabs={tabs} />}
              {(tablet || !inSession) && <SectionBar sections={sections} section={section} onChoose={choose} />}
            </div>
            {locked && lockScreen}
          </div>
        )
      )}
      {children}
    </div>
  );
}

function Layer({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <LayerProvider value={active}>
      <div aria-hidden={!active} inert={!active} className={cx("absolute inset-0 flex flex-col", !active && "invisible")}>
        {children}
      </div>
    </LayerProvider>
  );
}

/** Back from a snippet's run or a host's files to the sections; it stays open. */
function BackToSections({ section }: { section: PhoneSection }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  useBack(button, () => useStore.getState().activate(HOME));
  return (
    <TitleLead>
      <button
        ref={button}
        type="button"
        className="phone-back"
        aria-label={t("phone.backTo", { page: t(`phone.${section}`) })}
        onClick={() => useStore.getState().activate(HOME)}
      >
        <ChevronLeft size={24} className="-ml-1 flex-none" style={{ strokeWidth: 2.2 }} />
        <span className="truncate">{t(`phone.${section}`)}</span>
      </button>
    </TitleLead>
  );
}

/** What a tab is, in a row: a session's host, a snippet's run, a host's files. */
function tabLive(tab: Tab): { tone: "good" | "warn" | "off"; hollow: boolean } {
  const panes = allPanes([tab]);
  if (panes.length === 0) return { tone: "good", hollow: false };
  if (panes.some((pane) => pane.status === "open")) return { tone: "good", hollow: false };
  if (panes.some((pane) => pane.lostAt !== null && pane.status !== "closed")) return { tone: "warn", hollow: true };
  return { tone: "off", hollow: true };
}

/**
 * The sessions left open behind the sections, over the bar: one tap back to
 * the only one, or with more a page of them to pick from or close.
 */
function SessionsStrip({ tabs }: { tabs: Tab[] }) {
  const { t } = useTranslation();
  const [listing, setListing] = useState(false);
  const last = tabs.at(-1);
  if (!last) return null;
  const live = tabLive(last);
  return (
    <>
      <button
        type="button"
        className="phone-sessions"
        aria-haspopup={tabs.length > 1 ? "dialog" : undefined}
        aria-label={t("phone.sessions", { count: tabs.length })}
        onClick={() => (tabs.length > 1 ? setListing(true) : useStore.getState().activate(last.id))}
      >
        <Lamp tone={live.tone} hollow={live.hollow} />
        <span className="min-w-0 truncate font-semibold">{tabTitle(last)}</span>
        <span className="flex-1" />
        <span className="flex-none text-ink3">{t("phone.sessions", { count: tabs.length })}</span>
      </button>
      {listing && <SessionsSheet tabs={tabs} onClose={() => setListing(false)} />}
    </>
  );
}

function SessionsSheet({ tabs, onClose }: { tabs: Tab[]; onClose(): void }) {
  const { t } = useTranslation();
  const { activate, requestCloseTab } = useStore.getState();
  return (
    <Sheet label={t("phone.sessionList.title")} onClose={onClose}>
      <SheetTitle>{t("phone.sessionList.title")}</SheetTitle>
      <div role="list" aria-label={t("phone.sessionList.title")} className="min-h-0 flex-1 overflow-y-auto pb-(--safe-bottom)">
        {tabs.map((tab) => {
          const live = tabLive(tab);
          const color = tabColor(tab);
          return (
            <div key={tab.id} role="listitem" className="phone-row !py-0 !pr-0">
              <button
                type="button"
                className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 text-left"
                onClick={() => {
                  onClose();
                  activate(tab.id);
                }}
              >
                <span className="flex w-5 flex-none justify-center">{color ? <HostMark color={color} size={12} /> : <SquareTerminal size={16} className="text-ink2" />}</span>
                <span className="phone-row-title min-w-0 flex-1">{tabTitle(tab)}</span>
                <Lamp tone={live.tone} hollow={live.hollow} />
              </button>
              <button
                type="button"
                className="flex h-[52px] w-12 flex-none items-center justify-center text-ink3"
                aria-label={t("phone.sessionList.close", { name: tabTitle(tab) })}
                onClick={() => {
                  if (tabs.length === 1) onClose();
                  requestCloseTab(tab.id);
                }}
              >
                <X size={18} />
              </button>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

/** A tab's mark in the tablet's strip: its host's colour, or what kind of tab it is. */
function TabMark({ tab }: { tab: Tab }) {
  const color = tabColor(tab);
  if (color) return <HostMark color={color} size={10} />;
  const Icon = tab.kind === "files" ? FolderOpen : tab.kind === "run" ? Play : SquareTerminal;
  return <Icon size={15} className="flex-none text-ink2" aria-hidden />;
}

/**
 * The tablet's strip over the room: the button that puts the column of
 * sections away and brings it back, and the open tabs, each a finger tall
 * with its own Close. More than fit scroll sideways; the one in front is
 * kept in sight.
 */
function TabletTabs({ tabs, activeTab, sideOpen, onToggleSide }: { tabs: Tab[]; activeTab: string; sideOpen: boolean; onToggleSide(): void }) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTab, tabs.length]);
  const { activate, requestCloseTab } = useStore.getState();
  return (
    <div className="bar tablet-tabs">
      <button type="button" className="tablet-tool" aria-label={sideOpen ? t("app.hideSidebar") : t("app.showSidebar")} aria-pressed={sideOpen} onClick={onToggleSide}>
        <PanelLeft size={20} />
      </button>
      <div ref={list} role="tablist" aria-label={t("phone.sessionList.title")} className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {tabs.map((tab) => {
          const live = tabLive(tab);
          const title = tabTitle(tab);
          const selected = tab.id === activeTab;
          return (
            <div key={tab.id} className="tablet-tab" data-selected={selected || undefined}>
              <button type="button" role="tab" aria-selected={selected} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 pl-3 text-left" onClick={() => activate(tab.id)}>
                <TabMark tab={tab} />
                <span className="min-w-0 truncate" data-clip>{title}</span>
                {tab.kind === "terminal" && live.tone !== "good" && <Lamp tone={live.tone} hollow={live.hollow} />}
              </button>
              <button type="button" className="grid h-11 w-10 flex-none place-items-center text-ink3" aria-label={t("tabs.close", { label: title })} onClick={() => requestCloseTab(tab.id)}>
                <X size={16} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The tablet's room with no tab in front: what goes here, and where it comes from. */
function TabletEmpty() {
  const { t } = useTranslation();
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center">
      <SquareTerminal size={28} className="text-ink3" style={{ strokeWidth: 1.5 }} aria-hidden />
      <h2 className="text-[17px] leading-[22px] font-semibold">{t("phone.tablet.empty.title")}</h2>
      <p className="max-w-[360px] text-[14px] leading-5 text-ink2">{t("phone.tablet.empty.text")}</p>
    </div>
  );
}

/** The bar of sections at the bottom of the screen. */
function SectionBar({ sections, section, onChoose }: { sections: PhoneSection[]; section: PhoneSection; onChoose(section: PhoneSection): void }) {
  const { t } = useTranslation();
  return (
    <nav className="bar-foot phone-tabs flex flex-none" role="tablist" aria-label={t("phone.sections")}>
      {sections.map((id) => {
        const Icon = ICONS[id];
        return (
          <button key={id} type="button" role="tab" aria-selected={section === id} className="phone-tab" onClick={() => onChoose(id)}>
            <Icon size={22} aria-hidden />
            <span className="max-w-full truncate px-1">{t(`phone.${id}`)}</span>
          </button>
        );
      })}
    </nav>
  );
}
