// What the Environments screen, the + menu of the tab bar and the palette say
// about profiles in common: their groups, in which order, under what names,
// and what is open with them.

import type { EnvironmentGroup, EnvironmentList, EnvironmentProfile, Id } from "./api";
import { t } from "./i18n";
import { type KeyLike, isShortcut, shortcutText } from "./shortcuts";
import type { TerminalPane } from "./store";

/** The order the groups are listed in. Containers will come after these. */
export const GROUP_ORDER: EnvironmentGroup[] = ["local", "wsl", "visualStudio", "unixTools", "custom"];

/** One group of the list: a kind of source, and for Visual Studio one installation. */
export interface ProfileGroup {
  key: string;
  group: EnvironmentGroup;
  label: string;
  profiles: EnvironmentProfile[];
}

/** The name of the group of shells of this device: "This Mac", "Windows", "This computer", "This phone". */
export function localGroupLabel(os: string | undefined): string {
  const key = os === "macos" || os === "windows" || os === "android" ? os : "linux";
  return t(`environments.groups.local.${key}`);
}

export function groupLabel(group: EnvironmentGroup, os: string | undefined, label?: string | null): string {
  if (group === "local") return localGroupLabel(os);
  if (group === "visualStudio" && label) return label;
  return t(`environments.groups.${group}`);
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
  if (pane.hostId !== null) return null;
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

/** Profiles the + menu and the palette offer: shown, offered, still there. */
export function offered(list: EnvironmentList | null): EnvironmentProfile[] {
  return (list?.profiles ?? []).filter((p) => !p.hidden && p.inMenu && !p.missing);
}
