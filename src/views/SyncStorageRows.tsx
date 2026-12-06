// Settings › Sync, while sync is off: which storage it would go to, and what
// that storage needs. A folder of a cloud drive, a folder on a WebDAV server,
// a bucket of S3 (or MinIO, R2, B2…), or a branch of a Git repository on this
// device or on a saved SSH host. A password or secret key typed here goes to
// the core with the storage when sync is turned on, and the core keeps it in
// the vault (`sshterm_core::sync::transport::Storage`).

import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Popup, Segmented, TextField } from "../components/ui";
import { type CloudFolder, type SyncStorage, type SyncStorageKind, api } from "../lib/api";
import { isPhone } from "../lib/platform";
import { useStore } from "../lib/store";
import { Note, Row } from "./SettingsWindow";

const KINDS: SyncStorageKind[] = ["folder", "webdav", "s3", "git"];

/** What is typed so far, for every kind at once: switching kinds keeps it. */
export interface StorageDraft {
  kind: SyncStorageKind;
  path: string;
  url: string;
  username: string;
  password: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  accessKey: string;
  secretKey: string;
  repo: string;
  host: string;
  branch: string;
}

/** The draft for a storage written down earlier (without its secret), or an empty one. */
export function draftOf(storage: SyncStorage | null | undefined): StorageDraft {
  const draft: StorageDraft = {
    kind: storage?.kind ?? "folder",
    path: "",
    url: "",
    username: "",
    password: "",
    endpoint: "",
    region: "",
    bucket: "",
    prefix: "",
    accessKey: "",
    secretKey: "",
    repo: "",
    host: "",
    branch: "",
  };
  switch (storage?.kind) {
    case "folder":
      return { ...draft, path: storage.path };
    case "webdav":
      return { ...draft, url: storage.url, username: storage.username };
    case "s3":
      return { ...draft, endpoint: storage.endpoint, region: storage.region, bucket: storage.bucket, prefix: storage.prefix, accessKey: storage.accessKey };
    case "git":
      return { ...draft, repo: storage.repo, host: storage.host ?? "", branch: storage.branch };
    default:
      return draft;
  }
}

/** The storage the draft names, or `null` while something it needs is missing. */
export function storageOf(draft: StorageDraft): SyncStorage | null {
  const filled = (...values: string[]) => values.every((value) => value.trim() !== "");
  switch (draft.kind) {
    case "folder":
      return filled(draft.path) ? { kind: "folder", path: draft.path.trim() } : null;
    case "webdav":
      return filled(draft.url) ? { kind: "webdav", url: draft.url.trim(), username: draft.username.trim(), password: draft.password } : null;
    case "s3":
      return filled(draft.bucket, draft.accessKey, draft.secretKey)
        ? {
            kind: "s3",
            endpoint: draft.endpoint.trim(),
            region: draft.region.trim(),
            bucket: draft.bucket.trim(),
            prefix: draft.prefix.trim(),
            accessKey: draft.accessKey.trim(),
            secretKey: draft.secretKey,
          }
        : null;
    case "git":
      return filled(draft.repo) ? { kind: "git", repo: draft.repo.trim(), host: draft.host === "" ? null : draft.host, branch: draft.branch.trim() } : null;
  }
}

export function StorageRows({ draft, onChange }: { draft: StorageDraft; onChange(draft: StorageDraft): void }) {
  const { t } = useTranslation();
  const set = (change: Partial<StorageDraft>) => onChange({ ...draft, ...change });
  return (
    <>
      <Row label={t("settings.sync.storage")}>
        <Segmented
          label={t("settings.sync.storage")}
          value={draft.kind}
          onChange={(kind) => set({ kind })}
          options={KINDS.map((kind) => ({ value: kind, label: t(`settings.sync.kind.${kind}`) }))}
        />
        <Note>{t(`settings.sync.kindNote.${draft.kind}`)}</Note>
      </Row>
      {draft.kind === "folder" && <FolderRows draft={draft} set={set} />}
      {draft.kind === "webdav" && <WebDavRows draft={draft} set={set} />}
      {draft.kind === "s3" && <S3Rows draft={draft} set={set} />}
      {draft.kind === "git" && <GitRows draft={draft} set={set} />}
    </>
  );
}

type Rows = { draft: StorageDraft; set(change: Partial<StorageDraft>): void };

function FolderRows({ draft, set }: Rows) {
  const { t } = useTranslation();
  const os = useStore((s) => s.info?.capabilities.os);
  const home = useStore((s) => s.info?.home ?? "");
  const [clouds, setClouds] = useState<CloudFolder[]>([]);
  useEffect(() => {
    api.syncCloudFolders().then(setClouds, () => setClouds([]));
  }, []);
  const phone = isPhone(os);
  const typed = draft.path.trim();
  const choose = async () => {
    const chosen = await open({ directory: true, multiple: false, title: t("settings.sync.chooseTitle"), defaultPath: typed || home || undefined });
    if (typeof chosen === "string") set({ path: chosen });
  };
  return (
    <Row label={t("settings.sync.folder")} htmlFor="sync-folder">
      <TextField
        id="sync-folder"
        mono
        className="min-w-0 flex-[1_1_240px]"
        placeholder={phone ? t("settings.sync.folderPlaceholderPhone") : t("settings.sync.folderPlaceholder")}
        value={draft.path}
        onChange={(event) => set({ path: event.target.value })}
      />
      {!phone && (
        <Button size="sm" onClick={() => void choose().catch(() => undefined)}>
          {t("settings.sync.choose")}
        </Button>
      )}
      {clouds.length > 0 && (
        <span className="flex basis-full flex-wrap items-center gap-1.5">
          <span className="text-[11px] leading-[15px] text-ink3">{t("settings.sync.found")}</span>
          {clouds.map((cloud) => (
            <Button key={cloud.path} size="sm" aria-pressed={cloud.path === typed} onClick={() => set({ path: cloud.path })}>
              {cloud.name}
            </Button>
          ))}
        </span>
      )}
      <Note>{t("settings.sync.folderNote")}</Note>
    </Row>
  );
}

