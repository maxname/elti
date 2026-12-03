// The host list: the first thing you see and where every session starts.
// A table in the middle, facts about the selected host on the right.

import { CornerDownRight, Download, PanelRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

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
  TableHeader,
  useInspector,
} from "../components/panes";
import { Button, Confirm, HostMark, Lamp, Tag, TextPrompt, ToolButton } from "../components/ui";
import { type ForwardStatus, type Group, type Host, type Id, type ImportReport, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatWhen, hostTarget, shortFingerprint } from "../lib/format";
import { mutate, useStore } from "../lib/store";
import { HostEditor } from "./HostEditor";
import { ImportConfigSheet } from "./ImportConfigSheet";

const COLUMNS = {
  name: { label: "Name", flex: "1.1 1 170px", sorted: true },
  address: { label: "Address", flex: "1.4 1 200px" },
  jump: { label: "Jump host", width: 118 },
  tags: { label: "Tags", flex: "1 1 150px" },
  last: { label: "Last connected", width: 138, align: "right" },
} satisfies Record<string, Column>;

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

  const [selected, setSelected] = useState<Id | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<Host | "new" | null>(null);
  const [deleting, setDeleting] = useState<Host | null>(null);
  const [renaming, setRenaming] = useState<Group | null>(null);
  const [removing, setRemoving] = useState<Group | null>(null);
  const [importing, setImporting] = useState(false);

  const connected = useMemo(
    () => new Set(tabs.filter((tab) => tab.kind === "terminal" && tab.status === "open").map((tab) => tab.hostId)),
    [tabs],
  );

  const { sections, shown } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (host: Host) =>
      (filter.kind !== "group" || host.groupId === filter.id) &&
      (filter.kind !== "tag" || host.tags.includes(filter.tag)) &&
      (!needle ||
        [host.label, host.address, host.username, ...host.tags].some((text) => text.toLowerCase().includes(needle)));

    const hosts = vault.hosts.filter(matches).sort((a, b) => a.label.localeCompare(b.label));
    const known = new Set(vault.groups.map((group) => group.id));
    const narrowed = needle !== "" || filter.kind === "tag";
    const list: Section[] = [...vault.groups]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((group) => filter.kind !== "group" || group.id === filter.id)
      .map((group) => ({ key: group.id, group, hosts: hosts.filter((host) => host.groupId === group.id) }))
      // While the list is narrowed, groups without a match are noise.
      .filter((section) => section.hosts.length > 0 || !narrowed);
    const loose = hosts.filter((host) => !host.groupId || !known.has(host.groupId));
    if (loose.length > 0) list.push({ key: LOOSE, group: null, hosts: loose });
    return { sections: list, shown: hosts.length };
  }, [vault, filter, query]);

  // Without groups there is nothing to fold: the hosts are just a list.
  const grouped = vault.groups.length > 0;
  const visible = sections.flatMap((section) => (grouped && collapsed.has(section.key) ? [] : section.hosts));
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
    else setImporting(true);
    useStore.getState().requestVaultSheet(null);
  }, [vaultRequest]);

  // The file is read first; what to take from it is chosen in a sheet.
  const importConfig = () => setImporting(true);
  const imported = (report: ImportReport) => {
    void useStore.getState().refreshVault();
    const parts = [`${report.imported} ${report.imported === 1 ? "host" : "hosts"} imported from ~/.ssh/config`];
    if (report.keys) parts.push(`${report.keys} ${report.keys === 1 ? "key" : "keys"} added`);
    if (report.skipped) parts.push(`${report.skipped} already here`);
    notify(`${parts.join(", ")}.${report.notes.length > 0 ? ` ${report.notes[0]}` : ""}`);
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

  let index = 0;

  return (
    <>
      <Title detail={filterLabel} mono={false}>
        Hosts
      </Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
          New Host
        </Button>
        {capabilities?.sshConfigImport && (
          <ToolButton label="Import from ~/.ssh/config" disabled={importing} onClick={importConfig}>
            <Download size={16} />
          </ToolButton>
        )}
        <ToolButton label={inspector.open ? "Hide details" : "Show details"} pressed={inspector.open} onClick={inspector.toggle}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder="Search hosts" />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label="Hosts"
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const target = vault.hosts.find((h) => h.id === id);
              if (target) openTerminal(target);
            }}
            onDelete={(id) => setDeleting(vault.hosts.find((h) => h.id === id) ?? null)}
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            focusOnMount
            empty={
              empty ? (
                <EmptyState
                  title="No hosts yet"
                  actions={
                    <>
                      <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
                        New Host
                      </Button>
                      {capabilities?.sshConfigImport && (
                        <Button size="lg" disabled={importing} onClick={importConfig}>
                          Import ~/.ssh/config
                        </Button>
                      )}
                    </>
                  }
                  footnote={`Hosts, keys and passwords are kept in an encrypted vault on this ${capabilities?.os === "macos" ? "Mac" : "computer"}.`}
                >
                  Add a server to connect to, or bring over the hosts you already have in your OpenSSH configuration.
                </EmptyState>
              ) : shown === 0 ? (
                <ListNote>{query.trim() ? `No host matches “${query.trim()}”.` : "No hosts here yet."}</ListNote>
              ) : undefined
            }
          >
            {sections.map((section) => {
              const open = !collapsed.has(section.key);
              return (
                <div key={section.key} className="contents">
                  {grouped && (
                    <GroupRow
                      name={section.group?.name ?? "Ungrouped"}
                      count={section.hosts.length}
                      open={open}
                      onToggle={() => toggle(section.key)}
                    >
                      {section.group && (
                        <>
                          <Button size="xs" onClick={() => setRenaming(section.group)}>
                            Rename…
                          </Button>
                          <Button size="xs" kind="danger" onClick={() => setRemoving(section.group)}>
                            Delete…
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
                        jump={vault.hosts.find((other) => other.id === h.jumpHostId)}
                        onSelect={() => setSelected(h.id)}
                        onConnect={() => openTerminal(h)}
                      />
                    ))}
                </div>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel="New host"
              removeLabel="Delete host"
              onAdd={() => setEditing("new")}
              onRemove={host ? () => setDeleting(host) : undefined}
            />
            <span className="flex-1" />
            <span>{footerText(vault.hosts.length, shown, sections.filter((s) => s.group).length, host !== null)}</span>
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={host ? `Details of ${host.label}` : "Details"}>
            {host ? (
              <HostDetails
                host={host}
                connected={connected.has(host.id)}
                onConnect={() => openTerminal(host)}
                onFiles={() => openFiles(host)}
                onEdit={() => setEditing(host)}
              />
            ) : filterGroup ? (
              <InspectorHead
                title={filterGroup.name}
                detail={`${shown} ${shown === 1 ? "host" : "hosts"} in this group`}
              >
                <Button size="lg" className="flex-1" onClick={() => setRenaming(filterGroup)}>
                  Rename…
                </Button>
                <Button size="lg" kind="danger" className="flex-1" onClick={() => setRemoving(filterGroup)}>
                  Delete…
                </Button>
              </InspectorHead>
            ) : (
              <InspectorEmpty>{empty ? "Details of the selected host appear here." : "No host selected"}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{vault.hosts.length === 0 ? "No hosts" : `${vault.hosts.length} ${vault.hosts.length === 1 ? "host" : "hosts"}`}</StatusItem>,
            sessionsItem(activity.sessions),
            tunnelsItem(activity.tunnels),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {importing && <ImportConfigSheet onImported={imported} onClose={() => setImporting(false)} />}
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
          title={`Delete “${deleting.label}”?`}
          confirm="Delete Host"
          onConfirm={() => mutate(() => api.hostDelete(deleting.id))}
          onClose={() => setDeleting(null)}
        >
          The host, its saved password and its port forwarding rules are removed from the vault. Keys stay.
        </Confirm>
      )}
      {renaming && (
        <TextPrompt
          title="Rename Group"
          label="Name"
          initial={renaming.name}
          confirm="Rename"
          onSubmit={(name, refuse) => mutate(() => api.groupSave({ id: renaming.id, name }), refuse)}
          onClose={() => setRenaming(null)}
        />
      )}
      {removing && (
        <Confirm
          title={`Delete the group “${removing.name}”?`}
          confirm="Delete Group"
          onConfirm={async () => {
            await mutate(() => api.groupDelete(removing.id));
            if (filter.kind === "group" && filter.id === removing.id) setHostFilter({ kind: "all" });
          }}
          onClose={() => setRemoving(null)}
        >
          Its hosts are kept and become ungrouped.
        </Confirm>
      )}
    </>
  );
}

function footerText(total: number, shown: number, groups: number, selected: boolean): string {
  if (total === 0) return "No hosts";
  if (selected) return `1 of ${shown} selected`;
  if (shown !== total) return `${shown} of ${total} hosts`;
  const hosts = `${total} ${total === 1 ? "host" : "hosts"}`;
  return groups > 0 ? `${hosts} in ${groups} ${groups === 1 ? "group" : "groups"}` : hosts;
}

function HostRow({
  host,
  alt,
  selected,
  connected,
  jump,
  onSelect,
  onConnect,
}: {
  host: Host;
  alt: boolean;
  selected: boolean;
  connected: boolean;
  jump: Host | undefined;
  onSelect(): void;
  onConnect(): void;
}) {
  return (
    <Row id={host.id} selected={selected} alt={alt} onSelect={onSelect} onActivate={onConnect}>
      <Cell column={COLUMNS.name} row>
        <HostMark color={hostColor(host)} />
        <span className="truncate font-medium">{host.label}</span>
      </Cell>
      <Cell column={COLUMNS.address} className="r2 font-mono text-[12px]">
        {hostTarget(host)}
      </Cell>
      {jump ? (
        <Cell column={COLUMNS.jump} row className="r2 !gap-[5px]">
          <CornerDownRight size={12} className="r3" style={{ strokeWidth: 2 }} />
          <span className="truncate">{jump.label}</span>
        </Cell>
      ) : (
        <Cell column={COLUMNS.jump} className="r3">
          –
        </Cell>
      )}
      <Cell column={COLUMNS.tags} row className="!gap-1">
        {host.tags.map((tag) => (
          <Tag key={tag}>{tag}</Tag>
        ))}
      </Cell>
      {connected ? (
        <Cell column={COLUMNS.last} row className="!gap-1.5 text-good">
          <Lamp tone="good" />
          <span>Connected</span>
        </Cell>
      ) : (
        <Cell column={COLUMNS.last} className="r3">
          {host.lastConnectedAt ? formatWhen(host.lastConnectedAt) : "Never"}
        </Cell>
      )}
    </Row>
  );
}

const FORWARD_WORD: Record<ForwardStatus["state"], string> = {
  stopped: "Off",
  starting: "Starting",
  active: "Running",
  failed: "Failed",
};

function HostDetails({
  host,
  connected,
  onConnect,
  onFiles,
  onEdit,
}: {
  host: Host;
  connected: boolean;
  onConnect(): void;
  onFiles(): void;
  onEdit(): void;
}) {
  const vault = useStore((s) => s.vault);
  const statuses = useStore((s) => s.forwardStatus);
  const setSection = useStore((s) => s.setSection);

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
          Connect
        </Button>
        <Button size="lg" onClick={onFiles}>
          Files
        </Button>
        <Button size="lg" onClick={onEdit}>
          Edit…
        </Button>
      </InspectorHead>

      <InspectorSection title="Connection">
        <Fact label="Address" mono>
          {host.address}
        </Fact>
        <Fact label="Port" mono>
          {host.port}
        </Fact>
        <Fact label="User" mono>
          {host.username}
        </Fact>
        <Fact label="Jump host" faint={!jump}>
          {jump?.label ?? "None"}
        </Fact>
      </InspectorSection>

      <InspectorSection title="Authentication">
        <Fact label="Key" faint={!key}>
          {key?.name ?? "None"}
        </Fact>
        <Fact label="Password" faint={!host.hasPassword}>
          {host.hasPassword ? "Saved in the vault" : "Not set"}
        </Fact>
        {hostKeys.length === 0 ? (
          <Fact label="Host key" faint>
            Not trusted yet
          </Fact>
        ) : (
          hostKeys.map((known) => (
            <Fact key={known.id} label="Host key" mono>
              <span title={known.fingerprint}>{shortFingerprint(known.fingerprint)}</span>
            </Fact>
          ))
        )}
      </InspectorSection>

      <InspectorSection title="Organisation">
        <Fact label="Group" faint={!group}>
          {group?.name ?? "None"}
        </Fact>
        <Fact label="Tags" faint={host.tags.length === 0}>
          {host.tags.length === 0 ? (
            "None"
          ) : (
            <span className="inline-flex flex-wrap gap-1 align-middle">
              {host.tags.map((tag) => (
                <Tag key={tag}>{tag}</Tag>
              ))}
            </span>
          )}
        </Fact>
        <Fact label="Agents" faint={!host.agentAccess}>
          {host.agentAccess ? "Shared with agents" : "Not shared"}
        </Fact>
      </InspectorSection>

      {forwards.length > 0 && (
        <InspectorSection title="Port forwarding">
          {forwards.map((forward) => {
            const state = (statuses[forward.id] ?? { state: "stopped" }).state;
            return (
              <button
                key={forward.id}
                type="button"
                title="Show in Port Forwarding"
                className="flex items-center gap-2 px-3.5 py-[3px] text-left text-[12px] leading-[18px]"
                onClick={() => setSection("forwards")}
              >
                <Lamp tone={state === "active" ? "good" : state === "failed" ? "bad" : state === "starting" ? "warn" : "off"} hollow={state === "starting"} />
                <span className="truncate font-medium">{forward.label}</span>
                <span className="tnum min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink3">
                  {forward.bindAddress}:{forward.bindPort}
                </span>
                <span className={state === "active" ? "text-good" : state === "failed" ? "text-bad" : "text-ink3"}>
                  {FORWARD_WORD[state]}
                </span>
              </button>
            );
          })}
        </InspectorSection>
      )}

      <InspectorSection title="Activity">
        <Fact label="Last session" faint={!connected && !host.lastConnectedAt}>
          {connected ? "Open now" : host.lastConnectedAt ? formatWhen(host.lastConnectedAt) : "Never"}
        </Fact>
      </InspectorSection>
    </>
  );
}
