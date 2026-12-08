// Application state: the vault as last read from the core, the open tabs and
// the transient UI bits (questions from the core, the status notice, transfers).

import { create } from "zustand";

import {
  type AppInfo,
  type CoreError,
  DEFAULT_SETTINGS,
  type ForwardStatus,
  type Host,
  type Collision,
  type EnvironmentGroup,
  type EnvironmentList,
  type EnvironmentProfile,
  type Id,
  type KubeTarget,
  type OnExisting,
  type Question,
  type QuickSshTarget,
  type Settings,
  type TransferProgress,
  type Vault,
  api,
  errorMessage,
} from "./api";
import { hostColor } from "./colors";
import { type ErrorHandlers, type OfferedAction, errorHost, errorText, offeredActions } from "./errors";
import { hostTarget } from "./format";
import { applyLanguageSetting, setSystemLanguages, t } from "./i18n";
import { noticeText } from "./noticeText";
import { type Os, onThisMachine } from "./platform";
import { applyAppearanceSetting } from "./theme";
import { moved } from "./tabStrip";
import { type RateSample, addSample, rateOf } from "./transferRate";

export type Section = "hosts" | "environments" | "forwards" | "snippets" | "keys" | "knownHosts";

/**
 * What the Environments list is narrowed to from the source list: one group,
 * all of them, all containers (`container`), one engine's (`engine:docker:colima`), or
 * one saved host's (`host:<id>`).
 */
export type EnvironmentFilter = EnvironmentGroup | "all" | "kubernetes" | `engine:${string}` | `host:${string}`;

/** What the host list is narrowed to from the source list. */
export type HostFilter = { kind: "all" } | { kind: "team" } | { kind: "group"; id: Id } | { kind: "tag"; tag: string };

/** Id of the tab that shows the vault. It always exists and cannot be closed. */
export const HOME = "home";

interface TabBase {
  id: string;
  /** The host's label; empty for the local shell, which `tabTitle` names. */
  title: string;
  /** `user@host`; empty for the local shell, which `tabTarget` describes. */
  target: string;
  /** Colour label of the host this tab belongs to; `null` for this computer. */
  color: string | null;
}

/**
 * One shell in a terminal tab, in a pane of its own with a connection of its
 * own. A tab's first pane has the tab's id.
 */
export interface TerminalPane {
  kubernetes?: KubeTarget;
  sessionId?: Id;
  recording?: boolean;
  id: string;
  /** A saved host, if the pane has one. */
  hostId: Id | null;
  /** A direct SSH target, kept until the pane reconnects using a saved host. */
  quickTarget?: QuickSshTarget;
  /**
   * For a shell on this machine, the environment profile it runs; `null`
   * for the one new local tabs open (as it was when the pane opened).
   */
  profileId?: Id | null;
  /** The folder the shell says it is in (OSC 7, OSC 9;9). */
  cwd?: string | null;
  /** On this machine: the folder of the process in the terminal's foreground, as the core sees it. */
  seenCwd?: string | null;
  /** The program running in the shell, `null` at its prompt: the terminal's foreground here, the shell's hooks on a host. */
  program?: string | null;
  /** The command line it runs, where the shell said (OSC 133). */
  command?: string | null;
  /** The Git branch of the folder, or the short commit of a detached HEAD. */
  branch?: string | null;
  detached?: boolean;
  /** The window title the shell or a program set (OSC 0/2). */
  shellTitle?: string | null;
  /** The shell marks its prompts (OSC 133): Elti's hooks, or the user's own. */
  hooked?: boolean;
  /** The host's label; empty for the local shell, which `paneTitle` names. */
  title: string;
  /** `user@host`; empty for the local shell. */
  target: string;
  /** Colour label of the host; `null` for this computer. */
  color: string | null;
  status: "connecting" | "open" | "closed" | "failed";
  /** Why the session is not open, when it is not. */
  note: string | null;
  /** Bumped by every new connection to the shell; the screen and its scrollback stay. */
  attempt: number;
  /** Typed into the shell once it is up (used to run snippets). */
  initialInput: string | null;
  /** Whether a shell was ever open in this pane: until then there is no output to keep. */
  opened: boolean;
  /**
   * When the session opened, in milliseconds since the epoch: the menu bar
   * item's panel says how long it has been open. A connection that came
   * back after a drop keeps it; one opened again starts it over.
   */
  openedAt?: number | null;
  /** When an open connection went away underneath the shell; `null` while it holds. */
  lostAt: number | null;
  /** When the last connection or attempt failed, to count the next try from. */
  failedAt: number | null;
  /** Attempts made since the connection was lost. */
  retries: number;
  /**
   * Reopened from last time on a host that would ask something (a new host
   * key, a password): it waits on its connection steps for Connect rather
   * than putting questions up at the start.
   */
  held?: boolean;
  /**
   * The server closed the session without saying how the shell ended (no
   * exit status) while the connection held: it ended, nothing was lost, and
   * the banner offers to open it again.
   */
  withoutStatus?: boolean;
  /**
   * The tmux or screen session the pane attaches to, on a host with one
   * (src/lib/persistent.ts): named at its first connection and kept, so that
   * every later one comes back to it.
   */
  session?: string | null;
}

/** Where a new pane goes beside the one it is split from. */
export type SplitDirection = "right" | "down";

/**
 * How a tab's panes share it: one pane, or parts side by side ("right") or
 * one above the other ("down"), each with its share of the split's room
 * (`sizes`, fractions adding up to 1; equal shares when there are none).
 */
export type PaneLayout = { pane: string } | PaneSplit;
export type PaneSplit = { split: SplitDirection; parts: PaneLayout[]; sizes?: number[] };

/**
 * The share of its room a pane split right keeps, the new pane taking the
 * rest, as in the mockup (Split.dc.html: 1 to 1.35 at 1440 px). Split down,
 * the two share it equally.
 */
