// What can be done with a host, in one place for the computer's list, its
// inspector and context menu, and the phone's list and its long press.

import type { Host } from "../lib/api";
import { type MenuAction, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { t } from "../lib/i18n";

/** Whether `host` is reached over SSH: only then are there files to open. */
export const overSsh = (host: Host) => !host.transport || host.transport.kind === "ssh";

/**
 * What can be done with a host. The inspector's buttons, the keys of the
 * list, the − under it and the context menu all take their actions from
 * here, so that each does the same thing wherever it is asked for.
 */
export function hostActions(
  host: Host,
  does: { connect(host: Host): void; files(host: Host): void; edit(host: Host): void; remove(host: Host): void; copyAddress(host: Host): void },
): Record<"connect" | "files" | "edit" | "copyAddress" | "remove", MenuAction> {
  return {
    connect: { id: "connect", label: t("common.connect"), keys: "↵", run: () => does.connect(host) },
    files: { id: "files", label: t("contextMenu.openFiles"), disabled: !overSsh(host), run: () => does.files(host) },
    edit: { id: "edit", label: t("common.editEllipsis"), run: () => does.edit(host) },
    copyAddress: { id: "copyAddress", label: t("contextMenu.copyAddress"), run: () => does.copyAddress(host) },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, run: () => does.remove(host) },
  };
}

/** The context menu of a host, in the inspector's order; what is not for this host is left out. */
export function hostMenu(actions: ReturnType<typeof hostActions>): MenuEntry[] {
  return [actions.connect, !actions.files.disabled && actions.files, SEPARATOR, actions.edit, actions.copyAddress, SEPARATOR, actions.remove];
}
