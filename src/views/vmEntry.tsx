// How a virtual machine on a Proxmox node is entered (Proxmox VM), by
// preference: its serial console in a tab (`qm terminal`, where its config
// has a serial port); over SSH through the node as a jump host, where it has
// no port but its guest agent told an address; and where there is neither,
// not at all, with what to do on the node to get a console. The list, its
// keys, the context menu, the inspector and the phone all take this from
// here.

import { openUrl } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Confirm, FormRow, Hint, Para, Popup, Refusal, Sheet, SheetFooter, SheetForm, SheetTitle, TextField } from "../components/ui";
import { type EnvironmentList, type EnvironmentProfile, type Host, type HostInput, api } from "../lib/api";
import { DOCS_URL } from "../lib/commands";
import type { MenuAction } from "../lib/contextMenu";
import { engineOf, isVm, vmEntry } from "../lib/environments";
import { language, t } from "../lib/i18n";
import { mutate, notifyError, useStore } from "../lib/store";

/** The command that gives machine `id` a serial port, as it is run on the node. */
export function serialCommand(id: string): string {
  return `qm set ${id} -serial0 socket`;
}

/** Where the documentation says how to turn the serial console on, in the language of the interface. */
export function serialGuideUrl(): string {
  const prefix = { en: "", ru: "ru/", "zh-Hans": "zh/" }[language()];
  return `${DOCS_URL.replace(/docs\/$/, `${prefix}docs/`)}environments/#serial-console`;
}

export function openSerialGuide(): void {
  void openUrl(serialGuideUrl()).catch((error) => notifyError(error));
}

/** The saved host a machine was connected to before: one reached through its node at one of its addresses. */
export function savedVmHost(profile: EnvironmentProfile, node: string | null, hosts: readonly Host[]): Host | null {
  const addresses = profile.container?.current?.addresses ?? [];
  return hosts.find((host) => host.jumpHostId === node && addresses.includes(host.address)) ?? null;
}

/**
 * Opens a profile as its kind is opened: a virtual machine without a console
 * gets the sheet that connects over SSH, or the one that says why nothing
 * opens; everything else opens in a tab or a split. `actions`: what a
 * machine offers besides (Connect over SSH…), for the menu and the inspector.
 */
export function useVmEntry(list: EnvironmentList | null) {
  const openEnvironment = useStore((s) => s.openEnvironment);
  const [connecting, setConnecting] = useState<EnvironmentProfile | null>(null);
  const [explaining, setExplaining] = useState<EnvironmentProfile | null>(null);

  const open = (profile: EnvironmentProfile, where?: "tab" | "split") => {
    const entry = vmEntry(profile);
    if (entry === "ssh") setConnecting(profile);
    else if (entry === "none") setExplaining(profile);
    else if (where) openEnvironment(profile.id, where);
    else openEnvironment(profile.id);
  };

  const actions = (profile: EnvironmentProfile): MenuAction[] => {
    const current = profile.container?.current;
    if (!isVm(profile) || !current) return [];
    return [
      {
        id: "connectSsh",
        label: t("vms.details.connectSsh"),
        // Only its guest agent knows the address, and only while it runs.
        disabled: current.state !== "running" || (current.addresses ?? []).length === 0,
        run: () => setConnecting(profile),
      },
    ];
  };

  const element = (
    <>
      {connecting && <VmSshSheet profile={connecting} list={list} onClose={() => setConnecting(null)} />}
      {explaining && <NoConsole profile={explaining} onClose={() => setExplaining(null)} />}
    </>
  );

  return { open, actions, element };
}

/** Why nothing opens in a machine that has neither a serial port nor a known address, and where it says how to get one. */
function NoConsole({ profile, onClose }: { profile: EnvironmentProfile; onClose(): void }) {
  const { t } = useTranslation();
  const id = profile.container?.current?.id ?? "";
  return (
    <Confirm title={t("vms.none.title", { name: profile.name })} confirm={t("vms.details.guide")} onConfirm={openSerialGuide} onClose={onClose}>
      {t("vms.none.text")} <span className="selectable font-mono text-ink">{serialCommand(id)}</span>
    </Confirm>
  );
}

