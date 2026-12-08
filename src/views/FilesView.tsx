// Files on a host next to files on this computer: two tables and the
// transfers between them.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Columns2,
  File,
  FilePenLine,
  FileSymlink,
  Folder,
  FolderPlus,
  FolderSymlink,
  House,
  Laptop,
  LockKeyhole,
  Pencil,
  RefreshCw,
  Settings2,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Trans, useTranslation } from "react-i18next";

import { PaletteButton, Title, TitleTools } from "../components/chrome";
import { ConnectProgress } from "../components/ConnectProgress";
import { Cell, type Column, Row, StatusBar, StatusItem, TableHeader } from "../components/panes";
import { TableColumns } from "../components/TableColumns";
import { Button, Confirm, HostMark, Lamp, Meter, TextPrompt, ToolButton, cx } from "../components/ui";
import {
  Channel,
  type ConnectEvent,
  type CoreError,
  type FileEntry,
  type BatchClash,
  type Collision,
  type Id,
  type OnExisting,
  type TransferProgress,
  api,
  asCoreError,
} from "../lib/api";
import {
  type Answer,
  type Clash,
  type Source,
  batchQuestions,
  clashesFound,
  decide,
  findClashes,
  readyToStart,
  restOfBatch,
  settle,
} from "../lib/conflicts";
import { type Connecting, NOT_STARTED, applyConnectEvent } from "../lib/connectProgress";
import {
  formatBytes,
  formatDateTime,
  formatDateTimeCompact,
  formatMode,
  formatSpace,
  joinPath,
  parentPath,
  pathCrumbs,
  tildePath,
} from "../lib/format";
import { type MenuAction, type MenuEntry, type MenuPlace, SEPARATOR, isMenuKey } from "../lib/contextMenu";
import { startRowDrag } from "../lib/rowDrag";
import { clauses, punctuation, sentence, sentences, t } from "../lib/i18n";
import { useContextMenu } from "../components/ContextMenu";
import { errorText } from "../lib/errors";
import { isPhone, onThisMachine, useOs } from "../lib/platform";
import { type SortKeys, type SortOrder, sortRows, useTableSort } from "../lib/sort";
import { type FilesTab, type Transfer, notifyError, showInKnownHosts, useStore } from "../lib/store";
import { ConflictSheet } from "./ConflictSheet";
import { CompareSheet } from "./FileCompare";
import { EditConflictSheet, WatchSheet, WatchStatus, useFileEdits } from "./FileEditTools";
import { FileToolsSettings } from "./FileToolsSettings";
import { PermissionsSheet } from "./PermissionsSheet";
import { PhoneFilesPage } from "./phone/PhoneFilesPage";

type Session =
  | { state: "connecting" }
  | { state: "ready"; id: Id; home: string }
  | { state: "failed"; error: CoreError };

export type Side = "local" | "remote";

const NAME: Column = { label: "files.columns.name", flex: "1 1 180px" };
const SIZE: Column = { label: "files.columns.size", width: 84, align: "right" };
const MODIFIED: Column = { label: "files.columns.modified", width: 150 };
const PERMISSIONS: Column = { label: "files.columns.permissions", width: 108 };
const LOCAL_COLUMNS = [NAME, SIZE, MODIFIED];
const REMOTE_COLUMNS = [NAME, SIZE, MODIFIED, PERMISSIONS];

const FILE_COLUMNS = { name: NAME, size: SIZE, modified: MODIFIED, permissions: PERMISSIONS };
type FileColumn = keyof typeof FILE_COLUMNS;
const FILE_SORTABLE: FileColumn[] = ["name", "size", "modified", "permissions"];
/** By name until a header is clicked. */
const BY_NAME: SortOrder<FileColumn> = { column: "name", direction: "ascending" };
const FILE_KEYS: SortKeys<FileColumn, FileEntry> = {
  name: (entry) => entry.name,
  // A folder has no size of its own: the column shows "–".
  size: (entry) => (entry.kind === "dir" ? null : entry.size),
  modified: (entry) => entry.modified,
  permissions: (entry) => entry.permissions,
};

/**
 * The entries of a folder in `order`, folders first whichever way and by
 * whatever column, as the core lists them and as Explorer does.
 */
export function orderEntries(entries: readonly FileEntry[], order: SortOrder<FileColumn> | null): FileEntry[] {
  const sorted = sortRows(entries, order, FILE_KEYS, BY_NAME);
  return [...sorted.filter((entry) => entry.kind === "dir"), ...sorted.filter((entry) => entry.kind !== "dir")];
}


