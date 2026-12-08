import { errorText } from "../lib/errors";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
// Creating and editing a host: a form sheet over the host list.

import { type KeyboardEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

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
import { type Host, type HostInput, type Id, type PersistentSession, type PersistentTools, api } from "../lib/api";
import { HOST_COLORS, colorKey, hostColor } from "../lib/colors";
import { sentence, t } from "../lib/i18n";
import { PERSISTENT_KINDS, kindLabel, roams } from "../lib/persistent";
import { type Os, isPhone, useOs } from "../lib/platform";
import { mutate, useStore } from "../lib/store";

import {SerialFields,DEFAULT_SERIAL} from "./SerialFields";
import type { HostTransport } from "../lib/api";
import { TimedAccess } from "./TimedAccess";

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
  const { t } = useTranslation();
  // A new host starts with what Settings, Connections say; a key deleted since is no key.
  const fresh = useStore((s) => s.settings.newHost);
  const freshKey = vault.keys.some((k) => k.id === fresh.keyId) ? fresh.keyId : null;
  // What signing in falls back on: the agent, unless Settings turned it off or there is none.
  const agent = useStore((s) => s.settings.connections.useAgent && !!s.info?.capabilities.sshAgent);
  const fallback = agent ? t("hostEditor.fallbackAgent") : t("hostEditor.fallbackServer");

  const [label, setLabel] = useState(host?.label ?? "");
  const [address, setAddress] = useState(host?.address ?? "");
  const [kind,setKind]=useState<HostTransport["kind"]>(host?.transport?.kind ?? "ssh");
  const [serial,setSerial]=useState(host?.transport?.kind === "serial" ? host.transport : DEFAULT_SERIAL);
  const [devices,setDevices]=useState<string[]>([]);
  const serialSupported=useStore(s=>["macos","windows","linux"].includes(s.info?.capabilities.os ?? ""));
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
  const [timedAccess, setTimedAccess] = useState(false);
  const [agentSocket, setAgentSocket] = useState(host?.agentSocket ?? "");
  const [knownSockets, setKnownSockets] = useState<string[]>([]);
  const [forwardAgent, setForwardAgent] = useState(host?.forwardAgent ?? false);
  const [castFolder,setCastFolder] = useState(host ? localStorage.getItem(`elti.cast.host.${host.id}`) : null);
  const [monitorOff, setMonitorOff] = useState(host?.monitorOff ?? false);
  const [containersSudo, setContainersSudo] = useState(host?.containersSudo ?? false);
  const [shellIntegration, setShellIntegration] = useState(host?.shellIntegration ?? true);
  const integrationAllowed = useStore((s) => s.settings.terminal.shellIntegration ?? true);
  const [journal, setJournal] = useState(host?.journal ?? false);
  const [persistentSession, setPersistentSession] = useState<PersistentSession>(host?.persistentSession ?? "off");
  // Whether Mosh's and ET's clients are on this computer, to say so under the choice.
  const [tools, setTools] = useState<PersistentTools | null>(null);
  const os = useOs();
  useEffect(() => {
    let live = true;
    api.persistentTools().then(
      (found) => live && setTools(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const forwardingAllowed = useStore((s) => s.settings.connections.agentForwarding) !== "never";
  const [refusal, setRefusal] = useState<string | null>(null);
  // What the form holds, against what it held when it opened: Escape and Back ask before dropping a change.
  const now = JSON.stringify([label, address, kind, serial, port, username, password, forgetPassword, keyId, groupId, newGroup, jumpHostId, tags, tagDraft, color, agentAccess, agentSocket, forwardAgent, castFolder, monitorOff, containersSudo, shellIntegration, journal, persistentSession]);
  const [opened] = useState(now);
  const dirty = now !== opened;
  const [saving, setSaving] = useState(false);

  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
  const valid =
    address.trim() !== "" && (kind !== "ssh" || username.trim() !== "") && (kind === "serial" ? Number.isInteger(serial.baud) && serial.baud > 0 && serial.baud <= 4000000 : portValid) && (newGroup === null || newGroup.trim() !== "");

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
      port: kind === "serial" ? 1 : portNumber,
      ...(kind !== "ssh" || host?.transport?.kind && host.transport.kind !== "ssh" ? {transport:kind === "serial" ? serial : {kind}} : {}),
      username: kind === "ssh" ? username : "",
      password: forgetPassword ? { action: "clear" } : password ? { action: "set", value: password } : { action: "keep" },
      keyId: kind === "ssh" ? keyId : null,
      groupId: group,
      jumpHostId: kind === "ssh" ? jumpHostId : null,
      tags: draft && !tags.includes(draft) ? [...tags, draft] : tags,
      color,
      agentAccess,
      ...(agentSocket !== (host?.agentSocket ?? "") ? { agentSocket: agentSocket.trim() } : {}),
      forwardAgent,
      ...(monitorOff !== (host?.monitorOff ?? false) ? { monitorOff } : {}),
      containersSudo,
      shellIntegration,
      journal,
      // Telnet and serial have no shell on the host to keep: their terminals are plain.
      persistentSession: kind === "ssh" ? persistentSession : "off",
    };
    const saved = await mutate(() => api.hostSave(input), setRefusal);
    setSaving(false);
    if (!saved) return;
    onClose();
    if(castFolder) localStorage.setItem(`elti.cast.host.${saved.id}`,castFolder); else localStorage.removeItem(`elti.cast.host.${saved.id}`);
    onSaved(saved);
  };

  const title = host ? t("hostEditor.editTitle", { name: host.label }) : t("hostEditor.newTitle");
  const markColor = color
    ? HOST_COLORS.find((c) => c.key === color)!.value
    : host
      ? hostColor({ id: host.id, color: null })
      : "var(--color-ink3)";

  if (timedAccess && host) {
    return <TimedAccess host={host} onGrant={() => setAgentAccess(false)} onClose={() => setTimedAccess(false)} />;
  }

  return (
    <Sheet label={title} refusal={refusal} dirty={dirty} onClose={onClose} onSubmit={save}>
      <SheetTitle mark={<HostMark color={markColor} size={11} />}>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("hostEditor.label")} htmlFor="host-label">
          <TextField
            id="host-label"
            value={label}
            placeholder={address.trim() || t("hostEditor.labelPlaceholder")}
            onChange={(event) => setLabel(event.target.value)}
          />
        </FormRow>
        <FormRow label={t("hostEditor.line.protocol")} htmlFor="host-protocol"><Popup id="host-protocol" value={kind} onChange={e=>{const next=e.target.value as HostTransport["kind"];setKind(next);if(next!=="serial")setPort(next==="telnet"?"23":"22");if(next==="serial")void api.serialPorts().then(setDevices).catch(error=>setRefusal(errorText(error)));}}>
          <option value="ssh">SSH</option><option value="telnet">Telnet</option>{(serialSupported || kind==="serial") && <option value="serial">{t("hostEditor.line.serial")}</option>}</Popup></FormRow>
        {kind === "telnet" && <Hint>{t("hostEditor.line.insecure")}</Hint>}
        <FormRow label={t(kind === "serial" ? "hostEditor.line.device" : "hostEditor.address")} htmlFor="host-address">
          <TextField
            id="host-address"
            mono
            data-autofocus
            className="min-w-[160px] flex-1"
            style={{ width: "auto" }}
            value={address}
            list={kind === "serial" ? "serial-ports" : undefined}
            onFocus={()=>{if(kind === "serial")void api.serialPorts().then(setDevices).catch(e=>setRefusal(errorText(e)));}}
            placeholder={kind === "serial" ? undefined : "server.example.com"}
            onChange={(event) => setAddress(event.target.value)}
          />
          {kind === "serial" ? <datalist id="serial-ports">{devices.map(d=><option key={d} value={d}/>)}</datalist> : <><label htmlFor="host-port" className="text-[13px] text-ink2">
            {t("hostEditor.port")}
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
          {!portValid && <Refusal>{t("hostEditor.portInvalid")}</Refusal>}</>}
        </FormRow>

        <SheetRule />

        {kind === "serial" && <SerialFields value={serial} change={setSerial}/>}
        {kind === "ssh" && <><FormRow label={t("hostEditor.user")} htmlFor="host-user">
          <TextField
            id="host-user"
            mono
            value={username}
            placeholder="root"
            onChange={(event) => setUsername(event.target.value)}
          />
        </FormRow>
        <FormRow label={t("hostEditor.key")} htmlFor="host-key">
          <Popup id="host-key" value={keyId ?? ""} onChange={(event) => setKeyId(event.target.value || null)}>
            <option value="">{t("common.none")}</option>
            {vault.keys.map((key) => (
              <option key={key.id} value={key.id}>
                {key.name}
              </option>
            ))}
          </Popup>
        </FormRow>
        <FormRow label={t("hostEditor.password")} htmlFor="host-password" top>
          <TextField
            id="host-password"
            type="password"
            value={password}
            disabled={forgetPassword}
            placeholder={host?.hasPassword ? t("hostEditor.passwordSaved") : t("hostEditor.notSet")}
            onChange={(event) => setPassword(event.target.value)}
          />
          {host?.hasPassword && (
            <Checkbox label={t("hostEditor.removePassword")} checked={forgetPassword} onChange={setForgetPassword} className="basis-full" />
          )}
          <Hint>
            {vault.keys.length === 0 ? t("hostEditor.noKeysHint", { fallback }) : t("hostEditor.keyFirstHint", { fallback })}
          </Hint>
        </FormRow>

        <SheetRule />

        <FormRow label={t("hostEditor.jump")} htmlFor="host-jump">
          <Popup id="host-jump" value={jumpHostId ?? ""} onChange={(event) => setJumpHostId(event.target.value || null)}>
            <option value="">{t("common.none")}</option>
            {vault.hosts
              .filter((other) => other.id !== host?.id)
              .map((other) => (
                <option key={other.id} value={other.id}>
                  {other.label}
                </option>
              ))}
          </Popup>
        </FormRow>
        </>}
        <FormRow label={t("hostEditor.group")} htmlFor="host-group">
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
            <option value="">{t("common.none")}</option>
            {vault.groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
            <option value={NEW_GROUP}>{t("hostEditor.newGroup")}</option>
          </Popup>
          {newGroup !== null && (
            <TextField
              autoFocus
              className="flex-1"
              style={{ width: "auto" }}
              value={newGroup}
              placeholder={t("hostEditor.newGroupName")}
              aria-label={t("hostEditor.newGroupName")}
              onChange={(event) => setNewGroup(event.target.value)}
            />
          )}
        </FormRow>
        <FormRow label={t("hostEditor.tags")} htmlFor="host-tags">
          <div className="field flex h-auto min-h-6 flex-1 flex-wrap items-center gap-1 px-1.5 py-[3px]">
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                title={t("hostEditor.removeTagTitle", { tag })}
                aria-label={t("hostEditor.removeTag", { tag })}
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
              placeholder={tags.length === 0 ? t("hostEditor.addTag") : ""}
              className="h-[18px] min-w-20 flex-1 bg-transparent px-0.5 text-[13px] outline-none"
              onChange={(event) => setTagDraft(event.target.value)}
              onKeyDown={tagKey}
              onBlur={() => addTag(tagDraft)}
            />
          </div>
        </FormRow>
        <FormRow label={t("hostEditor.colour")}>
          <div role="radiogroup" aria-label={t("hostEditor.colour")} className="flex h-6 items-center gap-2">
            <Swatch label={t("hostEditor.automatic")} selected={color === null} onSelect={() => setColor(null)} />
            {HOST_COLORS.map((c) => (
              <Swatch key={c.key} label={t(`colors.${c.key}`)} value={c.value} selected={color === c.key} onSelect={() => setColor(c.key)} />
            ))}
          </div>
        </FormRow>

        <SheetRule />

        {kind === "ssh" && <>
        <div className="shrink-0">
          <FormRow label={t("hostEditor.agents")} top>
            <Checkbox label={t("hostEditor.shareWithAgents")} checked={agentAccess} onChange={setAgentAccess} className="h-6" />
            <Hint>{t("hostEditor.agentsHint")}</Hint>
            {host && <Button size="sm" onClick={() => setTimedAccess(true)}>{t("timedAccess.open")}</Button>}
          </FormRow>
        </div>
        <FormRow label={t("hostEditor.agentForwarding")} top>
          <div role="group" aria-label={t("hostEditor.agentForwarding")} className="flex min-w-0 flex-1 flex-col items-start gap-2">
            {agent && (
              <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
                <label htmlFor="host-agent-socket" className="text-[13px] text-ink2">{t("hostEditor.agentSocket")}</label>
                <TextField id="host-agent-socket" value={agentSocket} list="host-agent-sockets" maxLength={4096}
                  className="min-w-32 flex-1" placeholder={t("hostEditor.sessionAgent")} spellCheck={false}
                  onFocus={() => { void api.knownAgentSockets().then(setKnownSockets).catch(() => setKnownSockets([])); }}
                  onChange={(event) => setAgentSocket(event.target.value)} />
                <datalist id="host-agent-sockets">{knownSockets.map((path) => <option key={path} value={path} />)}</datalist>
              </div>
            )}
            <Checkbox label={t("hostEditor.forwardAgent")} checked={forwardAgent} onChange={setForwardAgent} className="h-6" />
            <Hint>
              {forwardingAllowed
                ? t("hostEditor.forwardAgentHint", { host: label.trim() || address.trim() || t("hostEditor.thisHost") })
                : t("hostEditor.forwardAgentOff")}
            </Hint>
          </div>
        </FormRow>
        </>}
        <FormRow label={t("terminal.cast.label")} top>
          <Checkbox label={t("terminal.cast.host")} checked={!!castFolder} onChange={async on => { if (!on) {setCastFolder(null);return;} try {const path=await choosePath({directory:true}); if(path)setCastFolder(path);} catch(e){setRefusal(errorText(e));} }} />
          {castFolder && <Hint>{castFolder}</Hint>}
        </FormRow>
        {kind === "ssh" && <><FormRow label={t("hosts.monitor.title")}><Checkbox label={t("hosts.monitor.enable")} checked={!monitorOff} onChange={(enabled) => setMonitorOff(!enabled)} /></FormRow>
        <FormRow label={t("hostEditor.persistent.label")} htmlFor="host-persistent-session" top>
          <Popup
            id="host-persistent-session"
            value={persistentSession}
            onChange={(event) => setPersistentSession(event.target.value as PersistentSession)}
          >
            {/* A phone has no client for Mosh or ET to run: they are offered only to a host that already has one. */}
            {PERSISTENT_KINDS.filter((each) => !isPhone(os) || !roams(each) || each === host?.persistentSession).map((each) => (
              <option key={each} value={each}>
                {each === "off" ? t("hostEditor.persistent.off") : kindLabel(each)}
              </option>
            ))}
          </Popup>
          {persistentHints({
            kind: persistentSession,
            host: label.trim() || address.trim() || t("hostEditor.thisHost"),
            jump: jumpHostId !== null,
            tools,
            os,
          }).map((hint) => (
            <Hint key={hint}>{hint}</Hint>
          ))}
        </FormRow>
        <FormRow label={t("hostEditor.containers")} top>
          <Checkbox label={t("hostEditor.containersSudo")} checked={containersSudo} onChange={setContainersSudo} className="h-6" />
          <Hint>{t("hostEditor.containersSudoHint", { host: label.trim() || address.trim() || t("hostEditor.thisHost") })}</Hint>
        </FormRow>
        <FormRow label={t("hostEditor.shellIntegration")} top>
          <Checkbox label={t("hostEditor.shellIntegrationOn")} checked={shellIntegration} onChange={setShellIntegration} className="h-6" />
          <Hint>
            {integrationAllowed
              ? t("hostEditor.shellIntegrationHint", { host: label.trim() || address.trim() || t("hostEditor.thisHost") })
              : t("hostEditor.shellIntegrationOff")}
          </Hint>
        </FormRow>
        <FormRow label={t("hostEditor.journal")} top>
          <Checkbox label={t("hostEditor.journalOn")} checked={journal} onChange={setJournal} className="h-6" />
          <Hint>
            {journal && (!integrationAllowed || !shellIntegration)
              ? t("hostEditor.journalNeedsIntegration")
              : t("hostEditor.journalHint", { host: label.trim() || address.trim() || t("hostEditor.thisHost") })}
          </Hint>
        </FormRow>

        </>}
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
              {t("hostEditor.deleteHost")}
            </Button>
          )
        }
      >
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          {t("common.save")}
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
        background: value ?? "var(--no-colour)",
        boxShadow: selected
          ? "0 0 0 1px var(--color-edge), 0 0 0 2.5px var(--color-float), 0 0 0 4.5px var(--color-ink)"
          : "0 0 0 1px var(--color-edge), inset 0 1px 0 var(--chip-lit)",
      }}
    />
  );
}

