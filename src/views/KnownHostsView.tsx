// Host keys you have agreed to trust: a table, and the selected key in full on the right.

import { PanelRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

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
} from "../components/panes";
import { Button, Confirm, HostMark, Tag, ToolButton, cx } from "../components/ui";
import { type Id, type KnownHost, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatAlgorithm, formatDate, shortFingerprint } from "../lib/format";
import { mutate, useStore } from "../lib/store";

const COLUMNS = {
  host: { label: "Host", flex: "1.4 1 220px", sorted: true },
  address: { label: "Address", flex: "1 1 150px" },
  type: { label: "Key type", width: 96 },
  fingerprint: { label: "Fingerprint", flex: "1 1 186px" },
  trusted: { label: "Trusted on", width: 110, align: "right" },
} satisfies Record<string, Column>;

function addressOf(known: KnownHost): string {
  return known.port === 22 ? known.host : `${known.host}:${known.port}`;
}

export function KnownHostsView() {
  const vault = useStore((s) => s.vault);
  const query = useStore((s) => s.query);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const toggleInspector = useStore((s) => s.toggleInspector);
  const notify = useStore((s) => s.notify);

  const [selected, setSelected] = useState<Id | null>(null);
  const [removing, setRemoving] = useState<KnownHost | null>(null);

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
      notify(`Fingerprint of ${known.host} copied.`);
    } catch {
      notify("The fingerprint could not be copied.", "error");
    }
  };

  return (
    <>
      <Title>Known Hosts</Title>
      <TitleTools>
        <ToolButton label={inspectorOpen ? "Hide details" : "Show details"} pressed={inspectorOpen} onClick={toggleInspector}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder="Search known hosts" />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label="Known hosts"
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onDelete={(id) => setRemoving(vault.knownHosts.find((known) => known.id === id) ?? null)}
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            minWidth={700}
            focusOnMount
            empty={
              total === 0 ? (
                <EmptyState title="No known hosts yet">
                  The first time you connect to a server you are shown its key and asked whether to trust it. Trusted keys
                  are listed here, and a server that later shows a different key is refused.
                </EmptyState>
              ) : rows.length === 0 ? (
                <ListNote>No known host matches “{query.trim()}”.</ListNote>
              ) : undefined
            }
          >
            {rows.map(({ known, host, name }, index) => (
              <Row key={known.id} id={known.id} selected={known.id === selected} alt={index % 2 === 1} onSelect={() => setSelected(known.id)}>
                <Cell column={COLUMNS.host} row>
                  {host ? <HostMark color={hostColor(host)} /> : <span className="w-[9px] flex-none" />}
                  <span className={cx("truncate font-medium", !host && "r2")}>{name}</span>
                  {!host && <Tag>not in vault</Tag>}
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
                ? "No saved keys"
                : current
                  ? `1 of ${rows.length} selected`
                  : rows.length !== total
                    ? `${rows.length} of ${total} saved keys`
                    : `${total} saved ${total === 1 ? "key" : "keys"}`}
            </span>
          </PaneFooter>
        </main>

        {inspectorOpen && (
          <Inspector label={current ? `Key of ${current.name}` : "Details"}>
            {current ? (
              <>
                <InspectorHead
                  mark={current.host && <HostMark color={hostColor(current.host)} size={11} />}
                  title={current.name}
                  detail={<span className="selectable font-mono">{addressOf(current.known)}</span>}
                >
                  <Button size="lg" className="flex-1" onClick={() => copy(current.known)}>
                    Copy Fingerprint
                  </Button>
                  <Button size="lg" kind="danger" onClick={() => setRemoving(current.known)}>
                    Forget…
                  </Button>
                </InspectorHead>
                <InspectorSection title="Saved key">
                  <Fact label="Type">{formatAlgorithm(current.known.algorithm)}</Fact>
                  <Fact label="Fingerprint" mono>
                    {current.known.fingerprint}
                  </Fact>
                </InspectorSection>
                <InspectorSection title="History">
                  <Fact label="Trusted on">{formatDate(current.known.addedAt)}</Fact>
                </InspectorSection>
              </>
            ) : (
              <InspectorEmpty>{total === 0 ? "The selected key appears here in full." : "No key selected"}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[<StatusItem>{total === 0 ? "No saved keys" : `${total} saved ${total === 1 ? "key" : "keys"}`}</StatusItem>]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {removing && (
        <Confirm
          title={`Forget the key of ${removing.host}?`}
          confirm="Forget Key"
          onConfirm={() => mutate(() => api.knownHostDelete(removing.id))}
          onClose={() => setRemoving(null)}
        >
          The next connection to {addressOf(removing)} will show you its key and ask again. Do this when you know the
          server was reinstalled or its key was replaced.
        </Confirm>
      )}
    </>
  );
}
