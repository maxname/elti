import { invoke } from "@tauri-apps/api/core";
import type { Host, Id } from "./api";

export type Role = "owner" | "admin" | "member";
export type RecordKind = "host" | "key" | "snippet";
export type Workspace = { id: Id; name: string; role: Role; seats: number; active: boolean; key_epoch: number };
export type Member = { account_id: Id; email: string; role: Role; seated: 0 | 1 };
export type Invitation = { id: Id; email: string; role: Exclude<Role, "owner">; expires_at: number };
export type AuditAction = "workspace_created" | "invitation_sent" | "invitation_revoked" | "member_joined" | "member_removed" | "device_approved" | "snapshot_published" | "sso_linked";
export type Audit = { id: Id; actor_id: Id; occurred_at: string; action: AuditAction };
export type Device = { id: Id; email: string; fingerprint: string; approved: boolean };
export type Devices = { items: Device[]; own: Id; fingerprint: string };
export type Entry = { id: Id; kind: RecordKind; name: string; modified_by: Id; script: string | null };
export type Pull = { summary: { hosts: Host[]; entries: Entry[] }; rotation_required: boolean };

type Page<T> = { items: T[]; next_cursor: string | null };
type List<T> = { items: T[] };

function request<T>(operation: string, fields: Record<string, unknown> = {}) {
  return invoke<T>("team_request", { action: { operation, ...fields } });
}

async function list() {
  const items: Workspace[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<Workspace> = await request<Page<Workspace>>("list", { cursor });
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor && items.length < 500);
  return items;
}

export const teamApi = {
  list,
  create: (name: string, key: Id) => request<Workspace>("create", { name, key }),
  invite: (workspace: Id, email: string, role: Invitation["role"], key: Id, language: string) =>
    request<void>("invite", { workspace, email, role, key, language }),
  invitations: (workspace: Id) => request<List<Invitation>>("invitations", { workspace }),
  cancelInvite: (workspace: Id, invitation: Id) => request<void>("cancel_invite", { workspace, invitation }),
  accept: (token: string) => request<Workspace>("accept", { token }),
  members: (workspace: Id) => request<List<Member>>("members", { workspace }),
  removeMember: (workspace: Id, member: Id) => request<void>("remove_member", { workspace, member }),
  audit: (workspace: Id, cursor: string | null) => request<Page<Audit>>("audit", { workspace, cursor }),
  devices: (workspace: Id) => request<Devices>("devices", { workspace }),
  approve: (workspace: Id, recipient: Id, fingerprint: string) => request<void>("approve", { workspace, recipient, fingerprint }),
  pull: (workspace: Id) => request<Pull>("pull", { workspace }),
  share: (workspace: Id, kind: RecordKind, id: Id) => request<void>("share", { workspace, kind, id }),
  removeRecord: (workspace: Id, id: Id) => request<void>("remove_record", { workspace, id }),
  rotate: (workspace: Id) => request<void>("rotate", { workspace }),
  oauth: (workspace: Id, link: boolean) => invoke<void>("team_oauth", { workspace, link }),
};

export function mayRemove(actor: Role, target: Role) {
  return target !== "owner" && (actor === "owner" || (actor === "admin" && target === "member"));
}

export function changedBy(entry: Entry, members: readonly Member[]) {
  return members.find((member) => member.account_id === entry.modified_by)?.email;
}
