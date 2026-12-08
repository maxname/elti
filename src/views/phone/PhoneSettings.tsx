// Settings on a phone: a list of pages, as the phone's own Settings is. The
// desktop's panes (General, Terminal, Connections, Vault, Account) each on a page of
// their own, and the vault's other sections the desktop has in its sidebar:
// Keys, Known Hosts and Port Forwarding, drawn as lists with Back.

import { ArrowLeftRight, KeyRound, List, Lock, Network, RefreshCw, Settings as SettingsIcon, ShieldCheck, SquareTerminal, UserRound, CloudDownload } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { ACCOUNT } from "../../lib/features";
import { lockLine, useLock } from "../../lib/lock";
import { unreadMessageErrors, useStore } from "../../lib/store";
import { AccountPane } from "../AccountPane";
import { ForwardsView } from "../ForwardsView";
import { KeysView } from "../KeysView";
import { KnownHostsView } from "../KnownHostsView";
import { ConnectionsPane, GeneralPane, TerminalPane, VaultPane } from "../SettingsWindow";
import { SyncPane } from "../SyncPane";
import { PhoneBody, PhoneGroup, PhoneHead, PhoneNav, PhoneNavTitle, PhonePageContext, PhoneRow } from "./parts";

export type SettingsPage = "general" | "terminal" | "connections" | "vault" | "sync" | "account" | "keys" | "knownHosts" | "forwards";

const ICONS: Record<SettingsPage, typeof KeyRound> = {
  general: SettingsIcon,
  terminal: SquareTerminal,
  connections: Network,
  vault: Lock,
  sync: RefreshCw,
  account: UserRound,
  keys: KeyRound,
  knownHosts: ShieldCheck,
  forwards: ArrowLeftRight,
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
    id === "keys" ? t("sidebar.keys") : id === "knownHosts" ? t("sidebar.knownHosts") : id === "forwards" ? t("sidebar.forwards") : t(`settings.panes.${id}`);

  const back = () => {
    // What was searched for on a page is not searched for on the next.
    useStore.getState().setQuery("");
    setPage(null);
  };

  if (page === "keys" || page === "knownHosts" || page === "forwards") {
    return (
      <PhonePageContext.Provider value={{ back: t("phone.settings"), onBack: back }}>
        {page === "keys" && <KeysView />}
        {page === "knownHosts" && <KnownHostsView />}
        {page === "forwards" && <ForwardsView />}
      </PhonePageContext.Provider>
    );
  }

  if (page) {
    return (
      <>
        <PhoneNav back={t("phone.settings")} onBack={back} title={<PhoneNavTitle>{label(page)}</PhoneNavTitle>} />
        <div className="phone-settings selectable min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-[calc(24px+var(--safe-bottom))]">
          {page === "general" && <GeneralPane />}
          {page === "terminal" && <TerminalPane />}
          {page === "connections" && <ConnectionsPane />}
          {page === "vault" && <VaultPane />}
          {page === "sync" && <SyncPane />}
          {ACCOUNT && page === "account" && <AccountPane />}
        </div>
      </>
    );
  }

  const row = (id: SettingsPage, detail?: ReactNode, trail?: ReactNode) => {
    const Icon = ICONS[id];
    return <PhoneRow key={id} lead={<Icon size={19} className="text-ink2" />} title={label(id)} detail={detail} trail={trail} onClick={() => setPage(id)} />;
  };
  const count = (n: number) => <span className="tnum text-ink3">{n}</span>;

  return (
    <>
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
        {row("forwards", undefined, count(vault.forwards.length))}
        {/* Not a page of Settings: the sheet, which on a phone is a page of its own. */}
        <PhoneRow lead={<CloudDownload size={19} className="text-ink2" />} title={t("hostSources.title")} onClick={() => useStore.getState().openHostSources()} />
        {row("sync")}
      </PhoneBody>
    </>
  );
}
