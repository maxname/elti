// SSH keys, kept in the vault or read from their files: a table, and the selected key with its public half on the right.

import { open, save } from "@tauri-apps/plugin-dialog";
import { FileKey, KeyRound, PanelRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panes, SearchField, StatusRow, Title, TitleTools, VaultNote } from "../components/chrome";
import {
  AddRemove,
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
  useInspector,
} from "../components/panes";
import {
  Button,
  Checkbox,
  Confirm,
  FormRow,
  Hint,
  HostMark,
  Popup,
  Refusal,
  Segmented,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetRule,
  SheetTitle,
  TextArea,
  TextField,
  TextPrompt,
  ToolButton,
} from "../components/ui";
import { type Host, type Id, type KeyKind, type SshKey, api, errorMessage } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatAlgorithm, formatDate, hostTarget, joinPath, shortFingerprint, tildePath } from "../lib/format";
import { actionLabel } from "../lib/errors";
import { type MenuAction, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { sentences, t } from "../lib/i18n";
import { useContextMenu } from "../components/ContextMenu";
import { type SortKeys, type SortOrder, sortRows, useTableSort } from "../lib/sort";
import { mutate, notifyError, useStore } from "../lib/store";
import { CertificateDetails, CertificateSheet, Enrollment } from "./ModernKeys";
import { installOnHosts, installSummary } from "./newKey";
import { PhoneEmpty, PhoneListPage, PhoneRow, usePhonePage } from "./phone/parts";

const COLUMNS = {
  name: { label: "keys.columns.name", flex: "1 1 180px" },
  type: { label: "keys.columns.type", width: 110 },
  fingerprint: { label: "keys.columns.fingerprint", flex: "1.5 1 230px" },
  keptIn: { label: "keys.columns.keptIn", flex: "0.8 1 120px" },
  used: { label: "keys.columns.used", width: 86, widths: { ru: 94 }, align: "right" },
} satisfies Record<string, Column>;

type KeyColumn = keyof typeof COLUMNS;
const SORTABLE: KeyColumn[] = ["name", "type", "fingerprint", "keptIn", "used"];
/** Keys are listed by name until a header is clicked. */
const BY_NAME: SortOrder<KeyColumn> = { column: "name", direction: "ascending" };

/**
 * What can be done with a key: the inspector, the keys of the list, the −
 * under it and the context menu all take their actions from here.
 */
export function keyActions(
  key: SshKey,
  canInstall: boolean,
  does: Record<"install" | "copy" | "rename" | "certificate" | "export" | "remove", (key: SshKey) => void>,
): Record<"install" | "copy" | "rename" | "certificate" | "export" | "remove", MenuAction> {
  return {
    install: { id: "install", label: t("keys.installOnHost"), disabled: !canInstall, run: () => does.install(key) },
    copy: { id: "copy", label: t("keys.copyPublicKey"), keys: "↵", run: () => does.copy(key) },
    rename: { id: "rename", label: t("common.renameEllipsis"), run: () => does.rename(key) },
    certificate: { id: "certificate", label: t("modernKeys.certificate"), run: () => does.certificate(key) },
    // A key kept in the Secure Enclave never leaves it.
    export: { id: "export", label: t("keys.exportEllipsis"), disabled: key.enclave, run: () => does.export(key) },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, run: () => does.remove(key) },
  };
}

/** The context menu of a key, in the inspector's order. */
export function keyMenu(actions: ReturnType<typeof keyActions>): MenuEntry[] {
  return [actions.install, actions.copy, SEPARATOR, actions.rename, actions.certificate, actions.export, SEPARATOR, actions.remove];
}

