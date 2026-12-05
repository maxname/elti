// Host keys you have agreed to trust: a table, and the selected key in full on the right.

import { listen } from "@tauri-apps/api/event";
import { Download, PanelRight, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panes, SearchField, StatusRow, Title, TitleTools, VaultNote } from "../components/chrome";
import {
  Cell,
  type Column,
  EmptyState,
  Fact,
  Inspector,
  InspectorEmpty,
  InspectorHead,
  InspectorSection,
  List,
  ListNote,
  PaneFooter,
  Row,
  StatusBar,
  StatusItem,
  TableHeader,
  useInspector,
} from "../components/panes";
import { Button, Confirm, HostMark, Lamp, Tag, ToolButton, cx } from "../components/ui";
import { type Host, type Id, type KnownHost, type KnownHostsReport, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatAlgorithm, formatDate, formatDateCompact, formatDateTime, formatWhen, shortFingerprint, whenStep } from "../lib/format";
import { t as translate } from "../lib/i18n";
import { type SortKeys, type SortOrder, sortRows, useTableSort } from "../lib/sort";
import { mutate, useStore } from "../lib/store";
import { ImportKnownHostsSheet, importedText } from "./ImportKnownHostsSheet";
import { PhoneEmpty, PhoneListPage, PhoneRow, usePhonePage } from "./phone/parts";

const COLUMNS = {
  host: { label: "knownHosts.columns.host", flex: "1.4 1 220px" },
  address: { label: "knownHosts.columns.address", flex: "1 1 150px" },
  type: { label: "knownHosts.columns.type", width: 96 },
  fingerprint: { label: "knownHosts.columns.fingerprint", flex: "1 1 186px" },
  // Wide enough for "30 Sep 2026" in English; Russian and Chinese write the date in numbers here (formatDateCompact).
  trusted: { label: "knownHosts.columns.trusted", width: 106 },
  checked: { label: "knownHosts.columns.lastChecked", width: 168, align: "right" },
} satisfies Record<string, Column>;

type KnownColumn = keyof typeof COLUMNS;
const SORTABLE: KnownColumn[] = ["host", "address", "type", "fingerprint", "trusted", "checked"];
/** By host until a header is clicked. */
const BY_HOST: SortOrder<KnownColumn> = { column: "host", direction: "ascending" };

interface KnownRow {
  known: KnownHost;
  host: Host | undefined;
  name: string;
}

const KEYS: SortKeys<KnownColumn, KnownRow> = {
  // The same host on another port comes next to it.
  host: (row) => [row.name, row.known.port],
  address: (row) => [row.known.host, row.known.port],
  type: (row) => formatAlgorithm(row.known.algorithm),
  fingerprint: (row) => row.known.fingerprint,
  trusted: (row) => row.known.addedAt,
  // A changed key was seen when it changed.
  checked: (row) => row.known.changedAt ?? row.known.lastCheckedAt ?? null,
};

function addressOf(known: KnownHost): string {
  return known.port === 22 ? known.host : `${known.host}:${known.port}`;
}

/** "Changed today, 23:06": when the host last answered with another key, on the steps of [formatWhen]. */
export function formatChanged(timestamp: number, now = Date.now()): string {
  const step = whenStep(timestamp, now);
  return translate(`knownHosts.changed.${step.step}`, step);
}

/**
 * What a saved key's last check says: when the host showed it, in red when the
 * host answered with another one instead. A key imported and never met is "Not yet".
 */
export function LastChecked({ known, now }: { known: KnownHost; now: number }) {
  const { t } = useTranslation();
  if (known.changedAt != null) {
    return (
      <span className="inline-flex min-w-0 items-center gap-[5px] text-bad" title={formatDateTime(known.changedAt)}>
        <TriangleAlert aria-hidden size={12} className="flex-none" style={{ strokeWidth: 2.2 }} />
        <span className="truncate">{formatChanged(known.changedAt, now)}</span>
      </span>
    );
  }
  if (known.lastCheckedAt == null) return <span>{t("knownHosts.notChecked")}</span>;
  return <span title={formatDateTime(known.lastCheckedAt)}>{formatWhen(known.lastCheckedAt, now)}</span>;
}

/**
 * Hosts that answered with a key other than the saved one, those saved keys,
 * and when the last of them did.
 */
export function changedCounts(knownHosts: KnownHost[]): { hosts: number; keys: number; latest: number | null } {
  const changed = knownHosts.filter((known) => known.changedAt != null);
  const hosts = new Set(changed.map((known) => `${known.host.toLowerCase()}:${known.port}`));
  const latest = changed.length ? Math.max(...changed.map((known) => known.changedAt ?? 0)) : null;
  return { hosts: hosts.size, keys: changed.length, latest };
}

/** The time now, a minute at a time: "12 min ago" and "Today" stay true while the list is open. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** How long a burst of changes (every hop of every connection checks a key) is gathered into one read. */
export const FOLLOW_DELAY = 150;

