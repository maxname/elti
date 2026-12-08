// Hosts on a phone (PhoneHosts.dc.html): a large title with New Host, the
// search, the hosts in their groups with a count each, and on every row its
// colour, name, user@address and whether a session to it is open. A tap
// connects, or goes back to the session already open; the info button
// opens the host's settings as a page of its own; a long press brings up
// everything that can be done with the host as a sheet, and a swipe to the
// left the three asked for most: Edit, Files, Delete. What a connected host's
// monitor says is a line of its own under all that, as wide as the row.

import { Folder, Pencil, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useContextMenu } from "../../components/ContextMenu";
import { Button, Confirm, HostMark } from "../../components/ui";
import { type Host, type Id, api } from "../../lib/api";
import { hostColor } from "../../lib/colors";
import { hostTarget } from "../../lib/format";
import { allPanes, mutate, useStore } from "../../lib/store";
import { MonitorLine, useHostMonitor } from "../hostMonitor";
import { HostEditor } from "../HostEditor";
import { duplicateHost, hostActions, hostMenu } from "../hostActions";
import { PhoneBody, PhoneEmpty, PhoneGroup, PhoneHead, PhoneRow, PhoneSearch, PhoneState, matches, swipeActions } from "./parts";

/** Hosts outside every group come last, under "Ungrouped". */
const LOOSE = "__ungrouped__";

interface HostGroup {
  key: string;
  name: string;
  hosts: Host[];
}

/** The hosts that match `query`, in their groups, in the order they were made; groups with no match left out. */
export function hostGroups(vault: { groups: { id: Id; name: string }[]; hosts: Host[] }, query: string, ungrouped: string): HostGroup[] {
  const needle = query.trim().toLowerCase();
  const hosts = vault.hosts.filter((host) => matches(needle, host.label, host.address, host.username, ...host.tags));
  const known = new Set(vault.groups.map((group) => group.id));
  const out = vault.groups
    .map((group) => ({ key: group.id, name: group.name, hosts: hosts.filter((host) => host.groupId === group.id) }))
    .filter((group) => group.hosts.length > 0);
  const loose = hosts.filter((host) => !host.groupId || !known.has(host.groupId));
  if (loose.length > 0) out.push({ key: LOOSE, name: ungrouped, hosts: loose });
  return out;
}

/** How the sessions to a host are: connected while any is, reconnecting while one comes back. */
type Liveness = "connected" | "reconnecting" | "connecting";