/**
 * What the editor says under the persistent session: what the choice does,
 * and what stands in its way here (a jump host, a client this computer does
 * not have, a phone).
 */
export function persistentHints({
  kind,
  host,
  jump,
  tools,
  os,
}: {
  kind: PersistentSession;
  host: string;
  jump: boolean;
  tools: PersistentTools | null;
  os: Os;
}): string[] {
  const hints: string[] = [];
  switch (kind) {
    case "off":
      hints.push(t("hostEditor.persistent.offHint"));
      break;
    case "tmux":
    case "screen":
      hints.push(t("hostEditor.persistent.onHostHint", { tool: kindLabel(kind), host }));
      break;
    case "mosh":
      hints.push(t("hostEditor.persistent.moshHint", { host }));
      break;
    case "eternalTerminal":
      hints.push(t("hostEditor.persistent.etHint", { host }));
      break;
  }
  if (!roams(kind)) return hints;
  if (isPhone(os)) return [...hints, t("hostEditor.persistent.notHere", { tool: kindLabel(kind) })];
  if (jump) hints.push(t("hostEditor.persistent.viaJump", { tool: kindLabel(kind), host }));
  const missing = tools && (kind === "mosh" ? !tools.mosh : !tools.et);
  if (missing) {
    const tool = kind === "mosh" ? "mosh" : "et";
    const where = os === "macos" ? "Mac" : os === "windows" ? "Windows" : "";
    hints.push(sentence(t(`errors.${tool}Missing${where}` as "errors.moshMissing")));
  }
  return hints;
}