/** One line of text: a label, a field, and a note under it where there is one. */
function Field({
  id,
  label,
  value,
  onChange,
  placeholder,
  note,
  secret,
  mono,
}: {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  placeholder?: string;
  note?: string;
  secret?: boolean;
  mono?: boolean;
}) {
  return (
    <Row label={label} htmlFor={id}>
      <TextField
        id={id}
        mono={mono}
        type={secret ? "password" : "text"}
        className="min-w-0 flex-[1_1_240px]"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {note && <Note>{note}</Note>}
    </Row>
  );
}

function WebDavRows({ draft, set }: Rows) {
  const { t } = useTranslation();
  return (
    <>
      <Field
        id="sync-webdav-url"
        mono
        label={t("settings.sync.webdav.url")}
        placeholder={t("settings.sync.webdav.urlPlaceholder")}
        value={draft.url}
        onChange={(url) => set({ url })}
        note={t("settings.sync.webdav.urlNote")}
      />
      <Field id="sync-webdav-user" label={t("settings.sync.webdav.username")} value={draft.username} onChange={(username) => set({ username })} />
      <Field
        id="sync-webdav-password"
        secret
        label={t("settings.sync.webdav.password")}
        value={draft.password}
        onChange={(password) => set({ password })}
        note={t("settings.sync.secretNote")}
      />
    </>
  );
}

function S3Rows({ draft, set }: Rows) {
  const { t } = useTranslation();
  return (
    <>
      <Field
        id="sync-s3-endpoint"
        mono
        label={t("settings.sync.s3.endpoint")}
        placeholder={t("settings.sync.s3.endpointPlaceholder")}
        value={draft.endpoint}
        onChange={(endpoint) => set({ endpoint })}
        note={t("settings.sync.s3.endpointNote")}
      />
      <Field id="sync-s3-region" mono label={t("settings.sync.s3.region")} placeholder="us-east-1" value={draft.region} onChange={(region) => set({ region })} />
      <Field id="sync-s3-bucket" mono label={t("settings.sync.s3.bucket")} value={draft.bucket} onChange={(bucket) => set({ bucket })} />
      <Field
        id="sync-s3-prefix"
        mono
        label={t("settings.sync.s3.prefix")}
        placeholder="elti-sync"
        value={draft.prefix}
        onChange={(prefix) => set({ prefix })}
        note={t("settings.sync.s3.prefixNote")}
      />
      <Field id="sync-s3-access" mono label={t("settings.sync.s3.accessKey")} value={draft.accessKey} onChange={(accessKey) => set({ accessKey })} />
      <Field
        id="sync-s3-secret"
        secret
        label={t("settings.sync.s3.secretKey")}
        value={draft.secretKey}
        onChange={(secretKey) => set({ secretKey })}
        note={t("settings.sync.secretNote")}
      />
    </>
  );
}

function GitRows({ draft, set }: Rows) {
  const { t } = useTranslation();
  const hosts = useStore((s) => s.vault.hosts);
  const sorted = [...hosts].sort((a, b) => (a.label ?? "").localeCompare(b.label ?? ""));
  const onHost = draft.host !== "";
  return (
    <>
      <Row label={t("settings.sync.git.where")} htmlFor="sync-git-host">
        <Popup id="sync-git-host" className="min-w-0 flex-[0_1_260px]" value={draft.host} onChange={(event) => set({ host: event.target.value })}>
          <option value="">{t("settings.sync.git.thisDevice")}</option>
          {sorted.map((host) => (
            <option key={host.id} value={host.id}>
              {host.label}
            </option>
          ))}
          {/* A host that is not in this vault (yet): kept as chosen. */}
          {onHost && !hosts.some((host) => host.id === draft.host) && <option value={draft.host}>{draft.host}</option>}
        </Popup>
        <Note>{t("settings.sync.git.whereNote")}</Note>
      </Row>
      <Field
        id="sync-git-repo"
        mono
        label={t("settings.sync.git.repo")}
        placeholder={onHost ? t("settings.sync.git.repoPlaceholderHost") : t("settings.sync.git.repoPlaceholder")}
        value={draft.repo}
        onChange={(repo) => set({ repo })}
        note={t("settings.sync.git.repoNote")}
      />
      <Field
        id="sync-git-branch"
        mono
        label={t("settings.sync.git.branch")}
        placeholder="elti-sync"
        value={draft.branch}
        onChange={(branch) => set({ branch })}
        note={t("settings.sync.git.branchNote")}
      />
    </>
  );
}
