// What the Environments screen, the + menu of the tab bar and the palette say
// about profiles in common: their groups, in which order, under what names,
// and what is open with them.

import type { Container, ContainerEngine, EnvironmentGroup, EnvironmentList, EnvironmentProfile, HostContainers, Id } from "./api";
import { locale, t } from "./i18n";
import { type KeyLike, isShortcut, shortcutText } from "./shortcuts";
import type { TerminalPane } from "./store";

/** The order the groups are listed in; containers come after these, an engine each. */
export const GROUP_ORDER: EnvironmentGroup[] = ["local", "wsl", "visualStudio", "unixTools", "custom"];

/** One group of the list: a kind of source, for Visual Studio one installation, for containers one engine. */
export interface ProfileGroup {
  key: string;
  group: EnvironmentGroup;
  label: string;
  profiles: EnvironmentProfile[];
  /** The engine of a group of containers. */
  engine?: ContainerEngine;
  /** The saved host of a group of containers on a host: its engine's, or the host alone while it has none to show (not looked at yet, being looked at, nothing installed, out of reach). */
  host?: HostContainers;
}

/** The saved host an engine id names (`ssh:<host>:docker`, `ssh:<host>:pct`, `ssh:<host>:qm`), or `null` for an engine of this computer. */
export function hostOfEngine(engine: string | null | undefined): Id | null {
  const match = /^ssh:([^:]+):(docker|podman|pct|qm)$/.exec(engine ?? "");
  return match ? match[1] : null;
}

/** Whether a profile is a virtual machine's (Proxmox VM): what opens is its serial console, and there is no shell to choose. */
export function isVm(profile: Pick<EnvironmentProfile, "engine"> | null | undefined): boolean {
  return /^ssh:[^:]+:qm$/.test(profile?.engine ?? "");
}

/**
 * How a running virtual machine is entered: by its serial console (it has
 * the port, or its config could not be read and `qm` will say), over SSH
 * through its node (no port, but its agent told an address), or not at all
 * yet. `null` for what is no running machine.
 */
export function vmEntry(profile: EnvironmentProfile): "console" | "ssh" | "none" | null {
  const current = profile.container?.current;
  if (!isVm(profile) || !current || current.state !== "running") return null;
  const vm = current.vm;
  if (!vm || !vm.configKnown || vm.serial) return "console";
  return (current.addresses ?? []).length > 0 ? "ssh" : "none";
}

/** A size in MiB as a list has room for: "512 MiB", "64 GiB", "1.5 GiB". */
export function mibText(mib: number): string {
  if (mib < 1024) return t("units.mib", { value: mib });
  const gib = mib / 1024;
  return t("units.gib", { value: new Intl.NumberFormat(locale(), { maximumFractionDigits: gib < 10 ? 1 : 0 }).format(gib) });
}

/** The name of the group of shells of this device: "This Mac", "Windows", "This computer", "This phone". */
export function localGroupLabel(os: string | undefined): string {
  const key = os === "macos" || os === "windows" || os === "android" ? os : "linux";
  return t(`environments.groups.local.${key}`);
}

export function groupLabel(group: EnvironmentGroup, os: string | undefined, label?: string | null): string {
  if (group === "local") return localGroupLabel(os);
  if ((group === "visualStudio" || group === "container") && label) return label;
  return t(`environments.groups.${group}`);
}

/**
 * The containers' groups: one for each engine of this computer in the order
 * the core found them, then the saved hosts in theirs, each with a group for
 * each of its engines, or one of its own while it has none to show. Those of
 * this computer are listed when they have profiles or something to say (an
 * engine that did not answer has no containers, but its note); a host always,
 * as its group says how it stands.
 */
export function engineGroups(
  profiles: readonly EnvironmentProfile[],
  engines: readonly ContainerEngine[],
  hosts: readonly HostContainers[] = [],
): ProfileGroup[] {
  const groupOf = (engine: ContainerEngine): ProfileGroup => ({
    key: `container:${engine.id}`,
    group: "container",
    label: engine.name,
    profiles: profiles.filter((p) => p.group === "container" && p.engine === engine.id),
    engine,
    host: engine.host ? hosts.find((h) => h.host === engine.host) : undefined,
  });
  const out: ProfileGroup[] = engines.filter((e) => !e.host || !hosts.some((h) => h.host === e.host)).map(groupOf);
  for (const host of hosts) {
    const own = engines.filter((e) => e.host === host.host);
    if (own.length > 0) out.push(...own.map(groupOf));
    else out.push({ key: `host:${host.host}`, group: "container", label: host.label, profiles: [], host });
  }
  // A profile of an engine no longer found: with its host, or in a group of its own name.
  for (const profile of profiles.filter((p) => p.group === "container" && !engines.some((e) => e.id === p.engine))) {
    const host = hostOfEngine(profile.engine);
    const key = host && out.some((g) => g.key === `host:${host}`) ? `host:${host}` : `container:${profile.engine ?? ""}`;
    let entry = out.find((g) => g.key === key);
    if (!entry) {
      entry = { key, group: "container", label: profile.groupLabel ?? profile.engine ?? "", profiles: [] };
      out.push(entry);
    }
    entry.profiles.push(profile);
  }
  return out.filter((g) => g.profiles.length > 0 || g.engine?.problem || g.host);
}