export function FilesView({ tab, active, phone = false, onBack }: { tab: FilesTab; active: boolean; phone?: boolean; onBack?(): void }) {
  const desktopHome = useStore((s) => s.info?.home ?? "/");
  const os = useOs();
  const nativeFiles = phone && isPhone(os);
  const [phoneHome, setPhoneHome] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const home = nativeFiles ? phoneHome ?? "" : desktopHome;
  useEffect(() => {
    if (!nativeFiles) return;
    let up = true;
    const root = () => api.phoneFilesRoot().then((path) => {
      if (up) setPhoneHome(path);
    }, (error) => {
      if (up) notifyError(error, { tryAgain: () => void root() });
    });
    void root();
    return () => { up = false; void api.phoneFilesCleanup(tab.id); };
  }, [nativeFiles, tab.id]);
  const host = useStore((s) => s.vault.hosts.find((h) => h.id === tab.hostId));
  const openTerminal = useStore((s) => s.openTerminal);
  const { t } = useTranslation();
  const transfers = useStore((s) => s.transfers);
  const mine = useMemo(() => transfers.filter((t) => t.tabId === tab.id), [transfers, tab.id]);

  const [session, setSession] = useState<Session>({ state: "connecting" });
  const [attempt, setAttempt] = useState(0);
  const [connecting, setConnecting] = useState<Connecting>(NOT_STARTED);
  const jump = useStore((s) => s.vault.hosts.find((h) => h.id === host?.jumpHostId));
  const target = jump ? t("connect.targetVia", { target: tab.target, host: jump.label }) : tab.target;

  useEffect(() => {
    let cancelled = false;
    let settled = false;
    let opened: Id | null = null;
    // Leaving while this is connecting gives up on it in the core.
    const attemptId = crypto.randomUUID();
    setSession({ state: "connecting" });
    setConnecting(NOT_STARTED);
    const progress = new Channel<ConnectEvent>();
    progress.onmessage = (event) => {
      if (!cancelled) setConnecting((last) => applyConnectEvent(last, event));
    };
    api.sftpOpen(tab.hostId, progress, attemptId).then(
      (result) => {
        settled = true;
        if (cancelled) {
          void api.sftpClose(result.id);
          return;
        }
        opened = result.id;
        setSession({ state: "ready", ...result });
        void useStore.getState().refreshVault();
      },
      (error) => {
        settled = true;
        if (!cancelled) setSession({ state: "failed", error: asCoreError(error) });
      },
    );
    return () => {
      cancelled = true;
      if (opened) void api.sftpClose(opened);
      else if (!settled) void api.connectCancel(attemptId);
    };
  }, [tab.hostId, attempt]);

  const sessionId = session.state === "ready" ? session.id : null;
  const listRemote = useMemo(
    () => (sessionId ? (path: string) => api.sftpList(sessionId, path) : null),
    [sessionId],
  );

  const local = usePane(api.localList, home || null);
  const remote = usePane(listRemote, session.state === "ready" ? session.home : null);
  const fileEdits = useFileEdits(tab.id, sessionId, remote.refresh);
  const closingFiles = useStore((s) => s.closing?.kind === "files");
  const [fileSheet, setFileSheet] = useState<"settings" | "watches" | { compare: FileEntry; local: FileEntry | null } | null>(null);
  // Transfers finish long after they were started; they need the panes as they are then.
  const panes = useRef({ local, remote });
  panes.current = { local, remote };

  /** The pane the keyboard was in last: its action is the window's default. */
  const [front, setFront] = useState<Side>("local");
  const [prompt, setPrompt] = useState<"newFolder" | "rename" | "permissions" | "delete" | null>(null);
  /** Transfers whose name is taken where they go, asked about one at a time, the first now. */
  const [clashes, setClashes] = useState<Clash[]>([]);
  const [dropping, setDropping] = useState(false);
  /** Bytes free on the server where the remote list is; `null` when the server cannot say. */
  const [space, setSpace] = useState<number | null>(null);

  const transfer = useCallback(
    (
      direction: Transfer["direction"],
      source: Source,
      to: string,
      options: {
        resumeFrom?: Id | null;
        onExisting?: OnExisting;
        queued?: Id;
        batch?: string;
        collisions?: Record<string, Collision>;
      } = {},
    ) => {
      const { addTransfer, patchTransfer, updateTransfer } = useStore.getState();
      const onExisting = options.onExisting ?? "replace";
      const collisions = options.collisions ?? {};
      const id = options.queued ?? crypto.randomUUID();
      if (options.queued) {
        patchTransfer(id, { wait: undefined, onExisting, collisions });
      } else {
        if (!sessionId) return;
        addTransfer({
          id,
          tabId: tab.id,
          direction,
          name: source.name,
          source: source.path,
          from: parentPath(source.path),
          to,
          progress: null,
          onExisting,
          size: sizeOf(source),
          batch: options.batch,
          collisions,
        });
      }
      if (!sessionId) {
        // The connection went while the row waited for its answer: it stays, to be tried again.
        updateTransfer(stoppedBeforeStart(id));
        return;
      }

      const progress = new Channel<TransferProgress>();
      progress.onmessage = updateTransfer;
      const resumeFrom = options.resumeFrom ?? null;
      const running =
        direction === "upload"
          ? api.sftpUpload(sessionId, id, source.path, to, progress, resumeFrom, onExisting)
          : api.sftpDownload(sessionId, id, source.path, to, progress, resumeFrom, onExisting, collisions);
      const target = direction === "upload" ? "remote" : "local";
      running.then(
        () => panes.current[target].refresh(),
        (error) => {
          // The core reports how a transfer ended itself; this covers one that never started.
          const known = useStore.getState().transfers.find((t) => t.id === id)?.progress;
          if (!known || known.state === "running") {
            updateTransfer({
              id,
              state: "failed",
              transferred: known?.transferred ?? 0,
              total: known?.total ?? 0,
              current: "",
              error: asCoreError(error),
              partial: known?.partial ?? null,
              resumed: known?.resumed ?? 0,
              savedAs: known?.savedAs ?? null,
            });
          }
          panes.current[target].refresh();
        },
      );
    },
    [sessionId, tab.id],
  );

  /**
   * Starts transfers. Those whose name is taken where they go wait in the
   * queue, and a sheet asks about them one at a time; so do files of a
   * download that land on the same name here as an earlier file of it. The
   * rest start at once, except one that has to wait for an earlier one.
   */
  const request = useCallback(
    async (direction: Transfer["direction"], sources: Source[]) => {
      if (sources.length === 0 || !sessionId) return;
      const target = panes.current[direction === "upload" ? "remote" : "local"];
      const to = target.path;
      if (!to) return;
      const batch = crypto.randomUUID();
      // Here the file system says what a name lands on; the server's rules are not known.
      const taken =
        direction === "download" ? await localClashes(sources, to, target.entries) : findClashes(sources, target.entries).taken;
      const inBatch =
        direction === "download" && (sources.length > 1 || sources.some((source) => source.entry?.kind !== "file"))
          ? await api.sftpDownloadClashes(
              sessionId,
              sources.map((source) => source.path),
              to,
            ).catch(() => [] as BatchClash[])
          : [];
      const askedHere = new Set(taken.map((clash) => clash.source));
      const fromBatch = batchQuestions(sources, inBatch, askedHere);
      if (taken.length === 0 && fromBatch.length === 0) {
        for (const source of sources) transfer(direction, source, to, { batch });
        return;
      }

      // Files dropped from Finder come without what the list knows of them.
      const described = direction === "upload" ? await describeLocal(taken.map((clash) => clash.source)) : null;
      const ids = new Map(sources.map((source) => [source, crypto.randomUUID()]));
      const after = new Map<Source, Id[]>();
      for (const { source, after: before } of fromBatch) {
        after.set(source, [...new Set([...(after.get(source) ?? []), ...before.map((other) => ids.get(other)!)])]);
      }
      const known = (source: Source): Source => ({ ...source, entry: source.entry ?? described?.get(source.path) });
      const questions = [
        ...taken.map(({ source, existing }) => ({ source, existing, kind: "existing" as const, file: undefined, into: undefined })),
        ...fromBatch
          .filter(({ ask }) => ask)
          .map(({ source, clash }) => ({
          source,
          existing: clash.other,
          kind: "batch" as const,
          file: clash.entry,
          into: parentPath(clash.target),
        })),
      ];
      // Asked in the order of the sources, a source's own name first.
      const order = new Map(sources.map((source, index) => [source, index]));
      questions.sort((a, b) => order.get(a.source)! - order.get(b.source)!);
      const queued: Clash[] = questions.map((question, index) => ({
        id: ids.get(question.source)!,
        batch,
        direction,
        source: known(question.source),
        to,
        existing: question.existing,
        kind: question.kind,
        file: question.file,
        into: question.into,
        index,
        of: questions.length,
      }));

      const { addTransfer } = useStore.getState();
      for (const source of sources) {
        addTransfer({
          id: ids.get(source)!,
          tabId: tab.id,
          direction,
          name: source.name,
          source: source.path,
          from: parentPath(source.path),
          to,
          progress: null,
          wait: "waiting",
          size: sizeOf(known(source)),
          batch,
          after: after.get(source),
        });
      }
      setClashes((queue) => [...queue, ...queued]);
    },
    [transfer, sessionId, tab.id],
  );

  /** Settles the clash the sheet asks about, and with the box ticked the rest of its batch. */
  const answer = (choice: Answer, sameForRest: boolean) => {
    const batch = clashes[0]?.batch;
    const { queue, start, drop } = settle(clashes, choice, sameForRest);
    const decisions = decide([...start.map(({ clash }) => clash), ...drop], choice);
    const { transfers, removeTransfer, patchTransfer } = useStore.getState();
    for (const id of decisions.remove) removeTransfer(id);
    for (const [id, onExisting] of decisions.onExisting) patchTransfer(id, { onExisting });
    for (const [id, collisions] of decisions.collisions) {
      const row = transfers.find((t) => t.id === id);
      patchTransfer(id, { collisions: { ...row?.collisions, ...collisions } });
    }
    // Stopping drops what of the download has not started, asked about or not.
    if (choice === "stop") {
      for (const row of transfers) if (row.batch === batch && row.wait) removeTransfer(row.id);
    }
    // Whatever else was asked about a dropped row goes with it.
    const gone = new Set(decisions.remove);
    setClashes(choice === "stop" ? queue.filter((clash) => clash.batch !== batch) : queue.filter((clash) => !gone.has(clash.id)));
  };

  // The row of the clash the sheet asks about says so; the others wait their turn.
  useEffect(() => {
    const { transfers, patchTransfer } = useStore.getState();
    // A folder can be asked about more than once; it is "asking" while any of it is.
    const asking = clashes[0]?.id;
    for (const id of new Set(clashes.map((clash) => clash.id))) {
      const wait = id === asking ? "asking" : "waiting";
      if (transfers.find((row) => row.id === id)?.wait !== wait) patchTransfer(id, { wait });
    }
    // One that was answered and still waits for another row is no longer asking.
    const asked = new Set(clashes.map((clash) => clash.id));
    for (const row of transfers) {
      if (row.tabId === tab.id && row.wait === "asking" && !asked.has(row.id)) patchTransfer(row.id, { wait: "waiting" });
    }
  }, [clashes, tab.id]);

  // A row starts once nothing about it is still asked and the row it comes after is done.
  useEffect(() => {
    for (const row of readyToStart(mine, clashes)) {
      transfer(row.direction, { name: row.name, path: row.source }, row.to, {
        queued: row.id,
        onExisting: row.onExisting,
        collisions: row.collisions,
      });
    }
  }, [mine, clashes, transfer]);

  /** Tries a stopped transfer again, carrying on from what arrived the first time. */
  const retry = (failed: Transfer) => {
    // Without a session the row stays, to be tried again once there is one.
    if (!sessionId) return;
    useStore.getState().removeTransfer(failed.id);
    transfer(
      failed.direction,
      { name: failed.name, path: failed.source },
      failed.to,
      { resumeFrom: failed.id, onExisting: failed.onExisting, collisions: failed.collisions },
    );
  };
  const pendingResume = useRef(new Map<Id, Transfer>());
  useEffect(() => {
    if (!sessionId) return;
    for (const failed of pendingResume.current.values()) retry(failed);
    pendingResume.current.clear();
  }, [sessionId]);

  const importFromPhone = async () => {
    setImporting(true);
    try {
      const picks = await api.phoneFilesImport(tab.id);
      if (!useStore.getState().tabs.some((item) => item.id === tab.id)) {
        await api.phoneFilesCleanup(tab.id);
        return;
      }
      await request("upload", picks.map(fromEntry));
    } catch (error) {
      notifyError(error);
    } finally {
      setImporting(false);
    }
  };

  /** Forgets a stopped transfer and deletes the `.part` file it left. */
  const discard = (stopped: Transfer) => {
    pendingResume.current.delete(stopped.id);
    useStore.getState().removeTransfer(stopped.id);
    const target = stopped.direction === "upload" ? "remote" : "local";
    // Without a connection the `.part` stays where it is, in plain sight in the list.
    void api.sftpDiscard(stopped.id).then(
      () => panes.current[target].refresh(),
      () => {},
    );
  };

  // Files dragged in from Finder are uploaded to the folder the remote list shows.
  useEffect(() => {
    if (phone || !active || !sessionId) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter") setDropping(payload.paths.length > 0);
        else if (payload.type === "leave") setDropping(false);
        else if (payload.type === "drop") {
          setDropping(false);
          void request(
            "upload",
            payload.paths.map((path) => ({
              name: path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path,
              path,
            })),
          );
        }
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      });
    return () => {
      cancelled = true;
      stop?.();
      setDropping(false);
    };
  }, [phone, active, sessionId, request]);

  const localPicked = local.entries.filter((entry) => local.selected.has(entry.path));
  const remotePicked = remote.entries.filter((entry) => remote.selected.has(entry.path));
  const selectedFile = (entries: FileEntry[]) =>
    entries.length === 1 && entries[0].kind === "file" && !entries[0].isLink ? entries[0] : null;
  const ready = session.state === "ready";
  const color = tab.color ?? "var(--color-ink3)";

  /** A change on the host. Its failure goes to the sheet that asked, or to the status bar. */
  const remoteAction = async (action: () => Promise<void>, refuse?: (reason: string) => void): Promise<void> => {
    try {
      await action();
    } catch (error) {
      if (refuse) refuse(errorText(error));
      else notifyError(error, { tryAgain: () => void remoteAction(action) });
    }
    remote.refresh();
  };

  const menu = useContextMenu();
  const copyPaths = (entries: FileEntry[]) =>
    void navigator.clipboard.writeText(entries.map((entry) => entry.path).join("\n")).then(
      () => useStore.getState().notify(entries.length === 1 ? t("contextMenu.pathCopied") : t("contextMenu.pathsCopied", { count: entries.length })),
      () => useStore.getState().notify(t("contextMenu.notCopied"), "error"),
    );
  /** The actions of `picked` on one side: the toolbar, the footers and the context menu all take them from here. */
  const actionsOf = (side: Side, picked: FileEntry[]) =>
    fileActions(side, picked, ready, {
      open: (entry) => panes.current[side].go(entry.path),
      edit: (entry) => void fileEdits.open(entry.path),
      compare: (entry) => setFileSheet({ compare: entry, local: selectedFile(localPicked) }),
      transfer: (entries) => void request(side === "local" ? "upload" : "download", entries.map(fromEntry)),
      rename: () => setPrompt("rename"),
      permissions: () => setPrompt("permissions"),
      remove: () => setPrompt("delete"),
      copyPaths,
      newFolder: () => setPrompt("newFolder"),
      refresh: () => panes.current[side].refresh(),
    });
  const localActions = actionsOf("local", localPicked);
  const remoteActions = actionsOf("remote", remotePicked);
  const openMenu = (side: Side, at: MenuPlace, picked: FileEntry[], keyboard: boolean) => {
    const pane = panes.current[side];
    const label =
      picked.length === 1
        ? picked[0].name
        : picked.length > 1
          ? t("contextMenu.selection", { count: picked.length })
          : t("contextMenu.folder", { name: pane.path });
    menu.open(label, at, fileMenu(side, picked, actionsOf(side, picked)), keyboard);
  };

  // Free space where the remote list is, read again whenever the list is.
  const remotePath = remote.path;
  const remoteEntries = remote.entries;
  useEffect(() => {
    if (!sessionId || !remotePath) {
      setSpace(null);
      return;
    }
    let stale = false;
    api.sftpSpace(sessionId, remotePath).then(
      (bytes) => !stale && setSpace(bytes),
      () => !stale && setSpace(null),
    );
    return () => {
      stale = true;
    };
  }, [sessionId, remotePath, remoteEntries]);

  const runningRows = mine.filter((t) => !t.wait && (t.progress?.state ?? "running") === "running");
  const running = runningRows.length;
  const waiting = mine.filter((t) => t.wait).length;
  const stopped = mine.filter((t) => t.progress?.state === "failed").length;
  const rates = runningRows.map((t) => t.rate).filter((rate): rate is number => rate != null);
  const rate = rates.length > 0 ? rates.reduce((sum, each) => sum + each, 0) : null;
  const connection = session.state === "ready" ? null : (
    <ConnectProgress
      host={tab.title}
      color={color}
      target={target}
      connecting={connecting}
      error={session.state === "failed" ? session.error : null}
      active={active}
      onTryAgain={() => setAttempt((previous) => previous + 1)}
      onShowKnownHosts={showInKnownHosts}
      onClose={() => useStore.getState().closeTab(tab.id)}
    />
  );

  return (
    <>
      {phone ? (
        <PhoneFilesPage
          title={tab.title}
          local={local}
          remote={remote}
          home={home || null}
          nativeFiles={nativeFiles}
          remoteHome={session.state === "ready" ? session.home : null}
          remoteReady={ready}
          connecting={connection}
          importing={importing}
          transfers={mine}
          onBack={onBack}
          onReconnect={() => setAttempt((previous) => previous + 1)}
          onUpload={(entries) => void request("upload", entries.map(fromEntry))}
          onDownload={(entries) => void request("download", entries.map(fromEntry))}
          onImport={nativeFiles ? () => void importFromPhone() : undefined}
          onExport={nativeFiles ? (entry) => void api.phoneFilesExport(entry.path).catch((error) => notifyError(error)) : undefined}
          onNewFolder={() => setPrompt("newFolder")}
          onRename={() => setPrompt("rename")}
          onDelete={() => setPrompt("delete")}
          onRetry={(failed) => {
            if (!sessionId || ["connectionLost", "sftp.connectionLost"].includes(failed.progress?.error?.code ?? "")) {
              const start = pendingResume.current.size === 0 || session.state === "failed";
              pendingResume.current.set(failed.id, failed);
              if (start) setAttempt((previous) => previous + 1);
            } else retry(failed);
          }}
          onRemove={discard}
        />
      ) : <>
      <Title mark={<HostMark color={color} size={10} />} detail={t("files.title")} mono={false}>
        {tab.title}
      </Title>
      <TitleTools>
        <ToolButton label={t("fileEditor.open")} disabled={remoteActions.edit.disabled} onClick={remoteActions.edit.run}>
          <FilePenLine size={16} />
        </ToolButton>
        <ToolButton label={t("fileEditor.compare")} disabled={remoteActions.compare.disabled} onClick={remoteActions.compare.run}>
          <Columns2 size={16} />
        </ToolButton>
        <ToolButton label={t("fileEditor.settings")} onClick={() => setFileSheet("settings")}>
          <Settings2 size={16} />
        </ToolButton>
        <span aria-hidden className="mx-0.5 h-4 w-px flex-none bg-sep" />
        <ToolButton label={t("files.newFolderOn", { host: tab.title })} disabled={remoteActions.newFolder.disabled} onClick={remoteActions.newFolder.run}>
          <FolderPlus size={16} />
        </ToolButton>
        <ToolButton label={t("common.rename")} disabled={remoteActions.rename.disabled} onClick={remoteActions.rename.run}>
          <Pencil size={16} />
        </ToolButton>
        <ToolButton
          label={t("files.permissions")}
          disabled={remoteActions.permissions.disabled}
          onClick={remoteActions.permissions.run}
        >
          <LockKeyhole size={16} />
        </ToolButton>
        <ToolButton label={t("files.deleteFrom", { host: tab.title })} disabled={remoteActions.remove.disabled} onClick={remoteActions.remove.run}>
          <Trash2 size={16} />
        </ToolButton>
        <ToolButton
          label={t("files.refresh")}
          onClick={() => {
            local.refresh();
            remote.refresh();
          }}
        >
          <RefreshCw size={16} className={local.loading || remote.loading ? "spin" : undefined} />
        </ToolButton>
        {host && (
          <>
            <span aria-hidden className="mx-0.5 h-4 w-px flex-none bg-sep" />
            <ToolButton label={t("files.openTerminal", { host: tab.title })} onClick={() => openTerminal(host)}>
              <SquareTerminal size={16} />
            </ToolButton>
          </>
        )}
        <PaletteButton />
      </TitleTools>

      <div className="flex min-h-0 flex-1">
        <FilePane
          label={onThisMachine(os, { mac: t("files.onThisMac"), windows: t("files.onThisPc"), other: t("files.onThisComputer") })}
          caption={onThisMachine(os, { mac: t("files.thisMac"), windows: t("files.thisPc"), other: t("files.thisComputer") })}
          mark={<Laptop size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />}
          columns={LOCAL_COLUMNS}
          table="files.local"
          pane={local}
          home={home}
          onFocus={() => setFront("local")}
          drag={{ kind: DRAG.local, takes: DRAG.remote, transfer: (entries) => actionsOf("local", entries).transfer }}
          onMenu={(at, picked, keyboard) => openMenu("local", at, picked, keyboard)}
          action={
            <Button
              size="sm"
              kind={front === "local" && ready && localPicked.length > 0 ? "primary" : "secondary"}
              iconAfter={<ArrowRight size={13} style={{ strokeWidth: 2 }} />}
              disabled={localActions.transfer.disabled}
              onClick={localActions.transfer.run}
            >
              {localPicked.length > 0 ? t("files.uploadItems", { count: localPicked.length }) : t("files.upload")}
            </Button>
          }
        />
        <FilePane
          label={t("files.on", { host: tab.title })}
          caption={tab.title}
          mark={<HostMark color={color} />}
          columns={REMOTE_COLUMNS}
          table="files.remote"
          pane={remote}
          home={session.state === "ready" ? session.home : null}
          available={space}
          divided
          onFocus={() => setFront("remote")}
          drag={{ kind: DRAG.remote, takes: DRAG.local, transfer: (entries) => actionsOf("remote", entries).transfer }}
          onDelete={remoteActions.remove.run}
          onMenu={(at, picked, keyboard) => openMenu("remote", at, picked, keyboard)}
          placeholder={connection}
          action={
            <Button
              size="sm"
              kind={front === "remote" && remotePicked.length > 0 ? "primary" : "secondary"}
              icon={<ArrowLeft size={13} style={{ strokeWidth: 2 }} />}
              disabled={remoteActions.transfer.disabled}
              onClick={remoteActions.transfer.run}
            >
              {remotePicked.length > 0 ? t("files.downloadItems", { count: remotePicked.length }) : t("files.download")}
            </Button>
          }
        />
      </div>

      {menu.element}
      {mine.length > 0 && (
        <Transfers
          transfers={mine}
          tabId={tab.id}
          home={home}
          remoteHome={session.state === "ready" ? session.home : null}
          onRetry={retry}
          onRemove={discard}
        />
      )}

      <StatusBar
        left={[
          session.state === "ready" ? (
            <StatusItem>
              <Lamp tone="good" />
              <span>{t("files.status.connected")}</span>
            </StatusItem>
          ) : session.state === "connecting" ? (
            <StatusItem className="text-warn">
              <Lamp tone="warn" hollow />
              <span>{t("files.status.connecting")}</span>
            </StatusItem>
          ) : (
            <StatusItem className="text-bad">
              <Lamp tone="bad" />
              <span>{t("files.status.notConnected")}</span>
            </StatusItem>
          ),
          <StatusItem className="selectable font-mono">{tab.target}</StatusItem>,
        ]}
        right={[
          fileEdits.edits.length > 0 && <WatchStatus edits={fileEdits.edits} onClick={() => setFileSheet("watches")} />,
          stopped > 0 && (
            <StatusItem className="text-bad">
              <Lamp tone="bad" />
              <span>{t("files.status.stopped", { count: stopped })}</span>
            </StatusItem>
          ),
          waiting > 0 && <StatusItem>{t("files.status.waiting", { count: waiting })}</StatusItem>,
          running > 0 && <StatusItem>{t("files.status.transfers", { count: running })}</StatusItem>,
          running > 0 && rate !== null && (
            <StatusItem className="font-mono">{t("files.status.rate", { size: formatBytes(rate) })}</StatusItem>
          ),
        ]}
      />

      {dropping && ready && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-scrim">
          <div className="rounded-[10px] bg-float px-6 py-4 text-center shadow-(--float-bezel)">
            <p className="text-[15px] leading-5 font-semibold">{t("files.dropToUpload", { host: tab.title })}</p>
            <p className="mt-1 font-mono text-[12px] leading-4 text-ink2">{remote.path}</p>
          </div>
        </div>
      )}
      </>}

      {!closingFiles && clashes.length > 0 && (
        <ConflictSheet
          key={`${clashes[0].id}:${clashes[0].file?.path ?? ""}`}
          clash={clashes[0]}
          rest={restOfBatch(clashes)}
          host={tab.title}
          color={color}
          home={home}
          onAnswer={answer}
        />
      )}
      {!closingFiles && clashes.length === 0 && !prompt && fileSheet === "settings" && (
        <FileToolsSettings onClose={() => setFileSheet(null)} />
      )}
      {!closingFiles && clashes.length === 0 && !prompt && fileSheet === "watches" && (
        <WatchSheet
          edits={fileEdits.edits}
          onStop={(id) => void fileEdits.stop(id)}
          onRetry={(id) => void fileEdits.act(id, "retry")}
          onConflict={(id) => {
            setFileSheet(null);
            fileEdits.setConflict(id);
          }}
          onClose={() => setFileSheet(null)}
        />
      )}
      {!closingFiles && clashes.length === 0 && !prompt && sessionId && fileSheet && typeof fileSheet === "object" && (
        <CompareSheet
          id={sessionId}
          file={fileSheet.compare}
          selectedLocal={fileSheet.local}
          hostId={tab.hostId}
          host={tab.title}
          onClose={() => setFileSheet(null)}
        />
      )}
      {!closingFiles && clashes.length === 0 && !prompt && !fileSheet && fileEdits.conflict && (
        <EditConflictSheet
          key={fileEdits.conflict.id}
          conflict={fileEdits.conflict}
          host={tab.title}
          color={color}
          onAction={(action) => fileEdits.conflict && void fileEdits.act(fileEdits.conflict.id, action)}
          onClose={() => fileEdits.setConflict(null)}
        />
      )}

      {!closingFiles && prompt === "newFolder" && sessionId && (
        <TextPrompt
          title={t("files.newFolder.title")}
          label={t("files.newFolder.label")}
          confirm={t("files.newFolder.confirm")}
          hint={
            <Trans
              i18nKey="files.newFolder.hint"
              values={{ path: remote.path, host: tab.title }}
              components={{ path: <span className="font-mono" /> }}
            />
          }
          onSubmit={(name, refuse) => remoteAction(() => api.sftpMkdir(sessionId, joinPath(remote.path, name)), refuse)}
          onClose={() => setPrompt(null)}
        />
      )}
      {!closingFiles && prompt === "rename" && sessionId && remotePicked.length === 1 && (
        <TextPrompt
          title={t("files.renameTitle", { name: remotePicked[0].name })}
          label={t("files.newFolder.label")}
          initial={remotePicked[0].name}
          confirm={t("common.rename")}
          onSubmit={(name, refuse) =>
            remoteAction(() => api.sftpRename(sessionId, remotePicked[0].path, joinPath(remote.path, name)), refuse)
          }
          onClose={() => setPrompt(null)}
        />
      )}
      {!closingFiles && prompt === "permissions" && sessionId && remotePicked.length === 1 && (
        <PermissionsSheet
          entry={remotePicked[0]}
          host={tab.title}
          onApply={async (mode) => {
            await api.sftpChmod(sessionId, remotePicked[0].path, mode);
            remote.refresh();
          }}
          onClose={() => setPrompt(null)}
        />
      )}
      {!closingFiles && prompt === "delete" && sessionId && remotePicked.length > 0 && (
        <Confirm
          title={
            remotePicked.length === 1
              ? t("files.delete.titleOne", { name: remotePicked[0].name, host: tab.title })
              : t("files.delete.titleMany", { count: remotePicked.length, host: tab.title })
          }
          confirm={remotePicked.length === 1 ? t("files.delete.confirm") : t("files.delete.confirmItems", { count: remotePicked.length })}
          onConfirm={() =>
            remoteAction(async () => {
              for (const entry of remotePicked) await api.sftpRemove(sessionId, entry.path);
            })
          }
          onClose={() => setPrompt(null)}
        >
          {remotePicked.some((entry) => entry.kind === "dir") ? t("files.delete.folders") : t("common.cannotBeUndone")}
        </Confirm>
      )}
    </>
  );
}

