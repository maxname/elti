import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Confirm, Refusal, TextField } from "../components/ui";
import { accountApi } from "../lib/account";
import { asCoreError, type Id } from "../lib/api";
import { errorText } from "../lib/errors";
import { locale } from "../lib/i18n";
import { useLock } from "../lib/lock";
import { useStore } from "../lib/store";
import { changedBy, mayRemove, type Audit, type Devices, type Invitation, type Member, type Pull, type RecordKind, type Workspace, teamApi } from "../lib/team";

export function TeamPane() {
  const { t } = useTranslation();
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [selected, setSelected] = useState<Id | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const createKey = useRef<string | null>(null);

  async function load() {
    const list = await teamApi.list();
    setWorkspaces(list);
    setSelected((id) => list.find((team) => team.id === id)?.id ?? list[0]?.id ?? null);
  }

  useEffect(() => {
    let current = true;
    void teamApi.list().then((items) => {
      if (current) { setWorkspaces(items); setSelected(items[0]?.id ?? null); }
    }, (error) => { if (current) setFailure(error); });
    return () => { current = false; };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try { await action(); } catch (error) { setFailure(error); } finally { setBusy(false); }
  };
  const submit = (action: () => Promise<void>) => (event: FormEvent) => {
    event.preventDefault();
    void run(action);
  };
  const team = workspaces?.find((item) => item.id === selected);

  return (
    <section className="selectable flex min-w-0 flex-col gap-3" aria-label={t("settings.panes.team")}>
      {failure ? <Refusal className="!basis-auto">{errorText(failure)}</Refusal> : null}
      {!workspaces && !failure && <p role="status">{t("team.loading")}</p>}
      <Button className="self-start" disabled={busy} onClick={() => void run(async () => { await load(); setRevision((value) => value + 1); })}>{t("team.refresh")}</Button>
      {workspaces && <>
        <label className="flex flex-col gap-1">
          {t("team.workspace")}
          <select className="team-select" value={selected ?? ""} onChange={(event) => setSelected(event.target.value)} disabled={busy || workspaces.length === 0}>
            {workspaces.length === 0 && <option value="">{t("team.noWorkspaces")}</option>}
            {workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {team && <WorkspacePane key={team.id} team={team} revision={revision} />}
        <TeamSection title={t("team.join")}>
          <form onSubmit={submit(async () => {
            const joined = await teamApi.accept(token.trim());
            setToken("");
            await load();
            setSelected(joined.id);
          })} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">{t("team.inviteCode")}
              <TextField value={token} onChange={(event) => setToken(event.target.value)} maxLength={60} required disabled={busy} />
            </label>
            <Button type="submit" disabled={busy || !token.trim()}>{t("team.join")}</Button>
          </form>
        </TeamSection>
        <TeamSection title={t("team.create")}>
          <form onSubmit={submit(async () => {
            createKey.current ??= crypto.randomUUID();
            const created = await teamApi.create(name.trim(), createKey.current);
            createKey.current = null;
            setName("");
            await load();
            setSelected(created.id);
          })} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">{t("team.workspaceName")}
              <TextField value={name} onChange={(event) => { setName(event.target.value); createKey.current = null; }} maxLength={80} required disabled={busy} />
            </label>
            <Button type="submit" disabled={busy || !name.trim()}>{t("team.create")}</Button>
          </form>
        </TeamSection>
      </>}
    </section>
  );
}

function TeamSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-hair px-3 py-2.5">
    <h2 className="text-sm font-semibold">{title}</h2>
    {children}
  </section>;
}

type Confirmation = { title: string; label: string; description: string; action: () => Promise<void> };

function WorkspacePane({ team, revision }: { team: Workspace; revision: number }) {
  const { t, i18n } = useTranslation();
  const workspace = team.id;
  const vault = useStore((state) => state.vault);
  const locked = useLock((state) => state.lock?.locked);
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [audit, setAudit] = useState<{ items: Audit[]; next_cursor: string | null } | null>(null);
  const [devices, setDevices] = useState<Devices | null>(null);
  const [data, setData] = useState<Pull | null>(null);
  const [dataError, setDataError] = useState<unknown>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Invitation["role"]>("member");
  const [record, setRecord] = useState("");
  const [recipient, setRecipient] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const inviteKey = useRef<string | null>(null);
  const manage = team.role !== "member";
  const [browser, setBrowser] = useState(false);

  const refresh = async (current = () => true) => {
    const people = await teamApi.members(workspace);
    if (!current()) return;
    setMembers(people.items);
    if (manage) {
      const invites = await teamApi.invitations(workspace);
      if (current()) setInvitations(invites.items);
    }
    if (locked) return;
    const identities = await teamApi.devices(workspace);
    if (!current()) return;
    setDevices(identities);
    try {
      const snapshot = await teamApi.pull(workspace);
      if (current()) { setData(snapshot); setDataError(null); }
    } catch (error) {
      if (current()) { setData(null); setDataError(error); }
    }
  };

  useEffect(() => {
    if (!team.active) return;
    let live = true;
    void refresh(() => live).catch((error) => { if (live) setFailure(error); });
    return () => { live = false; };
  }, [workspace, team.active, locked, revision]);

  useEffect(() => {
    if (!browser) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const expires = Date.now() + 600_000;
    const poll = async () => {
      if (Date.now() >= expires) {
        setFailure({ code: "accountAttemptExpired", args: {}, message: "" });
        setBrowser(false);
        return;
      }
      try {
        const response = await accountApi.exchange();
        if (!live) return;
        if (response) {
          setBrowser(false);
          setFailure(null);
          return;
        }
      } catch (error) {
        if (!live) return;
        setFailure(error);
        if (asCoreError(error)?.code !== "accountOffline") { setBrowser(false); return; }
      }
      timer = setTimeout(() => void poll(), 3000);
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => { live = false; clearTimeout(timer); void accountApi.cancel().catch(() => undefined); };
  }, [browser]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try { await action(); } catch (error) { setFailure(error); } finally { setBusy(false); }
  };
  const submit = (action: () => Promise<void>) => (event: FormEvent) => {
    event.preventDefault();
    void run(action);
  };
  const date = (value: string | number) => new Date(value).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <TeamSection title={t("team.workspaceDetails")}>
        <p>{t(`team.roles.${team.role}`)} · {t("team.seats", { count: team.seats, used: members.filter((member) => member.seated).length })}</p>
        <label className="flex flex-col gap-1">{t("team.workspaceId")}<TextField value={workspace} readOnly /></label>
        {!team.active && <p role="status" className="text-ink2">{t("team.inactive")}</p>}
      </TeamSection>
      {failure ? <Refusal className="!basis-auto">{errorText(failure)}</Refusal> : null}
      {team.active && <>
        <div className="flex flex-wrap gap-2">
          {browser ? <>
            <span role="status">{t("account.waitingBrowser")}</span>
            <Button onClick={() => setBrowser(false)}>{t("common.cancel")}</Button>
          </> : <Button disabled={busy} onClick={() => void run(async () => { await teamApi.oauth(workspace, true); setBrowser(true); })}>{t("team.linkSso")}</Button>}
        </div>
        <TeamSection title={t("team.members")}>
          {members.map((member) => <div key={member.account_id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-all">{member.email} · {t(`team.roles.${member.role}`)}{member.seated === 0 && ` · ${t("team.noSeat")}`}</span>
            {mayRemove(team.role, member.role) && <Button disabled={busy} onClick={() => setConfirm({
              title: t("team.removeMember"), label: t("team.remove"), description: t("team.removeMemberConfirm", { email: member.email }),
              action: async () => { await teamApi.removeMember(workspace, member.account_id); await refresh(); },
            })}>{t("team.remove")}</Button>}
          </div>)}
          {manage && <>
            <form onSubmit={submit(async () => {
              inviteKey.current ??= crypto.randomUUID();
              await teamApi.invite(workspace, email.trim(), role, inviteKey.current, i18n.language);
              setEmail("");
              inviteKey.current = null;
              await refresh();
            })} className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1">{t("team.inviteEmail")}
                <TextField type="email" maxLength={254} required value={email} onChange={(event) => { setEmail(event.target.value); inviteKey.current = null; }} disabled={busy} />
              </label>
              <label className="flex flex-col gap-1">{t("team.role")}
                <select className="team-select" value={role} onChange={(event) => { setRole(event.target.value as Invitation["role"]); inviteKey.current = null; }} disabled={busy}>
                  <option value="member">{t("team.roles.member")}</option>
                  {team.role === "owner" && <option value="admin">{t("team.roles.admin")}</option>}
                </select>
              </label>
              <Button type="submit" disabled={busy || !email.trim()}>{t("team.invite")}</Button>
            </form>
            {invitations.map((invite) => <div key={invite.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>{t("team.invitation", { email: invite.email, role: t(`team.roles.${invite.role}`), expires: date(invite.expires_at * 1000) })}</span>
              {mayRemove(team.role, invite.role) && <Button disabled={busy} onClick={() => void run(async () => {
                await teamApi.cancelInvite(workspace, invite.id);
                await refresh();
              })}>{t("team.cancelInvite")}</Button>}
            </div>)}
          </>}
        </TeamSection>
        {!locked && <TeamSection title={t("team.encryptedVault")}>
          {dataError ? <Refusal className="!basis-auto">{errorText(dataError)}</Refusal> : null}
          {devices && <>
            <label className="flex flex-col gap-1">{t("team.ownFingerprint")}<TextField value={devices.fingerprint} readOnly /></label>
            <form onSubmit={submit(async () => {
              await teamApi.approve(workspace, recipient, fingerprint);
              setRecipient("");
              setFingerprint("");
              await refresh();
            })} className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-0 flex-col gap-1">{t("team.device")}
                <select className="team-select" value={recipient} onChange={(event) => { setRecipient(event.target.value); setFingerprint(""); }} disabled={busy}>
                  <option value="">{t("team.chooseDevice")}</option>
                  {devices.items.filter((item) => !item.approved && item.id !== devices.own).map((item) => (
                    <option key={item.id} value={item.id}>{item.email} · {item.fingerprint.slice(0, 10)}</option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-0 flex-col gap-1">{t("team.verifiedFingerprint")}
                <TextField value={fingerprint} onChange={(event) => setFingerprint(event.target.value)} maxLength={55} disabled={busy || !recipient} />
              </label>
              <Button type="submit" disabled={busy || !recipient || fingerprint.trim().length !== 43}>{t("team.approve")}</Button>
            </form>
          </>}
          {data && <>
            {data.rotation_required && <Button className="self-start" disabled={busy} onClick={() => void run(async () => {
              await teamApi.rotate(workspace);
              await refresh();
            })}>{t("team.rotate")}</Button>}
            <form onSubmit={(event) => {
              event.preventDefault();
              const [kind, id] = record.split(":") as [RecordKind, Id];
              if (!id) return;
              setConfirm({
                title: t("team.share"), label: t("team.share"), description: t("team.shareConfirm"),
                action: async () => { await teamApi.share(workspace, kind, id); setRecord(""); await refresh(); },
              });
            }} className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-0 flex-col gap-1">{t("team.personalRecord")}
                <select className="team-select" value={record} onChange={(event) => setRecord(event.target.value)} disabled={busy}>
                  <option value="">{t("team.chooseRecord")}</option>
                  <optgroup label={t("team.kinds.host")}>{vault.hosts.map((host) => <option value={`host:${host.id}`} key={host.id}>{host.label}</option>)}</optgroup>
                  <optgroup label={t("team.kinds.key")}>{vault.keys.map((key) => <option value={`key:${key.id}`} key={key.id}>{key.name}</option>)}</optgroup>
                  <optgroup label={t("team.kinds.snippet")}>{vault.snippets.map((snippet) => <option value={`snippet:${snippet.id}`} key={snippet.id}>{snippet.name}</option>)}</optgroup>
                </select>
              </label>
              <Button type="submit" disabled={busy || !record}>{t("team.share")}</Button>
            </form>
            {!data.summary.entries.length && <p>{t("team.emptyVault")}</p>}
            {data.summary.entries.map((entry) => <div key={entry.id} className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 break-all">
                <p>{t(`team.kinds.${entry.kind}`)} · {entry.name}</p>
                <p className="text-ink2" title={t("team.editorSource")}>{t("team.modifiedBy", { name: changedBy(entry, members) ?? t("team.unknownMember") })}</p>
                {entry.script !== null && <details><summary>{t("team.showSnippet")}</summary><pre className="whitespace-pre-wrap">{entry.script}</pre></details>}
              </div>
              <Button disabled={busy} onClick={() => setConfirm({
                title: t("team.removeRecord"), label: t("team.remove"), description: t("team.removeRecordConfirm", { name: entry.name }),
                action: async () => { await teamApi.removeRecord(workspace, entry.id); await refresh(); },
              })}>{t("team.remove")}</Button>
            </div>)}
          </>}
        </TeamSection>}
        {manage && <TeamSection title={t("team.audit")}>
          {audit?.items.map((event) => <p key={event.id} className="break-all">
            {date(event.occurred_at)} · {t(`team.auditEvents.${event.action}`)} · {members.find((member) => member.account_id === event.actor_id)?.email ?? event.actor_id}
          </p>)}
          {audit?.items.length === 0 && <p>{t("team.noAudit")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void run(async () => setAudit(await teamApi.audit(workspace, null)))}>{t("team.loadAudit")}</Button>
            {audit?.next_cursor && <Button disabled={busy} onClick={() => void run(async () => {
              const next = await teamApi.audit(workspace, audit.next_cursor);
              setAudit({ items: [...audit.items, ...next.items], next_cursor: next.next_cursor });
            })}>{t("team.moreAudit")}</Button>}
          </div>
        </TeamSection>}
      </>}
      {confirm && <Confirm
        title={confirm.title}
        confirm={confirm.label}
        onClose={() => setConfirm(null)}
        onConfirm={() => run(confirm.action)}
      >{confirm.description}</Confirm>}
    </div>
  );
}
