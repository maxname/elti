// The command journal beside the terminal (Host › Command journal): every
// command the session's shell said it ran, as its hooks report them (never
// what was typed), with when, how long, where and how it ended. Search it,
// copy a command, run one again after a question, open the recording at the
// moment one started, export it all to CSV or JSON.

import { save } from "@tauri-apps/plugin-dialog";
import { Check, Download, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { usePaneSlide } from "../components/panes";
import { Button, Para, Sheet, SheetFooter, SheetQuestion, TextField, ToolButton, cx } from "../components/ui";
import { type CastMoment, type Host, type JournalEntry, api } from "../lib/api";
import { formatDateCompact } from "../lib/format";
import { locale } from "../lib/i18n";
import { formatDuration, journalFileName, journalMatches, useJournal } from "../lib/journal";
import { type TerminalPane, notifyError, paneTitle, unsavedHost, useStore } from "../lib/store";

/** The name of a tab's journal pane: unique among the panes on screen (see usePaneToggle). */
export function journalPaneOf(tabId: string): string {
  return `journal:${tabId}`;
}

const NO_ENTRIES: JournalEntry[] = [];

/** Why a pane has no journal, when it has none. */
export type JournalAbsence = "unsaved" | "reconnect" | "local" | "notSsh" | "off" | "noIntegration" | "persistent" | null;

export function journalAbsence(pane: TerminalPane, host: Host | undefined, integrationAllowed: boolean): JournalAbsence {
  if (unsavedHost(pane)) return "unsaved";
  if (!pane.hostId || !host) return "local";
  if (host.transport && host.transport.kind !== "ssh") return "notSsh";
  if (!host.journal) return "off";
  if (!integrationAllowed || host.shellIntegration === false) return "noIntegration";
  // tmux and screen run the shell without the hooks; Mosh and ET run here, not over Elti's SSH.
  if (host.persistentSession && host.persistentSession !== "off") return "persistent";
  return pane.quickTarget ? "reconnect" : null;
}

/** When a command started: the time with seconds, and the date before it when it was not today. */
export function startedAt(ms: number, now = Date.now()): string {
  const time = new Date(ms).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return new Date(ms).toDateString() === new Date(now).toDateString() ? time : `${formatDateCompact(ms)} ${time}`;
}

/** How a command ended, in a word for screen readers and a mark for the eye. */
function Outcome({ entry }: { entry: JournalEntry }) {
  const { t } = useTranslation();
  if (entry.endedAt === null) {
    return (
      <span className="w-6 flex-none !px-0 text-center text-[11px] text-warn" title={t("terminal.journal.running")}>
        <span aria-hidden>…</span>
        <span className="sr-only">{t("terminal.journal.running")}</span>
      </span>
    );
  }
  if (entry.exitCode === null) {
    return (
      <span className="w-6 flex-none !px-0 text-center text-[11px] text-ink3" title={t("terminal.journal.noCode")}>
        <span aria-hidden>–</span>
        <span className="sr-only">{t("terminal.journal.noCode")}</span>
      </span>
    );
  }
  const label = t("terminal.journal.exitCode", { code: entry.exitCode });
  return entry.exitCode === 0 ? (
    <span className="flex w-6 flex-none justify-center !px-0 text-good" title={label}>
      <Check size={12} style={{ strokeWidth: 2.2 }} aria-label={label} />
    </span>
  ) : (
    <span className="tnum w-6 flex-none !px-0 text-center text-[11px] font-semibold text-bad" title={label} aria-label={label}>
      {entry.exitCode}
    </span>
  );
}

/**
 * The journal of pane `pane` in tab `tabId`, sliding in from the right edge as
 * the tab's pane (`journalPaneOf`). `onRun` types a command into the session
 * (after the question here); `onOpenRecording` opens the recording at a moment.
 */
export function JournalPanel({
  tabId,
  pane,
  onRun,
  onOpenRecording,
}: {
  tabId: string;
  pane: TerminalPane;
  onRun(command: string): void;
  onOpenRecording(moment: CastMoment): void;
}) {
  const aside = useRef<HTMLElement>(null);
  usePaneSlide(aside, journalPaneOf(tabId), "right");
  const { t } = useTranslation();
  const host = useStore((s) => s.vault.hosts.find((h) => h.id === pane.hostId));
  const integrationAllowed = useStore((s) => s.settings.terminal.shellIntegration ?? true);
  const entries = useJournal((s) => s.byPane[pane.id] ?? NO_ENTRIES);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [asking, setAsking] = useState<JournalEntry | null>(null);
  const [copied, setCopied] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  const absence = entries.length > 0 ? null : journalAbsence(pane, host, integrationAllowed);
  // Newest first: what was just run is on top.
  const shown = useMemo(() => journalMatches(entries, query).reverse(), [entries, query]);
  const keyOf = (e: JournalEntry) => `${e.journal}:${e.id}`;
  const entry = shown.find((e) => keyOf(e) === selected) ?? null;
  const open = pane.status === "open";

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = (target: JournalEntry) =>
    void navigator.clipboard.writeText(target.command).then(
      () => setCopied(true),
      (error) => notifyError(error),
    );

  const exportAll = async () => {
    const destination = await save({
      defaultPath: journalFileName(host?.label ?? paneTitle(pane), Date.now(), "csv"),
      filters: [
        { name: "CSV", extensions: ["csv"] },
        { name: "JSON", extensions: ["json"] },
      ],
    });
    if (!destination) return;
    try {
      await api.journalExport(shown.length === entries.length ? entries : [...shown].reverse(), destination);
      useStore.getState().notify(t("terminal.journal.exported", { count: shown.length }));
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <aside ref={aside} aria-label={t("terminal.journal.title")} className="flex w-[320px] flex-none flex-col border-l border-edge bg-panel">
      <div className="bar flex h-7 flex-none items-center gap-2 pr-0.5 pl-2.5 text-[12px]">
        <h2 className="font-semibold">{t("terminal.journal.title")}</h2>
        <span className="tnum text-[11px] text-ink3">{entries.length}</span>
        <span className="flex-1" />
        <ToolButton label={t("terminal.journal.export")} disabled={shown.length === 0} onClick={() => void exportAll()}>
          <Download size={14} style={{ strokeWidth: 1.9 }} />
        </ToolButton>
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-1 flex-col items-start gap-3 p-3.5">
          <p className="text-[12px] leading-4 text-ink2">{t(`terminal.journal.empty.${absence ?? "waiting"}`)}</p>
          {absence === null && <p className="text-[12px] leading-4 text-ink3">{t("terminal.journal.private")}</p>}
        </div>
      ) : (
        <>
          <div className="flex-none p-1.5">
            <TextField
              value={query}
              placeholder={t("terminal.journal.search")}
              aria-label={t("terminal.journal.searchLabel")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div
            ref={list}
            role="listbox"
            aria-label={t("terminal.journal.title")}
            tabIndex={0}
            className="list min-h-0 flex-1 overflow-y-auto border-t border-edge outline-none"
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              const at = shown.findIndex((e) => keyOf(e) === selected);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next = Math.max(0, Math.min(shown.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
                if (shown[next]) setSelected(keyOf(shown[next]));
              } else if (event.key === "Enter" && entry && open && !entry.truncated) {
                event.preventDefault();
                setAsking(entry);
              }
            }}
          >
            {shown.map((e) => (
              <div
                key={keyOf(e)}
                role="option"
                aria-selected={keyOf(e) === selected}
                className="tr !h-[42px] gap-1.5 border-b border-edge !pl-1"
                onMouseDown={() => setSelected(keyOf(e))}
              >
                <Outcome entry={e} />
                <span className="flex min-w-0 flex-1 flex-col justify-center gap-px !pl-0">
                  <span data-clip className="truncate font-mono text-[12px] leading-4">
                    {e.command}
                  </span>
                  <span className="r3 flex min-w-0 gap-1.5 overflow-hidden text-[11px] leading-[14px]">
                    <span className="tnum flex-none">{startedAt(e.startedAt)}</span>
                    {e.endedAt !== null && <span className="tnum flex-none">{formatDuration(e.endedAt - e.startedAt)}</span>}
                    {e.folder && (
                      <span data-clip className="min-w-0 truncate font-mono" title={e.folder}>
                        {e.folder}
                      </span>
                    )}
                  </span>
                </span>
              </div>
            ))}
            {shown.length === 0 && <p className="p-3.5 text-[12px] leading-4 text-ink3">{t("terminal.journal.noMatch", { query: query.trim() })}</p>}
          </div>
          <div className="bar-foot flex h-9 flex-none items-center gap-1.5 pr-2 pl-2.5">
            <span className="line-clamp-2 min-w-0 flex-1 text-[11px] leading-[14px] text-ink2">
              {entry ? (copied ? t("terminal.journal.copied") : entry.truncated ? t("terminal.journal.truncated") : "") : t("terminal.journal.select")}
            </span>
            <Button size="sm" disabled={!entry} onClick={() => entry && copy(entry)}>
              {t("terminal.journal.copy")}
            </Button>
            <Button size="sm" disabled={!entry?.cast} onClick={() => entry?.cast && onOpenRecording(entry.cast)}>
              {t("terminal.journal.recording")}
            </Button>
            <Button size="sm" kind="primary" disabled={!entry || !open || entry.truncated} onClick={() => entry && setAsking(entry)}>
              {t("terminal.journal.rerun")}
            </Button>
          </div>
        </>
      )}

      {asking && (
        <RerunSheet
          entry={asking}
          target={paneTitle(pane)}
          onRun={() => onRun(asking.command)}
          onClose={() => {
            setAsking(null);
            list.current?.focus();
          }}
        />
      )}
    </aside>
  );
}