// ---- one list --------------------------------------------------------------

export interface PaneState {
  path: string;
  entries: FileEntry[];
  loading: boolean;
  /** Why the folder could not be read, when nothing can be shown at all. */
  error: string | null;
  selected: Set<string>;
  go(path: string): void;
  refresh(): void;
  select(selected: Set<string>): void;
}

/** A folder listing that can be navigated; `list` is `null` until there is something to list. */
function usePane(list: ((path: string) => Promise<FileEntry[]>) | null, start: string | null): PaneState {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const ticket = useRef(0);
  const current = useRef("");

  const load = useCallback(
    async (target: string, keepSelection: boolean) => {
      if (!list || !target) return;
      const mine = ++ticket.current;
      setLoading(true);
      try {
        const result = await list(target);
        if (mine !== ticket.current) return;
        current.current = target;
        setPath(target);
        setEntries(result);
        setError(null);
        setSelected((previous) =>
          keepSelection ? new Set(result.filter((e) => previous.has(e.path)).map((e) => e.path)) : new Set(),
        );
      } catch (failure) {
        if (mine !== ticket.current) return;
        if (current.current === "" || current.current === target) {
          // Nothing else to show: the folder itself is the problem.
          current.current = target;
          setPath(target);
          setEntries([]);
          setError(errorText(failure));
        } else {
          // Stay where we were and say why the other folder did not open.
          notifyError(failure, { tryAgain: () => void load(target, keepSelection) });
        }
      } finally {
        if (mine === ticket.current) setLoading(false);
      }
    },
    [list],
  );

  useEffect(() => {
    if (list && start !== null) void load(start, false);
  }, [list, start, load]);

  return {
    path,
    entries,
    loading,
    error,
    selected,
    go: (target) => void load(target, false),
    refresh: () => void load(current.current, true),
    select: setSelected,
  };
}