/**
 * Keys change behind the list: a connection checks one, the user replaces one
 * in the sheet that asks, an import adds some. The core says so, and the list
 * is read again then, once for a burst, and on coming up, since it may have
 * changed meanwhile.
 */
function useFollowKnownHosts() {
  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => void useStore.getState().refreshVault();
    refresh();
    listen("known-hosts-changed", () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, FOLLOW_DELAY);
    }).then(
      (unlisten) => (gone ? unlisten() : (stop = unlisten)),
      // Outside Tauri (tests) there is nothing to listen to.
      () => undefined,
    );
    return () => {
      gone = true;
      clearTimeout(timer);
      stop?.();
    };
  }, []);
}

/**
 * The latest change seen while the list is open: it only grows, so the lamp
 * pulses for a newer change and not when one of several is cleared.
 */
function useNewestChange(latest: number | null): number | null {
  const newest = useRef(latest);
  if (latest != null && (newest.current == null || latest > newest.current)) newest.current = latest;
  return newest.current;
}

export function KnownHostsView() {
  const vault = useStore((s) => s.vault);
  const query = useStore((s) => s.query);
  const inspector = useInspector();
  const notify = useStore((s) => s.notify);
  const { t } = useTranslation();

  const [selected, setSelected] = useState<Id | null>(null);
  const [removing, setRemoving] = useState<KnownHost | null>(null);
  // ~/.ssh is there to import from wherever ~/.ssh/config is (not on phones).
  const canImport = useStore((s) => !!s.info?.capabilities.sshConfigImport);
  const [importing, setImporting] = useState(false);
  const phone = usePhonePage();
  const now = useMinute();
  useFollowKnownHosts();

  const sort = useTableSort("knownHosts", COLUMNS, SORTABLE, BY_HOST);
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const found = vault.knownHosts
      .map((known): KnownRow => {
        const host = vault.hosts.find((h) => h.address === known.host && h.port === known.port);
        return { known, host, name: host?.label ?? known.host };
      })
      .filter(
        (row) =>
          !needle ||
          [row.name, row.known.host, row.known.algorithm, formatAlgorithm(row.known.algorithm), row.known.fingerprint].some((text) => text.toLowerCase().includes(needle)),
      );
    return sortRows(found, sort.order, KEYS, BY_HOST);
    // `t` changes with the language, and so does the order of words.
  }, [vault, query, sort.order, t]);

  const ids = rows.map((row) => row.known.id);
  const current = rows.find((row) => row.known.id === selected) ?? null;
  const total = vault.knownHosts.length;
  const changed = changedCounts(vault.knownHosts);
  const newestChange = useNewestChange(changed.latest);

  useEffect(() => {
    if (selected && !ids.includes(selected)) setSelected(null);
  }, [selected, ids]);

  const copy = async (known: KnownHost) => {
    try {
      await navigator.clipboard.writeText(known.fingerprint);
      notify(t("knownHosts.copied", { host: known.host }));
    } catch {
      notify(t("prompts.hostKey.notCopied"), "error");
    }
  };

  const imported = (report: KnownHostsReport) => {
    void useStore.getState().refreshVault();
    notify(importedText(t, report));
  };

  const details = current ? (
    <>
      <InspectorHead
        mark={current.host && <HostMark color={hostColor(current.host)} size={11} />}
        title={current.name}
        detail={<span className="selectable font-mono">{addressOf(current.known)}</span>}
      >
        <Button size="lg" className="flex-1" onClick={() => copy(current.known)}>
          {t("prompts.hostKey.copyFingerprint")}
        </Button>
        <Button size="lg" kind="danger" onClick={() => setRemoving(current.known)}>
          {t("knownHosts.forgetEllipsis")}
        </Button>
      </InspectorHead>
      <InspectorSection title={t("knownHosts.savedKey")}>
        <Fact label={t("knownHosts.type")}>{formatAlgorithm(current.known.algorithm)}</Fact>
        <Fact label={t("knownHosts.fingerprint")} mono>
          {current.known.fingerprint}
        </Fact>
      </InspectorSection>
      <InspectorSection title={t("knownHosts.history")}>
        {/* A replaced key is trusted from the moment it took the old one's place. */}
        <Fact label={current.known.replacedAt != null ? t("knownHosts.replacedOn") : t("knownHosts.trustedOn")}>
          {formatDateTime(current.known.replacedAt ?? current.known.addedAt)}
        </Fact>
        <Fact label={t("knownHosts.lastChecked")}>
          <LastChecked known={current.known} now={now} />
        </Fact>
        <Fact label={t("knownHosts.matched")}>
          {current.known.matched ? t("knownHosts.matchedCount", { count: current.known.matched }) : t("knownHosts.matchedNone")}
        </Fact>
      </InspectorSection>
    </>
  ) : null;

  const sheets = (
    <>
      {importing && <ImportKnownHostsSheet onImported={imported} onClose={() => setImporting(false)} />}

      {removing && (
        <Confirm
          title={t("knownHosts.forget.title", { host: removing.host })}
          confirm={t("knownHosts.forget.confirm")}
          onConfirm={() => mutate(() => api.knownHostDelete(removing.id))}
          onClose={() => setRemoving(null)}
        >
          {t("knownHosts.forget.text", { address: addressOf(removing) })}
        </Confirm>
      )}
    </>
  );

  if (phone) {
    return (
      <>
        <PhoneListPage
          page={phone}
          title={t("knownHosts.title")}
          search={total > 0 ? t("knownHosts.search") : undefined}
          detail={current && { title: current.name, onBack: () => setSelected(null), content: details }}
        >
          {total === 0 ? (
            <PhoneEmpty title={t("knownHosts.empty.title")}>{t("knownHosts.empty.text")}</PhoneEmpty>
          ) : rows.length === 0 ? (
            <PhoneEmpty title={t("knownHosts.noMatch", { query: query.trim() })} />
          ) : (
            rows.map(({ known, host, name }) => (
              <PhoneRow
                key={known.id}
                lead={host ? <HostMark color={hostColor(host)} size={12} /> : undefined}
                title={name}
                detail={`${addressOf(known)} · ${formatAlgorithm(known.algorithm)}`}
                trail={known.changedAt != null ? <TriangleAlert size={16} className="text-bad" aria-label={formatChanged(known.changedAt, now)} /> : undefined}
                onClick={() => setSelected(known.id)}
              />
            ))
          )}
        </PhoneListPage>
        {sheets}
      </>
    );
  }

  return (
    <>
      <Title>{t("knownHosts.title")}</Title>
      <TitleTools>
        {canImport && (
          <ToolButton label={t("importKnownHosts.button")} onClick={() => setImporting(true)}>
            <Download size={16} />
          </ToolButton>
        )}
        <ToolButton label={inspector.open ? t("common.hideDetails") : t("common.showDetails")} pressed={inspector.open} onClick={inspector.toggle}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder={t("knownHosts.search")} />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label={t("knownHosts.listLabel")}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onDelete={(id) => setRemoving(vault.knownHosts.find((known) => known.id === id) ?? null)}
            header={<TableHeader columns={Object.values(COLUMNS)} sort={sort} />}
            minWidth={860}
            focusOnMount
            empty={
              total === 0 ? (
                <EmptyState title={t("knownHosts.empty.title")}>{t("knownHosts.empty.text")}</EmptyState>
              ) : rows.length === 0 ? (
                <ListNote>{t("knownHosts.noMatch", { query: query.trim() })}</ListNote>
              ) : undefined
            }
          >
            {rows.map(({ known, host, name }, index) => (
              <Row key={known.id} id={known.id} selected={known.id === selected} alt={index % 2 === 1} onSelect={() => setSelected(known.id)}>
                <Cell column={COLUMNS.host} row clip>
                  {host ? <HostMark color={hostColor(host)} /> : <span className="w-[9px] flex-none" />}
                  <span className={cx("truncate font-medium", !host && "r2")}>{name}</span>
                  {!host && <Tag>{t("knownHosts.notInVault")}</Tag>}
                </Cell>
                <Cell column={COLUMNS.address} clip className="r2 font-mono text-[12px]">
                  {addressOf(known)}
                </Cell>
                <Cell column={COLUMNS.type} className="r2">
                  {formatAlgorithm(known.algorithm)}
                </Cell>
                <Cell column={COLUMNS.fingerprint} clip className="r2 font-mono text-[12px]" title={known.fingerprint}>
                  {shortFingerprint(known.fingerprint)}
                </Cell>
                <Cell column={COLUMNS.trusted} className="r3" title={formatDate(known.addedAt)}>
                  {formatDateCompact(known.addedAt)}
                </Cell>
                <Cell column={COLUMNS.checked} className={cx("r3", known.changedAt != null && "flex items-center")}>
                  <LastChecked known={known} now={now} />
                </Cell>
              </Row>
            ))}
          </List>
          <PaneFooter>
            <span className="truncate">
              {total === 0
                ? t("knownHosts.none")
                : current
                  ? t("common.oneOfSelected", { count: rows.length })
                  : rows.length !== total
                    ? t("knownHosts.shownOf", { shown: rows.length, count: total })
                    : t("knownHosts.count", { count: total })}
            </span>
            <span className="flex-1" />
            {changed.hosts > 0 && <span className="truncate text-bad">{t("knownHosts.differentKey", { count: changed.hosts })}</span>}
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={current ? t("knownHosts.keyOf", { name: current.name }) : t("common.details")}>
            {details ? (
              details
            ) : (
              <InspectorEmpty>{total === 0 ? t("knownHosts.appearsHere") : t("knownHosts.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{total === 0 ? t("knownHosts.none") : t("knownHosts.count", { count: total })}</StatusItem>,
            changed.keys > 0 && (
              <StatusItem className="text-bad">
                <Lamp tone="bad" pulse={newestChange} />
                <span>{t("knownHosts.changedCount", { count: changed.keys })}</span>
              </StatusItem>
            ),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {sheets}
    </>
  );
}