export function KeysView() {
  const vault = useStore((s) => s.vault);
  const query = useStore((s) => s.query);
  const inspector = useInspector();
  const notify = useStore((s) => s.notify);
  const { t } = useTranslation();

  const [selected, setSelected] = useState<Id | null>(null);
  const [generating, setGenerating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [certifying, setCertifying] = useState<SshKey | null>(null);
  const [renaming, setRenaming] = useState<SshKey | null>(null);
  const [removing, setRemoving] = useState<SshKey | null>(null);
  const [installing, setInstalling] = useState<SshKey | null>(null);
  const [copied, setCopied] = useState<Id | null>(null);
  const home = useStore((s) => s.info?.home ?? null);
  const phone = usePhonePage();

  const usersOf = (key: SshKey) => vault.hosts.filter((host) => host.keyId === key.id);

  const sort = useTableSort("keys", COLUMNS, SORTABLE, BY_NAME);
  const keys = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const found = vault.keys.filter(
      (key) =>
        !needle ||
        [key.name, key.algorithm, keyType(key), key.fingerprint, key.file ?? ""].some((text) => text.toLowerCase().includes(needle)),
    );
    const by: SortKeys<KeyColumn, SshKey> = {
      name: (key) => key.name,
      type: (key) => keyType(key),
      fingerprint: (key) => key.fingerprint,
      keptIn: (key) => (key.file ? tildePath(key.file, home) : t("keys.keptInVault")),
      used: (key) => vault.hosts.filter((host) => host.keyId === key.id).length,
    };
    return sortRows(found, sort.order, by, BY_NAME);
    // `t` changes with the language, and so does the order of words.
  }, [vault, query, home, sort.order, t]);

  const ids = keys.map((key) => key.id);
  const current = keys.find((key) => key.id === selected) ?? null;
  const total = vault.keys.length;
  const signedIn = vault.hosts.filter((host) => host.keyId && vault.keys.some((key) => key.id === host.keyId)).length;

  useEffect(() => {
    if (selected && !ids.includes(selected)) setSelected(null);
  }, [selected, ids]);

  // "Copied" on the button goes back to the command after a moment.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async (key: SshKey) => {
    try {
      await navigator.clipboard.writeText(key.publicKey);
      setCopied(key.id);
      notify(t("keys.copied", { name: key.name }));
    } catch {
      notify(t("keys.notCopied"), "error");
    }
  };

  // The sheet closes first: signing in may ask about the host key or a
  // password in sheets of its own. How it went is said in the status bar.
  const install = async (key: SshKey, host: Host, signInWithIt: boolean) => {
    notify(t("keys.install.installing", { name: key.name, host: host.label }));
    try {
      const result = await api.keyInstall(key.id, host.id);
      if (signInWithIt) await api.hostSave({ ...inputOf(host), keyId: key.id });
      const values = { name: key.name, host: host.label };
      notify(
        result === "added"
          ? signInWithIt
            ? t("keys.install.addedSignIn", values)
            : t("keys.install.added", values)
          : signInWithIt
            ? t("keys.install.alreadySignIn", values)
            : t("keys.install.already", values),
      );
    } catch (error) {
      notifyError(
        error,
        { tryAgain: () => void install(key, host, signInWithIt) },
        t("keys.install.failed", { name: key.name, host: host.label, reason: errorMessage(error) }),
      );
    }
    // Signing in may have added a known host and stamped the host's last use.
    await useStore.getState().refreshVault();
  };

  // A new key goes on the hosts picked for it one after another; each may ask
  // its own questions in sheets. The status bar says how far it got, and at
  // the end which hosts it is on and which failed and why.
  const installNew = async (key: SshKey, hosts: Host[]) => {
    const outcomes = await installOnHosts(key.id, hosts, api.keyInstall, (host, index) =>
      notify(t("keys.new.progress", { name: key.name, host: host.label, index: index + 1, count: hosts.length })),
    );
    // Signing in may have added known hosts and stamped the hosts' last use.
    if (hosts.length > 0) await useStore.getState().refreshVault();
    const summary = installSummary(key.name, outcomes);
    // Trying again goes to the hosts it did not get onto.
    const missed = outcomes.filter((outcome) => !outcome.result.ok).map((outcome) => outcome.host);
    const again = missed.length > 0 ? { label: actionLabel("tryAgain"), run: () => void installNew(key, missed) } : undefined;
    notify(summary.text, summary.tone, again);
  };

  const exportKey = async (key: SshKey) => {
    const name = fileNameOf(key.name);
    const path = await save({ title: t("keys.export.title", { name: key.name }), defaultPath: home ? joinPath(home, name) : name });
    if (!path) return;
    try {
      await api.keyExport(key.id, path);
      notify(t("keys.export.saved", { name: key.name, path: tildePath(path, home) }));
    } catch (error) {
      notifyError(error, { tryAgain: () => void exportKey(key) });
    }
  };

  const menu = useContextMenu();
  const actionsOf = (key: SshKey) =>
    keyActions(key, vault.hosts.length > 0, {
      install: setInstalling,
      copy: (item) => void copy(item),
      rename: setRenaming,
      certificate: setCertifying,
      export: (item) => void exportKey(item),
      remove: setRemoving,
    });
  const actions = current ? actionsOf(current) : null;

  const sheets = (
    <>
      {menu.element}
      {certifying && <CertificateSheet item={certifying} close={() => setCertifying(null)} />}
      {generating && (
        <NewKeySheet
          hosts={vault.hosts}
          onCreated={(key, hosts) => {
            setSelected(key.id);
            void installNew(key, hosts);
          }}
          onClose={() => setGenerating(false)}
        />
      )}
      {importing && <ImportSheet onSaved={(key) => setSelected(key.id)} onClose={() => setImporting(false)} />}
      {installing && (
        <InstallSheet
          keyItem={installing}
          hosts={vault.hosts}
          onInstall={(host, signInWithIt) => void install(installing, host, signInWithIt)}
          onClose={() => setInstalling(null)}
        />
      )}
      {renaming && (
        <TextPrompt
          title={t("keys.rename")}
          label={t("keys.name")}
          initial={renaming.name}
          confirm={t("common.rename")}
          onSubmit={(name, refuse) => mutate(() => api.keyRename(renaming.id, name), refuse)}
          onClose={() => setRenaming(null)}
        />
      )}
      {removing && (
        <Confirm
          title={t("keys.delete.title", { name: removing.name })}
          confirm={t("keys.delete.confirm")}
          onConfirm={() => mutate(() => api.keyDelete(removing.id))}
          onClose={() => setRemoving(null)}
        >
          {sentences(usersOf(removing).length > 0 ? t("keys.delete.users", { count: usersOf(removing).length }) : "", t("keys.delete.text"))}
        </Confirm>
      )}
    </>
  );

  if (phone) {
    return (
      <>
        <PhoneListPage
          page={phone}
          title={t("keys.title")}
          action={{ label: t("keys.addLabel"), onClick: () => setGenerating(true) }}
          search={total > 0 ? t("keys.search") : undefined}
          detail={
            current && {
              title: current.name,
              onBack: () => setSelected(null),
              content: (
                <KeyDetails
                  keyItem={current}
                  home={home}
                  users={usersOf(current)}
                  copied={copied === current.id}
                  canInstall={vault.hosts.length > 0}
                  onCopy={actionsOf(current).copy.run}
                  onInstall={actionsOf(current).install.run}
                  onRename={actionsOf(current).rename.run}
                  onCertificate={actionsOf(current).certificate.run}
                  onExport={actionsOf(current).export.run}
                  onDelete={actionsOf(current).remove.run}
                />
              ),
            }
          }
        >
          {total === 0 ? (
            <PhoneEmpty
              title={t("keys.empty.title")}
              action={
                <div className="flex flex-col gap-2">
                  <Button kind="primary" size="lg" onClick={() => setGenerating(true)}>
                    {t("keys.newKey")}
                  </Button>
                  <Button size="lg" onClick={() => setImporting(true)}>
                    {t("keys.importEllipsis")}
                  </Button>
                </div>
              }
            >
              {t("keys.empty.text")}
            </PhoneEmpty>
          ) : keys.length === 0 ? (
            <PhoneEmpty title={t("keys.noMatch", { query: query.trim() })} />
          ) : (
            keys.map((key) => (
              <PhoneRow
                key={key.id}
                lead={<KeyRound size={17} className="text-ink2" />}
                title={key.name}
                detail={`${keyType(key)} · ${shortFingerprint(key.fingerprint)}`}
                trail={usersOf(key).length > 0 ? <span className="text-ink3">{t("keys.hosts", { count: usersOf(key).length })}</span> : undefined}
                onClick={() => setSelected(key.id)}
              />
            ))
          )}
        </PhoneListPage>
        {sheets}
      </>
    );
  }

  return (
    <>
      <Title>{t("keys.title")}</Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setGenerating(true)}>
          {t("keys.newKey")}
        </Button>
        <ToolButton label={t("keys.importTool")} onClick={() => setImporting(true)}>
          <FileKey size={16} />
        </ToolButton>
        <ToolButton label={inspector.open ? t("common.hideDetails") : t("common.showDetails")} pressed={inspector.open} onClick={inspector.toggle}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder={t("keys.search")} />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label={t("keys.title")}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const key = vault.keys.find((k) => k.id === id);
              if (key) actionsOf(key).copy.run();
            }}
            onDelete={(id) => {
              const key = vault.keys.find((k) => k.id === id);
              if (key) actionsOf(key).remove.run();
            }}
            onMenu={(id, at, keyboard) => {
              const key = vault.keys.find((k) => k.id === id);
              if (key) menu.open(key.name, at, keyMenu(actionsOf(key)), keyboard);
            }}
            header={<TableHeader columns={Object.values(COLUMNS)} sort={sort} />}
            minWidth={620}
            focusOnMount
            empty={
              total === 0 ? (
                <EmptyState
                  title={t("keys.empty.title")}
                  actions={
                    <>
                      <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setGenerating(true)}>
                        {t("keys.newKey")}
                      </Button>
                      <Button size="lg" onClick={() => setImporting(true)}>
                        {t("keys.importEllipsis")}
                      </Button>
                    </>
                  }
                >
                  {t("keys.empty.text")}
                </EmptyState>
              ) : keys.length === 0 ? (
                <ListNote>{t("keys.noMatch", { query: query.trim() })}</ListNote>
              ) : undefined
            }
          >
            {keys.map((key, index) => {
              const users = usersOf(key).length;
              return (
                <Row
                  key={key.id}
                  id={key.id}
                  selected={key.id === selected}
                  alt={index % 2 === 1}
                  onSelect={() => setSelected(key.id)}
                  onActivate={() => void copy(key)}
                >
                  <Cell column={COLUMNS.name} row>
                    <KeyRound size={13} className="r2" style={{ strokeWidth: 1.9 }} />
                    <span data-clip className="truncate font-medium">{key.name}</span>
                  </Cell>
                  <Cell column={COLUMNS.type} className="r2">
                    {keyType(key)}
                  </Cell>
                  <Cell column={COLUMNS.fingerprint} className="r2 font-mono text-[12px]" title={key.fingerprint}>
                    {shortFingerprint(key.fingerprint)}
                  </Cell>
                  {key.file ? (
                    <Cell column={COLUMNS.keptIn} className="r2 font-mono text-[12px]" title={key.file}>
                      {tildePath(key.file, home)}
                    </Cell>
                  ) : (
                    <Cell column={COLUMNS.keptIn} className="r2">
                      {t(key.enclave ? "modernKeys.enclave" : "keys.keptInVault")}
                    </Cell>
                  )}
                  <Cell column={COLUMNS.used} className="r3">
                    {users === 0 ? "–" : t("keys.hosts", { count: users })}
                  </Cell>
                </Row>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel={t("keys.addLabel")}
              removeLabel={t("keys.removeLabel")}
              onAdd={() => setGenerating(true)}
              onRemove={actions?.remove.run}
            />
            <span className="flex-1" />
            <span>
              {total === 0
                ? t("keys.none")
                : current
                  ? t("common.oneOfSelected", { count: keys.length })
                  : keys.length !== total
                    ? t("keys.shownOf", { shown: keys.length, count: total })
                    : t("keys.count", { count: total })}
            </span>
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={current ? t("keys.theKey", { name: current.name }) : t("common.details")}>
            {current ? (
              <KeyDetails
                keyItem={current}
                home={home}
                users={usersOf(current)}
                copied={copied === current.id}
                canInstall={vault.hosts.length > 0}
                onCopy={actionsOf(current).copy.run}
                onInstall={actionsOf(current).install.run}
                onRename={actionsOf(current).rename.run}
                onCertificate={actionsOf(current).certificate.run}
                onExport={actionsOf(current).export.run}
                onDelete={actionsOf(current).remove.run}
              />
            ) : (
              <InspectorEmpty>{total === 0 ? t("keys.appearsHere") : t("keys.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{total === 0 ? t("keys.none") : t("keys.count", { count: total })}</StatusItem>,
            signedIn > 0 && <StatusItem>{t("keys.signedIn", { count: signedIn })}</StatusItem>,
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {sheets}
    </>
  );
}

function KeyDetails({
  keyItem,
  home,
  users,
  copied,
  canInstall,
  onCopy,
  onInstall,
  onRename,
  onCertificate,
  onExport,
  onDelete,
}: {
  keyItem: SshKey;
  home: string | null;
  users: Host[];
  copied: boolean;
  canInstall: boolean;
  onCopy(): void;
  onInstall(): void;
  onRename(): void;
  onCertificate(): void;
  onExport(): void;
  onDelete(): void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <InspectorHead
        mark={<KeyRound size={15} className="text-ink2" style={{ strokeWidth: 1.9 }} />}
        title={keyItem.name}
        detail={keyItem.addedAt === null ? keyType(keyItem) : t("keys.typeAdded", { type: keyType(keyItem), date: formatDate(keyItem.addedAt) })}
      >
        <Button kind="primary" size="lg" className="flex-1" disabled={!canInstall} onClick={onInstall}>
          {t("keys.installOnHost")}
        </Button>
        {/* Return on a row copies too; the hint would not fit beside the install button. */}
        <Button size="lg" onClick={onCopy}>
          {copied ? t("common.copied") : t("keys.copyPublicKey")}
        </Button>
      </InspectorHead>

      <InspectorSection title={t("keys.publicKey")}>
        <p className="selectable mx-3.5 rounded-[5px] bg-well px-[9px] py-[7px] font-mono text-[11.5px] leading-4 break-all text-ink2 shadow-(--sunk)">
          {keyItem.publicKey}
        </p>
      </InspectorSection>

      <InspectorSection title={t("common.details")}>
        <CertificateDetails item={keyItem} />
        <Fact label={t("keys.fingerprint")} mono>
          {keyItem.fingerprint}
        </Fact>
        <Fact label={t("keys.passphrase")} faint={!keyItem.encrypted}>
          {keyItem.hasPassphrase ? t("keys.passphraseSaved") : keyItem.encrypted ? t("keys.passphraseNotSaved") : t("common.none")}
        </Fact>
        {keyItem.file ? (
          <Fact label={t("keys.keptIn")} mono>
            {tildePath(keyItem.file, home)}
          </Fact>
        ) : (
          <Fact label={t("keys.keptIn")}>{t(keyItem.enclave ? "modernKeys.enclave" : "keys.encryptedVault")}</Fact>
        )}
      </InspectorSection>

      <InspectorSection title={users.length === 0 ? t("keys.unused") : t("keys.usedBy", { count: users.length })}>
        {users.map((host) => (
          <div key={host.id} className="flex h-[22px] items-center gap-2 px-3.5 text-[12px]">
            <HostMark color={hostColor(host)} size={8} />
            <span className="flex-none font-medium">{host.label}</span>
            <span data-clip className="selectable min-w-0 flex-1 truncate text-right font-mono text-[11px] text-ink3">{hostTarget(host)}</span>
          </div>
        ))}
      </InspectorSection>

      <div className="min-h-0 flex-1" />
      <PaneFooter className="min-h-[34px] flex-wrap gap-2 py-[5px]">
        <Button size="sm" onClick={onRename}>
          {t("common.renameEllipsis")}
        </Button>
        <Button size="sm" onClick={onCertificate}>{t("modernKeys.certificate")}</Button>
        <Button size="sm" disabled={keyItem.enclave} onClick={onExport}>
          {t("keys.exportEllipsis")}
        </Button>
        {/* At the right end, on the second line too when the buttons wrap (Russian). */}
        <Button size="sm" kind="danger" className="ml-auto" onClick={onDelete}>
          {t("common.deleteEllipsis")}
        </Button>
      </PaneFooter>
    </>
  );
}

/** A host as the editor would save it, with its password left as it is. */
function inputOf(host: Host) {
  return {
    id: host.id,
    label: host.label,
    address: host.address,
    port: host.port,
    username: host.username,
    password: { action: "keep" } as const,
    keyId: host.keyId,
    groupId: host.groupId,
    jumpHostId: host.jumpHostId,
    tags: host.tags,
    color: host.color,
    agentAccess: host.agentAccess,
  };
}

/** A key's type as the list and the inspector write it: "ED25519", "RSA 4096". */
export function keyType(key: Pick<SshKey, "algorithm" | "bits">): string {
  const type = formatAlgorithm(key.algorithm);
  return key.bits ? `${type} ${key.bits}` : type;
}

/** A key name as a file name, the way ssh-keygen would name the pair. */
function fileNameOf(name: string): string {
  return name.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+/, "") || "key";
}

/**
 * Makes a key: its name, its kind, an optional passphrase and whether the
 * vault keeps it, and the hosts to install it on straight away. The sheet
 * stays while the key is made (an RSA key takes a moment) and closes once it
 * exists; the installing happens after, host by host, outside the sheet.
 */
export function NewKeySheet({
  hosts,
  onCreated,
  onClose,
}: {
  hosts: Host[];
  onCreated(key: SshKey, installOn: Host[]): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const sorted = useMemo(() => [...hosts].sort((a, b) => a.label.localeCompare(b.label)), [hosts]);
  const [name, setName] = useState("");
  const caps = useStore(s => s.info?.capabilities);
  const [enrol, setEnrol] = useState(false);
  const [kind, setKind] = useState<KeyKind>("ed25519");
  const [passphrase, setPassphrase] = useState("");
  const [savePassphrase, setSavePassphrase] = useState(true);
  const [picked, setPicked] = useState<ReadonlySet<Id>>(() => new Set());
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Hosts deleted while the sheet is open drop out of the count.
  const installOn = sorted.filter((host) => picked.has(host.id));
  const valid = name.trim() !== "";

  const toggle = (id: Id, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  // Once the key is being made it will exist, so the sheet waits for it
  // rather than leave it behind half-noticed.
  const close = () => {
    if (!busy) onClose();
  };

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setRefusal(null);
    const made = await mutate(
      () => api.keyGenerate(name.trim(), { kind, passphrase: kind === "secureEnclave" ? null : passphrase || null, savePassphrase }),
      setRefusal,
    );
    setBusy(false);
    if (!made) return;
    onClose();
    onCreated(made, installOn);
  };

  if (enrol) return <Enrollment close={onClose} />;
  return (
    <Sheet label={t("keys.newKey")} refusal={refusal} onClose={close} onSubmit={() => void submit()}>
      <SheetTitle mark={<KeyRound size={15} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>{t("keys.newKey")}</SheetTitle>
      <SheetForm>
        <FormRow label={t("keys.name")} htmlFor="new-key-name">
          <TextField
            id="new-key-name"
            data-autofocus
            value={name}
            maxLength={200}
            placeholder={kind === "rsa4096" ? "deploy-rsa" : "deploy-ed25519"}
            aria-invalid={refusal ? true : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </FormRow>
        <FormRow label={t("keys.new.type")} top>
          <Segmented<KeyKind>
            label={t("keys.new.type")}
            value={kind}
            onChange={setKind}
            options={[
              { value: "ed25519", label: t("keys.new.ed25519") },
              { value: "rsa4096", label: t("keys.new.rsa4096") },
              ...((caps?.os === "macos" || caps?.os === "ios") ? [{ value: "secureEnclave" as const, label: t("modernKeys.enclave") }] : []),
            ]}
          />
          <Hint>{kind === "secureEnclave" ? t("modernKeys.enclaveHint") : kind === "rsa4096" ? t("keys.new.rsaHint") : t("keys.new.ed25519Hint")}</Hint>
        </FormRow>
        {caps?.localTerminal && caps.sshAgent && <Button onClick={() => setEnrol(true)}>{t("modernKeys.enrol")}</Button>}
        {kind !== "secureEnclave" && <><FormRow label={t("keys.passphrase")} htmlFor="new-key-passphrase">
          <TextField
            id="new-key-passphrase"
            type="password"
            autoComplete="new-password"
            value={passphrase}
            placeholder={t("keys.new.passphrasePlaceholder")}
            onChange={(event) => setPassphrase(event.target.value)}
          />
        </FormRow>
        <div className="flex flex-col gap-1 pl-[114px]">
          <Checkbox label={t("keys.new.savePassphrase")} checked={savePassphrase} onChange={setSavePassphrase} />
          {passphrase !== "" && !savePassphrase && <Hint>{t("keys.new.unsavedHint")}</Hint>}
        </div>

        </>}
        {sorted.length > 0 && (
          <>
            <SheetRule />
            <FormRow label={t("keys.new.installOn")} top>
              <div
                role="group"
                aria-label={t("keys.new.hostsLabel")}
                className="max-h-[136px] min-w-0 flex-1 basis-full overflow-y-auto rounded-[6px] bg-well py-[3px] shadow-(--sunk)"
              >
                {sorted.map((host) => (
                  <label key={host.id} className="flex h-[26px] min-w-0 items-center gap-2 px-2.5 text-[13px]">
                    <input
                      type="checkbox"
                      className="check"
                      checked={picked.has(host.id)}
                      onChange={(event) => toggle(host.id, event.target.checked)}
                    />
                    <HostMark color={hostColor(host)} />
                    <span data-clip className="min-w-0 truncate font-medium">{host.label}</span>
                    <span data-clip className="min-w-0 flex-1 truncate text-right font-mono text-[11.5px] text-ink2">{hostTarget(host)}</span>
                  </label>
                ))}
              </div>
              <Hint>{t("keys.new.installText")}</Hint>
            </FormRow>
          </>
        )}

        <Refusal className="pl-[114px]">{refusal}</Refusal>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" disabled={busy} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || busy}>
          {busy
            ? t("keys.new.creating")
            : installOn.length === 0
              ? t("keys.new.create")
              : t("keys.new.createAndInstall", { count: installOn.length })}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Puts the public key on a host, ssh-copy-id style, and can make the host sign in with it. */
function InstallSheet({
  keyItem,
  hosts,
  onInstall,
  onClose,
}: {
  keyItem: SshKey;
  hosts: Host[];
  onInstall(host: Host, signInWithIt: boolean): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const sorted = useMemo(() => [...hosts].sort((a, b) => a.label.localeCompare(b.label)), [hosts]);
  // A host that does not sign in with this key yet is the likelier choice.
  const [hostId, setHostId] = useState(() => (sorted.find((h) => h.keyId !== keyItem.id) ?? sorted[0])?.id ?? "");
  const [signIn, setSignIn] = useState(true);
  const host = sorted.find((h) => h.id === hostId);
  const usesIt = host?.keyId === keyItem.id;
  // A key whose passphrase is not saved signs in all the same: Elti asks for it.
  const asks = keyItem.encrypted && !keyItem.hasPassphrase;

  const submit = () => {
    if (!host) return;
    onClose();
    onInstall(host, signIn && !usesIt);
  };

  return (
    <Sheet label={t("keys.install.label", { name: keyItem.name })} onClose={onClose} onSubmit={submit}>
      <SheetTitle mark={<KeyRound size={16} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>
        {t("keys.install.title", { name: keyItem.name })}
      </SheetTitle>
      <SheetForm>
        <FormRow label={t("keys.install.host")} htmlFor="install-host">
          <Popup id="install-host" value={hostId} onChange={(event) => setHostId(event.target.value)}>
            {sorted.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </Popup>
          {host && <Hint>{hostTarget(host)}</Hint>}
        </FormRow>
        <div className="pl-[114px]">
          <Checkbox
            label={usesIt ? t("keys.install.usesIt", { host: host?.label ?? "" }) : t("keys.install.thenSignIn", { host: host?.label ?? "" })}
            checked={usesIt || signIn}
            disabled={usesIt}
            onChange={setSignIn}
          />
          {asks && (usesIt || signIn) && <Hint>{t("keys.new.unsavedHint")}</Hint>}
        </div>

        <SheetRule />

        <p className="pl-[114px] text-[12px] leading-4 text-ink2">{t("keys.install.text", { host: host?.label ?? "" })}</p>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!host} data-autofocus>
          {t("keys.install.install")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function ImportSheet({ onSaved, onClose }: { onSaved(key: SshKey): void; onClose(): void }) {
  const home = useStore((s) => s.info?.home);
  const { t } = useTranslation();
  const [source, setSource] = useState<"file" | "paste">("file");
  const [keepIn, setKeepIn] = useState<"vault" | "file">("vault");
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [savePassphrase, setSavePassphrase] = useState(true);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const valid = source === "file" ? path !== null : name.trim() !== "" && privateKey.trim() !== "";

  const choose = async () => {
    const chosen = await open({
      title: t("keys.import.chooseTitle"),
      multiple: false,
      directory: false,
      defaultPath: home ? joinPath(home, ".ssh") : undefined,
    });
    if (typeof chosen === "string") setPath(chosen);
  };

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const secret = passphrase || null;
    const saved = await mutate(
      () =>
        source === "file" && path
          ? api.keyImportFile(path, secret, { savePassphrase, keepInFile: keepIn === "file" })
          : api.keyImport({ name: name.trim(), privateKey, passphrase: secret, savePassphrase }),
      setRefusal,
    );
    setSaving(false);
    if (!saved) return;
    onClose();
    onSaved(saved);
  };

  return (
    <Sheet label={t("keys.import.title")} refusal={refusal} onClose={onClose} onSubmit={save}>
      <SheetTitle mark={<KeyRound size={15} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>{t("keys.import.title")}</SheetTitle>
      <SheetForm>
        <FormRow label={t("keys.import.from")}>
          <Segmented<"file" | "paste">
            label={t("keys.import.from")}
            value={source}
            onChange={setSource}
            options={[
              { value: "file", label: t("keys.import.file") },
              { value: "paste", label: t("keys.import.pasted") },
            ]}
          />
        </FormRow>

        {source === "file" ? (
          <FormRow label={t("keys.import.privateKey")} top>
            <Button onClick={choose} data-autofocus>
              {path ? t("keys.import.chooseAnother") : t("keys.import.choose")}
            </Button>
            <span className="selectable min-w-0 flex-1 truncate font-mono text-[12px] text-ink2" title={path ?? undefined}>
              {path ? tildePath(path, home) : t("keys.import.example")}
            </span>
          </FormRow>
        ) : (
          <>
            <FormRow label={t("keys.name")} htmlFor="key-name">
              <TextField
                id="key-name"
                data-autofocus
                value={name}
                placeholder="deploy-ed25519"
                onChange={(event) => setName(event.target.value)}
              />
            </FormRow>
            <FormRow label={t("keys.import.privateKey")} htmlFor="key-text" top>
              <TextArea
                id="key-text"
                rows={8}
                value={privateKey}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                onChange={(event) => setPrivateKey(event.target.value)}
              />
            </FormRow>
          </>
        )}

        {source === "file" && (
          <FormRow label={t("keys.import.keep")} top>
            <Segmented<"vault" | "file">
              label={t("keys.import.keep")}
              value={keepIn}
              onChange={setKeepIn}
              options={[
                { value: "vault", label: t("keys.import.inVault") },
                { value: "file", label: t("keys.import.inFile") },
              ]}
            />
            <Hint>{keepIn === "file" ? t("keys.import.fileLinkHint") : t("keys.import.fileHint")}</Hint>
          </FormRow>
        )}

        <FormRow label={t("keys.passphrase")} htmlFor="key-passphrase">
          <TextField
            id="key-passphrase"
            type="password"
            autoComplete="off"
            value={passphrase}
            placeholder={t("keys.import.passphrasePlaceholder")}
            onChange={(event) => setPassphrase(event.target.value)}
          />
        </FormRow>
        <div className="flex flex-col gap-1 pl-[114px]">
          <Checkbox label={t("keys.import.savePassphrase")} checked={savePassphrase} onChange={setSavePassphrase} />
          <Hint>{savePassphrase ? t("keys.import.passphraseHint") : t("keys.import.passphraseUnsavedHint")}</Hint>
        </div>

        <Refusal className="pl-[114px]">{refusal}</Refusal>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          {t("keys.import.import")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