/** The names of the engines a host is asked for: products, never the programs' names. */
const HOST_PRODUCTS: Record<ContainerEngine["kind"], string> = { docker: "Docker", podman: "Podman", proxmoxLxc: "Proxmox LXC", proxmoxVm: "Proxmox VM" };

/** What an engine is, without where: "Docker Desktop", "colima"; on a host (whose name its group has), "Docker", "Podman" or "Proxmox LXC". */
export function engineProduct(engine: ContainerEngine): string {
  if (!engine.host) return engine.name;
  return HOST_PRODUCTS[engine.kind] ?? HOST_PRODUCTS.docker;
}

/** The saved hosts whose engines are asked again while their list is on the screen: those that tell of no changes (Proxmox LXC) and answered the last time. */
export function hostsAskedAgain(list: EnvironmentList | null): Id[] {
  const hosts = (list?.engines ?? []).filter((e) => e.host && e.askedAgain && !e.problem).map((e) => e.host!);
  return [...new Set(hosts)].sort();
}

/** Where an engine is, as its group says it: "context desktop-linux", "/var/run/docker.sock", "rootless, …"; on a host, "Docker 27.3, over SSH". */
export function engineWhere(engine: ContainerEngine): string {
  if (engine.host) {
    const product = engineProduct(engine);
    return t("containers.where.overSsh", { engine: engine.version ? `${product} ${shortVersion(engine.version)}` : product });
  }
  if (engine.machine) return t("containers.where.machine");
  if (engine.context && engine.context !== "default") return t("containers.where.context", { name: engine.context });
  if (engine.socket) return engine.rootless ? t("containers.where.rootless", { socket: engine.socket }) : engine.socket;
  return engine.context ? t("containers.where.context", { name: engine.context }) : "";
}

/** A span of time as a status has room for: "4 s", "12 min", "3 h", "6 d". */
export function shortSpan(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return t("units.seconds", { count: seconds });
  if (seconds < 3600) return t("units.minutes", { count: Math.floor(seconds / 60) });
  if (seconds < 86_400) return t("units.hours", { count: Math.floor(seconds / 3600) });
  return t("units.days", { count: Math.floor(seconds / 86_400) });
}

export type StatusTone = "good" | "off" | "warn" | "bad";

/** A container's state as the list says it: "Running, 3 h", "Exited (0) 2 h ago"; a locked one says by what, after its state. */
export function containerStatus(container: Container | null | undefined, now = Date.now()): { text: string; tone: StatusTone } {
  const status = plainStatus(container, now);
  if (!container?.lock) return status;
  return { text: t("containers.status.locked", { status: status.text, lock: container.lock }), tone: "warn" };
}

function plainStatus(container: Container | null | undefined, now: number): { text: string; tone: StatusTone } {
  if (!container) return { text: t("containers.status.gone"), tone: "off" };
  // An engine that keeps no exit code (Proxmox LXC) says only that it is stopped.
  if (container.state === "exited" && container.exitCode === null) return { text: t("containers.status.stopped"), tone: "off" };
  switch (container.state) {
    case "running":
      return {
        text: container.startedAt ? t("containers.status.running", { span: shortSpan(now - container.startedAt) }) : t("containers.status.runningNow"),
        tone: "good",
      };
    case "exited":
    case "dead": {
      const code = container.exitCode ?? 0;
      const text =
        container.state === "dead"
          ? t("containers.status.dead")
          : container.finishedAt
            ? t("containers.status.exited", { code, span: shortSpan(now - container.finishedAt) })
            : t("containers.status.exitedNow", { code });
      return { text, tone: code === 0 && container.state === "exited" ? "off" : "bad" };
    }
    case "restarting":
      return { text: t("containers.status.restarting", { count: container.restarts }), tone: "warn" };
    case "paused":
      return { text: t("containers.status.paused"), tone: "warn" };
    case "removing":
      return { text: t("containers.status.removing"), tone: "off" };
    default:
      return { text: t("containers.status.created"), tone: "off" };
  }
}

/** Whether the container a profile follows runs now. */
export function containerRunning(profile: EnvironmentProfile): boolean {
  return profile.container?.current?.state === "running";
}