export const SPLIT_KEEPS: Record<SplitDirection, number> = { right: 0.45, down: 0.5 };

/** The shares of a split's parts, as fractions of its room adding up to 1. */
export function sharesOf(split: PaneSplit): number[] {
  const { sizes, parts } = split;
  if (sizes && sizes.length === parts.length && sizes.every((size) => Number.isFinite(size) && size > 0)) {
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return sizes.map((size) => size / total);
  }
  return parts.map(() => 1 / parts.length);
}

/** The split at `path` (indices into `parts` from the top), or `null`. */
export function splitAt(layout: PaneLayout, path: readonly number[]): PaneSplit | null {
  let node: PaneLayout | undefined = layout;
  for (const index of path) node = node && "split" in node ? node.parts[index] : undefined;
  return node && "split" in node ? node : null;
}

/** The layout with the split at `path` given new shares; `undefined` shares it equally. */
export function resizeLayout(layout: PaneLayout, path: readonly number[], sizes: number[] | undefined): PaneLayout {
  if (!("split" in layout)) return layout;
  if (path.length === 0) {
    if (sizes && sizes.length !== layout.parts.length) return layout;
    const { sizes: _old, ...rest } = layout;
    return sizes ? { ...rest, sizes } : rest;
  }
  const [index, ...deeper] = path;
  const part = layout.parts[index];
  if (!part) return layout;
  const parts = [...layout.parts];
  parts[index] = resizeLayout(part, deeper, sizes);
  return { ...layout, parts };
}

export interface TerminalTab {
  id: string;
  kind: "terminal";
  /** Every pane of the tab, in no particular order: `layout` places them. */
  panes: TerminalPane[];
  layout: PaneLayout;
  /** The pane with the keyboard. */
  focus: string;
  /** While typing goes to several panes, the panes it goes to; `null` otherwise. */
  broadcast: string[] | null;
}

/** Seconds to wait before each attempt after a lost connection; later ones wait as long as the last. */
const RECONNECT_STEPS = [3, 5, 10, 20, 30];

/**
 * Seconds to wait before each attempt after a lost connection, as many as
 * the settings allow; after the last, it gives up. None when the settings
 * say not to try again by oneself.
 */
export function reconnectDelays(settings: Settings): number[] {
  const { reconnect, reconnectAttempts } = settings.connections;
  if (!reconnect) return [];
  return Array.from({ length: reconnectAttempts }, (_, index) => RECONNECT_STEPS[Math.min(index, RECONNECT_STEPS.length - 1)]);
}

export interface FilesTab extends TabBase {
  kind: "files";
  hostId: Id;
  returnTo?: string;
}

/**
 * A snippet run on several hosts at once (`src/lib/runs.ts` keeps how it
 * goes). `title` is the snippet's name, `target` its command.
 */
export interface RunTab extends TabBase {
  kind: "run";
  snippetId: Id;
  /** How many hosts the last run went to. */
  hosts: number;
}

export interface KubeLogsTab extends TabBase {
  kind: "kubeLogs";
  kubernetes: KubeTarget;
}

export type Tab = TerminalTab | FilesTab | RunTab | KubeLogsTab;

/** A tab's name in the language spoken now: the host's label (of the pane with the keyboard), or "Local". */
export function tabTitle(tab: Tab): string {
  return tab.kind === "terminal" ? paneTitle(focusedPane(tab)) : tab.title || t("tabs.local");
}

/** Where a tab is connected: `user@host`, or "this Mac", "this PC", "this computer". */
export function tabTarget(tab: Tab, os: Os): string {
  const here = () => onThisMachine(os, { mac: t("tabs.thisMac"), windows: t("tabs.thisPc"), other: t("tabs.thisComputer") });
  return (tab.kind === "terminal" ? focusedPane(tab).target : tab.target) || here();
}

/** The colour label of the host a tab is on (of the pane with the keyboard); `null` for this computer. */
export function tabColor(tab: Tab): string | null {
  return tab.kind === "terminal" ? focusedPane(tab).color : tab.color;
}

/** When the tab's oldest open session opened; `null` when none is open or none says. */
export function openSince(tab: Tab): number | null {
  if (tab.kind !== "terminal") return null;
  const times = tab.panes.filter((pane) => pane.status === "open" && pane.openedAt).map((pane) => pane.openedAt as number);
  return times.length ? Math.min(...times) : null;
}

/** A pane's name in the language spoken now: the host's label, or "Local". */
export function paneTitle(pane: TerminalPane): string {
  return pane.title || t("tabs.local");
}

/** The pane with the keyboard. */
export function focusedPane(tab: TerminalTab): TerminalPane {
  return tab.panes.find((pane) => pane.id === tab.focus) ?? tab.panes[0];
}

/** The ids of the panes of a layout, left to right and top to bottom. */
export function layoutOrder(layout: PaneLayout): string[] {
  return "pane" in layout ? [layout.pane] : layout.parts.flatMap(layoutOrder);
}

/** A tab's panes, left to right and top to bottom. */
export function panesInOrder(tab: TerminalTab): TerminalPane[] {
  return layoutOrder(tab.layout).flatMap((id) => tab.panes.find((pane) => pane.id === id) ?? []);
}

/** Every session in the terminal tabs. */
export function allPanes(tabs: readonly Tab[]): TerminalPane[] {
  return tabs.flatMap((tab) => (tab.kind === "terminal" ? tab.panes : []));
}

/**
 * The layout with `added` beside pane `at`: after it among the parts of a
 * split the same way, or sharing its place in a new split. Pane `at` keeps
 * its share of its place as in the mockup (`SPLIT_KEEPS`), the new pane
 * takes the rest; the other parts keep theirs.
 */