/**
 * Connect over SSH…: the machine becomes a saved host whose jump host is its
 * Proxmox node, with the user chosen here, and a session to it opens. One
 * saved before is connected to as it is.
 */
export function VmSshSheet({ profile, list, onClose }: { profile: EnvironmentProfile; list: EnvironmentList | null; onClose(): void }) {
  const { t } = useTranslation();
  const hosts = useStore((s) => s.vault.hosts);
  const keys = useStore((s) => s.vault.keys);
  const fresh = useStore((s) => s.settings.newHost);
  const node = engineOf(profile, list)?.host ?? null;
  const through = hosts.find((host) => host.id === node) ?? null;
  const addresses = profile.container?.current?.addresses ?? [];
  const saved = savedVmHost(profile, node, hosts);
  const [address, setAddress] = useState(addresses[0] ?? "");
  const [user, setUser] = useState(fresh.user || "root");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = t("vms.ssh.title", { name: profile.name });
  const problem = !through ? t("vms.ssh.noNode") : !saved && !address ? t("vms.ssh.noAddress") : !saved && !user.trim() ? t("vms.ssh.userRequired") : null;

  const connect = async () => {
    if (busy) return;
    if (problem) {
      setRefusal(problem);
      return;
    }
    if (saved) {
      onClose();
      useStore.getState().openTerminal(saved);
      return;
    }
    setBusy(true);
    setRefusal(null);
    const input: HostInput = {
      label: profile.name,
      address,
      port: 22,
      username: user.trim(),
      password: { action: "keep" },
      // As any new host: the key Settings, Connections names, if it is still there.
      keyId: keys.some((key) => key.id === fresh.keyId) ? fresh.keyId : null,
      groupId: through?.groupId ?? null,
      jumpHostId: node,
      tags: [],
      color: null,
      agentAccess: false,
    };
    const host = await mutate(() => api.hostSave(input), setRefusal);
    setBusy(false);
    if (!host) return;
    onClose();
    useStore.getState().openTerminal(host);
  };

  return (
    <Sheet label={title} width={460} refusal={refusal} onClose={onClose} onSubmit={() => void connect()}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        {saved ? (
          <Para className="px-6 pb-2">{t("vms.ssh.saved", { host: saved.label, user: saved.username, address: saved.address, node: through?.label ?? "" })}</Para>
        ) : (
          <>
            <FormRow label={t("vms.ssh.address")} htmlFor="vm-ssh-address">
              {addresses.length > 1 ? (
                <Popup id="vm-ssh-address" className="min-w-0 flex-1" value={address} onChange={(event) => setAddress(event.target.value)}>
                  {addresses.map((each) => (
                    <option key={each} value={each}>
                      {each}
                    </option>
                  ))}
                </Popup>
              ) : (
                <span id="vm-ssh-address" className="selectable min-w-0 flex-1 truncate font-mono text-[12px]">
                  {address || "–"}
                </span>
              )}
            </FormRow>
            <FormRow label={t("vms.ssh.user")} htmlFor="vm-ssh-user">
              <TextField id="vm-ssh-user" mono data-autofocus spellCheck={false} autoCapitalize="none" value={user} onChange={(event) => setUser(event.target.value)} />
            </FormRow>
            <FormRow label={t("vms.ssh.through")}>
              <span className="min-w-0 flex-1 truncate">{through?.label ?? "–"}</span>
              <Hint>{t("vms.ssh.hint", { name: profile.name, node: through?.label ?? "" })}</Hint>
            </FormRow>
          </>
        )}
        {refusal && (
          <FormRow label="">
            <Refusal>{refusal}</Refusal>
          </FormRow>
        )}
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy}>
          {t("vms.ssh.connect")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
