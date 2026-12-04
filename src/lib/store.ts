// Application state: the vault as last read from the core, the open tabs and
// the transient UI bits (questions from the core, the status notice, transfers).

import { create } from "zustand";

import {
  type AppInfo,
  type CoreError,
  DEFAULT_SETTINGS,
  type ForwardStatus,
  type Host,
  type Id,
  type OnExisting,
  type Question,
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
import { type RateSample, addSample, rateOf } from "./transferRate";

export type Section = "hosts" | "forwards" | "snippets" | "keys" | "knownHosts";

/** What the host list is narrowed to from the source list. */
export type HostFilter = { kind: "all" } | { kind: "group"; id: Id } | { kind: "tag"; tag: string };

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

export interface TerminalTab extends TabBase {
  kind: "terminal";
  /** `null` for a shell on this machine. */
  hostId: Id | null;
  status: "connecting" | "open" | "closed" | "failed";
  /** Why the session is not open, when it is not. */
  note: string | null;
  /** Bumped by every new connection to the shell; the screen and its scrollback stay. */
  attempt: number;
  /** Typed into the shell once it is up (used to run snippets). */
  initialInput: string | null;
  /** Whether a shell was ever open in this tab: until then there is no output to keep. */
  opened: boolean;
  /** When an open connection went away underneath the shell; `null` while it holds. */
  lostAt: number | null;
  /** When the last connection or attempt failed, to count the next try from. */
  failedAt: number | null;
  /** Attempts made since the connection was lost. */
  retries: number;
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
}

export type Tab = TerminalTab | FilesTab;

/** A tab's name in the language spoken now: the host's label, or "Local". */
export function tabTitle(tab: Tab): string {
  return tab.title || t("tabs.local");
}

/** Where a tab is connected: `user@host`, or "this computer". */
export function tabTarget(tab: Tab): string {
  return tab.target || t("tabs.thisComputer");
}

/** One line in the status bar saying how the last action went. */
export interface Notice {
  id: number;
  tone: "info" | "error";
  text: string;
  /** What to do about it, beside the words: `Try Again`, `Show in Known Hosts`. */
  action?: Pick<OfferedAction, "label" | "run">;
}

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
  hostFilter: HostFilter;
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
  transfers: Transfer[];
  /** The command palette is open. */
  paletteOpen: boolean;
  /** A sheet of the vault's views asked for from outside them (by the palette); the view opens it and clears this. */
  vaultRequest: VaultRequest | null;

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
  setQuery(query: string): void;
  toggleSidebar(): void;
  toggleInspector(): void;
  activate(tabId: string): void;
  openTerminal(host: Host | null, initialInput?: string): void;
  openFiles(host: Host): void;
  closeTab(id: string): void;
  updateTerminal(id: string, patch: Partial<TerminalTab>): void;
  reconnect(id: string): void;
  setForwardStatus(id: Id, status: ForwardStatus): void;
  setForwardStatuses(all: Record<Id, ForwardStatus>): void;
  /** A new question joins the queue; one asked again (a refused password, the next round) takes its own place. */
  ask(question: Question): void;
  answered(id: Id): void;
  /** Closes a question already answered, and declines it should it come again. */
  decline(id: Id): void;
  notify(text: string, tone?: Notice["tone"], action?: Notice["action"]): void;
  dismissNotice(id?: number): void;
  addTransfer(transfer: Transfer): void;
  updateTransfer(progress: TransferProgress): void;
  removeTransfer(id: Id): void;
  clearTransfers(tabId: string): void;
  /** Changes a transfer that has not started: its place in the queue, or how it will start. */
  patchTransfer(id: Id, patch: Partial<Pick<Transfer, "wait" | "onExisting" | "progress">>): void;
  setPaletteOpen(open: boolean): void;
  requestVaultSheet(request: VaultRequest | null): void;
}

export type VaultRequest = "newHost" | "importConfig";

let noticeCounter = 0;

