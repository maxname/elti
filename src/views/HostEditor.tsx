// Creating and editing a host: a form sheet over the host list.

import { type KeyboardEvent, useState } from "react";

import {
  Button,
  Checkbox,
  FormRow,
  Hint,
  HostMark,
  Popup,
  Refusal,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetRule,
  SheetTitle,
  Tag,
  TextField,
} from "../components/ui";
import { type Host, type HostInput, type Id, api } from "../lib/api";
import { HOST_COLORS, colorKey, hostColor } from "../lib/colors";
import { mutate, useStore } from "../lib/store";

const NEW_GROUP = "__new__";

export function HostEditor({
  host,
  groupId: initialGroup = null,
  onSaved,
  onDelete,
  onClose,
}: {
  host: Host | null;
  /** The group a new host starts in. */
  groupId?: Id | null;
  onSaved(host: Host): void;
  /** Asks to delete the host; the question is another sheet, so this one closes first. */
  onDelete(host: Host): void;
  onClose(): void;
}) {
  const vault = useStore((s) => s.vault);
  // A new host starts with what Settings, Connections say; a key deleted since is no key.
  const fresh = useStore((s) => s.settings.newHost);
  const freshKey = vault.keys.some((k) => k.id === fresh.keyId) ? fresh.keyId : null;
  // What signing in falls back on: the agent, unless Settings turned it off or there is none.
  const agent = useStore((s) => s.settings.connections.useAgent && !!s.info?.capabilities.sshAgent);
  const fallback = agent ? "your SSH agent is asked" : "the server is asked how else to sign in";

  const [label, setLabel] = useState(host?.label ?? "");
  const [address, setAddress] = useState(host?.address ?? "");
  const [port, setPort] = useState(String(host?.port ?? fresh.port));
  const [username, setUsername] = useState(host?.username ?? fresh.user);
  const [password, setPassword] = useState("");
  const [forgetPassword, setForgetPassword] = useState(false);
  const [keyId, setKeyId] = useState<Id | null>(host ? host.keyId : freshKey);
  const [groupId, setGroupId] = useState<Id | null>(host ? host.groupId : initialGroup);
  const [newGroup, setNewGroup] = useState<string | null>(null);
  const [jumpHostId, setJumpHostId] = useState<Id | null>(host?.jumpHostId ?? null);
  const [tags, setTags] = useState<string[]>(host?.tags ?? []);
  const [tagDraft, setTagDraft] = useState("");
  const [color, setColor] = useState<string | null>(colorKey(host?.color));
  const [agentAccess, setAgentAccess] = useState(host?.agentAccess ?? false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
  const valid =
    address.trim() !== "" && username.trim() !== "" && portValid && (newGroup === null || newGroup.trim() !== "");

  const addTag = (text: string) => {
    const tag = text.trim().replace(/,+$/, "").trim();
    if (tag && !tags.includes(tag)) setTags([...tags, tag]);
    setTagDraft("");
  };

  const tagKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === "Enter" || event.key === ",") && tagDraft.trim()) {
      event.preventDefault();
      addTag(tagDraft);
    } else if (event.key === "Backspace" && tagDraft === "" && tags.length > 0) {
      setTags(tags.slice(0, -1));
    }
  };

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);

    let group = groupId;
    if (newGroup !== null) {
      const created = await mutate(() => api.groupSave({ name: newGroup.trim() }), setRefusal);
      if (!created) {
        setSaving(false);
        return;
      }
      group = created.id;
      setGroupId(created.id);
      setNewGroup(null);
    }

    const draft = tagDraft.trim();
    const input: HostInput = {
      id: host?.id,
      label,
      address,
      port: portNumber,
      username,
      password: forgetPassword ? { action: "clear" } : password ? { action: "set", value: password } : { action: "keep" },
      keyId,
      groupId: group,
      jumpHostId,
      tags: draft && !tags.includes(draft) ? [...tags, draft] : tags,
      color,
      agentAccess,
    };
    const saved = await mutate(() => api.hostSave(input), setRefusal);
    setSaving(false);
    if (!saved) return;
    onClose();
    onSaved(saved);
  };

  const title = host ? `Edit ${host.label}` : "New Host";
  const markColor = color
    ? HOST_COLORS.find((c) => c.key === color)!.value
    : host
      ? hostColor({ id: host.id, color: null })
      : "var(--color-ink3)";

  return (
    <Sheet label={title} refusal={refusal} onClose={onClose} onSubmit={save}>
      <SheetTitle mark={<HostMark color={markColor} size={11} />}>{title}</SheetTitle>
      <SheetForm>
        <FormRow label="Label" htmlFor="host-label">
          <TextField
            id="host-label"
            value={label}
            placeholder={address.trim() || "Defaults to the address"}
            onChange={(event) => setLabel(event.target.value)}
          />
        </FormRow>
        <FormRow label="Address" htmlFor="host-address">
          <TextField
            id="host-address"
            mono
            data-autofocus={host ? undefined : true}
            className="min-w-[160px] flex-1"
            style={{ width: "auto" }}
            value={address}
            placeholder="server.example.com"
            onChange={(event) => setAddress(event.target.value)}
          />
          <label htmlFor="host-port" className="text-[13px] text-ink2">
            Port
          </label>
          <TextField
            id="host-port"
            mono
            inputMode="numeric"
            style={{ width: 64 }}
            value={port}
            aria-invalid={portValid ? undefined : true}
            onChange={(event) => setPort(event.target.value)}
          />
          {!portValid && <Refusal>A port is a number from 1 to 65535.</Refusal>}
        </FormRow>

        <SheetRule />

        <FormRow label="User" htmlFor="host-user">
          <TextField
            id="host-user"
            mono
            value={username}
            placeholder="root"
            onChange={(event) => setUsername(event.target.value)}
          />
        </FormRow>
        <FormRow label="Key" htmlFor="host-key">
          <Popup id="host-key" value={keyId ?? ""} onChange={(event) => setKeyId(event.target.value || null)}>
            <option value="">None</option>
            {vault.keys.map((key) => (
              <option key={key.id} value={key.id}>
                {key.name}
              </option>
            ))}
          </Popup>
        </FormRow>
        <FormRow label="Password" htmlFor="host-password" top>
          <TextField
            id="host-password"
            type="password"
            value={password}
            disabled={forgetPassword}
            placeholder={host?.hasPassword ? "Saved. Type a new one to replace it" : "Not set"}
            onChange={(event) => setPassword(event.target.value)}
          />
          {host?.hasPassword && (
            <Checkbox label="Remove the saved password" checked={forgetPassword} onChange={setForgetPassword} className="basis-full" />
          )}
          <Hint>
            {vault.keys.length === 0
              ? `No keys in the vault yet; add one under Keys. Without a key or a password, ${fallback}.`
              : `The key is tried first. With neither a key nor a password, ${fallback}.`}
          </Hint>
        </FormRow>

        <SheetRule />

        <FormRow label="Jump host" htmlFor="host-jump">
          <Popup id="host-jump" value={jumpHostId ?? ""} onChange={(event) => setJumpHostId(event.target.value || null)}>
            <option value="">None</option>
            {vault.hosts
              .filter((other) => other.id !== host?.id)
              .map((other) => (
                <option key={other.id} value={other.id}>
                  {other.label}
                </option>
              ))}
          </Popup>
        </FormRow>
        <FormRow label="Group" htmlFor="host-group">
          <Popup
            id="host-group"
            value={newGroup !== null ? NEW_GROUP : (groupId ?? "")}
            onChange={(event) => {
              if (event.target.value === NEW_GROUP) {
                setNewGroup("");
              } else {
                setNewGroup(null);
                setGroupId(event.target.value || null);
              }
            }}
          >
            <option value="">None</option>
            {vault.groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
            <option value={NEW_GROUP}>New Group…</option>
          </Popup>
          {newGroup !== null && (
            <TextField
              autoFocus
              className="flex-1"
              style={{ width: "auto" }}
              value={newGroup}
              placeholder="Name of the new group"
              aria-label="Name of the new group"
              onChange={(event) => setNewGroup(event.target.value)}
            />
          )}
        </FormRow>
        <FormRow label="Tags" htmlFor="host-tags">
          <div className="field flex h-auto min-h-6 flex-1 flex-wrap items-center gap-1 px-1.5 py-[3px]">
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                title={`Remove ${tag}`}
                aria-label={`Remove the tag ${tag}`}
                onClick={() => setTags(tags.filter((other) => other !== tag))}
              >
                <Tag>{tag}</Tag>
              </button>
            ))}
            <input
              id="host-tags"
              type="text"
              value={tagDraft}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              placeholder={tags.length === 0 ? "Add a tag" : ""}
              className="h-[18px] min-w-20 flex-1 bg-transparent px-0.5 text-[13px] outline-none"
              onChange={(event) => setTagDraft(event.target.value)}
              onKeyDown={tagKey}
              onBlur={() => addTag(tagDraft)}
            />
          </div>
        </FormRow>
        <FormRow label="Colour">
          <div role="radiogroup" aria-label="Colour" className="flex h-6 items-center gap-2">
            <Swatch label="Automatic" selected={color === null} onSelect={() => setColor(null)} />
            {HOST_COLORS.map((c) => (
              <Swatch key={c.key} label={c.label} value={c.value} selected={color === c.key} onSelect={() => setColor(c.key)} />
            ))}
          </div>
        </FormRow>

        <SheetRule />

        <FormRow label="Agents" top>
          <Checkbox label="Share this host with agents" checked={agentAccess} onChange={setAgentAccess} className="h-6" />
          <Hint>The elti command line and its MCP server can use only the hosts shared here.</Hint>
        </FormRow>

        <Refusal className="pl-[114px]">{refusal}</Refusal>
      </SheetForm>
      <SheetFooter
        danger={
          host && (
            <Button
              kind="danger"
              size="lg"
              onClick={() => {
                onClose();
                onDelete(host);
              }}
            >
              Delete Host…
            </Button>
          )
        }
      >
        <Button size="lg" keys="esc" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          Save
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function Swatch({
  label,
  value,
  selected,
  onSelect,
}: {
  label: string;
  /** The colour; without one this is the "pick for me" swatch. */
  value?: string;
  selected: boolean;
  onSelect(): void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      title={label}
      onClick={onSelect}
      className="size-4 flex-none rounded-[4px]"
      style={{
        background: value ?? "repeating-linear-gradient(135deg, #5c5965 0 3px, #44414c 3px 6px)",
        boxShadow: selected
          ? "0 0 0 1px var(--color-edge), 0 0 0 2.5px var(--color-float), 0 0 0 4.5px var(--color-ink)"
          : "0 0 0 1px var(--color-edge), inset 0 1px 0 rgba(255, 255, 255, 0.25)",
      }}
    />
  );
}