export function splitLayout(layout: PaneLayout, at: string, direction: SplitDirection, added: string): PaneLayout {
  const keeps = SPLIT_KEEPS[direction];
  const sized = (parts: PaneLayout[], sizes: number[]): PaneSplit =>
    sizes.every((size) => Math.abs(size - sizes[0]) < 1e-9) ? { split: direction, parts } : { split: direction, parts, sizes };
  if ("pane" in layout) return layout.pane === at ? sized([layout, { pane: added }], [keeps, 1 - keeps]) : layout;
  if (layout.split === direction) {
    const index = layout.parts.findIndex((part) => "pane" in part && part.pane === at);
    if (index >= 0) {
      const shares = sharesOf(layout);
      const share = shares[index];
      return sized(
        [...layout.parts.slice(0, index + 1), { pane: added }, ...layout.parts.slice(index + 1)],
        [...shares.slice(0, index), share * keeps, share * (1 - keeps), ...shares.slice(index + 1)],
      );
    }
  }
  return { ...layout, parts: layout.parts.map((part) => splitLayout(part, at, direction, added)) };
}

/**
 * The layout without pane `gone`; `null` when it was the only one. Its
 * share goes to the parts left, in proportion. A split left with one part
 * gives its place to that part, and a part split the same way as its new
 * parent joins the parent's parts with the share it had.
 */
export function removeFromLayout(layout: PaneLayout, gone: string): PaneLayout | null {
  if ("pane" in layout) return layout.pane === gone ? null : layout;
  const shares = sharesOf(layout);
  const parts: PaneLayout[] = [];
  const sizes: number[] = [];
  layout.parts.forEach((part, index) => {
    const left = removeFromLayout(part, gone);
    if (!left) return;
    if ("split" in left && left.split === layout.split) {
      const inner = sharesOf(left);
      left.parts.forEach((inside, at) => {
        parts.push(inside);
        sizes.push(shares[index] * inner[at]);
      });
    } else {
      parts.push(left);
      sizes.push(shares[index]);
    }
  });
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const even = sizes.every((size) => Math.abs(size - sizes[0]) < 1e-9);
  return even ? { split: layout.split, parts } : { split: layout.split, parts, sizes: sizes.map((size) => size / total) };
}

/**
 * A new session on `host` (`null`: this computer, with `profile`, or with
 * the default profile when there is none), not yet connected.
 */
export function newPane(
  id: string,
  host: Host | null,
  initialInput: string | null,
  profile?: Pick<EnvironmentProfile, "id" | "name"> | null,
): TerminalPane {
  return {
    id,
    hostId: host?.id ?? null,
    ...(host ? {} : { profileId: profile?.id ?? null, cwd: null }),
    title: host?.label ?? profile?.name ?? "",
    target: host ? hostTarget(host) : "",
    color: host ? hostColor(host) : null,
    status: "connecting",
    note: null,
    attempt: 0,
    initialInput,
    opened: false,
    lostAt: null,
    failedAt: null,
    retries: 0,
  };
}

export function unsavedHost(pane: TerminalPane): boolean {
  return !!pane.quickTarget && pane.hostId === null;
}

/** A terminal tab of one pane, which takes the tab's id. */
export function singlePaneTab(pane: TerminalPane): TerminalTab {
  return { id: pane.id, kind: "terminal", panes: [pane], layout: { pane: pane.id }, focus: pane.id, broadcast: null };
}

/**
 * One line in the status bar (on a phone, the strip over the bottom bar)
 * saying how the last action went. An error stays until it is closed or its
 * action is taken; anything else goes by itself after a few seconds.
 */
export interface Notice {
  id: number;
  tone: "info" | "error";
  text: string;
  /** What to do about it, beside the words: `Try Again`, `Show in Known Hosts`. */
  action?: Pick<OfferedAction, "label" | "run"> & { availableInHistory?(): boolean };
}

/** An entry in the in-memory history. Callbacks stay on live notices only. */
export type MessageEntry = Pick<Notice, "id" | "tone" | "text"> & { receivedAt: number };

export interface Transfer {
  id: Id;
  tabId: string;
  direction: "upload" | "download";
  name: string;
  /** What is being copied, and the folders it goes from and to. */
  source: string;
  from: string;
  to: string;
  progress: TransferProgress | null;
  /**
   * A transfer that has not started: it waits its turn behind a question
   * about a name that is taken ("waiting"), or is that question ("asking").
   */
  wait?: "waiting" | "asking";
  /** Size of what is copied, while the core has not said yet; `undefined` for a folder. */
  size?: number;
  /** What it does where its name is taken; another attempt does the same. */
  onExisting?: OnExisting;
  /** Bytes per second while it runs; `null` until that is known. */
  rate?: number | null;
  /** The recent progress reports the rate is worked out from. */
  samples?: RateSample[];
  /** Transfers asked for together share this; the list keeps them together, in the order asked. */
  batch?: string;
  /** Transfers of the same download that have to be done first: a file of this one lands on their names. */
  after?: Id[];
  /** For a download: what to do with each file of it that lands on an earlier one's name, by its path on the server. */
  collisions?: Record<string, Collision>;
}

const EMPTY_VAULT: Vault = {
  groups: [],
  hosts: [],
  keys: [],
  snippets: [],
  forwards: [],
  knownHosts: [],
};

// Changes to the settings on their way to the core, in order.
let settingsQueue: Promise<void> = Promise.resolve();
let settingsInFlight = 0;

/** Whether a side pane was left open, remembered between launches. */
function remembered(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "closed";
  } catch {
    return true;
  }
}

function remember(key: string, open: boolean) {
  try {
    localStorage.setItem(key, open ? "open" : "closed");
  } catch {
    // Not being able to remember a pane is not worth a word.
  }
}

