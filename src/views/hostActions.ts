// What can be done with a host, in one place for the computer's list, its
// inspector and context menu, and the phone's list and its long press.

import { type Group, type Host, type HostInput, type Id, api } from "../lib/api";
import { type MenuAction, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { errorText } from "../lib/errors";
import { sentence, sentences, t } from "../lib/i18n";
import { mutate, notifyError, useStore } from "../lib/store";

/** Whether `host` is reached over SSH: only then are there files to open. */
export const overSsh = (host: Host) => !host.transport || host.transport.kind === "ssh";

/**
 * What can be done with a host. The inspector's buttons, the keys of the
 * list, the − under it and the context menu all take their actions from
 * here, so that each does the same thing wherever it is asked for.
 */
export function hostActions(
  host: Host,
  does: { connect(host: Host): void; files(host: Host): void; edit(host: Host): void; duplicate(host: Host): void; remove(host: Host): void; copyAddress(host: Host): void },
): Record<"connect" | "files" | "edit" | "duplicate" | "copyAddress" | "remove", MenuAction> {
  return {
    connect: { id: "connect", label: t("common.connect"), keys: "↵", run: () => does.connect(host) },
    files: { id: "files", label: t("contextMenu.openFiles"), disabled: !overSsh(host), run: () => does.files(host) },
    edit: { id: "edit", label: t("common.editEllipsis"), run: () => does.edit(host) },
    duplicate: { id: "duplicate", label: t("hosts.duplicate"), run: () => does.duplicate(host) },
    copyAddress: { id: "copyAddress", label: t("contextMenu.copyAddress"), run: () => does.copyAddress(host) },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, run: () => does.remove(host) },
  };
}

/** The context menu of a host, in the inspector's order; what is not for this host is left out. */
export function hostMenu(actions: ReturnType<typeof hostActions>): MenuEntry[] {
  return [actions.connect, !actions.files.disabled && actions.files, SEPARATOR, actions.edit, actions.duplicate, actions.copyAddress, SEPARATOR, actions.remove];
}

// ---- a copy of a host -----------------------------------------------------------

/**
 * What saving `host` again as it is takes: the fields the vault asks for
 * each time. Those it keeps when they are left out are left out, and the
 * password stays the one the vault has.
 */
export function hostInput(host: Host): HostInput {
  return {
    id: host.id,
    label: host.label,
    address: host.address,
    port: host.port,
    username: host.username,
    password: { action: "keep" },
    keyId: host.keyId,
    groupId: host.groupId,
    jumpHostId: host.jumpHostId,
    tags: host.tags,
    color: host.color,
    agentAccess: host.agentAccess,
  };
}

/** The name of a copy of `label` that no host in `taken` has: "web-01 copy", then "web-01 copy 2". */
export function copyLabel(label: string, taken: readonly string[]): string {
  const first = t("hosts.copyName", { name: label });
  if (!taken.includes(first)) return first;
  for (let number = 2; ; number++) {
    const next = t("hosts.copyNameNumbered", { name: label, number });
    if (!taken.includes(next)) return next;
  }
}

/**
 * A new host like `host`: the same address, user, key, jump host, group, tags
 * and settings. What is a secret of the record itself does not go along: the
 * saved password, and the leave for agents to use the host (the command line
 * and MCP), timed or not. Those are given to the copy by hand.
 */
export function duplicateInput(host: Host, taken: readonly string[]): HostInput {
  const { id: _, ...rest } = hostInput(host);
  return {
    ...rest,
    label: copyLabel(host.label, taken),
    password: { action: "clear" },
    agentAccess: false,
    forwardAgent: host.forwardAgent ?? false,
    agentSocket: host.agentSocket ?? "",
    containersSudo: host.containersSudo ?? false,
    shellIntegration: host.shellIntegration ?? true,
    journal: host.journal ?? false,
    monitorOff: host.monitorOff ?? false,
    ...(host.transport ? { transport: host.transport } : {}),
    persistentSession: host.persistentSession ?? "off",
  };
}

/** Saves a copy of `host` and says so; resolves to the copy, or to nothing when the vault refused. */
export async function duplicateHost(host: Host): Promise<Host | undefined> {
  const { vault, notify } = useStore.getState();
  const copy = await mutate(() => api.hostSave(duplicateInput(host, vault.hosts.map((each) => each.label))));
  if (copy) notify(sentences(t("hosts.duplicated", { name: copy.label }), host.hasPassword && t("hosts.duplicatedNoPassword")));
  return copy;
}

// ---- several hosts at once --------------------------------------------------------

/** More hosts than this are not connected to in one go: each is a tab and a sign-in. */
export const CONNECT_ALL_LIMIT = 20;
/** More than this, and Elti asks first. */
export const CONNECT_ALL_ASK = 5;

