// Host keys you have agreed to trust: a table, and the selected key in full on the right.

import { Download, PanelRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import { Button, Confirm, HostMark, Tag, ToolButton, cx } from "../components/ui";
import { type Id, type KnownHost, type KnownHostsReport, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatAlgorithm, formatDate, shortFingerprint } from "../lib/format";
import { mutate, useStore } from "../lib/store";
import { ImportKnownHostsSheet, importedText } from "./ImportKnownHostsSheet";

const COLUMNS = {
  host: { label: "knownHosts.columns.host", flex: "1.4 1 220px", sorted: true },
  address: { label: "knownHosts.columns.address", flex: "1 1 150px" },
  type: { label: "knownHosts.columns.type", width: 96 },
  fingerprint: { label: "knownHosts.columns.fingerprint", flex: "1 1 186px" },
  trusted: { label: "knownHosts.columns.trusted", width: 110, align: "right" },
} satisfies Record<string, Column>;

function addressOf(known: KnownHost): string {
  return known.port === 22 ? known.host : `${known.host}:${known.port}`;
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

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return vault.knownHosts
      .map((known) => {
        const host = vault.hosts.find((h) => h.address === known.host && h.port === known.port);
        return { known, host, name: host?.label ?? known.host };
      })
      .filter(
        (row) =>
          !needle ||
          [row.name, row.known.host, row.known.algorithm, formatAlgorithm(row.known.algorithm), row.known.fingerprint].some((text) => text.toLowerCase().includes(needle)),
      )
      .sort((a, b) => a.name.localeCompare(b.name) || a.known.port - b.known.port);
  }, [vault, query]);

  const ids = rows.map((row) => row.known.id);
  const current = rows.find((row) => row.known.id === selected) ?? null;
  const total = vault.knownHosts.length;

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
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            minWidth={700}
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
                <Cell column={COLUMNS.host} row>
                  {host ? <HostMark color={hostColor(host)} /> : <span className="w-[9px] flex-none" />}
                  <span className={cx("truncate font-medium", !host && "r2")}>{name}</span>
                  {!host && <Tag>{t("knownHosts.notInVault")}</Tag>}
                </Cell>
                <Cell column={COLUMNS.address} className="r2 font-mono text-[12px]">
                  {addressOf(known)}
                </Cell>
                <Cell column={COLUMNS.type} className="r2">
                  {formatAlgorithm(known.algorithm)}
                </Cell>
                <Cell column={COLUMNS.fingerprint} className="r2 font-mono text-[12px]" title={known.fingerprint}>
                  {shortFingerprint(known.fingerprint)}
                </Cell>
                <Cell column={COLUMNS.trusted} className="r3">
                  {formatDate(known.addedAt)}
                </Cell>
              </Row>
            ))}
          </List>
          <PaneFooter>
            <span className="flex-1" />
            <span>
              {total === 0
                ? t("knownHosts.none")
                : current
                  ? t("common.oneOfSelected", { count: rows.length })
                  : rows.length !== total
                    ? t("knownHosts.shownOf", { shown: rows.length, count: total })
                    : t("knownHosts.count", { count: total })}
            </span>
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={current ? t("knownHosts.keyOf", { name: current.name }) : t("common.details")}>
            {current ? (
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
                  <Fact label={t("knownHosts.trustedOn")}>{formatDate(current.known.addedAt)}</Fact>
                </InspectorSection>
              </>
            ) : (
              <InspectorEmpty>{total === 0 ? t("knownHosts.appearsHere") : t("knownHosts.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[<StatusItem>{total === 0 ? t("knownHosts.none") : t("knownHosts.count", { count: total })}</StatusItem>]}
          right={[<VaultNote />]}
        />
      </StatusRow>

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
}