interface State {
  info: AppInfo | null;
  /** As the core keeps them; every window hears of a change. */
  settings: Settings;
  vault: Vault;
  section: Section;
  /** How many times a section was asked for, the one in front included: the phone's shell comes to it each time (PhoneShell.tsx). */
  sectionAsked: number;
  hostFilter: HostFilter;
  environmentFilter: EnvironmentFilter;
  /** The environment profiles as last listed by the core; `null` until they are. */
  environments: EnvironmentList | null;
  /** Looking for environments anew (Refresh) is under way. */
  lookingForEnvironments: boolean;
  /** What the search field narrows the current list to. */
  query: string;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  tabs: Tab[];
  activeTab: string;
  forwardStatus: Record<Id, ForwardStatus>;
  questions: Question[];
  /** Questions the user walked away from while the server was checking an answer: if they come again, they are declined. */
  declined: Id[];
  notice: Notice | null;
  /** Errors said before the notice on show and not closed yet, oldest first: each comes back when what is over it goes. */
  noticesWaiting: Notice[];
  messageHistory: MessageEntry[];
  messageHistoryOpen: boolean;
  messagesReadThrough: number;
  transfers: Transfer[];
  /** The command palette is open. */
  paletteOpen: boolean;
  /** A sheet of the vault's views asked for from outside them (by the palette); the view opens it and clears this. */
  vaultRequest: VaultRequest | null;
  /** Host Sources open (cloud and inventory sources), and what it opens on; null while closed. */
  hostSources: HostSourcesRequest | null;

  setInfo(info: AppInfo): void;
  setSettings(settings: Settings): void;
  /** Settings changed in another window; ignored while this one has changes of its own on the way. */
  receiveSettings(settings: Settings): void;
  /**
   * Changes the settings: at once here, then through the core, one change
   * after another so that none overtakes the last. A refusal goes to the status bar.
   */
  saveSettings(change: (settings: Settings) => Settings): Promise<void>;
  refreshVault(): Promise<void>;
  setSection(section: Section): void;
  setHostFilter(filter: HostFilter): void;
  setEnvironmentFilter(filter: EnvironmentFilter): void;
  /** Lists the environment profiles again; with `again` the computer is looked at anew. */
  refreshEnvironments(again?: boolean): Promise<void>;
  /**
   * Opens a local shell with a profile (`null`: the one new tabs open): in a
   * new tab, or split to the right of the pane with the keyboard when the tab
   * in front is a terminal (otherwise in a new tab).
   */
  openEnvironment(profileId: Id | null, where?: "tab" | "split"): void;
  setQuery(query: string): void;
  toggleSidebar(): void;
  toggleInspector(): void;
  activate(tabId: string): void;
  /** `session`: the tmux or screen session on the host to attach to (the inspector's list). */
  openTerminal(host: Host | null, initialInput?: string, localProfile?: EnvironmentProfile, session?: string): void;
  openQuickSsh(target: QuickSshTarget): void;
  openKubernetes(target: KubeTarget, mode: "shell" | "logs"): void;
  openFiles(host: Host, returnTo?: string): void;
  /** Opens a run tab under `id` in front, or brings it up to date and to the front when it is there. */
  openRun(id: string, snippet: { id: Id; name: string; script: string }, hosts: number): void;
  closeTab(id: string): void;
  /** Moves tab `id` to place `to` among the tabs (0 is the first after Hosts), held to the ends. */
  moveTab(id: string, to: number): void;
  /** Opens a new session on `host` (`null`: this computer) in a pane beside pane `paneId`, and gives it the keyboard. */
  splitPane(paneId: string, direction: SplitDirection, host: Host | null, profile?: Pick<EnvironmentProfile, "id" | "name"> | null): void;
  /** Closes a pane and its session; the last pane takes its tab with it. */
  closePane(paneId: string): void;
  /** Gives the keyboard to a pane. */
  focusPane(paneId: string): void;
  /** Sends typing to these panes of the tab as well; `null` sends it only where it is typed. */
  setBroadcast(tabId: string, panes: string[] | null): void;
  /** Gives the parts of the split at `path` of a tab's layout new shares; `undefined` evens them out. Kept as long as the tab. */
  resizeSplit(tabId: string, path: number[], sizes: number[] | undefined): void;
  /** Changes the session of pane `paneId` (a single pane has its tab's id). */
  updateTerminal(paneId: string, patch: Partial<Omit<TerminalPane, "id">>): void;
  /** Connects pane `paneId` again. */
  reconnect(paneId: string): void;
  setForwardStatus(id: Id, status: ForwardStatus): void;
  setForwardStatuses(all: Record<Id, ForwardStatus>): void;
  /** A new question joins the queue; one asked again (a refused password, the next round) takes its own place. */
  ask(question: Question): void;
  answered(id: Id): void;
  /** Closes a question already answered, and declines it should it come again. */
  decline(id: Id): void;
  notify(text: string, tone?: Notice["tone"], action?: Notice["action"]): void;
  /** Closes the notice on show (or the one with `id`, on show or waiting); the last error waiting takes its place. */
  dismissNotice(id?: number): void;
  openMessageHistory(): void;
  closeMessageHistory(): void;
  clearMessageHistory(): void;
  runMessageAction(id: number): void;
  addTransfer(transfer: Transfer): void;
  updateTransfer(progress: TransferProgress): void;
  removeTransfer(id: Id): void;
  clearTransfers(tabId: string): void;
  /** Changes a transfer that has not started: its place in the queue, or how it will start. */
  patchTransfer(id: Id, patch: Partial<Pick<Transfer, "wait" | "onExisting" | "progress" | "collisions">>): void;
  setPaletteOpen(open: boolean): void;
  requestVaultSheet(request: VaultRequest | null): void;
  /** Opens Host Sources: its list, with one source picked out, or that source's changes. */
  openHostSources(request?: HostSourcesRequest): void;
  closeHostSources(): void;
  /** A close or a quit waiting for a yes; `null` when none is. */
  closing: CloseQuestion | null;
  pendingFileEdits: ReadonlySet<string>;
  setFileEditsPending(tabId: string, pending: boolean): void;
  /** Closes a tab as the user asked, first asking when the settings say so and a session in it is open. */
  requestCloseTab(id: string): void;
  /** Closes a pane of a split tab as the user asked, asking first in the same way. */
  requestClosePane(paneId: string): void;
  /** Quits Elti as asked from the menu, asking first when sessions are open and the settings say so. */
  requestQuit(): void;
  /** Answers the question in `closing`: go ahead, or leave things as they are. */
  settleClose(confirmed: boolean): void;
  /** Tabs flashing for the terminal bell, with when it rang. */
  bells: Record<string, number>;
  /** The bell rang in pane `paneId`: its tab flashes, as the settings say. */
  ring(paneId: string): void;
  /** Connects a pane that was held when the tabs were reopened. */
  release(paneId: string): void;
}

