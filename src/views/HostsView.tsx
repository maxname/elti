// The host list: the first thing you see and where every session starts.
// A table in the middle, facts about the selected host on the right.

import { CornerDownRight, Download, PanelRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panes, SearchField, StatusRow, Title, TitleTools, VaultNote, sessionsItem, tunnelsItem, useActivity } from "../components/chrome";
import {
  AddRemove,
  Cell,
  type Column,
  EmptyState,
  Fact,
  GroupRow,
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
  useInspector,
} from "../components/panes";
import { Button, Confirm, HostMark, Lamp, Tag, TextPrompt, ToolButton } from "../components/ui";
import { useContextMenu } from "../components/ContextMenu";
import { hostActions, hostMenu, overSsh } from "./hostActions";
import { useClock } from "../components/terminal/SessionPane";
import { type ClientImportReport, type Group, type Host, type Id, type ImportCandidate, type ImportReport, api } from "../lib/api";
import { errorText } from "../lib/errors";
import { hostColor } from "../lib/colors";
import { formatWhen, hostTarget, shortFingerprint } from "../lib/format";
import { clauses, sentence, sentences, t } from "../lib/i18n";
import { type Os, onThisMachine } from "../lib/platform";
import { type SortKeys, sortRows, useTableSort } from "../lib/sort";
import { allPanes, mutate, useStore } from "../lib/store";
import { MonitorDetails, MonitorLine, useHostMonitor } from "./hostMonitor";
import type { HostSample } from "../lib/api";
import { kindLabel } from "../lib/persistent";
import { HostEditor } from "./HostEditor";
import { ClientImportSheet } from "./ClientImportSheet";
import { HostSessions } from "./HostSessions";
import { ImportConfigSheet } from "./ImportConfigSheet";

const COLUMNS = {
  // Hosts are in the order they were made, so no column carries the arrow
  // until one is clicked (docs/ui-rules.md §8).
  name: { label: "hosts.columns.name", flex: "1 1 155px", min: 108 },
  address: { label: "hosts.columns.address", flex: "1.5 1 180px", min: 120 },
  jump: { label: "hosts.columns.jump", flex: "0 1 102px", min: 76 },
  tags: { label: "hosts.columns.tags", flex: "0.15 1 112px", min: 68 },
  last: { label: "hosts.columns.last", width: 138, widths: { ru: 164 }, align: "right" },
} satisfies Record<string, Column>;

type HostColumn = keyof typeof COLUMNS;
const SORTABLE: HostColumn[] = ["name", "address", "jump", "tags", "last"];

/** Hosts outside every group are listed under this pseudo-group. */
const LOOSE = "__ungrouped__";

interface Section {
  key: string;
  group: Group | null;
  hosts: Host[];
}

