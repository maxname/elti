// SSH keys kept in the vault: a table, and the selected key with its public half on the right.

import { open } from "@tauri-apps/plugin-dialog";
import { FileKey, KeyRound, PanelRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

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
} from "../components/panes";
import {
  Button,
  Confirm,
  FormRow,
  Hint,
  HostMark,
  Refusal,
  Segmented,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetTitle,
  TextArea,
  TextField,
  TextPrompt,
  ToolButton,
} from "../components/ui";
import { type Host, type Id, type SshKey, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatAlgorithm, hostTarget, joinPath, shortFingerprint, tildePath } from "../lib/format";
import { mutate, useStore } from "../lib/store";

const COLUMNS = {
  name: { label: "Name", flex: "1 1 180px", sorted: true },
  type: { label: "Type", width: 110 },
  fingerprint: { label: "Fingerprint", flex: "1.5 1 230px" },
  used: { label: "Used by", width: 86, align: "right" },
} satisfies Record<string, Column>;

function hostsWord(count: number): string {
  return `${count} ${count === 1 ? "host" : "hosts"}`;
}

export function KeysView() {
  const vault = useStore((s) => s.vault);
  const query = useStore((s) => s.query);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const toggleInspector = useStore((s) => s.toggleInspector);
  const notify = useStore((s) => s.notify);

  const [selected, setSelected] = useState<Id | null>(null);
  const [generating, setGenerating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [renaming, setRenaming] = useState<SshKey | null>(null);
  const [removing, setRemoving] = useState<SshKey | null>(null);
  const [copied, setCopied] = useState<Id | null>(null);

  const usersOf = (key: SshKey) => vault.hosts.filter((host) => host.keyId === key.id);

  const keys = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...vault.keys]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((key) => !needle || [key.name, key.algorithm, formatAlgorithm(key.algorithm), key.fingerprint].some((text) => text.toLowerCase().includes(needle)));
  }, [vault, query]);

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
      notify(`Public key of “${key.name}” copied. Add it to ~/.ssh/authorized_keys on the server.`);
    } catch {
      notify("The public key could not be copied.", "error");
    }
  };

  return (
    <>
      <Title>Keys</Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setGenerating(true)}>
          New Key
        </Button>
        <ToolButton label="Import a key" onClick={() => setImporting(true)}>
          <FileKey size={16} />
        </ToolButton>
        <ToolButton label={inspectorOpen ? "Hide details" : "Show details"} pressed={inspectorOpen} onClick={toggleInspector}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder="Search keys" />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label="Keys"
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const key = vault.keys.find((k) => k.id === id);
              if (key) void copy(key);
            }}
            onDelete={(id) => setRemoving(vault.keys.find((key) => key.id === id) ?? null)}
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            minWidth={620}
            focusOnMount
            empty={
              total === 0 ? (
                <EmptyState
                  title="No keys yet"
                  actions={
                    <>
                      <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setGenerating(true)}>
                        New Key
                      </Button>
                      <Button size="lg" onClick={() => setImporting(true)}>
                        Import a Key…
                      </Button>
                    </>
                  }
                >
                  Keys sign you in without a password. Make a new Ed25519 key and add its public half to your servers, or
                  import the keys you already use.
                </EmptyState>
              ) : keys.length === 0 ? (
                <ListNote>No key matches “{query.trim()}”.</ListNote>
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
                    <span className="truncate font-medium">{key.name}</span>
                  </Cell>
                  <Cell column={COLUMNS.type} className="r2">
                    {formatAlgorithm(key.algorithm)}
                  </Cell>
                  <Cell column={COLUMNS.fingerprint} className="r2 font-mono text-[12px]" title={key.fingerprint}>
                    {shortFingerprint(key.fingerprint)}
                  </Cell>
                  <Cell column={COLUMNS.used} className="r3">
                    {users === 0 ? "–" : hostsWord(users)}
                  </Cell>
                </Row>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel="New key"
              removeLabel="Delete key"
              onAdd={() => setGenerating(true)}
              onRemove={current ? () => setRemoving(current) : undefined}
            />
            <span className="flex-1" />
            <span>
              {total === 0
                ? "No keys"
                : current
                  ? `1 of ${keys.length} selected`
                  : keys.length !== total
                    ? `${keys.length} of ${total} keys`
                    : `${total} ${total === 1 ? "key" : "keys"}`}
            </span>
          </PaneFooter>
        </main>

        {inspectorOpen && (
          <Inspector label={current ? `The key ${current.name}` : "Details"}>
            {current ? (
              <KeyDetails
                keyItem={current}
                users={usersOf(current)}
                copied={copied === current.id}
                onCopy={() => void copy(current)}
                onRename={() => setRenaming(current)}
                onDelete={() => setRemoving(current)}
              />
            ) : (
              <InspectorEmpty>{total === 0 ? "The selected key and its public half appear here." : "No key selected"}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{total === 0 ? "No keys" : `${total} ${total === 1 ? "key" : "keys"}`}</StatusItem>,
            signedIn > 0 && (
              <StatusItem>
                {hostsWord(signedIn)} {signedIn === 1 ? "signs" : "sign"} in with them
              </StatusItem>
            ),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {generating && (
        <TextPrompt
          title="New Key"
          label="Name"
          placeholder="deploy-ed25519"
          confirm="Generate"
          hint="An Ed25519 key is made and kept in the vault. Add its public half to the servers it should open."
          onSubmit={async (name, refuse) => {
            const made = await mutate(() => api.keyGenerate(name), refuse);
            if (made) setSelected(made.id);
          }}
          onClose={() => setGenerating(false)}
        />
      )}
      {importing && <ImportSheet onSaved={(key) => setSelected(key.id)} onClose={() => setImporting(false)} />}
      {renaming && (
        <TextPrompt
          title="Rename Key"
          label="Name"
          initial={renaming.name}
          confirm="Rename"
          onSubmit={(name, refuse) => mutate(() => api.keyRename(renaming.id, name), refuse)}
          onClose={() => setRenaming(null)}
        />
      )}
      {removing && (
        <Confirm
          title={`Delete “${removing.name}”?`}
          confirm="Delete Key"
          onConfirm={() => mutate(() => api.keyDelete(removing.id))}
          onClose={() => setRemoving(null)}
        >
          {usersOf(removing).length > 0
            ? `${hostsWord(usersOf(removing).length)} ${usersOf(removing).length === 1 ? "uses" : "use"} this key and will sign in another way. `
            : ""}
          The private key is removed from the vault and cannot be recovered from it.
        </Confirm>
      )}
    </>
  );
}

function KeyDetails({
  keyItem,
  users,
  copied,
  onCopy,
  onRename,
  onDelete,
}: {
  keyItem: SshKey;
  users: Host[];
  copied: boolean;
  onCopy(): void;
  onRename(): void;
  onDelete(): void;
}) {
  return (
    <>
      <InspectorHead
        mark={<KeyRound size={15} className="text-ink2" style={{ strokeWidth: 1.9 }} />}
        title={keyItem.name}
        detail={formatAlgorithm(keyItem.algorithm)}
      >
        <Button kind="primary" size="lg" className="flex-1" keys={copied ? undefined : "↵"} onClick={onCopy}>
          {copied ? "Copied" : "Copy Public Key"}
        </Button>
        <Button size="lg" onClick={onRename}>
          Rename…
        </Button>
      </InspectorHead>

      <InspectorSection title="Public key">
        <p className="selectable mx-3.5 rounded-[5px] bg-well px-[9px] py-[7px] font-mono text-[11.5px] leading-4 break-all text-ink2 shadow-(--sunk)">
          {keyItem.publicKey}
        </p>
      </InspectorSection>

      <InspectorSection title="Details">
        <Fact label="Fingerprint" mono>
          {keyItem.fingerprint}
        </Fact>
        <Fact label="Passphrase" faint={!keyItem.hasPassphrase}>
          {keyItem.hasPassphrase ? "Saved in the vault" : "None"}
        </Fact>
        <Fact label="Kept in">The encrypted vault</Fact>
      </InspectorSection>

      <InspectorSection title={users.length === 0 ? "Not used by any host" : `Used by ${hostsWord(users.length)}`}>
        {users.map((host) => (
          <div key={host.id} className="flex h-[22px] items-center gap-2 px-3.5 text-[12px]">
            <HostMark color={hostColor(host)} size={8} />
            <span className="flex-none font-medium">{host.label}</span>
            <span className="selectable min-w-0 flex-1 truncate text-right font-mono text-[11px] text-ink3">{hostTarget(host)}</span>
          </div>
        ))}
      </InspectorSection>

      <div className="min-h-0 flex-1" />
      <PaneFooter className="h-[34px]">
        <span className="flex-1" />
        <Button size="sm" kind="danger" onClick={onDelete}>
          Delete…
        </Button>
      </PaneFooter>
    </>
  );
}

function ImportSheet({ onSaved, onClose }: { onSaved(key: SshKey): void; onClose(): void }) {
  const home = useStore((s) => s.info?.home);
  const [source, setSource] = useState<"file" | "paste">("file");
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const valid = source === "file" ? path !== null : name.trim() !== "" && privateKey.trim() !== "";

  const choose = async () => {
    const chosen = await open({
      title: "Choose a private key",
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
          ? api.keyImportFile(path, secret)
          : api.keyImport({ name: name.trim(), privateKey, passphrase: secret }),
      setRefusal,
    );
    setSaving(false);
    if (!saved) return;
    onClose();
    onSaved(saved);
  };

  return (
    <Sheet label="Import a Key" refusal={refusal} onClose={onClose} onSubmit={save}>
      <SheetTitle mark={<KeyRound size={15} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>Import a Key</SheetTitle>
      <SheetForm>
        <FormRow label="From">
          <Segmented<"file" | "paste">
            label="From"
            value={source}
            onChange={setSource}
            options={[
              { value: "file", label: "A File" },
              { value: "paste", label: "Pasted Text" },
            ]}
          />
        </FormRow>

        {source === "file" ? (
          <FormRow label="Private key" top>
            <Button onClick={choose} data-autofocus>
              {path ? "Choose Another…" : "Choose…"}
            </Button>
            <span className="selectable min-w-0 flex-1 truncate font-mono text-[12px] text-ink2" title={path ?? undefined}>
              {path ? tildePath(path, home) : "For example ~/.ssh/id_ed25519"}
            </span>
            <Hint>The key is copied into the vault; the file is left alone.</Hint>
          </FormRow>
        ) : (
          <>
            <FormRow label="Name" htmlFor="key-name">
              <TextField
                id="key-name"
                data-autofocus
                value={name}
                placeholder="deploy-ed25519"
                onChange={(event) => setName(event.target.value)}
              />
            </FormRow>
            <FormRow label="Private key" htmlFor="key-text" top>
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

        <FormRow label="Passphrase" htmlFor="key-passphrase" top>
          <TextField
            id="key-passphrase"
            type="password"
            value={passphrase}
            placeholder="Only if the key has one"
            onChange={(event) => setPassphrase(event.target.value)}
          />
          <Hint>It is kept in the vault with the key, so you are not asked again.</Hint>
        </FormRow>

        <Refusal className="pl-[114px]">{refusal}</Refusal>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          Import
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
