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

import { listen } from "@tauri-apps/api/event";
import { ArrowLeftRight, ChevronLeft, Code, Server, Settings as SettingsIcon, SquareTerminal, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PhoneChrome, TitleLead } from "../../components/chrome";
import { NoticeSlot, PhoneNoticeProvider } from "../../components/Notice";
import { HostMark, Lamp, LayerProvider, Sheet, SheetTitle, cx } from "../../components/ui";
import { api } from "../../lib/api";
import { listenForSystemBack, useBack } from "../../lib/back";
import { type PhoneSection, phoneSections, usePhoneViewport } from "../../lib/layout";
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
import { type PhonePage, PhonePageContext } from "./parts";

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
  children,
}: {
  ready: boolean;
  locked: boolean;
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
    if (section !== "settings" && store.section !== section) store.setSection(section);
  }, [section]);

  const choose = (next: PhoneSection) => {
    if (next === "settings") {
      setSettingsPage(null);
      if (next === section) setSettingsKey((key) => key + 1);
    }
    setChosen(next);
    // What was searched for in one section (Port Forwarding keeps it in the store) is not searched for in the next.
    if (next !== section) useStore.getState().setQuery("");
    useStore.getState().activate(HOME);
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
    if (inSession) return useStore.getState().activate(HOME);
    if (section !== sections[0]) return choose(sections[0]);
    away();
  };
  useEffect(() => listenForSystemBack(os, () => atRoot.current()), [os]);

  return (
    <div className="window phone flex flex-col overflow-hidden" data-shell="phone" data-keyboard={keyboard || undefined}>
      <div className="sand" />
      {failure ? (
        <PhoneChrome>
          <div className="relative flex min-h-0 flex-1 flex-col">{failure}</div>
        </PhoneChrome>
      ) : (
        ready && (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div inert={locked} aria-hidden={locked || undefined} className={cx("flex min-h-0 flex-1 flex-col", locked && "invisible")}>
              <main className="relative min-h-0 flex-1">
                <Layer active={!locked && !inSession}>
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
                {tabs.filter((tab) => tab.kind !== "kubeLogs").map((tab) => {
                  const active = !locked && activeTab === tab.id;
                  return (
                    <Layer key={tab.id} active={active}>
                      {tab.kind === "terminal" ? (
                        <PhoneTerminal tab={tab} active={active} />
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
              </main>
              {/* How the last action went: over the bars here, under a page that fills the screen; a terminal has it over its keys. */}
              <NoticeSlot active={!locked && !terminalInFront} edge={inSession} />
              {!inSession && tabs.length > 0 && <SessionsStrip tabs={tabs} />}
              {!inSession && <SectionBar sections={sections} section={section} onChoose={choose} />}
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