/** The shell column of a container: "bash", "sh · no bash", "sh", or one's own. */
export function containerShell(profile: EnvironmentProfile): { shell: string; note: string | null } {
  // A virtual machine has no shell of the profile's: its serial console, where it has the port.
  if (isVm(profile)) {
    const vm = profile.container?.current?.vm;
    return { shell: vm?.configKnown && !vm.serial ? t("vms.noConsoleShort") : t("vms.consoleShort"), note: null };
  }
  const shell = profile.container?.shell;
  if (shell?.kind === "bashThenSh" && profile.container?.current?.hasBash === false) return { shell: "sh", note: t("containers.noBash") };
  return { shell: profile.program, note: null };
}

/** The engine a container profile runs in. */
export function engineOf(profile: EnvironmentProfile, list: EnvironmentList | null): ContainerEngine | null {
  return list?.engines.find((e) => e.id === profile.engine) ?? null;
}

/** Profiles in their groups, in the list's order; a Visual Studio installation each gets its own. */
export function groupProfiles(profiles: readonly EnvironmentProfile[], os: string | undefined): ProfileGroup[] {
  const out: ProfileGroup[] = [];
  for (const group of GROUP_ORDER) {
    for (const profile of profiles.filter((p) => p.group === group)) {
      const key = group === "visualStudio" ? `${group}:${profile.groupLabel ?? ""}` : group;
      let entry = out.find((g) => g.key === key);
      if (!entry) {
        entry = { key, group, label: groupLabel(group, os, profile.groupLabel), profiles: [] };
        out.push(entry);
      }
      entry.profiles.push(profile);
    }
  }
  return out;
}

/** The keys that open a new local tab: ⌘T on a Mac, Ctrl+Shift+T elsewhere. */
export function newTabKeys(mac: boolean): string {
  return shortcutText("newLocalTerminal", mac);
}

/** The keys that show Environments: ⇧⌘E on a Mac, Ctrl+Shift+M elsewhere (Ctrl+Shift+E splits a terminal). */
export function showEnvironmentsKeys(mac: boolean): string {
  return shortcutText("showEnvironments", mac);
}

/** Whether a keystroke is the one that shows Environments. */
export function isShowEnvironments(event: KeyLike, mac: boolean): boolean {
  return isShortcut(event, "showEnvironments", mac);
}

/** The profile a local pane runs: the one it was opened with, or the one new tabs opened then. */
export function paneProfile(pane: TerminalPane, list: EnvironmentList | null): Id | null {
  if (pane.hostId !== null || pane.quickTarget) return null;
  return pane.profileId ?? list?.defaultProfile ?? null;
}

/** How many local panes with an open shell run each profile. */
export function openCounts(panes: readonly TerminalPane[], list: EnvironmentList | null): Map<Id, number> {
  const counts = new Map<Id, number>();
  for (const pane of panes) {
    if (pane.status !== "open") continue;
    const id = paneProfile(pane, list);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** A path with the home folder written as `~`. */
export function homeShort(path: string, home: string | undefined): string {
  if (!home || !path) return path;
  if (path === home) return "~";
  const sep = home.includes("\\") ? "\\" : "/";
  return path.startsWith(home + sep) ? `~${sep}${path.slice(home.length + 1)}` : path;
}

/**
 * A program as a list has room for: on Windows, those always on `PATH` (in
 * the Windows folder, PowerShell 7) by their file name alone.
 */
export function shortProgram(program: string): string {
  const onPath = /^[A-Za-z]:\\Windows\\/i.test(program) || /\\PowerShell\\[^\\]+\\pwsh\.exe$/i.test(program);
  return onPath ? program.slice(program.lastIndexOf("\\") + 1) : program;
}

/** What a profile runs, on one line: the program and its arguments; `full` keeps the program's whole path. */
export function commandLine(profile: EnvironmentProfile, home?: string, full = false): string {
  const program = full ? profile.program : homeShort(shortProgram(profile.program), home);
  return profile.args ? `${program} ${profile.args}` : program;
}

/** `5.2.37` → `5.2`: what a status bar has room for. */
export function shortVersion(version: string): string {
  return version.split(".").slice(0, 2).join(".");
}

/** Profiles the + menu and the palette offer: shown, offered, still there; containers while they run. */
export function offered(list: EnvironmentList | null): EnvironmentProfile[] {
  // A virtual machine only while its console can be opened: the menu has no room to say why it cannot.
  return (list?.profiles ?? []).filter(
    (p) => !p.hidden && p.inMenu && !p.missing && (p.group !== "container" || (containerRunning(p) && (!isVm(p) || vmEntry(p) === "console"))),
  );
}