/**
 * What can be done with the files selected on one side, and with the folder
 * they are in. The toolbar, the transfer buttons under the lists, the keys
 * and the context menu all take their actions from here. Files on this
 * computer are only sent; renaming, permissions and deleting are the host's.
 */
export function fileActions(
  side: Side,
  picked: FileEntry[],
  ready: boolean,
  does: {
    open(entry: FileEntry): void;
    edit(entry: FileEntry): void;
    compare(entry: FileEntry): void;
    transfer(entries: FileEntry[]): void;
    rename(): void;
    permissions(): void;
    remove(): void;
    copyPaths(entries: FileEntry[]): void;
    newFolder(): void;
    refresh(): void;
  },
): Record<"open" | "edit" | "compare" | "transfer" | "rename" | "permissions" | "remove" | "copyPath" | "newFolder" | "refresh", MenuAction> {
  const remote = side === "remote";
  const one = picked.length === 1 ? picked[0] : null;
  const file = remote && one && one.kind === "file" && !one.isLink ? one : null;
  const transfer = remote ? "download" : "upload";
  return {
    open: { id: "open", label: t("contextMenu.open"), keys: "↵", disabled: one?.kind !== "dir", run: () => one && does.open(one) },
    edit: { id: "edit", label: t("fileEditor.open"), disabled: !ready || !file, run: () => file && does.edit(file) },
    compare: { id: "compare", label: t("contextMenu.compare"), disabled: !ready || !file, run: () => file && does.compare(file) },
    transfer: {
      id: transfer,
      label: picked.length > 1 ? t(`files.${transfer}Items`, { count: picked.length }) : t(`files.${transfer}`),
      disabled: !ready || picked.length === 0,
      run: () => does.transfer(picked),
    },
    rename: { id: "rename", label: t("common.renameEllipsis"), disabled: !remote || !one, run: does.rename },
    permissions: {
      id: "permissions",
      label: t("contextMenu.permissions"),
      disabled: !remote || !one || one.permissions === null || one.isLink,
      run: does.permissions,
    },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, disabled: !remote || picked.length === 0, run: does.remove },
    copyPath: {
      id: "copyPath",
      label: picked.length > 1 ? t("contextMenu.copyPaths", { count: picked.length }) : t("contextMenu.copyPath"),
      disabled: picked.length === 0,
      run: () => does.copyPaths(picked),
    },
    newFolder: { id: "newFolder", label: t("contextMenu.newFolder"), disabled: !remote || !ready, run: does.newFolder },
    refresh: { id: "refresh", label: t("files.refresh"), run: does.refresh },
  };
}

