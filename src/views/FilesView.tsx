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
  File,
  FileSymlink,
  Folder,
  FolderPlus,
  FolderSymlink,
  House,
  Laptop,
  LockKeyhole,
  Pencil,
  RefreshCw,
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
import { Button, Confirm, HostMark, Lamp, TextPrompt, ToolButton, cx } from "../components/ui";
import {
  Channel,
  type ConnectEvent,
  type CoreError,
  type FileEntry,
  type Id,
  type TransferProgress,
  api,
  asCoreError,
} from "../lib/api";
import { type Connecting, NOT_STARTED, applyConnectEvent } from "../lib/connectProgress";
import { formatBytes, formatDateTime, formatMode, joinPath, parentPath, pathCrumbs, tildePath } from "../lib/format";
import { t } from "../lib/i18n";
import { errorText } from "../lib/errors";
import { type FilesTab, type Transfer, notifyError, showInKnownHosts, useStore } from "../lib/store";
import { PermissionsSheet } from "./PermissionsSheet";

/** Something to transfer: an entry of a list, or a file dropped from Finder. */
interface Source {
  name: string;
  path: string;
}

type Session =
  | { state: "connecting" }
  | { state: "ready"; id: Id; home: string }
  | { state: "failed"; error: CoreError };

type Side = "local" | "remote";

const NAME: Column = { label: "files.columns.name", flex: "1 1 180px", sorted: true };
const SIZE: Column = { label: "files.columns.size", width: 84, align: "right" };
const MODIFIED: Column = { label: "files.columns.modified", width: 150 };
const PERMISSIONS: Column = { label: "files.columns.permissions", width: 108 };
const LOCAL_COLUMNS = [NAME, SIZE, MODIFIED];
const REMOTE_COLUMNS = [NAME, SIZE, MODIFIED, PERMISSIONS];


