// The command journal on a phone (Host › Command journal): a page of its own
// over the session it belongs to, with Back to it. The commands newest
// first, a search, and for a command a sheet to copy it, open the recording
// where it started, or run it again after the same question as on the
// desktop. Export saves the commands found to a document through the
// system's own dialog, as CSV or JSON.

import { Check, Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { NoticeSlot } from "../../components/Notice";
import { Button, Sheet, SheetFooter, SheetTitle, cx } from "../../components/ui";
import { type CastMoment, type JournalEntry, api, isCancelled } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { i18n } from "../../lib/i18n";
import { formatDuration, journalFileName, journalMatches, useJournal } from "../../lib/journal";
import { type TerminalPane, notifyError, paneTitle, useStore } from "../../lib/store";
import { RerunSheet, journalAbsence, startedAt } from "../JournalPanel";
import { PhoneBody, PhoneEmpty, PhoneNav, PhoneNavTitle, PhoneSearch } from "./parts";

const NO_ENTRIES: JournalEntry[] = [];
const keyOf = (entry: JournalEntry) => `${entry.journal}:${entry.id}`;

/** How a command ended, as a word: "Exit code 3", "Running". */
function outcome(entry: JournalEntry): string {
  if (entry.endedAt === null) return i18n.t("terminal.journal.running");
  if (entry.exitCode === null) return i18n.t("terminal.journal.noCode");
  return i18n.t("terminal.journal.exitCode", { code: entry.exitCode });
}

/** The mark before a command: a tick for 0, the code in red, … while it runs, – without one. */
function Mark({ entry }: { entry: JournalEntry }) {
  useTranslation();
  const label = outcome(entry);
  if (entry.endedAt !== null && entry.exitCode === 0) {
    return (
      <span className="flex w-7 flex-none justify-center text-good" title={label}>
        <Check size={16} style={{ strokeWidth: 2.2 }} aria-label={label} />
      </span>
    );
  }
  const text = entry.endedAt === null ? "…" : entry.exitCode === null ? "–" : String(entry.exitCode);
  return (
    <span
      className={cx("tnum w-7 flex-none text-center text-[13px] font-semibold", entry.endedAt === null ? "text-warn" : entry.exitCode === null ? "text-ink3" : "text-bad")}
      title={label}
      aria-label={label}
    >
      {text}
    </span>
  );
}

/**
 * The journal of `pane`'s sessions, over the session's screen. `onRun` types
 * a command into the session (after the question); `onOpenRecording` opens
 * the recording at a moment.
 */
export function PhoneJournal({
  pane,
  onBack,
  onRun,
  onOpenRecording,
}: {
  pane: TerminalPane;
  onBack(): void;
  onRun(command: string): void;
  onOpenRecording(moment: CastMoment): void;
}) {
  const { t } = useTranslation();
  const host = useStore((s) => s.vault.hosts.find((h) => h.id === pane.hostId));
  const integrationAllowed = useStore((s) => s.settings.terminal.shellIntegration ?? true);
  const entries = useJournal((s) => s.byPane[pane.id] ?? NO_ENTRIES);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [asking, setAsking] = useState<JournalEntry | null>(null);
  const [exporting, setExporting] = useState(false);

  const shown = useMemo(() => journalMatches(entries, query).reverse(), [entries, query]);
  const entry = entries.find((e) => keyOf(e) === picked) ?? null;
  const absence = entries.length > 0 ? null : journalAbsence(pane, host, integrationAllowed);

  // The keyboard goes down with the screen under the page.
  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);

  return (
    <div className="absolute inset-0 z-20 flex min-h-0 flex-col bg-(--color-base-top)" data-phone-journal>
      <div className="bar">
        <PhoneNav
          compact
          back={t("phone.files.back")}
          onBack={onBack}
          title={
            <>
              <PhoneNavTitle>{t("terminal.journal.title")}</PhoneNavTitle>
              <span data-clip className="max-w-full truncate text-[13px] leading-4 text-ink2">
                {paneTitle(pane)}
              </span>
            </>
          }
        >
          <button
            type="button"
            className="grid size-11 place-items-center text-ink2 disabled:text-ink3"
            aria-label={t("terminal.journal.export")}
            aria-haspopup="dialog"
            disabled={shown.length === 0}
            onClick={() => setExporting(true)}
          >
            <Download size={20} />
          </button>
        </PhoneNav>
      </div>
      {entries.length > 0 && (
        <div className="flex-none px-4 pb-1.5 pr-[max(16px,var(--safe-right))] pl-[max(16px,var(--safe-left))]">
          <PhoneSearch value={query} label={t("terminal.journal.searchLabel")} onChange={setQuery} />
        </div>
      )}
      <PhoneBody label={t("terminal.journal.title")}>
        {entries.length === 0 ? (
          <PhoneEmpty title={t("phone.journal.empty")}>
            {t(`terminal.journal.empty.${absence ?? "waiting"}`)} {absence === null && t("terminal.journal.private")}
          </PhoneEmpty>
        ) : shown.length === 0 ? (
          <PhoneEmpty title={t("terminal.journal.noMatch", { query: query.trim() })} />
        ) : (
          shown.map((e) => (
            <div key={keyOf(e)} role="listitem" className="phone-row !gap-0 !py-0 !pl-[max(8px,var(--safe-left))]">
              <button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-2 py-1.5 text-left" onClick={() => setPicked(keyOf(e))}>
                <Mark entry={e} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-mono text-[14px] leading-5" data-clip>
                    {e.command}
                  </span>
                  <span className="flex min-w-0 gap-2 text-[13px] leading-[18px] text-ink3">
                    <span className="tnum flex-none">{startedAt(e.startedAt)}</span>
                    {e.endedAt !== null && <span className="tnum flex-none">{formatDuration(e.endedAt - e.startedAt)}</span>}
                    {e.folder && (
                      <span className="min-w-0 truncate font-mono" data-clip>
                        {e.folder}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </div>
          ))
        )}
      </PhoneBody>
      <NoticeSlot edge />

      {entry && (
        <EntrySheet
          entry={entry}
          open={pane.status === "open"}
          onRerun={() => {
            setPicked(null);
            setAsking(entry);
          }}
          onOpenRecording={(moment) => {
            setPicked(null);
            onOpenRecording(moment);
          }}
          onClose={() => setPicked(null)}
        />
      )}
      {asking && <RerunSheet entry={asking} target={paneTitle(pane)} onRun={() => onRun(asking.command)} onClose={() => setAsking(null)} />}
      {exporting && (
        <ExportSheet entries={[...shown].reverse()} name={host?.label ?? paneTitle(pane)} onClose={() => setExporting(false)} />
      )}
    </div>
  );
}

/** A command: all of it, how and where it ran, and what can be done with it. */
function EntrySheet({
  entry,
  open,
  onRerun,
  onOpenRecording,
  onClose,
}: {
  entry: JournalEntry;
  open: boolean;
  onRerun(): void;
  onOpenRecording(moment: CastMoment): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(entry.command).then(
      () => setCopied(true),
      (error) => notifyError(error),
    );
  const facts: [string, string][] = [
    [t("phone.journal.started"), formatDateTime(entry.startedAt)],
    ...(entry.endedAt !== null ? ([[t("phone.journal.took"), formatDuration(entry.endedAt - entry.startedAt)]] as [string, string][]) : []),
    [t("phone.journal.outcome"), outcome(entry)],
    ...(entry.folder ? ([[t("phone.journal.folder"), entry.folder]] as [string, string][]) : []),
  ];
  return (
    <Sheet label={t("terminal.journal.command")} onClose={onClose}>
      <SheetTitle>{t("terminal.journal.command")}</SheetTitle>
      <div className="min-h-0 overflow-y-auto px-5 pb-4">
        <pre className="selectable rounded-[5px] bg-well px-2.5 py-[7px] font-mono text-[13px] leading-5 break-all whitespace-pre-wrap shadow-[var(--sunk)]">
          {entry.command}
        </pre>
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[14px] leading-5">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-ink3">{name}</dt>
              <dd className="min-w-0 wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
        {entry.truncated && <p className="mt-3 text-[13px] leading-[18px] text-ink2">{t("terminal.journal.truncated")}</p>}
        {copied && (
          <p role="status" className="mt-3 text-[13px] leading-[18px] text-good">
            {t("terminal.journal.copied")}
          </p>
        )}
      </div>
      <SheetFooter>
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button size="lg" onClick={copy}>
            {t("terminal.journal.copy")}
          </Button>
          {entry.cast && (
            <Button size="lg" onClick={() => entry.cast && onOpenRecording(entry.cast)}>
              {t("terminal.journal.recording")}
            </Button>
          )}
          <Button size="lg" kind="primary" disabled={!open || entry.truncated} onClick={onRerun}>
            {t("terminal.journal.rerun")}
          </Button>
        </div>
      </SheetFooter>
    </Sheet>
  );
}

/** Which format to save the commands found in; the system's dialog then says where. */
function ExportSheet({ entries, name, onClose }: { entries: JournalEntry[]; name: string; onClose(): void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const save = async (extension: "csv" | "json") => {
    setBusy(true);
    try {
      const saved = await api.phoneJournalExport(entries, journalFileName(name, Date.now(), extension));
      if (saved) useStore.getState().notify(t("terminal.journal.exported", { count: entries.length }));
      onClose();
    } catch (error) {
      if (!isCancelled(error)) notifyError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet label={t("terminal.journal.export")} onClose={onClose}>
      <SheetTitle>{t("phone.journal.exportTitle", { count: entries.length })}</SheetTitle>
      <p className="px-5 pb-4 text-[14px] leading-5 text-ink2">{t("phone.journal.exportText")}</p>
      <SheetFooter>
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button size="lg" keys="esc" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="lg" disabled={busy} onClick={() => void save("json")}>
            JSON
          </Button>
          <Button size="lg" kind="primary" disabled={busy} onClick={() => void save("csv")}>
            CSV
          </Button>
        </div>
      </SheetFooter>
    </Sheet>
  );
}