/**
 * The context menu of the files selected on one side; with nothing selected,
 * of the folder. What a side cannot do at all is left out; what it cannot do
 * with this selection is grey.
 */
export function fileMenu(side: Side, picked: FileEntry[], actions: ReturnType<typeof fileActions>): MenuEntry[] {
  const remote = side === "remote";
  const one = picked.length === 1 ? picked[0] : null;
  if (picked.length === 0) return [remote && actions.newFolder, actions.refresh];
  return [
    one?.kind === "dir" && actions.open,
    remote && one && one.kind !== "dir" && actions.edit,
    remote && one && one.kind !== "dir" && actions.compare,
    actions.transfer,
    SEPARATOR,
    remote && one && actions.rename,
    remote && one && actions.permissions,
    actions.copyPath,
    SEPARATOR,
    remote && actions.newFolder,
    actions.refresh,
    remote && SEPARATOR,
    remote && actions.remove,
  ];
}

/** The folders that lead to `path`, with the home folder written as "~" and a long way shortened. */
/** What a drag of rows from each side is called: the other side takes it (src/lib/rowDrag.ts). */
const DRAG = { local: "files-local", remote: "files-remote" } as const;

function crumbsOf(path: string, home: string | null): { name: string; path: string | null }[] {
  let crumbs: { name: string; path: string | null }[] = pathCrumbs(path);
  if (home && home.length > 1) {
    const at = crumbs.findIndex((crumb) => crumb.path === home);
    if (at >= 0) crumbs = [{ name: "~", path: home }, ...crumbs.slice(at + 1)];
  }
  if (crumbs.length > 5) crumbs = [crumbs[0], { name: "…", path: null }, ...crumbs.slice(-3)];
  return crumbs;
}

