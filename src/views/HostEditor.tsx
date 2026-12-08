import { errorText } from "../lib/errors";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
import { ChevronRight } from "lucide-react";
// Creating and editing a host: a form sheet over the host list.

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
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
  SheetRule,
  SheetTitle,
  Tag,
  TextField,
} from "../components/ui";
import { type Host, type HostInput, type Id, type PersistentSession, type PersistentTools, type QuickSshTarget, api, asCoreError } from "../lib/api";
import { HOST_COLORS, colorKey, hostColor } from "../lib/colors";
import { sentence, t } from "../lib/i18n";
import { PERSISTENT_KINDS, kindLabel, roams } from "../lib/persistent";
import { type Os, isPhone, useOs } from "../lib/platform";
import { type SshAddress, parseSshAddress, sshPort } from "../lib/sshTarget";
import { mutate, useStore } from "../lib/store";

import { SerialBaudField, SerialFields, DEFAULT_SERIAL } from "./SerialFields";
import { HostEditorForm } from "./HostEditorForm";
import type { HostTransport } from "../lib/api";
import { TimedAccess } from "./TimedAccess";

const NEW_GROUP = "__new__";
const ADVANCED_PREFERENCE = "elti.hostEditor.advanced";

export function HostEditor({
  host,
  quickTarget,
  groupId: initialGroup = null,
  onSaved,
  onDelete,
  onClose,
}: {
  host: Host | null;
  /** Prefills a new record for a terminal that is already open. */
  quickTarget?: QuickSshTarget;
  /** The group a new host starts in. */
  groupId?: Id | null;
  onSaved(host: Host): void;
  /** Asks to delete the host; the question is another sheet, so this one closes first. */
  onDelete?(host: Host): void;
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
  const [address, setAddress] = useState(host?.address ?? quickTarget?.address ?? "");
  const [kind,setKind]=useState<HostTransport["kind"]>(host?.transport?.kind ?? "ssh");
  const [serial,setSerial]=useState(host?.transport?.kind === "serial" ? host.transport : DEFAULT_SERIAL);
  const [devices,setDevices]=useState<string[]>([]);
  const serialSupported=useStore(s=>["macos","windows","linux"].includes(s.info?.capabilities.os ?? ""));
  const [port, setPort] = useState(String(host?.port ?? quickTarget?.port ?? fresh.port));
  const [username, setUsername] = useState(host?.username ?? quickTarget?.username ?? fresh.user);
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
  const advancedId = useId();
  const [advancedOpen, setAdvancedOpen] = useState(() => localStorage.getItem(ADVANCED_PREFERENCE) === "true");
  const [advancedRefusal, setAdvancedRefusal] = useState<{ field: "jump" | "socket" | "recording"; message: string } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // What the form holds, against what it held when it opened: Escape and Back ask before dropping a change.
  const now = JSON.stringify([label, address, kind, serial, port, username, password, forgetPassword, keyId, groupId, newGroup, jumpHostId, tags, tagDraft, color, agentAccess, agentSocket, forwardAgent, castFolder, monitorOff, containersSudo, shellIntegration, journal, persistentSession]);
  const [opened] = useState(now);
  const dirty = now !== opened;
  const [saving, setSaving] = useState(false);

  const writing = useRef(false);
  const connectByDefault = !host && !quickTarget;
  const parsed = kind === "ssh" && address !== host?.address ? parseSshAddress(address) : { address: address.trim() };
  const addressProblem = !address.trim()
    ? t(kind === "serial" ? "hostEditor.deviceRequired" : "hostEditor.addressRequired")
    : "error" in parsed
      ? t(parsed.error === "port" ? "hostEditor.addressPortInvalid" : "hostEditor.addressInvalid")
      : null;
  const portNumber = ("port" in parsed ? parsed.port : undefined) ?? sshPort(port.trim());
  const usernameValue = ("username" in parsed ? parsed.username : undefined) ?? username.trim();
  const userProblem = kind === "ssh" && !usernameValue ? t("hostEditor.userRequired") : null;
  const portProblem = kind !== "serial" && portNumber === undefined ? t("hostEditor.portInvalid") : null;
  const baudProblem = kind === "serial" && (!Number.isInteger(serial.baud) || serial.baud < 1 || serial.baud > 4000000)
    ? t("hostEditor.baudInvalid")
    : null;
  const groupProblem = newGroup !== null && !newGroup.trim() ? t("hostEditor.groupRequired") : null;
  const socketEdited = kind === "ssh" && agentSocket !== (host?.agentSocket ?? "");
  const socketPath = agentSocket.trim();
  const socketProblem = socketEdited && socketPath && (
    !socketPath.startsWith("/") || new TextEncoder().encode(socketPath).length > 4096 || /\p{Cc}/u.test(socketPath)
  ) ? t("errors.agentSocketPath") : null;
  const problem = addressProblem ?? portProblem ?? userProblem ?? baudProblem ?? groupProblem ?? socketProblem;

  const advancedHasError = !!(socketProblem || advancedRefusal);
  useEffect(() => {
    if (socketProblem) setAdvancedOpen(true);
  }, [socketProblem]);

  useEffect(() => {
    if (advancedRefusal) {
      document.getElementById(advancedId)?.querySelector('[role="alert"]')?.scrollIntoView?.({ block: "nearest" });
    }
  }, [advancedId, advancedRefusal]);

  const advancedCount = [
    tags.length > 0 || !!tagDraft.trim(),
    color !== null,
    !!castFolder,
    ...(kind === "ssh" ? [
      jumpHostId !== null, agentAccess, !!socketPath, forwardAgent, monitorOff,
      persistentSession !== "off", containersSudo, !shellIntegration, journal,
    ] : []),
    ...(kind === "serial" ? [
      serial.dataBits !== DEFAULT_SERIAL.dataBits, serial.stopBits !== DEFAULT_SERIAL.stopBits,
      serial.parity !== DEFAULT_SERIAL.parity, serial.flow !== DEFAULT_SERIAL.flow,
    ] : []),
  ].filter(Boolean).length;

  const toggleAdvanced = () => {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    localStorage.setItem(ADVANCED_PREFERENCE, String(next));
  };

  const clearAdvancedRefusal = (field: NonNullable<typeof advancedRefusal>["field"]) => {
    setAdvancedRefusal((current) => current?.field === field ? null : current);
  };

  const applyAddress = (draft: SshAddress) => {
    if ("error" in draft) return;
    setAddress(draft.address);
    if (draft.username !== undefined) setUsername(draft.username);
    if (draft.port !== undefined) setPort(String(draft.port));
  };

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

  const save = async (connect: boolean) => {
    if (socketProblem) setAdvancedOpen(true);
    if (problem || writing.current || "error" in parsed) return;
    writing.current = true;
    setSaving(true);
    setRefusal(null);
    setAdvancedRefusal(null);

    let group = groupId;
    if (newGroup !== null) {
      const created = await mutate(() => api.groupSave({ name: newGroup.trim() }), setRefusal);
      if (!created) {
        writing.current = false;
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
      address: parsed.address,
      port: kind === "serial" ? 1 : portNumber ?? 22,
      ...(kind !== "ssh" || host?.transport?.kind && host.transport.kind !== "ssh" ? {transport:kind === "serial" ? serial : {kind}} : {}),
      username: kind === "ssh" ? usernameValue : "",
      password: forgetPassword ? { action: "clear" } : password ? { action: "set", value: password } : { action: "keep" },
      keyId: kind === "ssh" ? keyId : null,
      groupId: group,
      jumpHostId: kind === "ssh" ? jumpHostId : null,
      tags: draft && !tags.includes(draft) ? [...tags, draft] : tags,
      color,
      agentAccess,
      ...(socketEdited ? { agentSocket: socketPath } : {}),
      forwardAgent,
      ...(monitorOff !== (host?.monitorOff ?? false) ? { monitorOff } : {}),
      containersSudo,
      shellIntegration,
      journal,
      // Telnet and serial have no shell on the host to keep: their terminals are plain.
      persistentSession: kind === "ssh" ? persistentSession : "off",
    };
    let advancedSaveError = false;
    const saved = await mutate(async () => {
      try {
        return await api.hostSave(input);
      } catch (error) {
        const { code } = asCoreError(error);
        const field = code === "agentSocketPath" && kind === "ssh" && agent
          ? "socket"
          : kind === "ssh" && ["jumpLoop", "ownJumpHost", "notFound.jumpHost"].includes(code)
            ? "jump"
            : null;
        if (field) {
          advancedSaveError = true;
          setAdvancedRefusal({ field, message: errorText(error) });
          setAdvancedOpen(true);
        }
        throw error;
      }
    }, (message) => {
      if (!advancedSaveError) setRefusal(message);
    });
    writing.current = false;
    setSaving(false);
    if (!saved) return;
    onClose();
    if(castFolder) localStorage.setItem(`elti.cast.host.${saved.id}`,castFolder); else localStorage.removeItem(`elti.cast.host.${saved.id}`);
    onSaved(saved);
    if (connect) useStore.getState().openTerminal(saved);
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
    <Sheet label={title} refusal={refusal ?? advancedRefusal?.message} dirty={dirty && !saving} onClose={() => { if (!writing.current) onClose(); }} onSubmit={() => void save(connectByDefault)}>
      <SheetTitle mark={<HostMark color={markColor} size={11} />}>{title}</SheetTitle>
      <HostEditorForm>
        <FormRow label={t("hostEditor.label")} htmlFor="host-label">
          <TextField
            id="host-label"
            value={label}
            data-autofocus={quickTarget ? true : undefined}
            placeholder={("address" in parsed && parsed.address) || t("hostEditor.labelPlaceholder")}
            onChange={(event) => setLabel(event.target.value)}
          />
        </FormRow>
        <FormRow label={t("hostEditor.line.protocol")} htmlFor="host-protocol"><Popup id="host-protocol" disabled={!!quickTarget} value={kind} onChange={e=>{const next=e.target.value as HostTransport["kind"];setKind(next);if(next!=="serial")setPort(next==="telnet"?"23":"22");if(next==="serial")void api.serialPorts().then(setDevices).catch(error=>setRefusal(errorText(error)));}}>
          <option value="ssh">SSH</option><option value="telnet">Telnet</option>{(serialSupported || kind==="serial") && <option value="serial">{t("hostEditor.line.serial")}</option>}</Popup></FormRow>
        {kind === "telnet" && <Hint>{t("hostEditor.line.insecure")}</Hint>}
        <FormRow label={t(kind === "serial" ? "hostEditor.line.device" : "hostEditor.address")} htmlFor="host-address">
          <TextField
            id="host-address"
            readOnly={!!quickTarget}
            mono
            data-autofocus={quickTarget ? undefined : true}
            className="min-w-[120px] flex-1"
            style={{ width: "auto" }}
            value={address}
            list={kind === "serial" ? "serial-ports" : undefined}
            onFocus={()=>{if(kind === "serial")void api.serialPorts().then(setDevices).catch(e=>setRefusal(errorText(e)));}}
            placeholder={kind === "serial" ? undefined : "server.example.com"}
            aria-describedby={addressProblem ? "host-address-hint" : undefined}
            aria-invalid={!!address.trim() && !!addressProblem}
            onChange={(event) => setAddress(event.target.value)}
            onBlur={() => { if (kind === "ssh" && address !== host?.address) applyAddress(parsed); }}
            onPaste={(event) => {
              if (quickTarget || kind !== "ssh") return;
              const { value, selectionStart, selectionEnd } = event.currentTarget;
              const pasted = value.slice(0, selectionStart ?? 0)
                + event.clipboardData.getData("text")
                + value.slice(selectionEnd ?? value.length);
              const draft = parseSshAddress(pasted);
              if ("error" in draft) {
                if (/[\r\n]/.test(pasted)) {
                  event.preventDefault();
                  setAddress(pasted.replace(/[\r\n]+/g, " "));
                }
                return;
              }
              event.preventDefault();
              applyAddress(draft);
            }}
          />
          {kind === "serial" ? <datalist id="serial-ports">{devices.map(d=><option key={d} value={d}/>)}</datalist> : <><label htmlFor="host-port" className="text-[13px] text-ink2">
            {t("hostEditor.port")}
          </label>
          <TextField
            id="host-port"
            readOnly={!!quickTarget}
            mono
            inputMode="numeric"
            style={{ width: 64 }}
            value={port}
            aria-invalid={!!portProblem}
            aria-describedby={portProblem ? "host-port-hint" : undefined}
            onChange={(event) => setPort(event.target.value)}
          />
          </>}
          {addressProblem && <Hint><span id="host-address-hint">{addressProblem}</span></Hint>}
          {portProblem && <Refusal><span id="host-port-hint">{portProblem}</span></Refusal>}
        </FormRow>

        <SheetRule />

        {kind === "serial" && <SerialBaudField value={serial} change={setSerial} problem={baudProblem} />}
        {kind === "ssh" && <><FormRow label={t("hostEditor.user")} htmlFor="host-user">
          <TextField
            id="host-user"
            readOnly={!!quickTarget}
            mono
            value={username}
            aria-describedby={userProblem ? "host-user-hint" : undefined}
            onChange={(event) => setUsername(event.target.value)}
          />
          {userProblem && <Hint><span id="host-user-hint">{userProblem}</span></Hint>}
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
              aria-describedby={groupProblem ? "host-group-hint" : undefined}
              onChange={(event) => setNewGroup(event.target.value)}
            />
          )}
          {groupProblem && <Hint><span id="host-group-hint">{groupProblem}</span></Hint>}
        </FormRow>
        <SheetRule />
        <button
          id="host-advanced"
          type="button"
          className="host-advanced-toggle"
          aria-expanded={advancedOpen}
          aria-controls={advancedId}
          onClick={toggleAdvanced}
        >
          <ChevronRight size={14} aria-hidden className="flex-none" />
          <span>{t("hostEditor.advanced")}</span>
          {advancedCount > 0 && <> <span className="text-[11px] text-ink3">{t("hostEditor.advancedChanged", { count: advancedCount })}</span></>}
          {advancedHasError && <> <span className="text-[11px] text-bad">{t("hostEditor.advancedError")}</span></>}
        </button>
        <div id={advancedId} hidden={!advancedOpen}>
          {advancedOpen && (
            <div className="flex flex-col gap-2.5">
              {kind === "serial" && <SerialFields value={serial} change={setSerial} />}
              {kind === "ssh" && (
                <FormRow label={t("hostEditor.jump")} htmlFor="host-jump">
                  <Popup id="host-jump" value={jumpHostId ?? ""}
                    aria-invalid={advancedRefusal?.field === "jump"}
                    aria-describedby={advancedRefusal?.field === "jump" ? "host-jump-error" : undefined}
                    onChange={(event) => {
                      setJumpHostId(event.target.value || null);
                      clearAdvancedRefusal("jump");
                    }}>
                    <option value="">{t("common.none")}</option>
                    {vault.hosts
                      .filter((other) => other.id !== host?.id)
                      .map((other) => (
                        <option key={other.id} value={other.id}>
                          {other.label}
                        </option>
                      ))}
                  </Popup>
                  {advancedRefusal?.field === "jump" && <Refusal><span id="host-jump-error">{advancedRefusal.message}</span></Refusal>}
                </FormRow>
              )}
              <FormRow label={t("hostEditor.tags")} htmlFor="host-tags">
                <div className="host-tags-field field flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-1 px-1.5 py-[3px]">
                  {tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className="max-w-full"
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
                <div role="radiogroup" aria-label={t("hostEditor.colour")} className="flex min-h-6 flex-wrap items-center gap-2">
                  <Swatch label={t("hostEditor.automatic")} selected={color === null} onSelect={() => setColor(null)} />
                  {HOST_COLORS.map((c) => (
                    <Swatch key={c.key} label={t(`colors.${c.key}`)} value={c.value} selected={color === c.key} onSelect={() => setColor(c.key)} />
                  ))}
                </div>
              </FormRow>

              <SheetRule />

              {kind === "ssh" && (
                <>
                  <FormRow label={t("hostEditor.agents")} top>
                    <Checkbox label={t("hostEditor.shareWithAgents")} checked={agentAccess} onChange={setAgentAccess} className="h-6" />
                    <Hint>{t("hostEditor.agentsHint")}</Hint>
                    {host && <Button size="sm" onClick={() => setTimedAccess(true)}>{t("timedAccess.open")}</Button>}
                  </FormRow>
                  <FormRow label={t("hostEditor.agentForwarding")} top>
                    <div role="group" aria-label={t("hostEditor.agentForwarding")} className="flex min-w-0 flex-1 flex-col items-start gap-2">
                      {agent && (
                        <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
                          <label htmlFor="host-agent-socket" className="text-[13px] text-ink2">{t("hostEditor.agentSocket")}</label>
                          <TextField id="host-agent-socket" value={agentSocket} list="host-agent-sockets" maxLength={4096}
                            className="min-w-32 flex-1" placeholder={t("hostEditor.sessionAgent")} spellCheck={false}
                            onFocus={() => { void api.knownAgentSockets().then(setKnownSockets).catch(() => setKnownSockets([])); }}
                            aria-invalid={!!socketProblem || advancedRefusal?.field === "socket"}
                            aria-describedby={socketProblem || advancedRefusal?.field === "socket" ? "host-agent-socket-error" : undefined}
                            onChange={(event) => {
                              setAgentSocket(event.target.value);
                              clearAdvancedRefusal("socket");
                            }} />
                          {(socketProblem || advancedRefusal?.field === "socket") && (
                            <Refusal><span id="host-agent-socket-error">{socketProblem ?? advancedRefusal?.message}</span></Refusal>
                          )}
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
                </>
              )}
              <FormRow label={t("terminal.cast.label")} top>
                <Checkbox label={t("terminal.cast.host")} checked={!!castFolder} onChange={async (on) => {
                  clearAdvancedRefusal("recording");
                  if (!on) {
                    setCastFolder(null);
                    return;
                  }
                  try {
                    const path = await choosePath({ directory: true });
                    if (path) setCastFolder(path);
                  } catch (error) {
                    setAdvancedRefusal({ field: "recording", message: errorText(error) });
                    setAdvancedOpen(true);
                  }
                }} />
                {castFolder && <Hint>{castFolder}</Hint>}
                {advancedRefusal?.field === "recording" && <Refusal>{advancedRefusal.message}</Refusal>}
              </FormRow>
              {kind === "ssh" && (
                <>
                  <FormRow label={t("hosts.monitor.title")}>
                    <Checkbox label={t("hosts.monitor.enable")} checked={!monitorOff} onChange={(enabled) => setMonitorOff(!enabled)} />
                  </FormRow>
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

                </>
              )}
            </div>
          )}
        </div>
        <Refusal>{refusal}</Refusal>
      </HostEditorForm>
      <SheetFooter
        danger={
          host && onDelete && (
            <Button
              kind="danger"
              disabled={saving}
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
        <Button size="lg" keys="esc" onClick={onClose} disabled={saving}>
          {t("common.cancel")}
        </Button>
        {connectByDefault && (
          <Button size="lg" disabled={!!problem || saving} aria-describedby={problem || saving ? "host-save-hint" : undefined} onClick={() => void save(false)}>
            {t("common.save")}
          </Button>
        )}
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!!problem || saving} aria-describedby={problem || saving ? "host-save-hint" : undefined}>
          {connectByDefault ? t("hostEditor.saveAndConnect") : t("common.save")}
        </Button>
        <p id="host-save-hint" aria-live="polite" className="basis-full text-right text-[11px] leading-[14px] text-ink2 empty:hidden">
          {saving ? t("hostEditor.saving") : problem ? t("hostEditor.cannotSave", { reason: problem }) : null}
        </p>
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
