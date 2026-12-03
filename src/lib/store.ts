// Application state: the vault as last read from the core, the open tabs and
// the transient UI bits (questions from the core, the status notice, transfers).

import { create } from "zustand";

import {
  type AppInfo,
  type ForwardStatus,
  type Host,
  type Id,
  type Question,
  type TransferProgress,
  type Vault,
  api,
  errorMessage,
} from "./api";
import { hostColor } from "./colors";
import { hostTarget } from "./format";

export type Section = "hosts" | "forwards" | "snippets" | "keys" | "knownHosts";

/** What the host list is narrowed to from the source list. */
export type HostFilter = { kind: "all" } | { kind: "group"; id: Id } | { kind: "tag"; tag: string };

/** Id of the tab that shows the vault. It always exists and cannot be closed. */
export const HOME = "home";

interface TabBase {
  id: string;
  title: string;
  /** `user@host`, or a description for the local shell. */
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

/** Seconds to wait before each attempt after a lost connection; after the last, it gives up. */
export const RECONNECT_DELAYS = [3, 5, 10, 20, 30];

export interface FilesTab extends TabBase {
  kind: "files";
  hostId: Id;
}

export type Tab = TerminalTab | FilesTab;

/** One line in the status bar saying how the last action went. */
export interface Notice {
  id: number;
  tone: "info" | "error";
  text: string;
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
}

const EMPTY_VAULT: Vault = {
  groups: [],
  hosts: [],
  keys: [],
  snippets: [],
  forwards: [],
  knownHosts: [],
};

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
  notice: Notice | null;
  transfers: Transfer[];
  /** The command palette is open. */
  paletteOpen: boolean;
  /** A sheet of the vault's views asked for from outside them (by the palette); the view opens it and clears this. */
  vaultRequest: VaultRequest | null;

  setInfo(info: AppInfo): void;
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
  ask(question: Question): void;
  answered(id: Id): void;
  notify(text: string, tone?: Notice["tone"]): void;
  dismissNotice(id?: number): void;
  addTransfer(transfer: Transfer): void;
  updateTransfer(progress: TransferProgress): void;
  removeTransfer(id: Id): void;
  clearTransfers(tabId: string): void;
  setPaletteOpen(open: boolean): void;
  requestVaultSheet(request: VaultRequest | null): void;
}

export type VaultRequest = "newHost" | "importConfig";

let noticeCounter = 0;

export const useStore = create<State>((set, get) => ({
  info: null,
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
  notice: null,
  transfers: [],
  paletteOpen: false,
  vaultRequest: null,

  setInfo: (info) => set({ info }),

  refreshVault: async () => {
    try {
      set({ vault: await api.vault() });
    } catch (error) {
      get().notify(errorMessage(error), "error");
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
      title: host?.label ?? "Local",
      target: host ? hostTarget(host) : "this computer",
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
              retries: tab.lostAt === null ? 0 : tab.retries >= RECONNECT_DELAYS.length ? 1 : tab.retries + 1,
            }
          : tab,
      ),
    })),

  setForwardStatus: (id, status) =>
    set((state) => ({ forwardStatus: { ...state.forwardStatus, [id]: status } })),
  setForwardStatuses: (forwardStatus) => set({ forwardStatus }),

  ask: (question) => set((state) => ({ questions: [...state.questions, question] })),
  answered: (id) => set((state) => ({ questions: state.questions.filter((q) => q.id !== id) })),

  notify: (text, tone = "info") => {
    const id = ++noticeCounter;
    set({ notice: { id, tone, text } });
    setTimeout(() => get().dismissNotice(id), tone === "error" ? 12_000 : 6000);
  },
  dismissNotice: (id) =>
    set((state) => (id === undefined || state.notice?.id === id ? { notice: null } : state)),

  addTransfer: (transfer) => set((state) => ({ transfers: [...state.transfers, transfer] })),
  updateTransfer: (progress) =>
    set((state) => ({
      transfers: state.transfers.map((t) => (t.id === progress.id ? { ...t, progress } : t)),
    })),
  removeTransfer: (id) => set((state) => ({ transfers: state.transfers.filter((t) => t.id !== id) })),
  clearTransfers: (tabId) =>
    set((state) => ({
      transfers: state.transfers.filter(
        (t) => t.tabId !== tabId || !t.progress || t.progress.state === "running",
      ),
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
  const { refreshVault, notify } = useStore.getState();
  try {
    const result = await change();
    await refreshVault();
    return result;
  } catch (error) {
    if (onError) onError(errorMessage(error));
    else notify(errorMessage(error), "error");
    return undefined;
  }
}