function FilePane({
  label,
  caption,
  mark,
  columns,
  table,
  pane,
  home,
  available,
  divided,
  placeholder,
  action,
  drag,
  onFocus,
  onDelete,
  onMenu,
}: {
  label: string;
  /** Whose files these are: "This Mac", or the host's label. */
  caption: string;
  mark: ReactNode;
  columns: Column[];
  /** Where the order chosen by a click on a header is kept: each side has its own. */
  table: string;
  pane: PaneState;
  home: string | null;
  /** Bytes free where the list is, when that is known: the footer says so. */
  available?: number | null;
  /** A hard line on the left divides this pane from the one before it. */
  divided?: boolean;
  /** Shown instead of the list while there is nothing to list. */
  placeholder?: ReactNode;
  /** The transfer this pane starts, at the right of its footer. */
  action: ReactNode;
  /**
   * Rows are dragged to the other pane: `kind` is what a drag from here is
   * called, `takes` what this pane takes, and `transfer` the action a drop
   * runs, the one the button under the pane runs for the same rows.
   */
  drag?: { kind: string; takes: string; transfer(entries: FileEntry[]): MenuAction };
  onFocus(): void;
  /** Asks to delete what is selected, where that can be done. */
  onDelete?(): void;
  /**
   * The context menu is asked for: of `picked` (what is selected, after a
   * right click on a row outside the selection made that row the selection),
   * or of the folder itself when nothing is.
   */
  onMenu?(at: MenuPlace, picked: FileEntry[], keyboard: boolean): void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();
  /** Where a range selection starts, and the row the keyboard is on. */
  const anchor = useRef<string | null>(null);
  const cursor = useRef<string | null>(null);
  const [typing, setTyping] = useState<string | null>(null);

  const sort = useTableSort(table, FILE_COLUMNS, FILE_SORTABLE, BY_NAME);
  // `t` changes with the language, and so does the order of words.
  const entries = useMemo(() => orderEntries(pane.entries, sort.order), [pane.entries, sort.order, t]);
  const paths = entries.map((entry) => entry.path);
  const picked = entries.filter((entry) => pane.selected.has(entry.path));
  const parent = pane.path ? parentPath(pane.path) : "";
  const crumbs = pane.path ? crumbsOf(pane.path, home) : [];

  const range = (from: string, to: string) => {
    const a = paths.indexOf(from);
    const b = paths.indexOf(to);
    return new Set(paths.slice(Math.min(a, b), Math.max(a, b) + 1));
  };

  const click = (entry: FileEntry, event: MouseEvent) => {
    if (event.shiftKey && anchor.current && paths.includes(anchor.current)) {
      cursor.current = entry.path;
      pane.select(range(anchor.current, entry.path));
      return;
    }
    const toggle = event.metaKey || event.ctrlKey;
    // A press on one of several selected rows may start dragging them all: it chooses that row only once released.
    if (pressed.current === entry.path && !toggle && pane.selected.size > 1 && pane.selected.has(entry.path)) return;
    anchor.current = entry.path;
    cursor.current = entry.path;
    if (toggle) {
      const next = new Set(pane.selected);
      if (!next.delete(entry.path)) next.add(entry.path);
      pane.select(next);
    } else {
      pane.select(new Set([entry.path]));
    }
  };

  // Rows go to the other pane by dragging: the pressed one, or all the selected when it is one of them.
  /** The row a press that may become a drag went down on: its release, not its press, chooses it. */
  const pressed = useRef<string | null>(null);
  const dragFrom = (entry: FileEntry, event: React.PointerEvent) => {
    pressed.current = null;
    if (!drag || event.shiftKey || event.metaKey || event.ctrlKey) return;
    const dragged = pane.selected.has(entry.path) ? picked : [entry];
    const taken = startRowDrag(event, {
      kind: drag.kind,
      label: dragged.length === 1 ? dragged[0].name : t("files.items", { count: dragged.length }),
      // Where the button under the pane is grey (no connection), the other pane takes nothing.
      accepts: () => !drag.transfer(dragged).disabled,
      onDrop: () => {
        const transfer = drag.transfer(dragged);
        if (!transfer.disabled) transfer.run();
      },
      onTap: () => {
        anchor.current = entry.path;
        cursor.current = entry.path;
        pane.select(new Set([entry.path]));
      },
    });
    if (taken) pressed.current = entry.path;
  };

  const open = (entry: FileEntry) => {
    if (entry.kind === "dir") pane.go(entry.path);
  };

  // The keys of the list (`files*` in src/lib/shortcuts.ts, where the site
  // lists them): Cmd or Ctrl on either platform, as in Finder and Explorer.
  // A right click on a row outside the selection selects that row alone, as
  // in Finder and Explorer; on one inside it, the menu is of the whole
  // selection; on the empty part of the list, of the folder.
  const contextMenu = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!onMenu || !target || target.closest(".th")) return;
    event.preventDefault();
    node.current?.focus({ preventScroll: true });
    const path = target.closest("[data-row]")?.getAttribute("data-row");
    const entry = entries.find((each) => each.path === path);
    const at = { x: event.clientX, y: event.clientY };
    if (!entry) {
      pane.select(new Set());
      onMenu(at, [], false);
    } else if (pane.selected.has(entry.path)) {
      onMenu(at, picked, false);
    } else {
      anchor.current = entry.path;
      cursor.current = entry.path;
      pane.select(new Set([entry.path]));
      onMenu(at, [entry], false);
    }
  };

  const keyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const command = event.metaKey || event.ctrlKey;
    if (isMenuKey(event)) {
      if (!onMenu) return;
      event.preventDefault();
      // At the row the keyboard is on, when it is selected; otherwise at the first selected one, or at the list.
      const on = cursor.current && pane.selected.has(cursor.current) ? cursor.current : picked[0]?.path;
      const row = on ? node.current?.querySelector(`[data-row="${CSS.escape(on)}"]`) : null;
      row?.scrollIntoView?.({ block: "nearest" });
      onMenu(row ?? event.currentTarget, picked, true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const down = event.key === "ArrowDown";
      if (command || event.altKey) {
        // Cmd-Up and Cmd-Down walk the folders, as in Finder.
        if (!down) pane.go(parent);
        else if (picked.length === 1) open(picked[0]);
        return;
      }
      if (paths.length === 0) return;
      const at = cursor.current ? paths.indexOf(cursor.current) : -1;
      const next = at < 0 ? (down ? 0 : paths.length - 1) : Math.max(0, Math.min(paths.length - 1, at + (down ? 1 : -1)));
      cursor.current = paths[next];
      if (event.shiftKey && anchor.current && paths.includes(anchor.current)) {
        pane.select(range(anchor.current, paths[next]));
      } else {
        anchor.current = paths[next];
        pane.select(new Set([paths[next]]));
      }
      node.current?.querySelector(`[data-row="${CSS.escape(paths[next])}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && picked.length === 1) {
      event.preventDefault();
      open(picked[0]);
    } else if (event.key === "Delete" || (event.key === "Backspace" && command)) {
      if (!onDelete || picked.length === 0) return;
      event.preventDefault();
      onDelete();
    } else if (event.key === "Backspace") {
      event.preventDefault();
      pane.go(parent);
    } else if (event.key.toLowerCase() === "a" && command) {
      event.preventDefault();
      pane.select(new Set(paths));
    } else if (event.key === "Escape") {
      pane.select(new Set());
    }
  };

  return (
    <section
      aria-label={label}
      className={cx("flex min-w-0 flex-1 basis-0 flex-col", divided && "border-l border-edge")}
      data-drop={drag?.takes}
      onFocus={onFocus}
    >
      <div className="bar flex h-[30px] flex-none items-center gap-2 pr-1 pl-2.5 text-[12px]">
        <div className="flex min-w-0 flex-none items-center gap-[7px] font-semibold">
          {mark}
          <span className="max-w-[140px] truncate">{caption}</span>
        </div>
        <span aria-hidden className="h-3.5 w-px flex-none bg-sep" />
        {typing !== null ? (
          <input
            autoFocus
            type="text"
            value={typing}
            aria-label={t("files.folderOn", { caption })}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="field field-mono h-5 flex-1"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setTyping(event.target.value)}
            onBlur={() => setTyping(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && typing.trim()) {
                pane.go(typing.trim());
                setTyping(null);
              } else if (event.key === "Escape") {
                setTyping(null);
              }
            }}
          />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden font-mono text-[12px] whitespace-nowrap">
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <span key={`${index}:${crumb.name}`} className="contents">
                  {index > 0 && <ChevronRight size={10} className="text-ink3" style={{ strokeWidth: 2.2 }} />}
                  {last ? (
                    <span className="truncate font-medium text-ink">{crumb.name}</span>
                  ) : crumb.path === null ? (
                    <span className="flex-none text-ink3">{crumb.name}</span>
                  ) : (
                    <button
                      type="button"
                      className="max-w-[120px] flex-none truncate text-ink2 hover:text-ink"
                      onClick={() => crumb.path && pane.go(crumb.path)}
                    >
                      {crumb.name}
                    </button>
                  )}
                </span>
              );
            })}
            {/* The rest of the strip takes a path typed by hand. */}
            <button
              type="button"
              aria-label={t("files.typePath")}
              title={t("files.typePath")}
              disabled={!pane.path}
              className="h-5 min-w-4 flex-1"
              onClick={() => setTyping(pane.path)}
            />
          </div>
        )}
        <ToolButton
          label={t("files.enclosing")}
          className="h-5 w-6"
          disabled={!pane.path || parent === pane.path}
          onClick={() => pane.go(parent)}
        >
          <ArrowUp size={14} />
        </ToolButton>
        <ToolButton label={t("files.home")} className="h-5 w-6" disabled={!home} onClick={() => home && pane.go(home)}>
          <House size={14} />
        </ToolButton>
      </div>

      {placeholder ?? (
        <div
          ref={node}
          role="grid"
          aria-label={label}
          aria-multiselectable
          tabIndex={0}
          onKeyDown={keyDown}
          onContextMenu={onMenu ? contextMenu : undefined}
          className="list relative flex min-h-0 flex-1 flex-col overflow-auto outline-none"
        >
          <TableColumns key={table} table={table} columns={columns}>
            <TableHeader columns={columns} sort={sort} />
            {entries.map((entry, index) => {
              const hidden = entry.name.startsWith(".");
              return (
                <Row
                  key={entry.path}
                  id={entry.path}
                  selected={pane.selected.has(entry.path)}
                  alt={index % 2 === 1}
                  height={24}
                  onSelect={(event) => click(entry, event)}
                  onPress={drag && ((event) => dragFrom(entry, event))}
                  onActivate={() => open(entry)}
                >
                  <Cell column={NAME} role="gridcell" title={entry.name} row>
                    <EntryIcon entry={entry} />
                    <span className={cx("truncate", hidden && "r2")}>{entry.name}</span>
                  </Cell>
                  <Cell column={SIZE} role="gridcell" className="r2 font-mono text-[11.5px]">
                    {entry.kind === "dir" ? "–" : formatBytes(entry.size)}
                  </Cell>
                  <Cell column={MODIFIED} role="gridcell" className="r2 text-[12px]" title={entry.modified ? formatDateTime(entry.modified * 1000) : undefined}>
                    {entry.modified ? formatDateTimeCompact(entry.modified * 1000) : "–"}
                  </Cell>
                  {columns.includes(PERMISSIONS) && (
                    <Cell column={PERMISSIONS} role="gridcell" className="r2 font-mono text-[11.5px]">
                      {entry.permissions === null ? "–" : formatMode(entry.permissions, entry.kind)}
                    </Cell>
                  )}
                </Row>
              );
            })}
            <div
              aria-hidden
              className={cx("filler", pane.entries.length % 2 === 1 && "filler-odd")}
              style={{ "--row": "24px" } as CSSProperties}
              onMouseDown={() => pane.select(new Set())}
            />
          </TableColumns>
          {pane.error ? (
            <div className="pointer-events-none absolute inset-x-0 top-[23px] bottom-0 flex items-center justify-center">
              <div className="pointer-events-auto flex max-w-[360px] flex-col items-center gap-2.5 px-6">
                <p role="alert" className="selectable text-center text-[12px] leading-4 break-words text-bad">
                  {pane.error}
                </p>
                <Button size="sm" onClick={pane.refresh}>
                  {t("common.tryAgain")}
                </Button>
              </div>
            </div>
          ) : (
            pane.entries.length === 0 &&
            pane.path !== "" &&
            !pane.loading && (
              <div className="pointer-events-none absolute inset-x-0 top-[23px] bottom-0 flex items-center justify-center">
                <p className="text-[13px] leading-[18px] text-ink3">{t("files.empty")}</p>
              </div>
            )
          )}
        </div>
      )}

      <div className="bar-foot tnum flex h-[34px] flex-none items-center gap-2 pr-2 pl-2.5 text-[11px] text-ink2">
        <span className="min-w-0 flex-1 truncate">{pane.path ? summary(pane.entries, picked, pane.error ? null : available) : ""}</span>
        {action}
      </div>
    </section>
  );
}

function summary(entries: FileEntry[], picked: FileEntry[], available?: number | null): string {
  const count = entries.length;
  if (picked.length === 0) {
    const items = t("files.items", { count });
    return available == null ? items : t("files.itemsAvailable", { items, size: formatSpace(available) });
  }
  const bytes = picked.reduce((sum, entry) => sum + (entry.kind === "dir" ? 0 : entry.size), 0);
  const files = picked.some((entry) => entry.kind !== "dir");
  const selected = t("files.selectedOf", { picked: picked.length, count });
  return files ? clauses([selected, formatBytes(bytes)]) : selected;
}

/** An entry of a list as something to transfer. */
function fromEntry(entry: FileEntry): Source {
  return { name: entry.name, path: entry.path, entry };
}

/** What is known of a source's size before the core says: nothing for a folder. */
function sizeOf(source: Source): number | undefined {
  return source.entry && source.entry.kind !== "dir" ? source.entry.size : undefined;
}

/** How a transfer that could not start ends: stopped, to be tried again. */
function stoppedBeforeStart(id: Id): TransferProgress {
  return { id, state: "failed", transferred: 0, total: 0, current: "", error: null, partial: null, resumed: 0, savedAs: null };
}

/**
 * What downloads into the local folder `to` would land on, by that folder's
 * own rules for names. If the core cannot say, the names are compared as
 * they are written, against the list.
 */
async function localClashes(
  sources: readonly Source[],
  to: string,
  entries: readonly FileEntry[],
): Promise<{ source: Source; existing: FileEntry }[]> {
  try {
    return clashesFound(sources, await api.localClashes(to, sources.map((source) => source.name)));
  } catch {
    return findClashes(sources, entries).taken;
  }
}

/** Reads what the lists of their folders say about local files, by path; those that cannot be read are left out. */
async function describeLocal(sources: readonly Source[]): Promise<Map<string, FileEntry>> {
  const found = new Map<string, FileEntry>();
  const missing = sources.filter((source) => !source.entry);
  for (const folder of new Set(missing.map((source) => parentPath(source.path)))) {
    try {
      for (const entry of await api.localList(folder)) found.set(entry.path, entry);
    } catch {
      // The question goes without the details: it is about the name.
    }
  }
  return found;
}

function EntryIcon({ entry }: { entry: FileEntry }) {
  const link = entry.isLink || entry.kind === "symlink";
  const Icon = entry.kind === "dir" ? (link ? FolderSymlink : Folder) : link ? FileSymlink : File;
  return <Icon size={14} className="r2" style={{ strokeWidth: 1.8 }} />;
}

// ---- transfers -------------------------------------------------------------

const T = {
  name: { label: "files.transfers.columns.name", flex: "1 1 180px" },
  from: { label: "files.transfers.columns.from", flex: "1 1 160px" },
  to: { label: "files.transfers.columns.to", flex: "1 1 160px" },
  progress: { label: "files.transfers.columns.progress", width: 200 },
  size: { label: "files.transfers.columns.size", width: 150, align: "right" },
  status: { label: "files.transfers.columns.status", width: 140, widths: { ru: 168 } },
} satisfies Record<string, Column>;
type TransferColumn = keyof typeof T;
const TRANSFER_SORTABLE: TransferColumn[] = ["name", "from", "to", "progress", "size", "status"];
/** Going first, then waiting, then stopped, cancelled, done. */
const TRANSFER_RANK = { running: 0, waiting: 1, asking: 1, failed: 2, cancelled: 3, done: 4 } as const;

/** How far a transfer is, from 0 to 1. */
function fractionOf(transfer: Transfer): number {
  const progress = transfer.progress;
  if (!progress) return 0;
  if (progress.total > 0) return Math.min(1, progress.transferred / progress.total);
  return progress.state === "done" ? 1 : 0;
}

/** Bytes, as the Size column counts them: the whole when known. */
function bytesOf(transfer: Transfer): number | undefined {
  const progress = transfer.progress;
  if (!progress) return transfer.size;
  return progress.total || progress.transferred;
}

function Transfers({
  transfers,
  tabId,
  home,
  remoteHome,
  onRetry,
  onRemove,
}: {
  transfers: Transfer[];
  tabId: string;
  home: string;
  /** The folder the host opened in; `null` while there is no session. */
  remoteHome: string | null;
  onRetry(transfer: Transfer): void;
  onRemove(transfer: Transfer): void;
}) {
  const clear = useStore((s) => s.clearTransfers);
  const { t } = useTranslation();

  const count = (state: TransferProgress["state"]) =>
    transfers.filter((transfer) => !transfer.wait && (transfer.progress?.state ?? "running") === state).length;
  const parts = [
    [count("running"), "inProgress"],
    [transfers.filter((transfer) => transfer.wait).length, "waiting"],
    [count("failed"), "stopped"],
    [count("cancelled"), "cancelled"],
    [count("done"), "done"],
  ] as const;
  const finished = transfers.some((t) => t.progress?.state === "done");
  // The latest first until a header is clicked; the third click brings that back.
  const sort = useTableSort("transfers", T, TRANSFER_SORTABLE);
  const rows = useMemo(() => {
    const there = (path: string) => (remoteHome ? tildePath(path, remoteHome) : path);
    const keys: SortKeys<TransferColumn, Transfer> = {
      name: (transfer) => transfer.name,
      from: (transfer) => (transfer.direction === "upload" ? tildePath(transfer.from, home) : there(transfer.from)),
      to: (transfer) => (transfer.direction === "upload" ? there(transfer.to) : tildePath(transfer.to, home)),
      progress: fractionOf,
      size: bytesOf,
      status: (transfer) => TRANSFER_RANK[transfer.wait ?? transfer.progress?.state ?? "running"],
    };
    return sortRows(newestFirst(transfers), sort.order, keys);
    // `t` changes with the language, and so does the order of words.
  }, [transfers, home, remoteHome, sort.order, t]);

  return (
    <section aria-label={t("files.transfers.title")} className="flex flex-none flex-col border-t border-edge">
      <div className="bar flex h-[30px] flex-none items-center gap-2 pr-2 pl-2.5">
        <h2 className="text-[12px] leading-4 font-semibold">{t("files.transfers.title")}</h2>
        <span className="tnum text-[11px] text-ink3">
          {parts.filter(([n]) => n > 0).map(([count, word], index) => {
            const text = t(`files.transfers.counts.${word}`, { count });
            return (
              <Fragment key={word}>
                {index > 0 && punctuation().comma}
                {word === "stopped" ? <span className="text-bad">{text}</span> : text}
              </Fragment>
            );
          })}
        </span>
        <span className="flex-1" />
        <Button size="sm" disabled={!finished} onClick={() => clear(tabId)}>
          {t("files.transfers.clearFinished")}
        </Button>
      </div>
      <div role="table" aria-label={t("files.transfers.title")} tabIndex={-1} className="max-h-[168px] overflow-auto">
        <TableColumns table="transfers" columns={Object.values(T)}>
          <TableHeader columns={Object.values(T)} sort={sort} />
          {rows.map((transfer, index) => (
            <TransferRow
              key={transfer.id}
              transfer={transfer}
              alt={index % 2 === 1}
              home={home}
              remoteHome={remoteHome}
              onRetry={() => onRetry(transfer)}
              onRemove={() => onRemove(transfer)}
            />
          ))}
        </TableColumns>
      </div>
    </section>
  );
}

/** The latest transfers on top; those asked for together stay together, in the order they were asked for. */
export function newestFirst(transfers: readonly Transfer[]): Transfer[] {
  const groups: Transfer[][] = [];
  for (const transfer of transfers) {
    const last = groups.at(-1);
    if (last && transfer.batch && last[0].batch === transfer.batch) last.push(transfer);
    else groups.push([transfer]);
  }
  return groups.reverse().flat();
}

function TransferRow({
  transfer,
  alt,
  home,
  remoteHome,
  onRetry,
  onRemove,
}: {
  transfer: Transfer;
  alt: boolean;
  home: string;
  remoteHome: string | null;
  onRetry(): void;
  onRemove(): void;
}) {
  const { t } = useTranslation();
  const progress = transfer.progress;
  const state = progress?.state ?? "running";
  const wait = transfer.wait;
  const fraction = !progress ? 0 : progress.total > 0 ? progress.transferred / progress.total : state === "done" ? 1 : 0;
  const percent = Math.round(Math.min(1, fraction) * 100);
  const upload = transfer.direction === "upload";
  // Both ends are written the way the path bars above write them: from the home folder.
  const there = (path: string) => (remoteHome ? tildePath(path, remoteHome) : path);
  const from = upload ? tildePath(transfer.from, home) : there(transfer.from);
  const to = upload ? there(transfer.to) : tildePath(transfer.to, home);
  const Arrow = upload ? ArrowUp : ArrowDown;

  return (
    <>
      <div role="row" className={cx("tr", alt && "tr-alt")} style={{ height: 24 }}>
        <Cell column={T.name} row title={state === "running" && progress?.current ? progress.current : transfer.name}>
          <Arrow
            size={13}
            className={state === "failed" ? "text-bad" : state === "running" && !wait ? "text-accent-ink" : "text-ink3"}
            style={{ strokeWidth: 2 }}
          />
          <span className="min-w-0 flex-none truncate">{transfer.name}</span>
          {progress?.savedAs && (
            <span className="min-w-0 truncate text-ink3">{t("files.transfers.savedAs", { name: progress.savedAs })}</span>
          )}
        </Cell>
        <Cell column={T.from} className="font-mono text-[11.5px] text-ink2" title={from}>
          {from}
        </Cell>
        <Cell column={T.to} className="font-mono text-[11.5px] text-ink2" title={to}>
          {to}
        </Cell>
        <Cell column={T.progress} row>
          <Meter
            label={transfer.name}
            // Before the core has said how much there is, the bar sweeps; a row that waits stays empty.
            value={wait || state !== "running" || (progress && progress.total > 0) ? fraction : null}
            state={state === "failed" ? "failed" : state === "running" && !wait ? "running" : "done"}
          />
          <span className="w-8 flex-none text-right font-mono text-[11.5px] text-ink2">{percent}%</span>
        </Cell>
        <Cell column={T.size} className="font-mono text-[11.5px] text-ink2">
          {!progress
            ? transfer.size === undefined
              ? ""
              : formatBytes(transfer.size)
            : state === "done"
              ? formatBytes(progress.total || progress.transferred)
              : t("files.transfers.sizeOf", { done: formatBytes(progress.transferred), total: formatBytes(progress.total) })}
        </Cell>
        {wait ? (
          <Cell column={T.status} className="text-ink2">
            {wait === "asking" ? t("files.transfers.asking") : t("files.transfers.waiting")}
          </Cell>
        ) : state === "running" ? (
          <Cell column={T.status} row className="text-ink2">
            {transfer.rate != null ? (
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink">
                {t("files.status.rate", { size: formatBytes(transfer.rate) })}
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate">{progress ? t("files.transfers.copying") : t("files.transfers.starting")}</span>
            )}
            <Button size="xs" aria-label={t("files.transfers.cancelName", { name: transfer.name })} onClick={() => void api.sftpCancel(transfer.id)}>
              {t("common.cancel")}
            </Button>
          </Cell>
        ) : state === "done" ? (
          <Cell column={T.status} row className="!gap-[5px] text-ink2">
            <Check size={12} className="text-good" style={{ strokeWidth: 2.4 }} />
            <span>{t("files.transfers.done")}</span>
          </Cell>
        ) : state === "failed" ? (
          <Cell column={T.status} row className="!gap-[5px] text-bad">
            <X size={12} style={{ strokeWidth: 2.6 }} />
            <span>{t("files.transfers.stopped")}</span>
          </Cell>
        ) : (
          <Cell column={T.status} className="text-ink3">
            {t("files.transfers.cancelled")}
          </Cell>
        )}
      </div>
      {(state === "failed" || state === "cancelled") && (
        <div
          className={cx(
            "flex min-h-8 flex-none items-center gap-2 pr-2.5 pb-[5px] pl-[30px] text-[12px] leading-4",
            state === "failed" ? "text-bad" : "text-ink2",
            alt && "bg-alt",
          )}
        >
          {state === "failed" && <TriangleAlert size={13} style={{ strokeWidth: 2 }} />}
          <span role={state === "failed" ? "alert" : undefined} className="selectable min-w-0 flex-1 break-words">
            {stoppedMessage(progress)}
          </span>
          <Button size="sm" onClick={onRetry}>
            {t("common.tryAgain")}
          </Button>
          <Button size="sm" onClick={onRemove}>
            {t("files.transfers.remove")}
          </Button>
        </div>
      )}
    </>
  );
}

/** Why a transfer stopped, and where what arrived of the file it was copying is kept. */
function stoppedMessage(progress: TransferProgress | null): string {
  const said =
    progress?.state === "cancelled"
      ? t("files.transfers.cancelledText")
      : progress?.error
        ? errorText(progress.error)
        : t("files.transfers.stoppedText");
  const reason = sentence(said);
  if (!progress?.partial) return reason;
  return sentences(reason, t("files.transfers.partKept", { name: progress.partial.replace(/\.part$/, "") }));
}