export type VaultRequest = "newHost" | "importConfig" | "discovery";
/** What Host Sources opens on: the source to pick out in the list, and whether to go on to its changes. */
export interface HostSourcesRequest {
  source?: Id;
  review?: boolean;
}

/** A close or a quit waiting for a yes, because sessions would go with it (Settings › General › Closing). */
export type CloseQuestion =
  | { kind: "tab"; tabId: string; sessions: number }
  | { kind: "files"; tabId: string }
  | { kind: "pane"; paneId: string }
  | { kind: "quit"; sessions: number };

/** Sessions with an open shell among `panes`: what closing them would end. */
export function runningSessions(panes: readonly TerminalPane[]): number {
  return panes.filter((pane) => pane.status === "open").length;
}

/** How long a tab flashes for the bell; bells while it flashes add nothing. */
export const BELL_MS = 600;

let noticeCounter = 0;
/** How long a notice that is not an error stays. */
export const NOTICE_STAYS_MS = 6000;
/** How many errors wait behind the one on show; the oldest goes first. */
const NOTICES_WAITING = 20;
const MESSAGE_HISTORY_LIMIT = 20;

export function unreadMessageErrors(state: State): number {
  return state.messageHistory.filter((entry) => entry.tone === "error" && entry.id > state.messagesReadThrough).length;
}

export function messageAction(state: State, id: number): Notice["action"] {
  const notice = state.notice?.id === id ? state.notice : state.noticesWaiting.find((waiting) => waiting.id === id);
  return notice?.action?.availableInHistory?.() ? notice.action : undefined;
}