export const useStore = create<State>((set, get) => ({
  info: null,
  settings: DEFAULT_SETTINGS,
  vault: EMPTY_VAULT,
  section: "hosts",
  hostFilter: { kind: "all" },
  query: "",
  sidebarOpen: remembered("elti.sidebar"),
  inspectorOpen: remembered("elti.inspector"),
  tabs: [],
  activeTab: HOME,
  forwardStatus: {},
  questions: [],
  declined: [],
  notice: null,
  transfers: [],
  paletteOpen: false,
  vaultRequest: null,

  setInfo: (info) => {
    setSystemLanguages(info.systemLanguages ?? []);
    set({ info });
  },
  setSettings: (settings) => {
    applyLanguageSetting(settings.general.language);
    set({ settings });
  },
  receiveSettings: (settings) => {
    if (settingsInFlight === 0) get().setSettings(settings);
  },
  saveSettings: (change) => {
    const next = change(get().settings);
    applyLanguageSetting(next.general.language);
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
      notifyError(error, { tryAgain: () => void get().refreshVault() });
    }
  },

  setSection: (section) =>
    set((state) => ({
      section,
      activeTab: HOME,
      hostFilter: { kind: "all" },
      query: state.section === section && state.hostFilter.kind === "all" ? state.query : "",
    })),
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

  openTerminal: (host, initialInput) => {
    const tab: TerminalTab = {
      id: crypto.randomUUID(),
      kind: "terminal",
      hostId: host?.id ?? null,
      title: host?.label ?? "",
      target: host ? hostTarget(host) : "",
      color: host ? hostColor(host) : null,
      status: "connecting",
      note: null,
      attempt: 0,
      initialInput: initialInput ?? null,
      opened: false,
      lostAt: null,
      failedAt: null,
      retries: 0,
    };
    set((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
  },

  openFiles: (host) => {
    const existing = get().tabs.find((tab) => tab.kind === "files" && tab.hostId === host.id);
    if (existing) {
      set({ activeTab: existing.id });
      return;
    }
    const tab: FilesTab = {
      id: crypto.randomUUID(),
      kind: "files",
      hostId: host.id,
      title: host.label,
      target: hostTarget(host),
      color: hostColor(host),
    };
    set((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
  },

  closeTab: (id) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return state;
      const tabs = state.tabs.filter((tab) => tab.id !== id);
      // Closing the tab in front moves to its neighbour, like a browser.
      const activeTab =
        state.activeTab === id ? (tabs[index] ?? tabs[index - 1])?.id ?? HOME : state.activeTab;
      return { tabs, activeTab, transfers: state.transfers.filter((t) => t.tabId !== id) };
    }),

  updateTerminal: (id, patch) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id && tab.kind === "terminal" ? { ...tab, ...patch } : tab)),
    })),

  reconnect: (id) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.kind === "terminal"
          ? {
              ...tab,
              status: "connecting",
              note: null,
              attempt: tab.attempt + 1,
              initialInput: null,
              // While the connection is lost every attempt counts; one asked for after giving up starts over.
              retries: tab.lostAt === null ? 0 : tab.retries >= reconnectDelays(state.settings).length ? 1 : tab.retries + 1,
            }
          : tab,
      ),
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

  notify: (text, tone = "info", action) => {
    const id = ++noticeCounter;
    set({ notice: action ? { id, tone, text, action } : { id, tone, text } });
    setTimeout(() => get().dismissNotice(id), tone === "error" ? 12_000 : 6000);
  },
  dismissNotice: (id) =>
    set((state) => (id === undefined || state.notice?.id === id ? { notice: null } : state)),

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
  // The sheet belongs to the hosts list, so the vault comes to the front with it.
  requestVaultSheet: (vaultRequest) =>
    set(vaultRequest ? { vaultRequest, section: "hosts", hostFilter: { kind: "all" }, activeTab: HOME } : { vaultRequest }),
}));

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
 */
export function notifyError(error: unknown, handlers: ErrorHandlers = {}, text?: string): void {
  const [first] = offeredActions(error, { ...everywhere, ...handlers });
  const action = first ? { label: first.label, run: first.run } : undefined;
  useStore.getState().notify(text ?? errorText(error), "error", action);
}