/** Before a command from the journal runs again: what, where it ran then, and that it runs where the shell is now. */
export function RerunSheet({ entry, target, onRun, onClose }: { entry: JournalEntry; target: string; onRun(): void; onClose(): void }) {
  const { t } = useTranslation();
  const run = () => {
    onRun();
    onClose();
  };
  return (
    <Sheet label={t("terminal.journal.rerunTitle", { target })} width={560} onClose={onClose} onSubmit={run}>
      <SheetQuestion icon={<RotateCcw size={28} style={{ strokeWidth: 1.5 }} />} title={t("terminal.journal.rerunTitle", { target })}>
        <Para>{t("terminal.journal.rerunText")}</Para>
        {entry.folder && <Para>{t("terminal.journal.rerunFolder", { folder: entry.folder })}</Para>}
      </SheetQuestion>
      <div className="min-h-0 overflow-y-auto pr-6 pb-5 pl-[68px]">
        <pre
          aria-label={t("terminal.journal.command")}
          className={cx("selectable rounded-[5px] bg-well px-2.5 py-[7px] font-mono text-[12px] leading-[19px] break-all whitespace-pre-wrap shadow-[var(--sunk)]")}
        >
          {entry.command}
        </pre>
      </div>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("terminal.journal.rerunConfirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