export const useStore = create<State>((set, get) => ({
  info: null,
  settings: DEFAULT_SETTINGS,
  vault: EMPTY_VAULT,
  section: "hosts",
  sectionAsked: 0,
  hostFilter: { kind: "all" },
  environmentFilter: "all",
  environments: null,
  lookingForEnvironments: false,
  query: "",
  sidebarOpen: remembered("elti.sidebar"),
  inspectorOpen: remembered("elti.inspector"),
  tabs: [],
  activeTab: HOME,
  forwardStatus: {},
  questions: [],
  declined: [],
  notice: null,
  noticesWaiting: [],
  messageHistory: [],
  messageHistoryOpen: false,
  messagesReadThrough: 0,
  transfers: [],
  paletteOpen: false,
  vaultRequest: null,
  hostSources: null,
  closing: null,
  pendingFileEdits: new Set<string>(),
  bells: {},

  setInfo: (info) => {
    setSystemLanguages(info.systemLanguages ?? []);
    set({ info });
  },
  setSettings: (settings) => {
    applyLanguageSetting(settings.general.language);
    applyAppearanceSetting(settings.general.appearance);
    set({ settings });
  },
  receiveSettings: (settings) => {
    if (settingsInFlight === 0) get().setSettings(settings);
  },
  saveSettings: (change) => {
    const next = change(get().settings);
    applyLanguageSetting(next.general.language);
    applyAppearanceSetting(next.general.appearance);
    set({ settings: next });
    settingsInFlight += 1;
    settingsQueue = settingsQueue.then(async () => {
      try {
        const kept = await api.settingsSave(next);
        // What the core kept (brought into range) shows once nothing newer is on the way.
        if (settingsInFlight === 1) get().setSettings(kept);
      } catch (error) {
        // Trying again saves the settings as they are by then, so a later change is not undone.
        notifyError(error, { tryAgain: () => void get().saveSettings((now) => now) }, t("settings.notSaved", { reason: errorMessage(error) }));
        if (settingsInFlight === 1) get().setSettings(await api.settings().catch(() => get().settings));
      } finally {
        settingsInFlight -= 1;
      }
    });
    return settingsQueue;
  },

  refreshVault: async () => {
    try {
      set({ vault: await api.vault() });
    } catch (error) {
      const { vault } = get();
      notifyError(error, { tryAgain: () => void get().refreshVault() }, undefined, () => get().vault === vault);
    }
  },

  setSection: (section) =>
    set((state) => ({
      section,
      sectionAsked: state.sectionAsked + 1,
      activeTab: HOME,
      hostFilter: { kind: "all" },
      environmentFilter: "all",
      query: state.section === section && state.hostFilter.kind === "all" && state.environmentFilter === "all" ? state.query : "",
    })),
  setEnvironmentFilter: (environmentFilter) =>
    set((state) => ({ section: "environments", sectionAsked: state.sectionAsked + 1, environmentFilter, activeTab: HOME, query: "" })),
  refreshEnvironments: async (again = false) => {
    if (!get().info?.capabilities.environments) return;
    if (again) set({ lookingForEnvironments: true });
    try {
      set({ environments: await api.environments(again) });
    } catch (error) {
      const { environments } = get();
      notifyError(
        error,
        { tryAgain: () => void get().refreshEnvironments(again) },
        undefined,
        () => get().environments === environments && !get().lookingForEnvironments && Boolean(get().info?.capabilities.environments),
      );
    } finally {
      if (again) set({ lookingForEnvironments: false });
    }
  },
  openEnvironment: (profileId, where = "tab") => {
    const state = get();
    if (!state.info?.capabilities.localTerminal) return;
    // Not listed yet (the list comes after the first tabs): the core knows it by its id.
    const profile = profileOf(state.environments, profileId) ?? (profileId ? { id: profileId, name: "" } : null);
    const front = state.tabs.find((tab) => tab.id === state.activeTab);
    if (where === "split" && front?.kind === "terminal") {
      state.splitPane(front.focus, "right", null, profile);
      return;
    }
    const tab = singlePaneTab(newPane(crypto.randomUUID(), null, null, profile));
    set((now) => ({ tabs: [...now.tabs, tab], activeTab: tab.id }));
  },
  setHostFilter: (hostFilter) => set({ section: "hosts", hostFilter, activeTab: HOME, query: "" }),
  setQuery: (query) => set({ query }),
  toggleSidebar: () =>
    set((state) => {
      remember("elti.sidebar", !state.sidebarOpen);
      return { sidebarOpen: !state.sidebarOpen };
    }),
  toggleInspector: () =>
    set((state) => {
      remember("elti.inspector", !state.inspectorOpen);
      return { inspectorOpen: !state.inspectorOpen };
    }),
  activate: (activeTab) => set({ activeTab }),

  openTerminal: (host, initialInput, localProfile, session) => {
    const profile = host ? null : (localProfile ?? profileOf(get().environments, null));
    const pane = newPane(crypto.randomUUID(), host, initialInput ?? null, profile);
    if (host && session) pane.session = session;
    const tab = singlePaneTab(pane);
    set((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
  },
  openQuickSsh: (quickTarget) => {
    const pane = newPane(crypto.randomUUID(), null, null);
    const tab = singlePaneTab({ ...pane, quickTarget, title: quickTarget.address, target: hostTarget(quickTarget) });
    set((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
  },
  openKubernetes: (kubernetes, mode) => {
    const id = crypto.randomUUID();
    const { context, namespace, pod, container } = kubernetes;
    const title = container ? `${pod}/${container}` : pod;
    const target = `${context} · ${namespace}`;
    const tab: Tab = mode === "shell"
      ? singlePaneTab({ ...newPane(id, null, null), kubernetes, title, target })
      : { id, kind: "kubeLogs", kubernetes, title, target, color: null };
    set((state) => ({ tabs: [...state.tabs, tab], activeTab: id }));
  },

  openFiles: (host, returnTo) => {
    const existing = get().tabs.find((tab) => tab.kind === "files" && tab.hostId === host.id);
    if (existing) {
      set((state) => ({
        activeTab: existing.id,
        tabs: returnTo ? state.tabs.map((tab) => tab.id === existing.id ? { ...existing, returnTo } : tab) : state.tabs,
      }));
      return;
    }
    const tab: FilesTab = {
      id: crypto.randomUUID(),
      kind: "files",
      hostId: host.id,
      title: host.label,
      target: hostTarget(host),
      color: hostColor(host),
      returnTo,
    };
    set((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
  },

  openRun: (id, snippet, hosts) => {
    const tab: RunTab = {
      id,
      kind: "run",
      snippetId: snippet.id,
      title: snippet.name,
      target: snippet.script.trim().split("\n", 1)[0],
      color: null,
      hosts,
    };
    set((state) =>
      state.tabs.some((t) => t.id === id)
        ? { tabs: state.tabs.map((t) => (t.id === id ? tab : t)), activeTab: id }
        : { tabs: [...state.tabs, tab], activeTab: id },
    );
  },

  closeTab: (id) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return state;
      const tabs = state.tabs.filter((tab) => tab.id !== id);
      // Closing the tab in front moves to its neighbour, like a browser.
      const activeTab =
        state.activeTab === id ? (tabs[index] ?? tabs[index - 1])?.id ?? HOME : state.activeTab;
      const pendingFileEdits = new Set(state.pendingFileEdits);
      pendingFileEdits.delete(id);
      return { tabs, activeTab, pendingFileEdits, transfers: state.transfers.filter((t) => t.tabId !== id) };
    }),

  moveTab: (id, to) =>
    set((state) => {
      const tabs = moved(state.tabs, state.tabs.findIndex((tab) => tab.id === id), to);
      return tabs === state.tabs ? state : { tabs: [...tabs] };
    }),

  splitPane: (paneId, direction, host, profile) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.kind !== "terminal" || !tab.panes.some((pane) => pane.id === paneId)) return tab;
        // A shell here without a profile named is the one the pane split from runs.
        const from = tab.panes.find((pane) => pane.id === paneId);
        const inherited = from?.hostId === null && from.profileId ? { id: from.profileId, name: from.title } : null;
        const mine = host ? null : (profile ?? inherited ?? profileOf(state.environments, null));
        const pane = newPane(crypto.randomUUID(), host, null, mine);
        return { ...tab, panes: [...tab.panes, pane], layout: splitLayout(tab.layout, paneId, direction, pane.id), focus: pane.id };
      }),
    })),

  closePane: (paneId) => {
    const tab = get().tabs.find((t) => t.kind === "terminal" && t.panes.some((pane) => pane.id === paneId));
    if (tab?.kind !== "terminal") return;
    const layout = removeFromLayout(tab.layout, paneId);
    if (!layout) {
      get().closeTab(tab.id);
      return;
    }
    // The keyboard goes to the pane after the closed one, or the one before when it was last.
    const order = layoutOrder(tab.layout);
    const at = order.indexOf(paneId);
    const focus = tab.focus === paneId ? (order[at + 1] ?? order[at - 1]) : tab.focus;
    const panes = tab.panes.filter((pane) => pane.id !== paneId);
    const kept = tab.broadcast?.filter((id) => id !== paneId) ?? null;
    // With one pane left there is nowhere else for typing to go.
    const broadcast = panes.length > 1 ? kept : null;
    set((state) => ({ tabs: state.tabs.map((t) => (t.id === tab.id ? { ...tab, panes, layout, focus, broadcast } : t)) }));
  },

  focusPane: (paneId) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.kind === "terminal" && tab.focus !== paneId && tab.panes.some((pane) => pane.id === paneId) ? { ...tab, focus: paneId } : tab,
      ),
    })),

  setBroadcast: (tabId, broadcast) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === tabId && tab.kind === "terminal" ? { ...tab, broadcast } : tab)),
    })),

  resizeSplit: (tabId, path, sizes) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === tabId && tab.kind === "terminal" ? { ...tab, layout: resizeLayout(tab.layout, path, sizes) } : tab)),
    })),

  updateTerminal: (paneId, patch) => set((state) => ({ tabs: withPane(state.tabs, paneId, (pane) => ({ ...pane, ...patch })) })),

  reconnect: (paneId) =>
    set((state) => ({
      tabs: withPane(state.tabs, paneId, (pane) => ({
        ...pane,
        ...(pane.quickTarget && pane.hostId ? { quickTarget: undefined } : {}),
        status: "connecting",
        held: false,
        note: null,
        attempt: pane.attempt + 1,
        initialInput: null,
        // While the connection is lost every attempt counts; one asked for after giving up starts over.
        retries: pane.lostAt === null ? 0 : pane.retries >= reconnectDelays(state.settings).length ? 1 : pane.retries + 1,
      })),
    })),

  setForwardStatus: (id, status) =>
    set((state) => ({ forwardStatus: { ...state.forwardStatus, [id]: status } })),
  setForwardStatuses: (forwardStatus) => set({ forwardStatus }),

  ask: (question) => {
    if (get().declined.includes(question.id)) {
      void api.promptAnswer(question.id, { kind: "auth", reply: null });
      return;
    }
    set((state) =>
      state.questions.some((q) => q.id === question.id)
        ? { questions: state.questions.map((q) => (q.id === question.id ? question : q)) }
        : { questions: [...state.questions, question] },
    );
  },
  answered: (id) => set((state) => ({ questions: state.questions.filter((q) => q.id !== id) })),
  decline: (id) =>
    set((state) => ({
      questions: state.questions.filter((q) => q.id !== id),
      // A few are enough: a question comes again within seconds, or never.
      declined: [...state.declined.slice(-15), id],
    })),

  notify: (message, tone = "info", action) => {
    const text = noticeText(message);
    if (!text.trim()) return;
    const id = ++noticeCounter;
    const next: Notice = action ? { id, tone, text, action } : { id, tone, text };
    const entry: MessageEntry = { id, tone, text, receivedAt: Date.now() };
    set((state) => {
      // An error nobody closed waits behind what is said next; said again, it takes its own place.
      const behind = state.notice?.tone === "error" ? [...state.noticesWaiting, state.notice] : state.noticesWaiting;
      const waiting = tone === "error" ? behind.filter((notice) => notice.text !== text) : behind;
      return {
        notice: next,
        noticesWaiting: waiting.slice(-NOTICES_WAITING),
        messageHistory: [...state.messageHistory, entry].slice(-MESSAGE_HISTORY_LIMIT),
        messagesReadThrough: state.messageHistoryOpen ? id : state.messagesReadThrough,
      };
    });
    // An error is not taken away by a timer: it may come while the person looks elsewhere.
    if (tone !== "error") setTimeout(() => get().dismissNotice(id), NOTICE_STAYS_MS);
  },
  dismissNotice: (id) =>
    set((state) => {
      if (id !== undefined && state.notice?.id !== id) {
        const waiting = state.noticesWaiting.filter((notice) => notice.id !== id);
        return waiting.length === state.noticesWaiting.length ? state : { noticesWaiting: waiting };
      }
      return { notice: state.noticesWaiting.at(-1) ?? null, noticesWaiting: state.noticesWaiting.slice(0, -1) };
    }),
  openMessageHistory: () => set({ messageHistoryOpen: true, messagesReadThrough: noticeCounter }),
  closeMessageHistory: () => set({ messageHistoryOpen: false }),
  clearMessageHistory: () => set({ messageHistory: [], messagesReadThrough: noticeCounter }),
  runMessageAction: (id) => {
    const state = get();
    if (!state.messageHistory.some((entry) => entry.id === id)) return;
    const action = messageAction(state, id);
    if (!action) return;
    state.closeMessageHistory();
    state.dismissNotice(id);
    action.run();
  },

  addTransfer: (transfer) => set((state) => ({ transfers: [...state.transfers, transfer] })),
  updateTransfer: (progress) =>
    set((state) => ({
      transfers: state.transfers.map((t) => {
        if (t.id !== progress.id) return t;
        if (progress.state !== "running") return { ...t, progress, rate: null, samples: [] };
        const sample = { at: Date.now(), moved: progress.transferred - (progress.resumed ?? 0) };
        const samples = addSample(t.samples ?? [], sample);
        return { ...t, progress, samples, rate: rateOf(samples) };
      }),
    })),
  patchTransfer: (id, patch) =>
    set((state) => ({
      transfers: state.transfers.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    })),
  removeTransfer: (id) => set((state) => ({ transfers: state.transfers.filter((t) => t.id !== id) })),
  // Only completed rows go: a stopped one may have left a `.part`, and its row is the
  // only place to carry on from it (Try Again) or delete it (Remove).
  clearTransfers: (tabId) =>
    set((state) => ({
      transfers: state.transfers.filter((t) => t.tabId !== tabId || t.progress?.state !== "done"),
    })),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  setFileEditsPending: (tabId, pending) => set((state) => {
    if (state.pendingFileEdits.has(tabId) === pending) return state;
    const pendingFileEdits = new Set(state.pendingFileEdits);
    if (pending) pendingFileEdits.add(tabId);
    else pendingFileEdits.delete(tabId);
    return { pendingFileEdits };
  }),

  requestCloseTab: (id) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.kind === "files" && get().pendingFileEdits.has(id)) {
      set({ closing: { kind: "files", tabId: id } });
      return;
    }
    const sessions = tab.kind === "terminal" ? runningSessions(tab.panes) : 0;
    if (sessions > 0 && get().settings.general.askBeforeClosingTab) set({ closing: { kind: "tab", tabId: id, sessions } });
    else get().closeTab(id);
  },
  requestClosePane: (paneId) => {
    const pane = allPanes(get().tabs).find((p) => p.id === paneId);
    if (!pane) return;
    if (pane.status === "open" && get().settings.general.askBeforeClosingTab) set({ closing: { kind: "pane", paneId } });
    else get().closePane(paneId);
  },
  requestQuit: () => {
    const sessions = runningSessions(allPanes(get().tabs));
    if (sessions > 0 && get().settings.general.askBeforeQuitting) set({ closing: { kind: "quit", sessions } });
    else void api.appQuit();
  },
  settleClose: (confirmed) => {
    const closing = get().closing;
    set({ closing: null });
    if (!confirmed || !closing) return;
    if (closing.kind === "tab" || closing.kind === "files") get().closeTab(closing.tabId);
    else if (closing.kind === "pane") get().closePane(closing.paneId);
    else void api.appQuit();
  },

  ring: (paneId) => {
    if (get().settings.terminal.bell === "off") return;
    const tab = get().tabs.find((t) => t.kind === "terminal" && t.panes.some((pane) => pane.id === paneId));
    if (!tab) return;
    const now = Date.now();
    const rang = get().bells[tab.id];
    if (rang !== undefined && now - rang < BELL_MS) return;
    set((state) => ({ bells: { ...state.bells, [tab.id]: now } }));
    setTimeout(
      () =>
        set((state) => {
          if (state.bells[tab.id] !== now) return state;
          const { [tab.id]: _done, ...bells } = state.bells;
          return { bells };
        }),
      BELL_MS,
    );
  },

  release: (paneId) =>
    set((state) => ({
      tabs: withPane(state.tabs, paneId, (pane) => (pane.held ? { ...pane, held: false, attempt: pane.attempt + 1 } : pane)),
    })),
  // The sheet belongs to the hosts list, so the vault comes to the front with it.
  requestVaultSheet: (vaultRequest) =>
    set(vaultRequest ? { vaultRequest, section: "hosts", hostFilter: { kind: "all" }, activeTab: HOME } : { vaultRequest }),
  openHostSources: (request = {}) => set({ hostSources: request }),
  closeHostSources: () => set({ hostSources: null }),
}));

