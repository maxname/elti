import { File, Laptop } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { StatusItem } from "../components/panes";
import { Button, HostMark, Lamp, Para, Sheet, SheetFooter, SheetQuestion, SheetTitle } from "../components/ui";
import { Channel, api, isCancelled, type EditAction, type EditEvent, type Id } from "../lib/api";
import { newer } from "../lib/conflicts";
import { errorText } from "../lib/errors";
import { notifyError, useStore } from "../lib/store";
import { Copy } from "./ConflictSheet";

export type Edit = EditEvent | { id: Id; path: string; state: "opening" };
type Conflict = Extract<EditEvent, { state: "conflict" }>;

function nameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function useFileEdits(tab: Id, session: Id | null, refresh: () => void) {
  const [edits, setEdits] = useState<Edit[]>([]);
  const [conflictId, setConflict] = useState<Id | null>(null);
  const scope = useRef(new Set<Id>());
  const acting = useRef(new Set<Id>());
  const refreshRemote = useRef(refresh);
  refreshRemote.current = refresh;

  useEffect(() => {
    const current = scope.current;
    setEdits([]);
    setConflict(null);
    return () => current.clear();
  }, [session]);

  const pending = edits.some((edit) => edit.state === "uploading" || edit.state === "failed" || edit.state === "conflict");
  useLayoutEffect(() => {
    useStore.getState().setFileEditsPending(tab, pending);
    return () => useStore.getState().setFileEditsPending(tab, false);
  }, [tab, pending]);

  const open = async (path: string) => {
    if (!session) return;
    const id = crypto.randomUUID();
    const current = scope.current;
    const events = new Channel<EditEvent>();
    current.add(id);
    setEdits((rows) => [...rows, { id, path, state: "opening" }]);
    events.onmessage = (event) => {
      if (!current.has(id)) return;
      setEdits((rows) => rows.map((row) => row.id === id ? event : row));
      if (event.state === "watching" && event.saved) refreshRemote.current();
      if (event.state === "conflict") setConflict((shown) => shown ?? id);
    };
    try {
      await api.fileEditOpen(session, path, id, events);
    } catch (error) {
      if (!current.delete(id)) return;
      setEdits((rows) => rows.filter((row) => row.id !== id));
      notifyError(error, { tryAgain: () => void open(path) });
    }
  };

  const stop = async (id: Id) => {
    if (!session) return;
    try {
      await api.fileEditStop(session, id);
      scope.current.delete(id);
      setEdits((rows) => rows.filter((row) => row.id !== id));
    } catch (error) {
      notifyError(error);
    }
  };

  const act = async (id: Id, action: EditAction) => {
    if (!session || acting.current.has(id)) return;
    acting.current.add(id);
    // The core may send a new conflict even before the command resolves.
    setConflict(null);
    try {
      await api.fileEditAction(session, id, action);
    } catch (error) {
      if (!isCancelled(error)) notifyError(error);
    } finally {
      acting.current.delete(id);
    }
  };

  const conflict = edits.find((row): row is Conflict => row.id === conflictId && row.state === "conflict");
  return { edits, open, stop, act, conflict, setConflict };
}

export function WatchStatus({ edits, onClick }: { edits: Edit[]; onClick: () => void }) {
  const { t } = useTranslation();
  const names = edits.map((edit) => nameOf(edit.path));
  const pending = edits.some((edit) => edit.state === "conflict" || edit.state === "failed");
  return (
    <StatusItem className={pending ? "text-warn" : undefined}>
      <button type="button" className="flex min-w-0 items-center gap-1.5 hover:text-ink" onClick={onClick} title={names.join(", ")}>
        <Lamp tone={pending ? "warn" : "good"} />
        <span className="truncate">{t("fileEditor.watchingFiles", { files: names.join(", ") })}</span>
      </button>
    </StatusItem>
  );
}

export function WatchSheet({
  edits,
  onStop,
  onRetry,
  onConflict,
  onClose,
}: {
  edits: Edit[];
  onStop: (id: Id) => void;
  onRetry: (id: Id) => void;
  onConflict: (id: Id) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const title = t("fileEditor.watches");
  return (
    <Sheet label={title} width={600} onClose={onClose} onSubmit={onClose}>
      <SheetTitle>{title}</SheetTitle>
      <div className="flex min-h-0 flex-col gap-2 overflow-auto px-6 pb-4">
        {edits.length === 0 && <Para>{t("fileEditor.noWatches")}</Para>}
        {edits.map((edit) => (
          <div key={edit.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded bg-well px-3 py-2">
            <div className="min-w-0 flex-[1_1_160px]">
              <p className="selectable truncate font-mono text-[12px]" title={edit.path}>{edit.path}</p>
              <p className="break-words text-[11px] text-ink2">
                {edit.state === "failed" ? errorText(edit.error) : t(`fileEditor.status.${edit.state}`)}
              </p>
            </div>
            {edit.state === "failed" && <Button size="sm" onClick={() => onRetry(edit.id)}>{t("common.tryAgain")}</Button>}
            {edit.state === "conflict" && <Button size="sm" onClick={() => onConflict(edit.id)}>{t("fileEditor.reviewConflict")}</Button>}
            <Button size="sm" disabled={edit.state === "opening"} onClick={() => onStop(edit.id)}>{t("fileEditor.stopWatching")}</Button>
          </div>
        ))}
      </div>
      <SheetFooter>
        <Button size="lg" type="submit">{t("common.done")}</Button>
      </SheetFooter>
    </Sheet>
  );
}

export function EditConflictSheet({
  conflict,
  host,
  color,
  onAction,
  onClose,
}: {
  conflict: Conflict;
  host: string;
  color: string;
  onAction: (action: EditAction) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const title = t("fileEditor.conflictTitle", { name: nameOf(conflict.path) });
  const latest = newer(conflict.local.modified, conflict.remote?.modified);
  return (
    <Sheet label={title} width={700} onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={<File size={28} strokeWidth={1.5} />} title={<span className="break-all">{title}</span>}>
        <Para>{t(conflict.remote ? "fileEditor.conflictBody" : "fileEditor.deletedBody", { host })}</Para>
      </SheetQuestion>
      <div className="flex flex-wrap gap-2.5 pr-6 pb-5 pl-[66px]">
        <Copy caption={t("fileEditor.workingCopy")} mark={<Laptop size={14} className="text-ink2" />} entry={conflict.local} newer={latest === "ours"} />
        <Copy caption={host} mark={<HostMark color={color} />} entry={conflict.remote} newer={latest === "theirs"} />
      </div>
      <SheetFooter danger={conflict.remote && (
        <Button size="lg" onClick={() => onAction("reload")}>{t("fileEditor.reload")}</Button>
      )}>
        <Button size="lg" onClick={() => onAction("keepBoth")}>{t("files.conflict.keepBoth")}</Button>
        <Button size="lg" onClick={() => onAction("replace")}>
          {t(conflict.remote ? "files.conflict.replace" : "fileEditor.recreate")}
        </Button>
        <Button kind="primary" size="lg" type="submit">{t("common.cancel")}</Button>
      </SheetFooter>
    </Sheet>
  );
}
