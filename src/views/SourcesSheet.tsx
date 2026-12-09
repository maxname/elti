// Host Sources: the cloud accounts, clusters and inventories that hosts are
// imported from. A list of the saved sources (what each is, where it reads,
// how many hosts came from it, how its last check ended), and from a row:
// edit it, check its connection, preview its changes, forget it.
//
// Nothing is saved behind the person's back. Checking a connection saves
// neither the source nor a host. A new source is saved by Save (which checks
// first, and offers Save Anyway when the check fails) or with the import of
// its previewed hosts; previewing alone leaves it unsaved. A saved token never
// comes back from the vault: its field is empty, and empty keeps it.
//
// On a phone the sheet is a page: the list on the whole screen, a source's
// form on a page of its own with Back to the list.

import { open } from "@tauri-apps/plugin-dialog";
import { ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox, FormRow, Hint, Lamp, Para, Popup, Refusal, Sheet, SheetFooter, SheetForm, SheetQuestion, SheetTitle, Spinner, TextField, cx } from "../components/ui";
import { api, asCoreError } from "../lib/api";
import {
  type Batch,
  type LastCheck,
  type Provider,
  type SkippedGroup,
  type Source,
  type SourceDraft,
  type SourceEdit,
  type TokenFault,
  bareToken,
  destination,
  looksLikeProxmoxUser,
  phoneProviders,
  providerFields,
  providers,
  proxmoxToken,
  skipReasons,
  splitProxmoxToken,
} from "../lib/discovery";
import { errorText } from "../lib/errors";
import { formatWhen } from "../lib/format";
import { useShell } from "../lib/layout";
import { useLock } from "../lib/lock";
import { useOs } from "../lib/platform";
import { type HostSourcesRequest, useStore } from "../lib/store";

/** Host Sources, while the store says it is open. */
export function HostSources() {
  const request = useStore((s) => s.hostSources);
  const close = useStore((s) => s.closeHostSources);
  const locked = useLock((s) => s.lock?.locked ?? false);
  // A locked vault has no sources to show, and what was typed is not kept past the lock.
  useEffect(() => {
    if (locked && request) close();
  }, [locked, request, close]);
  if (!request || locked) return null;
  return <SourcesSheet request={request} close={close} />;
}

/**
 * A source's form. A Proxmox VE token is typed as Proxmox VE shows it, in two
 * parts: `tokenId` (`user@realm!name`) and, in `token`, its secret. It is kept
 * and sent as one text, `user@realm!name=secret` ([`typedToken`]).
 */
type Form = SourceDraft & { tokenId: string };

function blank(provider: Provider): Form {
  return { id: crypto.randomUUID(), name: "", provider, location: "", profile: provider === "aws" ? "default" : "", privateIp: false, periodic: false, username: "root", token: "", tokenId: "" };
}

function draftOf(source: Source): Form {
  const { id, name, provider, location, profile, privateIp, periodic, username } = source;
  // The saved secret never comes back; which token it belongs to does.
  return { id, name, provider, location, profile, privateIp, periodic, username, token: "", tokenId: source.tokenId ?? "" };
}

/**
 * The token the form holds, as it is sent; empty when none was typed, which
 * keeps the saved one. For Proxmox VE that is an empty secret beside the saved
 * token's own ID: a new ID is a new token, and needs its secret.
 */
function typedToken(form: Form, saved: Source | undefined): string {
  const secret = form.token.trim();
  if (form.provider !== "proxmox") return secret;
  const id = form.tokenId.trim();
  if (!secret && saved?.hasToken && id === (saved.tokenId ?? "")) return "";
  return id && secret ? `${id}=${secret}` : id || secret;
}

/** The form as it is sent to be checked, previewed or saved. */
function draftFrom(form: Form, saved: Source | undefined): SourceDraft {
  const { tokenId: _, ...draft } = form;
  return { ...draft, token: typedToken(form, saved) };
}

/** What a check depends on: the same fields checked again would end the same. */
function connection(form: Form): string {
  return JSON.stringify([form.provider, form.location.trim(), form.profile.trim(), form.token, form.tokenId.trim(), form.privateIp]);
}