export function PhoneHosts() {
  const vault = useStore((s) => s.vault);
  const tabs = useStore((s) => s.tabs);
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Host | "new" | null>(null);
  const [deleting, setDeleting] = useState<Host | null>(null);

  const groups = useMemo(() => hostGroups(vault, query, t("hosts.ungrouped")), [vault, query, t]);

  const liveness = useMemo(() => {
    const out = new Map<Id, Liveness>();
    for (const pane of allPanes(tabs)) {
      if (!pane.hostId) continue;
      const now: Liveness | null =
        pane.status === "open" ? "connected" : pane.lostAt !== null && pane.status !== "closed" ? "reconnecting" : pane.status === "connecting" ? "connecting" : null;
      const before = out.get(pane.hostId);
      if (now && (before === undefined || now === "connected")) out.set(pane.hostId, now);
    }
    return out;
  }, [tabs]);

  const samples = useHostMonitor(groups.flatMap(group => group.hosts.filter(host => (!host.transport || host.transport.kind==="ssh") && !host.monitorOff && liveness.get(host.id) === "connected").map(host => host.id)));

  /** A tap on a host: back to its session when one is open, otherwise a new one. */
  const connect = (host: Host) => {
    const { tabs: open, activate, openTerminal } = useStore.getState();
    const tab = open.find((tab) => tab.kind === "terminal" && tab.panes.some((pane) => pane.hostId === host.id && pane.status !== "closed" && pane.status !== "failed"));
    if (tab) activate(tab.id);
    else openTerminal(host);
  };

  // The same actions as on a computer; a tap connects, the (i) edits, a long press lists them all.
  const menu = useContextMenu();
  const copyAddress = (host: Host) =>
    void navigator.clipboard.writeText(hostTarget(host)).then(
      () => useStore.getState().notify(t("contextMenu.addressCopied")),
      () => useStore.getState().notify(t("contextMenu.notCopied"), "error"),
    );
  const actionsOf = (host: Host) =>
    hostActions(host, { connect, files: (h) => useStore.getState().openFiles(h), edit: setEditing, duplicate: (h) => void duplicateHost(h), remove: setDeleting, copyAddress });

  return (
    <>
      {menu.element}
      <PhoneHead title={t("hosts.title")} action={{ label: t("hosts.addLabel"), onClick: () => setEditing("new") }}>
        {vault.hosts.length > 0 && <PhoneSearch value={query} label={t("hosts.search")} onChange={setQuery} />}
      </PhoneHead>
      <PhoneBody label={t("hosts.title")}>
        {vault.hosts.length === 0 ? (
          <PhoneEmpty
            title={t("hosts.empty.title")}
            action={
              <Button kind="primary" size="lg" onClick={() => setEditing("new")}>
                {t("hosts.newHost")}
              </Button>
            }
          >
            {t("phone.hostList.empty")}
          </PhoneEmpty>
        ) : groups.length === 0 ? (
          <PhoneEmpty title={t("hosts.noMatch", { query: query.trim() })} />
        ) : (
          groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.name}>
              <PhoneGroup name={group.name} count={group.hosts.length} />
              {group.hosts.map((host) => {
                const live = liveness.get(host.id);
                const sample = live === "connected" && !host.monitorOff && samples[host.id];
                const actions = actionsOf(host);
                return (
                  <PhoneRow
                    key={host.id}
                    lead={<HostMark color={hostColor(host)} size={12} />}
                    title={host.label}
                    detail={hostTarget(host)}
                    below={sample ? <MonitorLine sample={sample} compact /> : undefined}
                    trail={
                      live === "connected" ? (
                        <PhoneState tone="good">{t("terminal.state.connected")}</PhoneState>
                      ) : live === "reconnecting" ? (
                        <PhoneState tone="warn" hollow>
                          {t("terminal.state.reconnecting")}
                        </PhoneState>
                      ) : live === "connecting" ? (
                        <PhoneState tone="off" hollow>
                          {t("terminal.state.connecting")}
                        </PhoneState>
                      ) : undefined
                    }
                    label={t("phone.hostList.connect", { host: host.label })}
                    onClick={actions.connect.run}
                    more={{ label: t("phone.hostList.settings", { host: host.label }), onClick: actions.edit.run }}
                    onLongPress={(at) => menu.open(host.label, at, hostMenu(actions))}
                    swipe={{
                      name: host.label,
                      actions: swipeActions([
                        { action: actions.edit, icon: <Pencil aria-hidden size={20} />, label: t("phone.swipe.edit") },
                        { action: actions.files, icon: <Folder aria-hidden size={20} />, label: t("phone.swipe.files") },
                        { action: actions.remove, icon: <Trash2 aria-hidden size={20} />, label: t("phone.swipe.delete") },
                      ]),
                    }}
                  />
                );
              })}
            </div>
          ))
        )}
      </PhoneBody>

      {editing && (
        <HostEditor
          host={editing === "new" ? null : editing}
          onSaved={(saved) => {
            // Every session on the host takes its new name, address and colour.
            const { tabs: open, updateTerminal } = useStore.getState();
            for (const pane of allPanes(open)) {
              if (pane.hostId === saved.id) updateTerminal(pane.id, { title: saved.label, target: hostTarget(saved), color: hostColor(saved) });
            }
          }}
          onDelete={(doomed) => setDeleting(doomed)}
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
    </>
  );
}