/**
 * Profile `id` among those listed, or with `null` the one new local tabs
 * open; `null` when the list is not there yet (the core then opens its default).
 */
export function profileOf(list: EnvironmentList | null, id: Id | null): EnvironmentProfile | null {
  if (!list) return null;
  const wanted = id ?? list.defaultProfile;
  return list.profiles.find((profile) => profile.id === wanted) ?? null;
}

/** The tabs with pane `paneId` changed by `change`; the same list when there is no such pane. */
function withPane(tabs: Tab[], paneId: string, change: (pane: TerminalPane) => TerminalPane): Tab[] {
  return tabs.map((tab) =>
    tab.kind === "terminal" && tab.panes.some((pane) => pane.id === paneId)
      ? { ...tab, panes: tab.panes.map((pane) => (pane.id === paneId ? change(pane) : pane)) }
      : tab,
  );
}

/**
 * Runs a vault change and reloads the vault. A failure goes to `onError` when
 * the caller has a place to show it (a sheet), otherwise to the status bar.
 */
export async function mutate<T>(
  change: () => Promise<T>,
  onError?: (message: string) => void,
): Promise<T | undefined> {
  const { refreshVault } = useStore.getState();
  try {
    const result = await change();
    await refreshVault();
    return result;
  } catch (error) {
    if (onError) onError(errorText(error));
    else notifyError(error, { tryAgain: () => void mutate(change) });
    return undefined;
  }
}

/**
 * What any window can do about an error, whatever screen it came from:
 * `Show in Known Hosts` opens the list at the host the key is for.
 */
const everywhere: ErrorHandlers = {
  showInKnownHosts: (error) => showInKnownHosts(error),
};

/** Opens Known Hosts, narrowed to the host the error is about. */
export function showInKnownHosts(error: CoreError): void {
  const { setSection, setQuery } = useStore.getState();
  setSection("knownHosts");
  const host = errorHost(error);
  if (host) setQuery(host);
}

/**
 * Says an error in the status bar with the first of its actions that `handlers`
 * (or any window) can carry out beside it. `text` says it another way, when the
 * screen has its own words around the reason.
 * A retry can opt in to the history with a check that it still applies.
 */
export function notifyError(error: unknown, handlers: ErrorHandlers = {}, text?: string, retryInHistory?: () => boolean): void {
  const [first] = offeredActions(error, { ...everywhere, ...handlers });
  const action = first
    ? { label: first.label, run: first.run, availableInHistory: first.action === "tryAgain" ? retryInHistory : undefined }
    : undefined;
  useStore.getState().notify(text ?? errorText(error), "error", action);
}