export function FilesView({ tab, active }: { tab: FilesTab; active: boolean }) {
  const home = useStore((s) => s.info?.home ?? "/");
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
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

  const local = usePane(api.localList, home);
  const remote = usePane(listRemote, session.state === "ready" ? session.home : null);
  // Transfers finish long after they were started; they need the panes as they are then.
  const panes = useRef({ local, remote });
  panes.current = { local, remote };

  /** The pane the keyboard was in last: its action is the window's default. */
  const [front, setFront] = useState<Side>("local");
  const [prompt, setPrompt] = useState<"newFolder" | "rename" | "permissions" | "delete" | null>(null);
  const [replacing, setReplacing] = useState<{
    direction: Transfer["direction"];
    sources: Source[];
    to: string;
    clashes: string[];
  } | null>(null);
  const [dropping, setDropping] = useState(false);

  const transfer = useCallback(
    (direction: Transfer["direction"], source: Source, to: string, resumeFrom: Id | null = null) => {
      if (!sessionId) return;
      const { addTransfer, updateTransfer } = useStore.getState();
      const id = crypto.randomUUID();
      addTransfer({
        id,
        tabId: tab.id,
        direction,
        name: source.name,
        source: source.path,
        from: parentPath(source.path),
        to,
        progress: null,
      });

      const progress = new Channel<TransferProgress>();
      progress.onmessage = updateTransfer;
      const running =
        direction === "upload"
          ? api.sftpUpload(sessionId, id, source.path, to, progress, resumeFrom)
          : api.sftpDownload(sessionId, id, source.path, to, progress, resumeFrom);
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
            });
          }
          panes.current[target].refresh();
        },
      );
    },
    [sessionId, tab.id],
  );

  /** Starts transfers, asking first when they would replace something of the same name. */
  const request = useCallback(
    (direction: Transfer["direction"], sources: Source[]) => {
      if (sources.length === 0) return;
      const target = panes.current[direction === "upload" ? "remote" : "local"];
      const taken = new Set(target.entries.map((entry) => entry.name));
      const clashes = sources.filter((source) => taken.has(source.name)).map((source) => source.name);
      if (clashes.length > 0) setReplacing({ direction, sources, to: target.path, clashes });
      else for (const source of sources) transfer(direction, source, target.path);
    },
    [transfer],
  );

  /** Tries a stopped transfer again, carrying on from what arrived the first time. */
  const retry = (failed: Transfer) => {
    // Without a session the row stays, to be tried again once there is one.
    if (!sessionId) return;
    useStore.getState().removeTransfer(failed.id);
    transfer(failed.direction, { name: failed.name, path: failed.source }, failed.to, failed.id);
  };

  /** Forgets a stopped transfer and deletes the `.part` file it left. */
  const discard = (stopped: Transfer) => {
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
    if (!active || !sessionId) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter") setDropping(payload.paths.length > 0);
        else if (payload.type === "leave") setDropping(false);
        else if (payload.type === "drop") {
          setDropping(false);
          request(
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
  }, [active, sessionId, request]);

  const localPicked = local.entries.filter((entry) => local.selected.has(entry.path));
  const remotePicked = remote.entries.filter((entry) => remote.selected.has(entry.path));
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

  const running = mine.filter((t) => (t.progress?.state ?? "running") === "running").length;
  const stopped = mine.filter((t) => t.progress?.state === "failed").length;

  return (
    <>
      <Title mark={<HostMark color={color} size={10} />} detail={t("files.title")} mono={false}>
        {tab.title}
      </Title>
      <TitleTools>
        <ToolButton label={t("files.newFolderOn", { host: tab.title })} disabled={!ready} onClick={() => setPrompt("newFolder")}>
          <FolderPlus size={16} />
        </ToolButton>
        <ToolButton label={t("common.rename")} disabled={remotePicked.length !== 1} onClick={() => setPrompt("rename")}>
          <Pencil size={16} />
        </ToolButton>
        <ToolButton
          label={t("files.permissions")}
          disabled={remotePicked.length !== 1 || remotePicked[0].permissions === null || remotePicked[0].isLink}
          onClick={() => setPrompt("permissions")}
        >
          <LockKeyhole size={16} />
        </ToolButton>
        <ToolButton label={t("files.deleteFrom", { host: tab.title })} disabled={remotePicked.length === 0} onClick={() => setPrompt("delete")}>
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
            <span aria-hidden className="mx-0.5 h-4 w-px flex-none bg-white/12" />
            <ToolButton label={t("files.openTerminal", { host: tab.title })} onClick={() => openTerminal(host)}>
              <SquareTerminal size={16} />
            </ToolButton>
          </>
        )}
        <PaletteButton />
      </TitleTools>

      <div className="flex min-h-0 flex-1">
        <FilePane
          label={mac ? t("files.onThisMac") : t("files.onThisComputer")}
          caption={mac ? t("files.thisMac") : t("files.thisComputer")}
          mark={<Laptop size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />}
          columns={LOCAL_COLUMNS}
          pane={local}
          home={home}
          onFocus={() => setFront("local")}
          action={
            <Button
              size="sm"
              kind={front === "local" && ready && localPicked.length > 0 ? "primary" : "secondary"}
              iconAfter={<ArrowRight size={13} style={{ strokeWidth: 2 }} />}
              disabled={!ready || localPicked.length === 0}
              onClick={() => request("upload", localPicked)}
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
          pane={remote}
          home={session.state === "ready" ? session.home : null}
          divided
          onFocus={() => setFront("remote")}
          onDelete={() => setPrompt("delete")}
          placeholder={
            session.state === "ready" ? null : (
              <ConnectProgress
                host={tab.title}
                color={color}
                target={target}
                connecting={connecting}
                error={session.state === "failed" ? session.error : null}
                active={active}
                onTryAgain={() => setAttempt(attempt + 1)}
                onShowKnownHosts={showInKnownHosts}
                onClose={() => useStore.getState().closeTab(tab.id)}
              />
            )
          }
          action={
            <Button
              size="sm"
              kind={front === "remote" && remotePicked.length > 0 ? "primary" : "secondary"}
              icon={<ArrowLeft size={13} style={{ strokeWidth: 2 }} />}
              disabled={remotePicked.length === 0}
              onClick={() => request("download", remotePicked)}
            >
              {remotePicked.length > 0 ? t("files.downloadItems", { count: remotePicked.length }) : t("files.download")}
            </Button>
          }
        />
      </div>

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
          stopped > 0 && (
            <StatusItem className="text-bad">
              <Lamp tone="bad" />
              <span>{t("files.status.stopped", { count: stopped })}</span>
            </StatusItem>
          ),
          running > 0 && <StatusItem>{t("files.status.inProgress", { count: running })}</StatusItem>,
        ]}
      />

      {dropping && ready && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[rgba(8,5,9,0.55)]">
          <div className="rounded-[10px] bg-float px-6 py-4 text-center shadow-[0_0_0_1px_var(--color-edge),inset_0_1px_0_rgba(255,255,255,0.1),0_28px_80px_rgba(0,0,0,0.7)]">
            <p className="text-[15px] leading-5 font-semibold">{t("files.dropToUpload", { host: tab.title })}</p>
            <p className="mt-1 font-mono text-[12px] leading-4 text-ink2">{remote.path}</p>
          </div>
        </div>
      )}

      {replacing && (
        <Confirm
          title={
            replacing.clashes.length === 1
              ? t("files.replace.titleOne", { name: replacing.clashes[0] })
              : t("files.replace.titleMany", { count: replacing.clashes.length })
          }
          confirm={t("files.replace.confirm")}
          onConfirm={() => {
            for (const source of replacing.sources) transfer(replacing.direction, source, replacing.to);
          }}
          onClose={() => setReplacing(null)}
        >
          {replacing.direction === "upload"
            ? t("files.replace.remote", { folder: replacing.to, host: tab.title, count: replacing.clashes.length })
            : mac
              ? t("files.replace.localMac", { folder: tildePath(replacing.to, home), count: replacing.clashes.length })
              : t("files.replace.local", { folder: tildePath(replacing.to, home), count: replacing.clashes.length })}{" "}
          {t("files.replace.text")}
        </Confirm>
      )}

      {prompt === "newFolder" && sessionId && (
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
      {prompt === "rename" && sessionId && remotePicked.length === 1 && (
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
      {prompt === "permissions" && sessionId && remotePicked.length === 1 && (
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
      {prompt === "delete" && sessionId && remotePicked.length > 0 && (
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

interface PaneState {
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

/** The folders that lead to `path`, with the home folder written as "~" and a long way shortened. */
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
  pane,
  home,
  divided,
  placeholder,
  action,
  onFocus,
  onDelete,
}: {
  label: string;
  /** Whose files these are: "This Mac", or the host's label. */
  caption: string;
  mark: ReactNode;
  columns: Column[];
  pane: PaneState;
  home: string | null;
  /** A hard line on the left divides this pane from the one before it. */
  divided?: boolean;
  /** Shown instead of the list while there is nothing to list. */
  placeholder?: ReactNode;
  /** The transfer this pane starts, at the right of its footer. */
  action: ReactNode;
  onFocus(): void;
  /** Asks to delete what is selected, where that can be done. */
  onDelete?(): void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();
  /** Where a range selection starts, and the row the keyboard is on. */
  const anchor = useRef<string | null>(null);
  const cursor = useRef<string | null>(null);
  const [typing, setTyping] = useState<string | null>(null);

  const paths = pane.entries.map((entry) => entry.path);
  const picked = pane.entries.filter((entry) => pane.selected.has(entry.path));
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
    anchor.current = entry.path;
    cursor.current = entry.path;
    if (event.metaKey || event.ctrlKey) {
      const next = new Set(pane.selected);
      if (!next.delete(entry.path)) next.add(entry.path);
      pane.select(next);
    } else {
      pane.select(new Set([entry.path]));
    }
  };

  const open = (entry: FileEntry) => {
    if (entry.kind === "dir") pane.go(entry.path);
  };

  const keyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const command = event.metaKey || event.ctrlKey;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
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
      onFocus={onFocus}
    >
      <div className="bar flex h-[30px] flex-none items-center gap-2 pr-1 pl-2.5 text-[12px]">
        <div className="flex min-w-0 flex-none items-center gap-[7px] font-semibold">
          {mark}
          <span className="max-w-[140px] truncate">{caption}</span>
        </div>
        <span aria-hidden className="h-3.5 w-px flex-none bg-white/12" />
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
          className="list relative flex min-h-0 flex-1 flex-col overflow-auto outline-none"
        >
          <div className="flex flex-[1_0_auto] flex-col" style={{ minWidth: columns.length > 3 ? 520 : 420 }}>
            <TableHeader columns={columns} />
            {pane.entries.map((entry, index) => {
              const hidden = entry.name.startsWith(".");
              return (
                <Row
                  key={entry.path}
                  id={entry.path}
                  selected={pane.selected.has(entry.path)}
                  alt={index % 2 === 1}
                  height={24}
                  onSelect={(event) => click(entry, event)}
                  onActivate={() => open(entry)}
                >
                  <Cell column={NAME} role="gridcell" row>
                    <EntryIcon entry={entry} />
                    <span className={cx("truncate", hidden && "r2")}>{entry.name}</span>
                  </Cell>
                  <Cell column={SIZE} role="gridcell" className="r2 font-mono text-[11.5px]">
                    {entry.kind === "dir" ? "–" : formatBytes(entry.size)}
                  </Cell>
                  <Cell column={MODIFIED} role="gridcell" className="r2 text-[12px]">
                    {entry.modified ? formatDateTime(entry.modified * 1000) : "–"}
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
          </div>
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
        <span className="min-w-0 flex-1 truncate">{pane.path ? summary(pane.entries, picked) : ""}</span>
        {action}
      </div>
    </section>
  );
}

function summary(entries: FileEntry[], picked: FileEntry[]): string {
  const count = entries.length;
  if (picked.length === 0) return t("files.items", { count });
  const bytes = picked.reduce((sum, entry) => sum + (entry.kind === "dir" ? 0 : entry.size), 0);
  const files = picked.some((entry) => entry.kind !== "dir");
  const selected = t("files.selectedOf", { picked: picked.length, count });
  return files ? `${selected}, ${formatBytes(bytes)}` : selected;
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
  status: { label: "files.transfers.columns.status", width: 140 },
} satisfies Record<string, Column>;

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
    transfers.filter((transfer) => (transfer.progress?.state ?? "running") === state).length;
  const stopped = count("failed");
  const parts = [
    [count("running"), "inProgress"],
    [stopped, "stopped"],
    [count("cancelled"), "cancelled"],
    [count("done"), "done"],
  ] as const;
  const finished = transfers.some((t) => t.progress?.state === "done");

  return (
    <section aria-label={t("files.transfers.title")} className="flex flex-none flex-col border-t border-edge">
      <div className="bar flex h-[30px] flex-none items-center gap-2 pr-2 pl-2.5">
        <h2 className="text-[12px] leading-4 font-semibold">{t("files.transfers.title")}</h2>
        <span className={cx("tnum text-[11px]", stopped > 0 ? "text-bad" : "text-ink3")}>
          {parts
            .filter(([n]) => n > 0)
            .map(([n, word]) => t(`files.transfers.counts.${word}`, { count: n }))
            .join(", ")}
        </span>
        <span className="flex-1" />
        <Button size="sm" disabled={!finished} onClick={() => clear(tabId)}>
          {t("files.transfers.clearFinished")}
        </Button>
      </div>
      <div role="table" aria-label={t("files.transfers.title")} className="max-h-[168px] overflow-auto">
        <div className="flex flex-col" style={{ minWidth: 860 }}>
          <TableHeader columns={Object.values(T)} />
          {transfers.map((transfer, index) => (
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
        </div>
      </div>
    </section>
  );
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
            className={state === "failed" ? "text-bad" : state === "running" ? "text-accent" : "text-ink3"}
            style={{ strokeWidth: 2 }}
          />
          <span className="truncate">{transfer.name}</span>
        </Cell>
        <Cell column={T.from} className="font-mono text-[11.5px] text-ink2" title={from}>
          {from}
        </Cell>
        <Cell column={T.to} className="font-mono text-[11.5px] text-ink2" title={to}>
          {to}
        </Cell>
        <Cell column={T.progress} row>
          <div
            role="progressbar"
            aria-label={transfer.name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-[3px] bg-well shadow-[inset_0_1px_2px_rgba(0,0,0,0.6),0_0_0_1px_var(--color-edge)]"
          >
            <div
              className="h-full"
              style={{
                width: `${percent}%`,
                background: state === "failed" ? "var(--color-bad)" : state === "running" ? "var(--accent-fill)" : "var(--color-ink3)",
                transition: "width var(--t-change) linear",
              }}
            />
          </div>
          <span className="w-8 flex-none text-right font-mono text-[11.5px] text-ink2">{percent}%</span>
        </Cell>
        <Cell column={T.size} className="font-mono text-[11.5px] text-ink2">
          {!progress
            ? ""
            : state === "done"
              ? formatBytes(progress.total || progress.transferred)
              : t("files.transfers.sizeOf", { done: formatBytes(progress.transferred), total: formatBytes(progress.total) })}
        </Cell>
        {state === "running" ? (
          <Cell column={T.status} row className="text-ink2">
            <span className="min-w-0 flex-1 truncate">{progress ? t("files.transfers.copying") : t("files.transfers.starting")}</span>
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
  const reason = /[.!?]$/.test(said) ? said : `${said}.`;
  if (!progress?.partial) return reason;
  return `${reason} ${t("files.transfers.partKept", { name: progress.partial.replace(/\.part$/, "") })}`;
}
