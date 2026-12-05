import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  File,
  Folder,
  FolderPlus,
  MoreHorizontal,
  RefreshCw,
  Share,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Meter, Sheet, SheetTitle, cx } from "../../components/ui";
import { api, type FileEntry } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { formatBytes, parentPath, tildePath } from "../../lib/format";
import { HOME, type Transfer, useStore } from "../../lib/store";
import type { PaneState } from "../FilesView";
import { PhoneNav, PhoneNavTitle } from "./parts";

interface Props {
  title: string;
  local: PaneState;
  remote: PaneState;
  home: string | null;
  nativeFiles: boolean;
  remoteHome: string | null;
  remoteReady: boolean;
  connecting: ReactNode;
  importing: boolean;
  transfers: Transfer[];
  onBack?(): void;
  onReconnect(): void;
  onUpload(entries: FileEntry[]): void;
  onDownload(entries: FileEntry[]): void;
  onImport?(): void;
  onExport?(entry: FileEntry): void;
  onNewFolder(): void;
  onRename(): void;
  onDelete(): void;
  onRetry(transfer: Transfer): void;
  onRemove(transfer: Transfer): void;
}

export function PhoneFilesPage({
  title,
  local,
  remote,
  home,
  nativeFiles,
  remoteHome,
  remoteReady,
  connecting,
  importing,
  transfers,
  onBack,
  onReconnect,
  onUpload,
  onDownload,
  onImport,
  onExport,
  onNewFolder,
  onRename,
  onDelete,
  onRetry,
  onRemove,
}: Props) {
  const { t } = useTranslation();
  const [page, setPage] = useState<"remote" | "local" | "transfers">("remote");
  const [actions, setActions] = useState(false);
  const here = page === "local";
  const pane = here ? local : remote;
  const root = here ? home : remoteHome;
  const selected = pane.entries.filter((entry) => pane.selected.has(entry.path) && (!here || !entry.isLink));
  const canTransfer = remoteReady && !remote.loading && !local.loading && !!remote.path && !!local.path;
  const labels = {
    remote: t("phone.files.host"),
    local: nativeFiles ? t("phone.files.local") : t("files.thisComputer"),
    transfers: t("files.transfers.title"),
  };
  const choose = (entry: FileEntry) => {
    const next = new Set(pane.selected);
    if (!next.delete(entry.path)) next.add(entry.path);
    pane.select(next);
  };
  const parent = parentPath(pane.path);
  const hasParent = parent !== pane.path && (!here || (!!home && parent.startsWith(home)));
  const revealActions = (action: () => void) => {
    setActions(false);
    action();
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-phone-files>
      <div className="bar">
        <PhoneNav
          compact
          back={t("phone.files.back")}
          onBack={onBack ?? (() => useStore.getState().activate(HOME))}
          title={
            <>
              <PhoneNavTitle>{t("files.title")}</PhoneNavTitle>
              <span data-clip title={title} className="max-w-full truncate text-[13px] leading-4 text-ink2">
                {title}
              </span>
            </>
          }
        >
          <button
            type="button"
            className="grid size-11 place-items-center text-ink2"
            aria-label={t("phone.files.actions")}
            aria-haspopup="dialog"
            disabled={page !== "remote" || !remoteReady}
            onClick={() => setActions(true)}
          >
            <MoreHorizontal size={20} />
          </button>
        </PhoneNav>
      </div>
      <div role="tablist" aria-label={t("files.title")} className="bar flex border-b border-edge px-2">
        {(["remote", "local", "transfers"] as const).map((next) => (
          <button
            key={next}
            type="button"
            role="tab"
            aria-selected={page === next}
            className={cx(
              "min-h-11 min-w-0 flex-1 border-b-2 px-1 text-[13px]",
              page === next ? "border-accent text-ink" : "border-transparent text-ink3",
            )}
            onClick={() => setPage(next)}
          >
            {next === "transfers" && transfers.length
              ? t("phone.files.transferCount", { count: transfers.length })
              : labels[next]}
          </button>
        ))}
      </div>
      {page === "transfers" ? (
        <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel" aria-label={labels.transfers}>
          {transfers.length === 0 && <p className="phone-note">{t("phone.files.noTransfers")}</p>}
          {transfers
            .slice()
            .reverse()
            .map((transfer) => (
              <PhoneTransfer
                key={transfer.id}
                transfer={transfer}
                onRetry={() => onRetry(transfer)}
                onRemove={() => onRemove(transfer)}
              />
            ))}
        </div>
      ) : (
        <div role="tabpanel" aria-label={labels[page]} className="relative flex min-h-0 flex-1 flex-col">
          {page === "remote" && connecting ? (
            connecting
          ) : (
            <>
              <div className="bar flex min-h-11 items-center gap-2 pl-3">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={pane.path}>
                  {root && pane.path ? tildePath(pane.path, root) : pane.path}
                </span>
                <button
                  type="button"
                  aria-label={t("files.enclosing")}
                  disabled={!hasParent || !pane.path}
                  className="grid size-11 flex-none place-items-center text-ink2"
                  onClick={() => pane.go(parent)}
                >
                  <ArrowUp size={18} />
                </button>
                <button
                  type="button"
                  aria-label={t("files.refresh")}
                  disabled={!pane.path}
                  className="grid size-11 flex-none place-items-center text-ink2"
                  onClick={pane.refresh}
                >
                  <RefreshCw size={17} className={pane.loading ? "spin" : undefined} />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={pane.loading}>
                {pane.error && (
                  <div className="phone-note flex flex-col gap-3" role="alert">
                    <span className="break-words text-bad">{pane.error}</span>
                    <Button onClick={here ? pane.refresh : onReconnect}>{t("common.tryAgain")}</Button>
                  </div>
                )}
                {!pane.error && !pane.loading && pane.path && pane.entries.length === 0 && (
                  <p className="phone-note">{t("files.empty")}</p>
                )}
                {pane.entries.map((entry) => {
                  const directory = entry.kind === "dir" && (!here || !entry.isLink);
                  const picked = pane.selected.has(entry.path);
                  const Icon = directory ? Folder : File;
                  return (
                    <div key={entry.path} className="phone-row !gap-0 !py-0 !pr-0" data-selected={picked || undefined}>
                      <button
                        type="button"
                        aria-pressed={directory ? undefined : picked}
                        disabled={here && entry.isLink}
                        className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 pr-2 text-left"
                        onClick={() => (directory ? pane.go(entry.path) : choose(entry))}
                      >
                        <Icon size={20} className="flex-none text-ink2" />
                        <span className="min-w-0 flex-1">
                          <span className="phone-row-title block" data-clip title={entry.name}>
                            {entry.name}
                          </span>
                          {!directory && <span className="phone-row-detail block">{formatBytes(entry.size)}</span>}
                        </span>
                        {directory ? (
                          <ChevronRight size={16} className="flex-none text-ink3" />
                        ) : (
                          picked && <Check size={18} className="flex-none text-accent-ink" />
                        )}
                      </button>
                      {directory && (
                        <button
                          type="button"
                          aria-label={t("phone.files.select", { name: entry.name })}
                          aria-pressed={picked}
                          className="grid size-11 flex-none place-items-center text-ink2"
                          onClick={() => choose(entry)}
                        >
                          <span
                            className={cx(
                              "grid size-5 place-items-center rounded border",
                              picked ? "border-accent text-accent-ink" : "border-ink3",
                            )}
                            aria-hidden
                          >
                            {picked && <Check size={14} />}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="bar flex flex-wrap items-center justify-between gap-2 border-t border-edge p-2 pb-[max(8px,var(--safe-bottom))] [&_.btn]:min-h-11">
                {here ? (
                  <>
                    {onExport && (
                      <Button
                        icon={<Share size={15} />}
                        disabled={selected.length !== 1 || selected[0].kind !== "file"}
                        onClick={() => onExport(selected[0])}
                      >
                        {t("phone.files.export")}
                      </Button>
                    )}
                    <Button
                      kind="primary"
                      disabled={!canTransfer || selected.length === 0}
                      onClick={() => {
                        onUpload(selected);
                        setPage("transfers");
                      }}
                    >
                      {t("files.upload")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      icon={<ArrowUp size={15} />}
                      disabled={!remote.path || remote.loading || importing}
                      onClick={onImport ?? (() => setPage("local"))}
                    >
                      {t("files.upload")}
                    </Button>
                    <Button
                      kind="primary"
                      icon={<ArrowDown size={15} />}
                      disabled={!canTransfer || selected.length === 0}
                      onClick={() => {
                        onDownload(selected);
                        setPage("transfers");
                      }}
                    >
                      {t("files.download")}
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {actions && (
        <Sheet label={t("phone.files.actions")} onClose={() => setActions(false)}>
          <SheetTitle>{t("phone.files.actions")}</SheetTitle>
          <div className="flex flex-col gap-2 px-4 pb-4">
            <Button icon={<FolderPlus size={16} />} onClick={() => revealActions(onNewFolder)}>
              {t("files.newFolder.title")}
            </Button>
            <Button disabled={selected.length !== 1} onClick={() => revealActions(onRename)}>
              {t("common.rename")}
            </Button>
            <Button disabled={selected.length === 0} onClick={() => revealActions(onDelete)}>
              {t("files.delete.confirm")}
            </Button>
            <Button onClick={() => revealActions(onReconnect)}>{t("phone.files.reconnect")}</Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function PhoneTransfer({ transfer, onRetry, onRemove }: { transfer: Transfer; onRetry(): void; onRemove(): void }) {
  const { t } = useTranslation();
  const progress = transfer.progress;
  const state = progress?.state ?? "running";
  const value =
    progress && progress.total > 0 ? Math.min(1, progress.transferred / progress.total) : state === "done" ? 1 : null;
  const status = transfer.wait
    ? t(transfer.wait === "asking" ? "files.transfers.asking" : "files.transfers.waiting")
    : t(
        state === "running"
          ? "files.transfers.copying"
          : state === "failed"
            ? "files.transfers.stopped"
            : state === "done"
              ? "files.transfers.done"
              : "files.transfers.cancelled",
      );
  const Icon = transfer.direction === "upload" ? ArrowUp : ArrowDown;
  return (
    <div className="flex flex-col gap-2 border-b border-edge px-3 py-3 [&_.btn]:min-h-11">
      <div className="flex min-w-0 items-center gap-2">
        <Icon size={16} className="flex-none text-ink2" />
        <span className="min-w-0 flex-1 truncate" title={transfer.name}>
          {transfer.name}
        </span>
        <span className="text-[13px] text-ink3">{status}</span>
      </div>
      {!transfer.wait && (
        <Meter
          label={transfer.name}
          value={value}
          state={state === "failed" ? "failed" : state === "running" ? "running" : "done"}
        />
      )}
      {progress?.error && (
        <span role="alert" className="break-words text-[13px] text-bad">
          {errorText(progress.error)}
        </span>
      )}
      {progress?.savedAs && (
        <span className="break-words text-[13px] text-ink3">
          {t("files.transfers.savedAs", { name: progress.savedAs })}
        </span>
      )}
      {!transfer.wait && state === "running" && (
        <Button onClick={() => void api.sftpCancel(transfer.id)}>{t("common.cancel")}</Button>
      )}
      {(state === "failed" || state === "cancelled") && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={onRetry}>{t("common.tryAgain")}</Button>
          <Button onClick={onRemove}>{t("files.transfers.remove")}</Button>
        </div>
      )}
    </div>
  );
}
