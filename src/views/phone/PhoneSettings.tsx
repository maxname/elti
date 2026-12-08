// Settings on a phone: a list of pages, as the phone's own Settings is. The
// desktop's panes (General, Terminal, Connections, Vault, Account) each on a page of
// their own, and under Vault everything about what it keeps: its lock, the
// Keys and Known Hosts the desktop has in its sidebar (drawn as lists with
// Back), where hosts come from, and sync. Port Forwarding is a section of
// the bar (PhoneShell.tsx).
//
// On a tablet the list stays in the column on the left and the page picked
// opens in the room on the right, over the sessions (`useTabletDetail`); Back
// or a tap on a session's tab puts it away.

import { KeyRound, List, Lock, Network, RefreshCw, Settings as SettingsIcon, ShieldCheck, SquareTerminal, UserRound, CloudDownload } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { ACCOUNT } from "../../lib/features";
import { lockLine, useLock } from "../../lib/lock";
import { HOME, unreadMessageErrors, useStore } from "../../lib/store";
import { AccountPane } from "../AccountPane";
import { KeysView } from "../KeysView";
import { KnownHostsView } from "../KnownHostsView";
import { ConnectionsPane, GeneralPane, TerminalPane, VaultPane } from "../SettingsWindow";
import { SyncPane } from "../SyncPane";
import { PhoneKeySettings } from "./PhoneKeySettings";
import { useTabletDetail, PhoneBody, PhoneGroup, PhoneHead, PhoneNav, PhoneNavTitle, PhonePageContext, PhoneRow } from "./parts";

export type SettingsPage = "general" | "terminal" | "connections" | "vault" | "sync" | "account" | "keys" | "knownHosts";

const ICONS: Record<SettingsPage, typeof KeyRound> = {
  general: SettingsIcon,
  terminal: SquareTerminal,
  connections: Network,
  vault: Lock,
  sync: RefreshCw,
  account: UserRound,
  keys: KeyRound,
  knownHosts: ShieldCheck,
};

export function PhoneSettings({ initial = null }: { initial?: SettingsPage | null }) {
  // Account only in a build that has it (src/lib/features.ts).
  const [page, setPage] = useState<SettingsPage | null>(initial === "account" && !ACCOUNT ? null : initial);
  const vault = useStore((s) => s.vault);
  const os = useStore((s) => s.info?.capabilities.os);
  const unread = useStore(unreadMessageErrors);
  const lock = useLock((s) => s.lock);
  const { t } = useTranslation();

  const label = (id: SettingsPage) =>
    id === "keys" ? t("sidebar.keys") : id === "knownHosts" ? t("sidebar.knownHosts") : t(`settings.panes.${id}`);

  // A tablet's room on the right, where the page opens beside this list; null on a phone.
  const room = useTabletDetail();
  const beside = room !== null;
  const activeTab = useStore((s) => s.activeTab);
  // The tab that was in front when a page took the room: it comes back when the page goes.
  const behind = useRef<string>(HOME);
  const live = useRef({ page, beside });
  live.current = { page, beside };

  const bringBack = () => {
    const store = useStore.getState();
    if (store.activeTab === HOME && store.tabs.some((tab) => tab.id === behind.current)) store.activate(behind.current);
    behind.current = HOME;
  };
  const open = (id: SettingsPage) => {
    if (beside) {
      const store = useStore.getState();
      if (store.activeTab !== HOME) behind.current = store.activeTab;
      // The page has the room now: the session under it does not take the keyboard.
      store.activate(HOME);
    }
    useStore.getState().setQuery("");
    setPage(id);
  };
  const back = () => {
    // What was searched for on a page is not searched for on the next.
    useStore.getState().setQuery("");
    setPage(null);
    if (beside) bringBack();
  };
  // A session brought to the front (its tab tapped, a host connected to) takes the room back.
  useEffect(() => {
    if (beside && activeTab !== HOME) setPage(null);
  }, [beside, activeTab]);
  // Settings left for another section with a page open: the session comes back as well.
  useEffect(
    () => () => {
      if (live.current.beside && live.current.page) bringBack();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const shown =
    page === "keys" || page === "knownHosts" ? (
      <PhonePageContext.Provider value={{ back: t("phone.settings"), onBack: back }}>
        {page === "keys" && <KeysView />}
        {page === "knownHosts" && <KnownHostsView />}
      </PhonePageContext.Provider>
    ) : page ? (
      <>
        <PhoneNav back={t("phone.settings")} onBack={back} title={<PhoneNavTitle>{label(page)}</PhoneNavTitle>} />
        <div className="phone-settings selectable min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-[calc(24px+var(--safe-bottom))]">
          {page === "general" && <GeneralPane />}
          {page === "terminal" && (
            <>
              <PhoneKeySettings />
              <TerminalPane />
            </>
          )}
          {page === "connections" && <ConnectionsPane />}
          {page === "vault" && <VaultPane />}
          {page === "sync" && <SyncPane />}
          {ACCOUNT && page === "account" && <AccountPane />}
        </div>
      </>
    ) : null;

  // On a phone the page takes the list's place.
  if (shown && !beside) return shown;

  const row = (id: SettingsPage, detail?: ReactNode, trail?: ReactNode) => {
    const Icon = ICONS[id];
    return (
      <PhoneRow
        key={id}
        lead={<Icon size={19} className={beside && page === id ? "text-accent-ink" : "text-ink2"} />}
        title={label(id)}
        detail={detail}
        trail={trail}
        current={beside && page === id}
        onClick={() => open(id)}
      />
    );
  };
  const count = (n: number) => <span className="tnum text-ink3">{n}</span>;

  return (
    <>
      {shown && room && createPortal(<div className="tablet-page">{shown}</div>, room)}
      <PhoneHead title={t("phone.settings")} />
      <PhoneBody label={t("phone.settings")}>
        <PhoneGroup name={t("phone.settingsList.app")} />
        {row("general")}
        {row("terminal")}
        {row("connections")}
        <PhoneRow
          lead={<List size={19} className="text-ink2" />}
          title={t("messageHistory.title")}
          label={unread ? t("messageHistory.unread", { count: unread }) : undefined}
          trail={unread > 0 && <span aria-hidden className="size-[7px] rounded-full bg-bad" />}
          onClick={useStore.getState().openMessageHistory}
        />
        {ACCOUNT && row("account")}
        <PhoneGroup name={t("phone.settingsList.vault")} />
        {row("vault", lock ? <span className="font-sans">{lockLine(lock, Date.now(), os ?? "")}</span> : undefined)}
        {row("keys", undefined, count(vault.keys.length))}
        {row("knownHosts", undefined, count(vault.knownHosts.length))}
        {/* Not a page of Settings: the sheet, which on a phone is a page of its own. */}
        <PhoneRow lead={<CloudDownload size={19} className="text-ink2" />} title={t("hostSources.title")} onClick={() => useStore.getState().openHostSources()} />
        {row("sync")}
      </PhoneBody>
    </>
  );
}
