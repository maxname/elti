// The main window on a phone: a bar on top, the section in front, and the
// sections in a bar at the bottom (Hosts, Environments where there are shells,
// Snippets, Settings). A session takes the whole screen, with Back to the
// sections; the others stay open behind it.
//
// This is the frame only. The phone's own screens (PhoneHosts.dc.html,
// PhoneTerminal.dc.html) come next; until then the sections show the views
// the desktop has.

import { listen } from "@tauri-apps/api/event";
import { ChevronLeft, Code, Server, Settings as SettingsIcon, SquareTerminal } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { PhoneChrome, Title, TitleLead, TitleTools } from "../../components/chrome";
import { LayerProvider, cx } from "../../components/ui";
import { type PhoneSection, phoneSections } from "../../lib/layout";
import { HOME, useStore } from "../../lib/store";
import { EnvironmentsView } from "../EnvironmentsView";
import { FilesView } from "../FilesView";
import { ForwardsView } from "../ForwardsView";
import { HostsView } from "../HostsView";
import { KeysView } from "../KeysView";
import { KnownHostsView } from "../KnownHostsView";
import { ConnectionsPane, GeneralPane, TerminalPane, VaultPane } from "../SettingsWindow";
import { SnippetRunView } from "../SnippetRunView";
import { SnippetsView } from "../SnippetsView";
import { TerminalView } from "../TerminalView";

const ICONS: Record<PhoneSection, typeof Server> = {
  hosts: Server,
  environments: SquareTerminal,
  snippets: Code,
  settings: SettingsIcon,
};

/**
 * `ready` once the core has said what it can do; `failure` instead of
 * everything when the vault would not open; `children` are drawn over it all
 * (the sheets).
 */
export function PhoneShell({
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
  const section = sections.includes(chosen) ? chosen : sections[0];
  const inSession = activeTab !== HOME && tabs.some((tab) => tab.id === activeTab);

  // Settings asked for from elsewhere (the palette): its section, in front.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void listen("show-settings", () => {
      setChosen("settings");
      useStore.getState().activate(HOME);
    }).then((unlisten) => (live ? (stop = unlisten) : unlisten()));
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  // The store's section follows, for what the views read of it.
  useEffect(() => {
    const store = useStore.getState();
    if ((section === "hosts" || section === "environments" || section === "snippets") && store.section !== section) store.setSection(section);
  }, [section]);

  const choose = (next: PhoneSection) => {
    setChosen(next);
    useStore.getState().activate(HOME);
  };

  return (
    <div className="window flex h-full flex-col overflow-hidden" data-shell="phone">
      <div className="sand" />
      <PhoneChrome>
        {failure ? (
          <div className="relative flex min-h-0 flex-1 flex-col">{failure}</div>
        ) : (
          ready && (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div inert={locked} aria-hidden={locked || undefined} className={cx("flex min-h-0 flex-1 flex-col", locked && "invisible")}>
                <main className="relative min-h-0 flex-1">
                  <Layer active={!locked && !inSession}>
                    <SectionView section={section} sessions={tabs.length} />
                  </Layer>
                  {tabs.map((tab) => {
                    const active = !locked && activeTab === tab.id;
                    return (
                      <Layer key={tab.id} active={active}>
                        <BackToSections label={section} />
                        {tab.kind === "terminal" ? (
                          <TerminalView tab={tab} active={active} />
                        ) : tab.kind === "run" ? (
                          <SnippetRunView tab={tab} />
                        ) : (
                          <FilesView tab={tab} active={active} />
                        )}
                      </Layer>
                    );
                  })}
                </main>
                {!inSession && <SectionBar sections={sections} section={section} onChoose={choose} />}
              </div>
              {locked && lockScreen}
            </div>
          )
        )}
        {children}
      </PhoneChrome>
    </div>
  );
}

function Layer({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <LayerProvider value={active}>
      <div aria-hidden={!active} className={cx("absolute inset-0 flex flex-col", !active && "invisible")}>
        {children}
      </div>
    </LayerProvider>
  );
}

/** Back from a session to the section it was opened from; the session stays open. */
function BackToSections({ label }: { label: PhoneSection }) {
  const { t } = useTranslation();
  return (
    <TitleLead>
      <button
        type="button"
        className="tool flex min-h-11 items-center gap-0.5 pr-2"
        aria-label={t("phone.back")}
        onClick={() => useStore.getState().activate(HOME)}
      >
        <ChevronLeft size={20} />
        <span className="text-[15px]">{t(`phone.${label}`)}</span>
      </button>
    </TitleLead>
  );
}

function SectionView({ section, sessions }: { section: PhoneSection; sessions: number }) {
  return (
    <>
      {sessions > 0 && <BackToSession count={sessions} />}
      {section === "hosts" && <HostsView />}
      {section === "environments" && <EnvironmentsView />}
      {section === "snippets" && <SnippetsView />}
      {section === "settings" && <PhoneSettings />}
    </>
  );
}

/** The sessions left open behind the sections: back to the last one. */
function BackToSession({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <TitleTools>
      <button
        type="button"
        className="tool min-h-11 px-2 text-[13px]"
        onClick={() => {
          const { tabs, activate } = useStore.getState();
          const last = tabs.at(-1);
          if (last) activate(last.id);
        }}
      >
        {t("phone.sessions", { count })}
      </button>
    </TitleTools>
  );
}

const SETTINGS_PANES = ["general", "terminal", "connections", "vault"] as const;
/** The vault's other sections, which the desktop has in its sidebar: here until the phone's own screens place them. */
const VAULT_SECTIONS = ["keys", "knownHosts", "forwards"] as const;
type SettingsPane = (typeof SETTINGS_PANES)[number] | (typeof VAULT_SECTIONS)[number];

/** Settings: the desktop's panes one at a time, chosen at the top, and the vault's other sections. */
function PhoneSettings() {
  const [pane, setPane] = useState<SettingsPane>("general");
  const { t } = useTranslation();
  const label = (id: SettingsPane) => {
    switch (id) {
      case "keys":
        return t("sidebar.keys");
      case "knownHosts":
        return t("sidebar.knownHosts");
      case "forwards":
        return t("sidebar.forwards");
      default:
        return t(`settings.panes.${id}`);
    }
  };
  const vaultSection = (VAULT_SECTIONS as readonly string[]).includes(pane);
  return (
    <>
      {!vaultSection && <Title mono={false}>{t("phone.settings")}</Title>}
      <div role="tablist" aria-label={t("phone.settings")} className="flex flex-none gap-1 overflow-x-auto px-3 py-2">
        {[...SETTINGS_PANES, ...VAULT_SECTIONS].map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={pane === id}
            className={cx("btn min-h-9 flex-none px-3", pane === id && "btn-primary")}
            onClick={() => setPane(id)}
          >
            {label(id)}
          </button>
        ))}
      </div>
      {vaultSection ? (
        <div role="tabpanel" className="relative flex min-h-0 flex-1 flex-col">
          {pane === "keys" && <KeysView />}
          {pane === "knownHosts" && <KnownHostsView />}
          {pane === "forwards" && <ForwardsView />}
        </div>
      ) : (
        <div role="tabpanel" className="selectable min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {pane === "general" && <GeneralPane />}
          {pane === "terminal" && <TerminalPane />}
          {pane === "connections" && <ConnectionsPane />}
          {pane === "vault" && <VaultPane />}
        </div>
      )}
    </>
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