export function HostsView() {
  const vault = useStore((s) => s.vault);
  const capabilities = useStore((s) => s.info?.capabilities);
  const filter = useStore((s) => s.hostFilter);
  const query = useStore((s) => s.query);
  const tabs = useStore((s) => s.tabs);
  const inspector = useInspector();
  const openTerminal = useStore((s) => s.openTerminal);
  const openFiles = useStore((s) => s.openFiles);
  const setHostFilter = useStore((s) => s.setHostFilter);
  const notify = useStore((s) => s.notify);
  const activity = useActivity();
  const { t } = useTranslation();
  const menu = useContextMenu();

  const [selected, setSelected] = useState<Id | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<Host | "new" | null>(null);
  const [deleting, setDeleting] = useState<Host | null>(null);
  const [renaming, setRenaming] = useState<Group | null>(null);
  const [removing, setRemoving] = useState<Group | null>(null);
  const [importing, setImporting] = useState<"source" | "config" | false>(false);

  const connected = useMemo(
    () => new Set(allPanes(tabs).flatMap((pane) => (pane.status === "open" ? [pane.hostId] : []))),
    [tabs],
  );

  // Sorted inside each group; the groups stay in the order they were made.
  const sort = useTableSort("hosts", COLUMNS, SORTABLE);
  const labelOf = (id: Id | null) => (id ? (vault.hosts.find((h) => h.id === id)?.label ?? null) : null);
  const keys: SortKeys<HostColumn, Host> = {
    name: (h) => h.label,
    address: (h) => hostTarget(h),
    jump: (h) => labelOf(h.jumpHostId),
    tags: (h) => h.tags.join(", "),
    // A host connected now was last connected now.
    last: (h) => (connected.has(h.id) ? Number.MAX_SAFE_INTEGER : h.lastConnectedAt),
  };

  const { sections, shown } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (host: Host) =>
      (filter.kind !== "group" || host.groupId === filter.id) &&
      (filter.kind !== "tag" || host.tags.includes(filter.tag)) &&
      (!needle ||
        [host.label, host.address, host.username, ...host.tags].some((text) => text.toLowerCase().includes(needle)));

    // Hosts, like groups, stay in the order they were made (Main.dc.html: nas,
    // pi-hole, backup) until a header is clicked. The vault keeps them so, and
    // an edit leaves a host in place.
    const hosts = sortRows(vault.hosts.filter(matches), sort.order, keys);
    const known = new Set(vault.groups.map((group) => group.id));
    const narrowed = needle !== "" || filter.kind === "tag";
    // Groups stay in the order they were made: the vault keeps them that way.
    const list: Section[] = vault.groups
      .filter((group) => filter.kind !== "group" || group.id === filter.id)
      .map((group) => ({ key: group.id, group, hosts: hosts.filter((host) => host.groupId === group.id) }))
      // While the list is narrowed, groups without a match are noise.
      .filter((section) => section.hosts.length > 0 || !narrowed);
    const loose = hosts.filter((host) => !host.groupId || !known.has(host.groupId));
    if (loose.length > 0) list.push({ key: LOOSE, group: null, hosts: loose });
    return { sections: list, shown: hosts.length };
    // `keys` reads only the vault and `connected`; `t` changes with the
    // language, and so does the order of words.
  }, [vault, filter, query, sort.order, connected, t]);

  // Without groups there is nothing to fold: the hosts are just a list.
  const grouped = vault.groups.length > 0;
  const visible = sections.flatMap((section) => (grouped && collapsed.has(section.key) ? [] : section.hosts));
  const samples = useHostMonitor(visible.filter(h => connected.has(h.id) && (!h.transport || h.transport.kind==="ssh") && !h.monitorOff).map(h => h.id));
  const ids = visible.map((host) => host.id);
  const host = vault.hosts.find((h) => h.id === selected) ?? null;

  // A selection that scrolled out of the list (filtered away, deleted) is no selection.
  useEffect(() => {
    if (selected && !ids.includes(selected)) setSelected(null);
  }, [selected, ids]);

  // The command palette asks for these sheets from any tab.
  const vaultRequest = useStore((s) => s.vaultRequest);
  useEffect(() => {
    if (!vaultRequest) return;
    if (vaultRequest === "newHost") setEditing("new");
    else if (vaultRequest === "discovery") useStore.getState().openHostSources();
    else setImporting("config");
    useStore.getState().requestVaultSheet(null);
  }, [vaultRequest]);

  // The file is read first; what to take from it is chosen in a sheet.
  const importConfig = () => setImporting("config");
  const importSource = () => setImporting("source");
  const imported = (report: ImportReport | ClientImportReport) => {
    void useStore.getState().refreshVault();
    const parts = [t("hosts.imported.hosts", { count: report.imported })];
    if (report.keys) parts.push(t("hosts.imported.keys", { count: report.keys }));
    if (report.skipped) parts.push(t("hosts.imported.skipped", { count: report.skipped }));
    if ("snippets" in report && report.snippets) parts.push(t("clientImport.snippets", { count: report.snippets }));
    if ("forwards" in report && report.forwards) parts.push(t("clientImport.forwards", { count: report.forwards }));
    notify(sentences(sentence(clauses(parts)), "notes" in report && report.notes.length > 0 ? errorText(report.notes[0]) : ""));
  };

  const toggle = (key: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const filterGroup = filter.kind === "group" ? (vault.groups.find((group) => group.id === filter.id) ?? null) : null;
  const filterLabel = filter.kind === "group" ? filterGroup?.name : filter.kind === "tag" ? filter.tag : undefined;
  const empty = vault.hosts.length === 0;
  // On first launch the hosts already in ~/.ssh/config are the quickest start.
  const offer = useConfigOffer(empty && !!capabilities?.sshConfigImport, !!importing);

  const copyAddress = (target: Host) =>
    void navigator.clipboard.writeText(hostTarget(target)).then(
      () => notify(t("contextMenu.addressCopied")),
      () => notify(t("contextMenu.notCopied"), "error"),
    );
  const actionsOf = (target: Host) =>
    hostActions(target, { connect: openTerminal, files: openFiles, edit: setEditing, remove: setDeleting, copyAddress });
  const byId = (id: Id) => vault.hosts.find((h) => h.id === id);
  const actions = host ? actionsOf(host) : null;

  let index = 0;

  return (
    <>
      <Title detail={filterLabel} mono={false}>
        {t("hosts.title")}
      </Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
          {t("hosts.newHost")}
        </Button>
        {capabilities?.sshConfigImport && (
          <ToolButton label={t("clientImport.title")} disabled={!!importing} onClick={importSource}>
            <Download size={16} />
          </ToolButton>
        )}
        <ToolButton
          label={inspector.open && !empty ? t("common.hideDetails") : t("common.showDetails")}
          pressed={inspector.open && !empty}
          disabled={empty}
          onClick={inspector.toggle}
        >
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder={t("hosts.search")} />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label={t("hosts.title")}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const target = byId(id);
              if (target) actionsOf(target).connect.run();
            }}
            onDelete={(id) => {
              const target = byId(id);
              if (target) actionsOf(target).remove.run();
            }}
            onMenu={(id, at, keyboard) => {
              const target = byId(id);
              if (target) menu.open(target.label, at, hostMenu(actionsOf(target)), keyboard);
            }}
            table="hosts"
            columns={Object.values(COLUMNS)}
            sort={sort}
            focusOnMount
            empty={
              empty ? (
                offer === null ? undefined : (
                  <FirstLaunch
                    found={offer}
                    importing={!!importing}
                    canImport={!!capabilities?.sshConfigImport}
                    os={capabilities?.os ?? ""}
                    onImport={offer ? importConfig : importSource}
                    onNew={() => setEditing("new")}
                  />
                )
              ) : shown === 0 ? (
                <ListNote>{query.trim() ? t("hosts.noMatch", { query: query.trim() }) : t("hosts.noneHere")}</ListNote>
              ) : undefined
            }
          >
            {sections.map((section) => {
              const open = !collapsed.has(section.key);
              return (
                <div key={section.key} className="contents">
                  {grouped && (
                    <GroupRow
                      name={section.group?.name ?? t("hosts.ungrouped")}
                      count={section.hosts.length}
                      open={open}
                      onToggle={() => toggle(section.key)}
                    >
                      {section.group && (
                        <>
                          <Button size="xs" onClick={() => setRenaming(section.group)}>
                            {t("common.renameEllipsis")}
                          </Button>
                          <Button size="xs" kind="danger" onClick={() => setRemoving(section.group)}>
                            {t("common.deleteEllipsis")}
                          </Button>
                        </>
                      )}
                    </GroupRow>
                  )}
                  {(open || !grouped) &&
                    section.hosts.map((h) => (
                      <HostRow
                        key={h.id}
                        host={h}
                        alt={index++ % 2 === 1}
                        selected={h.id === selected}
                        connected={connected.has(h.id)}
                        sample={connected.has(h.id) && (!h.transport || h.transport.kind==="ssh") && !h.monitorOff ? samples[h.id] : null}
                        jump={vault.hosts.find((other) => other.id === h.jumpHostId)}
                        onSelect={() => setSelected(h.id)}
                        onConnect={actionsOf(h).connect.run}
                      />
                    ))}
                </div>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel={t("hosts.addLabel")}
              removeLabel={t("hosts.removeLabel")}
              onAdd={() => setEditing("new")}
              onRemove={actions?.remove.run}
            />
            <span className="flex-1" />
            <span>{footerText(vault.hosts.length, shown, sections.filter((s) => s.group).length, host !== null)}</span>
          </PaneFooter>
        </main>

        {/* With nothing in the vault there is nothing to show details of. */}
        {inspector.open && !empty && (
          <Inspector label={host ? t("common.detailsOf", { name: host.label }) : t("common.details")}>
            {host && actions ? (
              <HostDetails
                host={host}
                sample={samples[host.id]}
                connected={connected.has(host.id)}
                onConnect={actions.connect.run}
                onFiles={actions.files.run}
                onEdit={actions.edit.run}
              />
            ) : filterGroup ? (
              <InspectorHead
                title={filterGroup.name}
                detail={t("hosts.inThisGroup", { count: shown })}
              >
                <Button size="lg" className="flex-1" onClick={() => setRenaming(filterGroup)}>
                  {t("common.renameEllipsis")}
                </Button>
                <Button size="lg" kind="danger" className="flex-1" onClick={() => setRemoving(filterGroup)}>
                  {t("common.deleteEllipsis")}
                </Button>
              </InspectorHead>
            ) : (
              <InspectorEmpty>{t("hosts.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{vault.hosts.length === 0 ? t("hosts.none") : t("hosts.count", { count: vault.hosts.length })}</StatusItem>,
            empty && offer ? <StatusItem>{t("hosts.foundInConfig", { count: offer })}</StatusItem> : null,
            sessionsItem(activity.sessions),
            tunnelsItem(activity.tunnels),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {menu.element}
      {importing === "source" && <ClientImportSheet onDiscovery={() => { setImporting(false); useStore.getState().openHostSources(); }} onConfig={importConfig} onImported={imported} onClose={() => setImporting(false)} />}
      {importing === "config" && <ImportConfigSheet onImported={imported} onClose={() => setImporting(false)} />}
      {editing && (
        <HostEditor
          host={editing === "new" ? null : editing}
          groupId={filter.kind === "group" ? filter.id : null}
          onSaved={(saved) => setSelected(saved.id)}
          onDelete={setDeleting}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("hosts.delete.title", { name: deleting.label })}
          confirm={t("hosts.delete.confirm")}
          onConfirm={() => mutate(() => api.hostDelete(deleting.id))}
          onClose={() => setDeleting(null)}
        >
          {t("hosts.delete.text")}
        </Confirm>
      )}
      {renaming && (
        <TextPrompt
          title={t("hosts.renameGroup.title")}
          label={t("hosts.renameGroup.label")}
          initial={renaming.name}
          confirm={t("common.rename")}
          onSubmit={(name, refuse) => mutate(() => api.groupSave({ id: renaming.id, name }), refuse)}
          onClose={() => setRenaming(null)}
        />
      )}
      {removing && (
        <Confirm
          title={t("hosts.deleteGroup.title", { name: removing.name })}
          confirm={t("hosts.deleteGroup.confirm")}
          onConfirm={async () => {
            await mutate(() => api.groupDelete(removing.id));
            if (filter.kind === "group" && filter.id === removing.id) setHostFilter({ kind: "all" });
          }}
          onClose={() => setRemoving(null)}
        >
          {t("hosts.deleteGroup.text")}
        </Confirm>
      )}
    </>
  );
}

/**
 * How many entries ~/.ssh/config holds, offered for import on first launch:
 * all of them, as the import sheet counts them, or 0 when none could be
 * ticked there (only patterns, say) and importing would bring nothing.
 */
export function configOffer(candidates: readonly ImportCandidate[]): number {
  return candidates.some((c) => c.state === "ready" || c.state === "gitRemote") ? candidates.length : 0;
}

/**
 * The entries ~/.ssh/config offers while `wanted`: null while the file is
 * being read, 0 when it is missing, unreadable or has nothing to import. The
 * file is read again whenever the import sheet closes, as it may have changed.
 */
function useConfigOffer(wanted: boolean, importing: boolean): number | null {
  const [offer, setOffer] = useState<number | null>(null);
  useEffect(() => {
    // Forgotten while not wanted, so that a vault emptied later reads the file afresh.
    if (!wanted) {
      setOffer(null);
      return;
    }
    if (importing) return;
    let cancelled = false;
    api.sshConfigPreview().then(
      (found) => !cancelled && setOffer(configOffer(found)),
      // No file, or one that cannot be read: the plain first launch, without the offer.
      () => !cancelled && setOffer(0),
    );
    return () => {
      cancelled = true;
    };
  }, [wanted, importing]);
  return wanted ? offer : 0;
}

/** The empty vault: import what ~/.ssh/config holds, or add a host by hand. */
function FirstLaunch({
  found,
  importing,
  canImport,
  os,
  onImport,
  onNew,
}: {
  found: number;
  importing: boolean;
  canImport: boolean;
  os: Os;
  onImport(): void;
  onNew(): void;
}) {
  const { t } = useTranslation();
  const plus = <Plus size={13} style={{ strokeWidth: 1.9 }} />;
  const footnote = onThisMachine(os, { mac: t("hosts.empty.footnoteMac"), windows: t("hosts.empty.footnoteWindows"), other: t("hosts.empty.footnote") });
  if (found > 0) {
    return (
      <EmptyState
        title={t("hosts.empty.title")}
        actions={
          <>
            <Button kind="primary" size="lg" disabled={importing} onClick={onImport}>
              {t("hosts.empty.importHosts", { count: found })}
            </Button>
            <Button size="lg" icon={plus} onClick={onNew}>
              {t("hosts.newHost")}
            </Button>
          </>
        }
        footnote={footnote}
      >
        {t("hosts.empty.found", { count: found })}
      </EmptyState>
    );
  }
  return (
    <EmptyState
      title={t("hosts.empty.title")}
      actions={
        <>
          <Button kind="primary" size="lg" icon={plus} onClick={onNew}>
            {t("hosts.newHost")}
          </Button>
          {canImport && (
            <Button size="lg" disabled={importing} onClick={onImport}>
              {t("clientImport.title")}
            </Button>
          )}
        </>
      }
      footnote={footnote}
    >
      {t("hosts.empty.text")}
    </EmptyState>
  );
}

function footerText(total: number, shown: number, groups: number, selected: boolean): string {
  if (total === 0) return t("hosts.none");
  if (selected) return t("common.oneOfSelected", { count: shown });
  if (shown !== total) return t("hosts.shownOf", { shown, count: total });
  const hosts = t("hosts.count", { count: total });
  return groups > 0 ? t("hosts.inGroups", { hosts, count: groups }) : hosts;
}

function HostRow({
  sample,
  host,
  alt,
  selected,
  connected,
  jump,
  onSelect,
  onConnect,
}: {
  host: Host;
  sample: HostSample | null | undefined;
  alt: boolean;
  selected: boolean;
  connected: boolean;
  jump: Host | undefined;
  onSelect(): void;
  onConnect(): void;
}) {
  const { t } = useTranslation();
  return (
    <Row height={sample ? 48 : undefined} className={sample ? "relative !pb-4" : undefined} id={host.id} selected={selected} alt={alt} onSelect={onSelect} onActivate={onConnect}>
      <Cell column={COLUMNS.name} title={host.label} row>
        <HostMark color={hostColor(host)} />
        <span data-clip className="truncate font-medium">{host.label}</span>
      </Cell>
      <Cell column={COLUMNS.address} clip className="r2 font-mono text-[12px]">
        {hostTarget(host)}
      </Cell>
      {jump ? (
        <Cell column={COLUMNS.jump} title={jump.label} row className="r2 !gap-[5px]">
          <CornerDownRight size={12} className="r3" style={{ strokeWidth: 2 }} />
          <span className="truncate">{jump.label}</span>
        </Cell>
      ) : (
        <Cell column={COLUMNS.jump} className="r3">
          –
        </Cell>
      )}
      <Cell column={COLUMNS.tags} title={host.tags.join(", ") || undefined} row className="!gap-1">
        {host.tags.map((tag) => (
          <Tag key={tag}>{tag}</Tag>
        ))}
      </Cell>
      {connected ? (
        <Cell column={COLUMNS.last} row className="!gap-1.5 text-good">
          <Lamp tone="good" />
          <span>{t("common.connected")}</span>
        </Cell>
      ) : (
        <Cell column={COLUMNS.last} className="r3">
          {host.lastConnectedAt ? formatWhen(host.lastConnectedAt) : t("common.never")}
        </Cell>
      )}
      {sample && <div role="cell" className="absolute inset-x-0 bottom-0.5"><MonitorLine sample={sample} /></div>}
    </Row>
  );
}

function HostDetails({
  sample,
  host,
  connected,
  onConnect,
  onFiles,
  onEdit,
}: {
  host: Host;
  sample: HostSample | null | undefined;
  connected: boolean;
  onConnect(): void;
  onFiles(): void;
  onEdit(): void;
}) {
  const vault = useStore((s) => s.vault);
  const statuses = useStore((s) => s.forwardStatus);
  const setSection = useStore((s) => s.setSection);
  const { t } = useTranslation();
  const grant = host.agentGrant;
  const now = useClock(Boolean(grant && grant.expiresAt > Date.now()));
  const temporary = Boolean(grant && grant.issuedAt <= now && now < grant.expiresAt);
  const shared = grant ? temporary : host.agentAccess;

  const ssh = overSsh(host);
  const jump = vault.hosts.find((other) => other.id === host.jumpHostId);
  const key = vault.keys.find((k) => k.id === host.keyId);
  const group = vault.groups.find((g) => g.id === host.groupId);
  const hostKeys = vault.knownHosts.filter((known) => known.host === host.address && known.port === host.port);
  const forwards = vault.forwards.filter((forward) => forward.hostId === host.id);

  return (
    <>
      <InspectorHead
        mark={<HostMark color={hostColor(host)} size={11} />}
        title={host.label}
        detail={<span className="selectable font-mono">{hostTarget(host)}</span>}
      >
        <Button kind="primary" size="lg" className="flex-1" keys="↵" onClick={onConnect}>
          {t("common.connect")}
        </Button>
        {ssh && <Button size="lg" onClick={onFiles}>
          {t("hosts.details.files")}
        </Button>}
        <Button size="lg" onClick={onEdit}>
          {t("common.editEllipsis")}
        </Button>
      </InspectorHead>

      <InspectorSection title={t("hosts.details.connection")}>
        <Fact label={t("hosts.details.address")} mono>
          {host.address}
        </Fact>
        {!ssh && <Fact label={t("hostEditor.line.protocol")}>{host.transport?.kind==="serial"?t("hostEditor.line.serial"):"Telnet"}</Fact>}
        {host.transport?.kind!=="serial" && <Fact label={t("hosts.details.port")} mono>
          {host.port}
        </Fact>}
        {ssh && <><Fact label={t("hosts.details.user")} mono>
          {host.username}
        </Fact>
        <Fact label={t("hosts.details.jump")} faint={!jump}>
          {jump?.label ?? t("common.none")}
        </Fact>
        <Fact label={t("hosts.details.session")} faint={(host.persistentSession ?? "off") === "off"}>
          {kindLabel(host.persistentSession)}
        </Fact></>}
      </InspectorSection>

      {ssh && <HostSessions key={host.id} host={host} connected={connected} />}

      {ssh && <InspectorSection title={t("hosts.details.authentication")}>
        <Fact label={t("hosts.details.key")} faint={!key}>
          {key?.name ?? t("common.none")}
        </Fact>
        <Fact label={t("hosts.details.password")} faint={!host.hasPassword}>
          {host.hasPassword ? t("hosts.details.passwordSaved") : t("hosts.details.notSet")}
        </Fact>
        {hostKeys.length === 0 ? (
          <Fact label={t("hosts.details.hostKey")} faint>
            {t("hosts.details.notTrusted")}
          </Fact>
        ) : (
          hostKeys.map((known) => (
            <Fact key={known.id} label={t("hosts.details.hostKey")} mono>
              <span title={known.fingerprint}>{shortFingerprint(known.fingerprint)}</span>
            </Fact>
          ))
        )}
      </InspectorSection>}

      <InspectorSection title={t("hosts.details.organisation")}>
        {vault.discoveryLabels?.[host.id] && (
          <Fact label={t("clientImport.source")}>
            {vault.discoveryOrigins?.[host.id] ? (
              // The source's name opens it in Host Sources.
              <button
                type="button"
                className="max-w-full text-left break-all underline decoration-(--color-faint) underline-offset-2 hover:decoration-current"
                title={t("hostSources.openSource", { name: vault.discoveryLabels[host.id] })}
                onClick={() => useStore.getState().openHostSources({ source: vault.discoveryOrigins?.[host.id] })}
              >
                {vault.discoveryLabels[host.id]}
              </button>
            ) : (
              vault.discoveryLabels[host.id]
            )}
          </Fact>
        )}
        <Fact label={t("hosts.details.group")} faint={!group}>
          {group?.name ?? t("common.none")}
        </Fact>
        <Fact label={t("hosts.details.tags")} faint={host.tags.length === 0}>
          {host.tags.length === 0 ? (
            t("common.none")
          ) : (
            <span className="inline-flex flex-wrap gap-1 align-middle">
              {host.tags.map((tag) => (
                <Tag key={tag}>{tag}</Tag>
              ))}
            </span>
          )}
        </Fact>
        <Fact label={t("hosts.details.agents")} faint={!shared}>
          {temporary ? t("timedAccess.shared") : t(shared ? "hosts.details.shared" : "hosts.details.notShared")}
        </Fact>
      </InspectorSection>

      {forwards.length > 0 && (
        <InspectorSection title={t("hosts.details.forwards")}>
          {forwards.map((forward) => {
            const state = (statuses[forward.id] ?? { state: "stopped" }).state;
            return (
              <button
                key={forward.id}
                type="button"
                title={t("hosts.details.showInForwards")}
                className="flex items-center gap-2 px-3.5 py-[3px] text-left text-[12px] leading-[18px]"
                onClick={() => setSection("forwards")}
              >
                <Lamp tone={state === "active" ? "good" : state === "failed" ? "bad" : state === "starting" ? "warn" : "off"} hollow={state === "starting"} />
                <span className="truncate font-medium">{forward.label}</span>
                <span className="tnum min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink3">
                  {forward.bindAddress}:{forward.bindPort}
                </span>
                <span className={state === "active" ? "text-good" : state === "failed" ? "text-bad" : "text-ink3"}>
                  {t(`forwards.state.${state}`)}
                </span>
              </button>
            );
          })}
        </InspectorSection>
      )}

      {ssh && connected && !host.monitorOff && <MonitorDetails sample={sample} />}
      <InspectorSection title={t("hosts.details.activity")}>
        <Fact label={t("hosts.details.lastSession")} faint={!connected && !host.lastConnectedAt}>
          {connected ? t("hosts.details.openNow") : host.lastConnectedAt ? formatWhen(host.lastConnectedAt) : t("common.never")}
        </Fact>
      </InspectorSection>
    </>
  );
}