/**
 * What can be done with several selected hosts: the inspector's buttons, the
 * keys of the list and the context menu take their actions from here.
 */
export function hostsActions(
  hosts: readonly Host[],
  does: { connect(hosts: readonly Host[]): void; move(hosts: readonly Host[]): void; tags(hosts: readonly Host[]): void; remove(hosts: readonly Host[]): void },
): Record<"connect" | "move" | "tags" | "remove", MenuAction> {
  const tooMany = hosts.length > CONNECT_ALL_LIMIT;
  return {
    connect: {
      id: "connectAll",
      label: tooMany ? t("hosts.selection.connectAllLimit", { limit: CONNECT_ALL_LIMIT }) : t("hosts.selection.connectAll"),
      keys: tooMany ? undefined : "↵",
      disabled: tooMany,
      run: () => does.connect(hosts),
    },
    move: { id: "move", label: t("hosts.selection.move"), run: () => does.move(hosts) },
    tags: { id: "tags", label: t("hosts.selection.tags"), run: () => does.tags(hosts) },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, run: () => does.remove(hosts) },
  };
}

/** The context menu of several selected hosts. */
export function hostsMenu(actions: ReturnType<typeof hostsActions>): MenuEntry[] {
  return [actions.connect, SEPARATOR, actions.move, actions.tags, SEPARATOR, actions.remove];
}

/**
 * Makes the same change to each of `hosts`, one after another, and reloads
 * the vault once. Resolves to how many were changed. A host the vault refuses
 * stops the rest: the reason goes to the status bar with how far it got, and
 * what was changed before it stays changed.
 */
async function eachHost(hosts: readonly Host[], change: (host: Host) => Promise<unknown>): Promise<number> {
  let done = 0;
  try {
    for (const host of hosts) {
      await change(host);
      done++;
    }
  } catch (error) {
    notifyError(error, {}, done > 0 ? sentences(sentence(t("hosts.selection.partial", { done, total: hosts.length })), errorText(error)) : undefined);
  }
  if (hosts.length > 0) await useStore.getState().refreshVault().catch(() => {});
  return done;
}

/** Puts `hosts` into `group`, or out of every group. Hosts already there are left alone. */
export async function moveHosts(hosts: readonly Host[], group: Pick<Group, "id" | "name"> | null): Promise<number> {
  const moving = hosts.filter((host) => host.groupId !== (group?.id ?? null));
  if (moving.length === 0) return 0;
  const done = await eachHost(moving, (host) => api.hostSave({ ...hostInput(host), groupId: group?.id ?? null }));
  if (done === moving.length) {
    useStore.getState().notify(group ? t("hosts.selection.moved", { count: done, group: group.name }) : t("hosts.selection.ungrouped", { count: done }));
  }
  return done;
}

/** The tags of `host` after `add` is added and `remove` taken away, in the order they were. */
export function changedTags(tags: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const next = tags.filter((tag) => !remove.includes(tag));
  for (const tag of add) if (!next.includes(tag)) next.push(tag);
  return next;
}

/** Tags typed in one field, apart by commas: trimmed, without the empty ones and the repeats. */
export function parseTags(text: string): string[] {
  return [...new Set(text.split(/[,，、;\n]/).map((tag) => tag.trim()).filter(Boolean))];
}

/** Adds and removes tags on each of `hosts`; those the change leaves as they were are not saved. */
export async function tagHosts(hosts: readonly Host[], add: readonly string[], remove: readonly string[]): Promise<number> {
  const changing = hosts.flatMap((host) => {
    const tags = changedTags(host.tags, add, remove);
    return tags.length === host.tags.length && tags.every((tag, index) => tag === host.tags[index]) ? [] : [{ host, tags }];
  });
  if (changing.length === 0) return 0;
  const tagsOf = new Map(changing.map(({ host, tags }) => [host.id, tags]));
  const done = await eachHost(
    changing.map(({ host }) => host),
    (host) => api.hostSave({ ...hostInput(host), tags: tagsOf.get(host.id) ?? host.tags }),
  );
  if (done === changing.length) useStore.getState().notify(t("hosts.selection.tagged", { count: done }));
  return done;
}

/** Deletes each of `hosts`. */
export async function deleteHosts(hosts: readonly Host[]): Promise<number> {
  const done = await eachHost(hosts, (host) => api.hostDelete(host.id));
  if (done === hosts.length) useStore.getState().notify(t("hosts.selection.deleted", { count: done }));
  return done;
}

/** The ids of `hosts`, for a list that knows its rows by them. */
export const idsOf = (hosts: readonly Host[]): Id[] => hosts.map((host) => host.id);
