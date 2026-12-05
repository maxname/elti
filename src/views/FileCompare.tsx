import { open } from "@tauri-apps/plugin-dialog";
import { diffArrays } from "diff";
import { ArrowLeft, ArrowRight, Columns2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, cx, FormRow, Para, Popup, Sheet, SheetFooter, SheetForm, SheetTitle, TextField } from "../components/ui";
import { api, type Comparison, type FileEntry, type Id } from "../lib/api";
import { errorText } from "../lib/errors";
import { useStore } from "../lib/store";

interface NamedComparison extends Comparison {
  leftLabel: string;
  rightLabel: string;
}

export function CompareSheet({
  id,
  file,
  hostId,
  host,
  selectedLocal,
  onClose,
}: {
  id: Id;
  file: FileEntry;
  hostId: Id;
  host: string;
  selectedLocal: FileEntry | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const field = useId();
  const hosts = useStore((state) => state.vault.hosts).filter((entry) => entry.id !== hostId);
  const [mode, setMode] = useState<"local" | "remote">("local");
  const [localPath, setLocalPath] = useState(selectedLocal?.path ?? "");
  const [remotePath, setRemotePath] = useState(file.path);
  const [otherHost, setHost] = useState(hosts[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<NamedComparison | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const attempt = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (attempt.current) void api.connectCancel(attempt.current).catch(() => undefined);
    };
  }, []);

  const enabled = mode === "local" ? Boolean(localPath) : Boolean(otherHost && remotePath.startsWith("/"));
  const browse = async () => {
    try {
      const chosen = await open({ title: t("fileEditor.chooseLocal"), defaultPath: localPath || undefined });
      if (typeof chosen === "string" && alive.current) setLocalPath(chosen);
    } catch (error) {
      if (alive.current) setRefusal(errorText(error));
    }
  };

  const compare = async () => {
    if (busy || !enabled) return;
    let second: Id | null = null;
    setBusy(true);
    setRefusal(null);
    try {
      if (mode === "remote") {
        attempt.current = crypto.randomUUID();
        second = (await api.sftpOpen(otherHost, undefined, attempt.current)).id;
        attempt.current = null;
        if (!alive.current) return;
      }
      attempt.current = crypto.randomUUID();
      const result = await api.fileCompare(id, file.path, second
        ? { kind: "remote", id: second, path: remotePath }
        : { kind: "local", path: localPath }, attempt.current);
      if (!alive.current) return;
      if (result === null) {
        attempt.current = null;
        onClose();
      } else {
        const secondLabel = hosts.find((entry) => entry.id === otherHost)?.label;
        setResult({
          ...result,
          leftLabel: t("files.on", { host }) + " · " + file.path,
          rightLabel: second ? `${secondLabel ?? ""} · ${remotePath}` : localPath,
        });
      }
    } catch (error) {
      if (alive.current) setRefusal(errorText(error));
    } finally {
      attempt.current = null;
      if (second) void api.sftpClose(second).catch(() => undefined);
      if (alive.current) setBusy(false);
    }
  };

  if (result) return <DiffSheet result={result} onClose={onClose} />;
  const title = t("fileEditor.compare");
  return (
    <Sheet label={title} width={600} refusal={refusal} onClose={onClose} onSubmit={() => void compare()}>
      <SheetTitle mark={<Columns2 size={16} />}>{title}</SheetTitle>
      <SheetForm>
        <p className="selectable truncate font-mono text-[12px] text-ink2" title={file.path}>{file.path}</p>
        <FormRow label={t("fileEditor.compareWith")} htmlFor={field}>
          <Popup id={field} disabled={busy} value={mode} onChange={(event) => {
            setRefusal(null);
            setMode(event.target.value === "local" ? "local" : "remote");
          }}>
            <option value="local">{t("fileEditor.localFile")}</option>
            <option value="remote" disabled={hosts.length === 0}>{t("fileEditor.otherHost")}</option>
          </Popup>
        </FormRow>
        {mode === "local" ? (
          <FormRow label={t("fileEditor.localFile")} htmlFor={`${field}-local`}>
            <TextField id={`${field}-local`} className="min-w-[100px] flex-1" mono value={localPath} readOnly />
            <Button disabled={busy} onClick={() => void browse()}>{t("fileEditor.browse")}</Button>
          </FormRow>
        ) : (
          <>
            <FormRow label={t("fileEditor.host")} htmlFor={`${field}-host`}>
              <Popup id={`${field}-host`} disabled={busy} value={otherHost} onChange={(event) => setHost(event.target.value)}>
                {hosts.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </Popup>
            </FormRow>
            <FormRow label={t("fileEditor.remotePath")} htmlFor={`${field}-path`}>
              <TextField id={`${field}-path`} className="w-full" mono value={remotePath} disabled={busy} onChange={(event) => setRemotePath(event.target.value)} />
            </FormRow>
          </>
        )}
        {refusal && <p role="alert" className="break-all text-[12px] text-bad">{refusal}</p>}
      </SheetForm>
      <SheetFooter>
        <Button size="lg" onClick={onClose}>{t("common.cancel")}</Button>
        <Button kind="primary" size="lg" type="submit" disabled={!enabled || busy}>
          {busy ? t("fileEditor.comparing") : title}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

type Line = { text: string; number: number };
type DiffRow = { left?: Line; right?: Line; equal?: boolean };
const PAGE = 240;

/** Align unchanged lines and pair adjacent removals/additions as replacements. */
export function pairLines(left: string, right: string): { rows: DiffRow[]; aligned: boolean } {
  const a = left === "" ? [] : left.split("\n");
  const b = right === "" ? [] : right.split("\n");
  const changes = diffArrays(a, b, { timeout: 80, maxEditLength: 2500 });
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  const fromLeft = () => ({ text: a[i], number: ++i });
  const fromRight = () => ({ text: b[j], number: ++j });
  const append = (oldLines: number, newLines: number) => {
    for (let row = 0; row < Math.max(oldLines, newLines); row++) {
      const left = row < oldLines ? fromLeft() : undefined;
      const right = row < newLines ? fromRight() : undefined;
      rows.push({ left, right, equal: left?.text === right?.text });
    }
  };
  if (!changes) {
    append(a.length, b.length);
    return { rows, aligned: false };
  }
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index];
    if (change.removed && changes[index + 1]?.added) {
      append(change.count, changes[++index].count);
    } else {
      append(change.added ? 0 : change.count, change.removed ? 0 : change.count);
    }
  }
  return { rows, aligned: true };
}

function DiffSheet({ result, onClose }: { result: NamedComparison; onClose: () => void }) {
  const { t } = useTranslation();
  const title = t("fileEditor.compare");
  const { rows, aligned } = useMemo(() => pairLines(result.left, result.right), [result]);
  const [page, setPage] = useState(0);
  const count = Math.ceil(rows.length / PAGE);
  const viewport = useRef<HTMLDivElement>(null);
  const move = (offset: number) => {
    setPage((now) => now + offset);
    if (viewport.current) viewport.current.scrollTop = 0;
  };
  return (
    <Sheet label={title} width={1000} onClose={onClose} onSubmit={onClose}>
      <SheetTitle mark={<Columns2 size={16} />}>{title}</SheetTitle>
      <div className="mx-6 mb-4 flex min-h-0 flex-col overflow-hidden rounded border border-sep bg-well">
        <div className="grid grid-cols-2 divide-x divide-sep border-b border-sep bg-float text-[12px]">
          {[result.leftLabel, result.rightLabel].map((label, index) => (
            <p key={index} className="truncate px-3 py-2" title={label}>{label}</p>
          ))}
        </div>
        {result.left === result.right && <div className="px-3 py-2"><Para>{t("fileEditor.identical")}</Para></div>}
        {!aligned && <div className="px-3 py-2"><Para>{t("fileEditor.byNumber")}</Para></div>}
        <div ref={viewport} className="max-h-[55vh] min-h-0 overflow-y-auto font-mono text-[12px]" tabIndex={0} aria-label={t("fileEditor.diffLines")}>
          {rows.slice(page * PAGE, (page + 1) * PAGE).map((row, index) => (
            <div key={page * PAGE + index} className="grid grid-cols-2 divide-x divide-sep">
              <DiffLine line={row.left} status={row.equal ? "" : "-"} />
              <DiffLine line={row.right} status={row.equal ? "" : "+"} />
            </div>
          ))}
        </div>
      </div>
      <SheetFooter danger={count > 1 && (
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={page === 0} onClick={() => move(-1)} aria-label={t("fileEditor.previousPage")} icon={<ArrowLeft size={14} />} />
          <span className="text-[12px] text-ink2">{t("fileEditor.page", { page: page + 1, total: count })}</span>
          <Button size="sm" disabled={page + 1 === count} onClick={() => move(1)} aria-label={t("fileEditor.nextPage")} icon={<ArrowRight size={14} />} />
        </div>
      )}>
        <Button kind="primary" size="lg" type="submit">{t("common.done")}</Button>
      </SheetFooter>
    </Sheet>
  );
}

function DiffLine({ line, status }: { line?: Line; status: "" | "-" | "+" }) {
  return (
    <div className={cx("flex min-w-0 items-start", line && status === "-" && "bg-float", line && status === "+" && "bg-float")}>
      <span className="w-[5ch] flex-none px-1 text-right text-ink3">{line?.number}</span>
      <span aria-hidden className={cx("w-[2ch] flex-none text-center", status === "-" && "text-bad", status === "+" && "text-good")}>{line && status}</span>
      <span className="selectable min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{line?.text ?? "\u00a0"}</span>
    </div>
  );
}