/** The first thing a form still needs before it can be checked or saved. */
type Need = "name" | "user" | "token" | "tokenId" | "tokenSecret" | "tokenAddress" | "file" | "regions" | "endpoint" | "https" | "profile" | TokenFault;
function need(form: Form, saved: Source | undefined): Need | null {
  const fields = providerFields[form.provider];
  if (!form.name.trim()) return "name";
  if (!form.username.trim()) return "user";
  if (fields.profile && !form.profile.trim()) return "profile";
  if (fields.location !== "none" && !form.location.trim()) return fields.location;
  if (fields.location === "endpoint" && !/^https:\/\/[^/\s]/i.test(form.location.trim())) return "https";
  if (!fields.token) return null;
  const token = typedToken(form, saved);
  if (form.provider !== "proxmox") return !token && !saved?.hasToken ? "token" : null;
  // Nothing typed and a token saved: it stays, whatever it is.
  if (!token) return saved?.hasToken ? null : "tokenId";
  const parsed = proxmoxToken(token);
  if (!("fault" in parsed)) return null;
  // The ID is whole and only the secret's field is empty: say that, not what a pasted token would lack.
  return parsed.fault === "discoveryTokenNoSecret" && !form.token.trim() ? "tokenSecret" : parsed.fault;
}
const isFault = (missing: Need): missing is TokenFault => missing.startsWith("discoveryToken");

type Check =
  | { state: "running"; attempt: string; saving: boolean }
  | { state: "ok"; hosts: number; skipped: SkippedGroup[]; of: string }
  | { state: "failed"; error: string; of: string; saving: boolean };
type View = { kind: "list" } | { kind: "edit" } | { kind: "review"; id: string; name: string; batch: Batch; unsaved: boolean };
/** A row's check or preview under way. */
interface Running {
  id: string;
  attempt: string;
  what: "check" | "preview";
}

const isCancelled = (error: unknown) => asCoreError(error).code === "discoveryCancelled";

export function SourcesSheet({ request, close }: { request: HostSourcesRequest; close(): void }) {
  const { t } = useTranslation();
  const mobile = useStore((s) => !!s.info?.capabilities.mobile);
  const phone = useShell(useOs()) === "phone";
  const offered = useMemo(() => (mobile ? providers.filter((p) => phoneProviders.includes(p)) : [...providers]), [mobile]);

  const [sources, setSources] = useState<Source[] | null>(null);
  const [view, setView] = useState<View>({ kind: "list" });
  const [error, setError] = useState("");
  const [marked, setMarked] = useState<string | null>(request.source ?? null);
  const [running, setRunning] = useState<Running | null>(null);
  /** How a row's check just ended, shown at once; the saved result follows with the list. */
  const [fresh, setFresh] = useState<Record<string, LastCheck>>({});
  const [forgetting, setForgetting] = useState<Source | null>(null);

  // The form of the source being added or edited.
  const [form, setForm] = useState<Form>(() => blank(offered[0]));
  const [initial, setInitial] = useState<Form>(form);
  const [editing, setEditing] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [profiles, setProfiles] = useState<string[]>([]);
  /** The new address the person allowed the saved token to be sent to; another address asks again. */
  const [allowedFor, setAllowedFor] = useState<string | null>(null);

  // What is chosen in a preview.
  const [selected, setSelected] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const [page, setPage] = useState(0);

  // A check that ends after the sheet has moved on says nothing.
  const alive = useRef(true);
  const current = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (current.current) void api.sourceCheckCancel(current.current).catch(() => {});
    };
  }, []);
  /** Starts something that can be stopped; null when it was stopped or overtaken. */
  const attempt = async <T,>(run: (id: string) => Promise<T>): Promise<{ ok: T } | { error: unknown } | null> => {
    const id = crypto.randomUUID();
    current.current = id;
    try {
      const ok = await run(id);
      return alive.current && current.current === id ? { ok } : null;
    } catch (failure) {
      return alive.current && current.current === id && !isCancelled(failure) ? { error: failure } : null;
    } finally {
      if (current.current === id) current.current = null;
    }
  };
  const stop = () => {
    const id = current.current;
    current.current = null;
    if (id) void api.sourceCheckCancel(id).catch(() => {});
    setRunning(null);
    setCheck((now) => (now?.state === "running" ? null : now));
  };

  const load = useCallback(async () => {
    try {
      const list = await api.discoverySources();
      if (!alive.current) return null;
      setSources(list);
      setFresh({});
      return list;
    } catch (failure) {
      if (alive.current) {
        setSources((old) => old ?? []);
        setError(errorText(failure));
      }
      return null;
    }
  }, []);

  const showReview = (id: string, name: string, batch: Batch, unsaved: boolean) => {
    setSelected(batch.preview.rows.filter((r) => r.status !== "duplicate").map((r) => r.host.key));
    setRemove([]);
    setPage(0);
    setError("");
    setView({ kind: "review", id, name, batch, unsaved });
  };

  const previewSaved = async (source: Source) => {
    setError("");
    setMarked(source.id);
    const done = await attempt((id) => {
      setRunning({ id: source.id, attempt: id, what: "preview" });
      return api.sourcePreview(source.id, id);
    });
    if (!done) return;
    setRunning(null);
    if ("ok" in done) showReview(source.id, source.name, done.ok, false);
    else setFresh((old) => ({ ...old, [source.id]: failed(done.error) }));
    void load();
  };

  // Opened on a source's changes (the notice of a periodic check): go on to them.
  const opened = useRef(false);
  useEffect(() => {
    void load().then((list) => {
      if (opened.current || !list) return;
      opened.current = true;
      const source = list.find((s) => s.id === request.source);
      if (source && request.review) void previewSaved(source);
    });
    // Once, when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The source picked out comes into view.
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (view.kind !== "list" || !marked || !sources) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>("[data-source]") ?? [])].find((node) => node.dataset.source === marked);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [view.kind, marked, sources]);

  const saved = sources?.find((s) => s.id === editing);
  const fields = providerFields[form.provider];
  // A saved token goes only where it was saved for. At another address, with no new token typed, the person says whether it may.
  const typed = typedToken(form, saved);
  const moved = !!saved?.hasToken && fields.token && !typed && destination(form.location) !== destination(saved.location);
  const sendSaved = moved && allowedFor === destination(form.location);
  const missing = need(form, saved) ?? (moved && !sendSaved ? "tokenAddress" : null);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const key = connection(form) + (sendSaved ? "+saved" : "");
  /** Whether saving should first see that the source answers: a new source, or new connection details. */
  const unproven = !saved || key !== connection(initial);
  const proven = check?.state === "ok" && check.of === key;
  const refused = check?.state === "failed" && check.of === key && check.saving;

  // A Proxmox VE user (root@pam) typed where the SSH user goes, while the token still lacks its own: the two were taken for each other.
  const confused = form.provider === "proxmox" && looksLikeProxmoxUser(form.username) && (!form.tokenId.includes("!") || /@(pam|pve)$/i.test(form.username.trim()));

  const patch = (value: Partial<Form>) => {
    setForm((old) => ({ ...old, ...value }));
    setError("");
  };

  const startEdit = (source: Source | null) => {
    stop();
    const start = source ? draftOf(source) : blank(offered[0]);
    setForm(start);
    setInitial(start);
    setEditing(source?.id ?? null);
    setAllowedFor(null);
    setCheck(null);
    setError("");
    setView({ kind: "edit" });
    if (start.provider === "aws") loadProfiles();
  };
  const loadProfiles = () =>
    void api
      .awsProfiles()
      .then((names) => alive.current && setProfiles(names))
      .catch(() => {});

  const backToList = (mark?: string) => {
    stop();
    setError("");
    setCheck(null);
    if (mark) setMarked(mark);
    setView({ kind: "list" });
  };

  /** Asks the form's source for its hosts. Saves nothing. */
  const runCheck = async (saving: boolean): Promise<boolean> => {
    const of = key;
    setError("");
    const done = await attempt((id) => {
      setCheck({ state: "running", attempt: id, saving });
      return api.sourceCheck(id, saved?.id ?? null, draftFrom(form, saved), sendSaved);
    });
    if (!done) return false;
    if ("ok" in done) {
      setCheck({ state: "ok", hosts: done.ok.hosts, skipped: done.ok.skipped ?? [], of });
      return true;
    }
    setCheck({ state: "failed", error: errorText(done.error), of, saving });
    return false;
  };

  const persist = async () => {
    setBusy(true);
    setError("");
    try {
      if (saved) {
        const { name, location, username, profile, privateIp, periodic } = form;
        const token = typed;
        const edit: SourceEdit = { name: name.trim(), location: location.trim(), username: username.trim(), profile: profile.trim(), privateIp, periodic };
        // An empty field keeps the saved token: nothing is sent for it.
        if (token) edit.token = token;
        else if (sendSaved) edit.sendSavedToken = true;
        await api.sourceUpdate(saved.id, edit);
      } else {
        await api.sourceSave({ ...draftFrom(form, saved), name: form.name.trim(), location: form.location.trim(), username: form.username.trim(), profile: form.profile.trim() });
      }
      if (!alive.current) return;
      await load();
      // The hosts' inspector names the source.
      void useStore.getState().refreshVault();
      backToList(form.id);
    } catch (failure) {
      if (alive.current) setError(errorText(failure));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** Save: straight away when the connection is known to work or was not touched; otherwise after a check, or anyway once it has failed. */
  const save = async () => {
    if (missing || busy || check?.state === "running") return;
    if (unproven && !proven && !refused && !(await runCheck(true))) return;
    await persist();
  };

  const previewDraft = async () => {
    if (missing) return;
    setError("");
    const of = key;
    const done = await attempt((id) => {
      setCheck({ state: "running", attempt: id, saving: false });
      return api.sourcePreviewDraft(draftFrom(form, saved), id);
    });
    if (!done) return;
    if ("ok" in done) {
      setCheck({ state: "ok", hosts: done.ok.preview.rows.length, skipped: done.ok.skipped ?? [], of });
      showReview(form.id, form.name.trim(), done.ok, true);
    } else setCheck({ state: "failed", error: errorText(done.error), of, saving: false });
  };

  const checkSaved = async (source: Source) => {
    setError("");
    setMarked(source.id);
    const done = await attempt((id) => {
      setRunning({ id: source.id, attempt: id, what: "check" });
      return api.sourceCheck(id, source.id, null);
    });
    if (!done) return;
    setRunning(null);
    setFresh((old) => ({ ...old, [source.id]: "ok" in done ? { at: Date.now(), hosts: done.ok.hosts, error: null, skipped: done.ok.skipped } : failed(done.error) }));
    void load();
  };

  const importChosen = async () => {
    if (view.kind !== "review" || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.sourceApply(view.id, view.batch.nonce, selected, remove);
      await useStore.getState().refreshVault();
      if (!alive.current) return;
      await load();
      backToList(view.id);
    } catch (failure) {
      if (alive.current) setError(errorText(failure));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const forget = async (source: Source, removeHosts: boolean) => {
    setError("");
    try {
      await api.sourceForget(source.id, removeHosts);
      await useStore.getState().refreshVault();
    } catch (failure) {
      if (alive.current) setError(errorText(failure));
    }
    if (alive.current) await load();
  };

  const title = view.kind === "list" ? t("hostSources.title") : view.kind === "review" ? t("hostSources.reviewTitle", { name: view.name }) : saved ? t("hostSources.editTitle", { name: saved.name }) : t("hostSources.newTitle");
  /** Leaving a page of the sheet: a form goes back to the list, a preview to where it came from. */
  const leave = () => {
    if (view.kind === "list") close();
    else if (view.kind === "review" && view.unsaved) {
      setError("");
      setView({ kind: "edit" });
    } else backToList(view.kind === "review" ? view.id : (editing ?? undefined));
  };
  const submit = () => {
    if (view.kind === "edit") void save();
    else if (view.kind === "review") void importChosen();
    else if (sources?.length === 0) startEdit(null);
  };
  const checking = check?.state === "running";

  return (
    <>
      <Sheet label={title} width={650} dirty={view.kind === "edit" && dirty} onClose={leave} onSubmit={submit}>
        {phone && view.kind !== "list" ? (
          // A page of its own: Back to the list, and its name.
          <div className="flex flex-none items-center gap-1 pt-1 pr-4 pl-1.5">
            <button type="button" className="phone-back" onClick={() => (view.kind === "edit" && dirty ? askLeave() : leave())}>
              <ChevronLeft size={24} className="-ml-1 flex-none" style={{ strokeWidth: 2.2 }} />
              <span className="truncate">{t("clientImport.back")}</span>
            </button>
            <h2 className="min-w-0 flex-1 truncate text-right text-[17px] leading-[22px] font-semibold">{title}</h2>
          </div>
        ) : (
          <SheetTitle>{title}</SheetTitle>
        )}

        {view.kind === "list" && (
          <SheetForm>
            {sources === null ? (
              <p className="flex items-center gap-2 py-6 text-[13px] text-ink3">
                <Spinner late />
                {t("hostSources.loading")}
              </p>
            ) : sources.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
                <h3 className="text-[17px] leading-[22px] font-semibold">{t("hostSources.empty.title")}</h3>
                <Para className="max-w-[420px]">{t("hostSources.empty.text")}</Para>
                <Button kind="primary" className="mt-2" data-autofocus onClick={() => startEdit(null)}>
                  {t("hostSources.add")}
                </Button>
              </div>
            ) : (
              <ul ref={list} aria-label={t("hostSources.title")} className="-mx-2 flex flex-col">
                {sources.map((source) => (
                  <SourceRow
                    key={source.id}
                    source={source}
                    last={fresh[source.id] ?? source.lastCheck ?? null}
                    marked={marked === source.id}
                    running={running?.id === source.id ? running.what : null}
                    idle={!running}
                    onEdit={() => startEdit(source)}
                    onCheck={() => void checkSaved(source)}
                    onPreview={() => void previewSaved(source)}
                    onStop={stop}
                    onForget={() => setForgetting(source)}
                  />
                ))}
              </ul>
            )}
            <Refusal>{error}</Refusal>
          </SheetForm>
        )}

        {view.kind === "edit" && (
          <SheetForm>
            <FormRow label={t("clientImport.discovery.provider")} htmlFor="source-provider">
              {saved ? (
                // The hosts it brought are known by this provider's own keys: it stays.
                <span id="source-provider" className="text-[13px] leading-6 text-ink">
                  {t(`clientImport.discovery.${form.provider}`)}
                </span>
              ) : (
                <Popup
                  id="source-provider"
                  value={form.provider}
                  disabled={checking || busy}
                  onChange={(e) => {
                    const provider = e.target.value as Provider;
                    patch({ provider, location: "", token: "", tokenId: "", profile: provider === "aws" ? "default" : "", privateIp: false });
                    setCheck(null);
                    if (provider === "aws") loadProfiles();
                  }}
                >
                  {offered.map((p) => (
                    <option key={p} value={p}>
                      {t(`clientImport.discovery.${p}`)}
                    </option>
                  ))}
                </Popup>
              )}
            </FormRow>
            <FormRow label={t("clientImport.name")} htmlFor="source-name">
              <TextField id="source-name" value={form.name} maxLength={128} data-autofocus onChange={(e) => patch({ name: e.target.value })} />
            </FormRow>
            {fields.profile && (
              <FormRow top label={t("clientImport.discovery.profile")} htmlFor="source-profile">
                <TextField id="source-profile" list="source-aws-profiles" value={form.profile} maxLength={128} onChange={(e) => patch({ profile: e.target.value })} />
                <datalist id="source-aws-profiles">
                  {profiles.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </datalist>
                <Hint>{t("hostSources.profileHint")}</Hint>
              </FormRow>
            )}
            {fields.location === "file" && (
              <FormRow label={t("hostSources.inventory")} htmlFor="source-location">
                <TextField id="source-location" mono value={form.location} spellCheck={false} onChange={(e) => patch({ location: e.target.value })} />
                <Button
                  onClick={() =>
                    void open({ multiple: false })
                      .then((path) => typeof path === "string" && patch({ location: path }))
                      .catch((failure) => setError(errorText(failure)))
                  }
                >
                  {t("hostSources.chooseFile")}
                </Button>
              </FormRow>
            )}
            {(fields.location === "regions" || fields.location === "endpoint") && (
              <FormRow label={t(fields.location === "regions" ? "clientImport.discovery.regions" : "clientImport.discovery.endpoint")} htmlFor="source-location">
                <TextField
                  id="source-location"
                  mono
                  value={form.location}
                  spellCheck={false}
                  autoCapitalize="off"
                  placeholder={fields.location === "endpoint" ? "https://pve.example.com:8006" : "eu-central-1, us-east-1"}
                  onChange={(e) => patch({ location: e.target.value })}
                />
                {saved && fields.location === "endpoint" && destination(form.location) !== destination(initial.location) && <Hint>{t("hostSources.addressKeepsHosts")}</Hint>}
              </FormRow>
            )}
            {fields.token && form.provider === "proxmox" && (
              // As Proxmox VE shows a token: its ID, then its secret. A whole token pasted into either field is taken apart.
              <FormRow label={t("hostSources.tokenId")} htmlFor="source-token-id">
                <TextField
                  id="source-token-id"
                  mono
                  value={form.tokenId}
                  maxLength={1024}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  placeholder="root@pam!elti"
                  onChange={(e) => {
                    const whole = splitProxmoxToken(e.target.value);
                    patch(whole ? { tokenId: whole.id, ...(whole.secret ? { token: whole.secret } : {}) } : { tokenId: bareToken(e.target.value) });
                  }}
                />
              </FormRow>
            )}
            {fields.token && (
              <FormRow top label={t(form.provider === "proxmox" ? "hostSources.tokenSecret" : "clientImport.discovery.token")} htmlFor="source-token">
                <TextField
                  id="source-token"
                  type="password"
                  autoComplete="off"
                  value={form.token}
                  maxLength={4096}
                  placeholder={saved?.hasToken && !moved ? t("hostSources.tokenKeep") : form.provider === "proxmox" ? "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" : undefined}
                  onChange={(e) => {
                    const whole = form.provider === "proxmox" ? splitProxmoxToken(e.target.value) : null;
                    patch(whole ? { tokenId: whole.id, token: whole.secret } : { token: form.provider === "proxmox" ? bareToken(e.target.value) : e.target.value });
                  }}
                />
                {form.provider !== "ansible" && form.provider !== "aws" && form.provider !== "tailscale" && <Hint>{t(`hostSources.tokenHint.${form.provider}`)}</Hint>}
                {saved?.hasToken && !moved && <Hint>{t("hostSources.tokenSaved")}</Hint>}
                {moved && (
                  <div role="group" aria-label={t("hostSources.tokenMoved")} className="flex basis-full flex-col gap-1.5 pt-0.5">
                    <p className="text-[12px] leading-4 text-warn">{t("hostSources.tokenMoved")}</p>
                    <Checkbox
                      label={t("hostSources.tokenSend", { address: destination(form.location) })}
                      checked={sendSaved}
                      disabled={checking || busy}
                      onChange={(on) => {
                        setAllowedFor(on ? destination(form.location) : null);
                        setError("");
                      }}
                    />
                  </div>
                )}
              </FormRow>
            )}
            <FormRow top label={t("hostSources.sshUser")} htmlFor="source-user">
              <TextField id="source-user" mono value={form.username} maxLength={512} spellCheck={false} autoCapitalize="off" onChange={(e) => patch({ username: e.target.value })} />
              {confused ? <p className="basis-full text-[12px] leading-4 break-words text-warn">{t("hostSources.sshUserProxmox", { user: form.username.trim() })}</p> : <Hint>{t("hostSources.sshUserHint")}</Hint>}
            </FormRow>
            {fields.privateIp && <Checkbox label={t("clientImport.discovery.private")} checked={form.privateIp} onChange={(privateIp) => patch({ privateIp })} />}
            <Checkbox label={t("clientImport.discovery.periodic")} checked={form.periodic} onChange={(periodic) => patch({ periodic })} />

            <div aria-live="polite" className="flex min-h-5 flex-col gap-1.5">
              {checking && (
                <p className="flex items-center gap-2 text-[12px] leading-4 text-ink2">
                  <Spinner />
                  {t("hostSources.checking")}
                </p>
              )}
              {check?.state === "ok" && check.of === key && (
                <p className="flex items-center gap-2 text-[12px] leading-4 text-good">
                  <Lamp tone="good" />
                  {t("hostSources.seen", { count: check.hosts })}
                </p>
              )}
              {check?.state === "ok" && check.of === key && <SkippedGuests groups={check.skipped} />}
              {check?.state === "ok" && check.of === key && form.provider === "proxmox" && check.hosts === 0 && !check.skipped.length && <Hint>{t("hostSources.noGuestsProxmox")}</Hint>}
              {check?.state === "failed" && check.of === key && <Refusal>{check.error}</Refusal>}
              {refused && <Hint>{t("hostSources.saveAnywayHint")}</Hint>}
              {/* What a token lacks is the one thing to put right: said as loudly as a caution, not as a note. */}
              {!checking && missing && isFault(missing) && dirty && <p className="text-[12px] leading-4 break-words text-warn">{t(`errors.${missing}`)}</p>}
              {!checking && missing && missing !== "tokenAddress" && !isFault(missing) && dirty && <Hint>{t(`hostSources.need.${missing}`)}</Hint>}
              <Refusal>{error}</Refusal>
            </div>
          </SheetForm>
        )}

        {view.kind === "review" && (
          <SheetForm>
            {view.unsaved && <Hint>{t("hostSources.unsavedNote")}</Hint>}
            {!!view.batch.skipped?.length && (
              <div className="flex flex-col gap-1">
                <SkippedGuests groups={view.batch.skipped} />
                <Hint>{t("hostSources.skippedKept")}</Hint>
              </div>
            )}
            {view.batch.preview.rows.length === 0 && view.batch.preview.vanished.length === 0 ? (
              <Para>{t("hostSources.noHosts")}</Para>
            ) : (
              <>
                <Para>{t("clientImport.discovery.review")}</Para>
                <div className="flex flex-col gap-1">
                  {view.batch.preview.rows.slice(page * 100, page * 100 + 100).map(({ host, status }) => (
                    <Checkbox
                      key={host.key}
                      label={`${host.name} · ${host.username}@${host.address}:${host.port} · ${t(`clientImport.discovery.${status}`)}`}
                      checked={selected.includes(host.key)}
                      disabled={status === "duplicate" || busy}
                      onChange={(on) => setSelected((old) => (on ? [...old, host.key] : old.filter((k) => k !== host.key)))}
                    />
                  ))}
                  {view.batch.preview.rows.length > 100 && (
                    <div className="flex items-center gap-2 py-1">
                      <Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>
                        {t("clientImport.previous")}
                      </Button>
                      <Button size="sm" disabled={(page + 1) * 100 >= view.batch.preview.rows.length} onClick={() => setPage(page + 1)}>
                        {t("clientImport.next")}
                      </Button>
                      <span className="tnum text-[11px] text-ink3">{t("clientImport.page", { page: page + 1, total: Math.ceil(view.batch.preview.rows.length / 100) })}</span>
                    </div>
                  )}
                  {view.batch.preview.vanished.map(([id, name]) => (
                    <Checkbox
                      key={id}
                      checked={remove.includes(id)}
                      disabled={busy}
                      label={t("clientImport.discovery.remove", { name })}
                      onChange={(on) => setRemove((old) => (on ? [...old, id] : old.filter((k) => k !== id)))}
                    />
                  ))}
                </div>
              </>
            )}
            <Refusal>{error}</Refusal>
          </SheetForm>
        )}

        {view.kind === "list" && (
          <SheetFooter>
            <Button keys="esc" onClick={close}>
              {t("common.done")}
            </Button>
            {!!sources?.length && (
              <Button kind="primary" onClick={() => startEdit(null)}>
                {t("hostSources.add")}
              </Button>
            )}
          </SheetFooter>
        )}
        {view.kind === "edit" && (
          <SheetFooter>
            {!phone && (
              <Button keys="esc" onClick={() => (dirty ? askLeave() : leave())}>
                {t("clientImport.back")}
              </Button>
            )}
            {checking ? (
              <Button onClick={stop}>{t("hostSources.stop")}</Button>
            ) : (
              <Button disabled={!!missing || busy} onClick={() => void runCheck(false)}>
                {t("hostSources.checkConnection")}
              </Button>
            )}
            {!saved && (
              <Button disabled={!!missing || busy || checking} onClick={() => void previewDraft()}>
                {t("clientImport.discovery.refresh")}
              </Button>
            )}
            <Button kind="primary" type="submit" keys="↵" disabled={!!missing || busy || checking || (!!saved && !dirty)}>
              {refused ? t("hostSources.saveAnyway") : t("common.save")}
            </Button>
          </SheetFooter>
        )}
        {view.kind === "review" && (
          <SheetFooter>
            {!phone && (
              <Button keys="esc" onClick={leave}>
                {t("clientImport.back")}
              </Button>
            )}
            <Button kind="primary" type="submit" keys="↵" disabled={busy || (!selected.length && !remove.length)}>
              {view.unsaved ? t("hostSources.saveAndImport") : t("importConfig.import")}
            </Button>
          </SheetFooter>
        )}
      </Sheet>

      {forgetting && <ForgetQuestion source={forgetting} onForget={(removeHosts) => forget(forgetting, removeHosts)} onClose={() => setForgetting(null)} />}
    </>
  );

  /** Back from a form with changes: the sheet's own question (Discard changes?), as Escape asks it. */
  function askLeave() {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  }
}

function failed(error: unknown): LastCheck {
  const core = asCoreError(error);
  return { at: Date.now(), hosts: null, error: core.code, args: core.args };
}

/**
 * The guests a source has but could not show, a line for each reason: how
 * many, and the first of them by name. The look itself went well, so it is a
 * caution beside its result, not an error in its place.
 */
function SkippedGuests({ groups }: { groups: SkippedGroup[] | undefined }) {
  const { t } = useTranslation();
  if (!groups?.length) return null;
  return (
    <ul data-skipped className="flex min-w-0 flex-col gap-0.5 text-[12px] leading-4 text-warn">
      {groups.map((group) => {
        const named = group.names.join(", ");
        const rest = group.count - group.names.length;
        const names = rest > 0 ? t("hostSources.skipped.more", { names: named, count: rest }) : named;
        // A reason a newer core knows and this one does not is still a guest that could not be read.
        const reason = skipReasons.includes(group.reason) ? group.reason : "unavailable";
        return (
          <li key={group.reason} className="selectable min-w-0 break-words">
            {t(`hostSources.skipped.${reason}`, { count: group.count, names })}
          </li>
        );
      })}
    </ul>
  );
}

/** Where a source reads its hosts: the address, the inventory's path, the profile and regions. */
function SourcePlace({ source }: { source: Source }) {
  const { t } = useTranslation();
  const place =
    source.provider === "aws"
      ? `${source.profile} · ${source.location}`
      : source.provider === "hetzner"
        ? "api.hetzner.cloud"
        : source.provider === "digitalOcean"
          ? "api.digitalocean.com"
          : source.provider === "tailscale"
            ? null
            : source.location;
  if (place === null) return <span className="truncate text-[12px] leading-4 text-ink2">{t("hostSources.thisDevice")}</span>;
  return (
    <span data-clip className="selectable max-w-full truncate font-mono text-[11.5px] leading-4 text-ink2" title={place}>
      {place}
    </span>
  );
}

function SourceRow({
  source,
  last,
  marked,
  running,
  idle,
  onEdit,
  onCheck,
  onPreview,
  onStop,
  onForget,
}: {
  source: Source;
  last: LastCheck | null;
  marked: boolean;
  running: "check" | "preview" | null;
  /** Nothing is being checked: one look at a time. */
  idle: boolean;
  onEdit(): void;
  onCheck(): void;
  onPreview(): void;
  onStop(): void;
  onForget(): void;
}) {
  const { t } = useTranslation();
  const hosts = source.hosts ?? 0;
  const tone = running ? "warn" : !last ? "off" : last.error ? "bad" : "good";
  return (
    <li
      data-source={source.id}
      aria-label={source.name}
      aria-current={marked || undefined}
      className={cx("flex flex-col gap-1 rounded-[6px] border-t border-(--color-hair) px-2 py-2.5 first:border-t-0", marked && "bg-(--color-idle)")}
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <span data-clip className="min-w-0 flex-1 truncate text-[13px] leading-4 font-semibold" title={source.name}>
          {source.name}
        </span>
        <span className="flex-none text-[12px] leading-4 text-ink2">{t(`clientImport.discovery.${source.provider}`)}</span>
      </div>
      {/* Side by side in a sheet; one under the other where a phone has no room for both. */}
      <div className="flex min-w-0 items-baseline gap-x-2 gap-y-1 max-[599px]:flex-col">
        <SourcePlace source={source} />
        <span className="flex-1 max-[599px]:hidden" />
        <span className="tnum flex-none text-[12px] leading-4 text-ink3">{hosts > 0 ? t("hostSources.imported", { count: hosts }) : t("hostSources.importedNone")}</span>
      </div>
      <p data-status className={cx("flex min-w-0 items-baseline gap-1.5 text-[12px] leading-4", running ? "text-ink2" : !last ? "text-ink3" : last.error ? "text-bad" : "text-ink2")}>
        <span className="flex-none self-center">
          <Lamp tone={tone} hollow={!!running} />
        </span>
        {running ? (
          <span>{t(running === "check" ? "hostSources.checking" : "hostSources.reading")}</span>
        ) : !last ? (
          <span>{t("hostSources.neverChecked")}</span>
        ) : (
          <>
            <span className="selectable min-w-0 break-words">
              {last.error
                ? errorText({ code: last.error, args: last.args ?? {}, message: last.error })
                : t("hostSources.seen", { count: last.hosts ?? 0 })}
            </span>
            <span className="flex-none whitespace-nowrap text-ink3">· {formatWhen(last.at)}</span>
          </>
        )}
      </p>
      {!running && !last?.error && <SkippedGuests groups={last?.skipped} />}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <Button size="sm" disabled={!idle} onClick={onEdit}>
          {t("hostSources.edit")}
        </Button>
        {running === "check" ? (
          <Button size="sm" onClick={onStop}>
            {t("hostSources.stop")}
          </Button>
        ) : (
          <Button size="sm" disabled={!idle} onClick={onCheck}>
            {t("hostSources.check")}
          </Button>
        )}
        {running === "preview" ? (
          <Button size="sm" onClick={onStop}>
            {t("hostSources.stop")}
          </Button>
        ) : (
          <Button size="sm" disabled={!idle} onClick={onPreview}>
            {t("clientImport.discovery.refresh")}
          </Button>
        )}
        <span className="flex-1" />
        <Button size="sm" kind="danger" disabled={!idle} onClick={onForget}>
          {t("hostSources.forget")}
        </Button>
      </div>
    </li>
  );
}

/** Forgetting a source: its hosts stay in the vault, or go with it. The safe way out is the default. */
function ForgetQuestion({ source, onForget, onClose }: { source: Source; onForget(removeHosts: boolean): Promise<void>; onClose(): void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const hosts = source.hosts ?? 0;
  const run = async (removeHosts: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await onForget(removeHosts);
    } finally {
      onClose();
    }
  };
  const title = t("hostSources.forgetTitle", { name: source.name });
  return (
    <Sheet label={title} width={520} discardFreely onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={null} title={title}>
        <Para>{hosts > 0 ? t("hostSources.forgetText", { count: hosts }) : t("hostSources.forgetTextNone")}</Para>
      </SheetQuestion>
      <SheetFooter
        danger={
          hosts > 0 ? (
            <Button kind="danger" size="lg" disabled={busy} onClick={() => void run(true)}>
              {t("hostSources.forgetRemove")}
            </Button>
          ) : (
            <Button kind="danger" size="lg" disabled={busy} onClick={() => void run(false)}>
              {t("hostSources.forgetConfirm")}
            </Button>
          )
        }
      >
        {hosts > 0 && (
          <Button size="lg" disabled={busy} onClick={() => void run(false)}>
            {t("hostSources.forgetKeep")}
          </Button>
        )}
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.cancel")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
