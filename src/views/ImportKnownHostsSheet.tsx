// Import from ~/.ssh/known_hosts: the host keys the file holds, ticked or not,
// before any is copied into the vault. The file itself is only read.

import { type TFunction } from "i18next";
import { Download } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Refusal, Sheet, SheetFooter, SheetTitle, Spinner, Tag, cx } from "../components/ui";
import { type KnownHostCandidate, type KnownHostPick, type KnownHostsReport, api, errorMessage } from "../lib/api";
import { formatAlgorithm, shortFingerprint } from "../lib/format";
import { clauses, sentence } from "../lib/i18n";

/** Why a row cannot be ticked. */
const NOTE = {
  known: "importKnownHosts.notes.known",
  differs: "importKnownHosts.notes.differs",
  conflict: "importKnownHosts.notes.conflict",
  revoked: "importKnownHosts.notes.revoked",
  hashed: "importKnownHosts.notes.hashed",
  pattern: "importKnownHosts.notes.pattern",
  marker: "importKnownHosts.notes.marker",
  unreadable: "importKnownHosts.notes.unreadable",
} as const satisfies Record<Exclude<KnownHostCandidate["state"], "ready">, string>;

const COLUMNS = {
  check: { flex: "0 0 34px" },
  address: { flex: "1.2 1 150px" },
  type: { flex: "0 0 96px" },
  fingerprint: { flex: "0 0 172px" },
  note: { flex: "1 1 150px" },
} as const;

/** What the core is told to import for a ticked row. */
export function pickOf(candidate: KnownHostCandidate): KnownHostPick {
  return { host: candidate.host, port: candidate.port, fingerprint: candidate.fingerprint };
}

/** What the import did, for the status line: "2 host keys imported from ~/.ssh/known_hosts, 1 skipped." */
export function importedText(t: TFunction, report: KnownHostsReport): string {
  const parts = [t("importKnownHosts.done.imported", { count: report.imported })];
  if (report.skipped) parts.push(t("importKnownHosts.done.skipped", { count: report.skipped }));
  return sentence(clauses(parts));
}

function tickKey(candidate: KnownHostCandidate): string {
  return `${candidate.host.toLowerCase()} ${candidate.port} ${candidate.fingerprint}`;
}

/** `host`, or `host:port` off port 22, as the Known Hosts table writes it. */
function addressOf(candidate: KnownHostCandidate): string {
  return candidate.port === 22 ? candidate.host : `${candidate.host}:${candidate.port}`;
}

export function ImportKnownHostsSheet({ onImported, onClose }: { onImported(report: KnownHostsReport): void; onClose(): void }) {
  const { t } = useTranslation();
  const [candidates, setCandidates] = useState<KnownHostCandidate[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  // Bumped by "Try Again" to read the file once more.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailure(null);
    api.knownHostsPreview().then(
      (found) => {
        if (cancelled) return;
        setCandidates(found);
        setTicked(new Set(found.filter((c) => c.state === "ready").map(tickKey)));
      },
      (error) => !cancelled && setFailure(errorMessage(error)),
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const ready = useMemo(() => (candidates ?? []).filter((c) => c.state === "ready"), [candidates]);
  const chosen = useMemo(() => ready.filter((c) => ticked.has(tickKey(c))), [ready, ticked]);

  const toggle = useCallback(
    (key: string) =>
      setTicked((previous) => {
        const next = new Set(previous);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );

  const submit = async () => {
    if (!candidates) {
      if (failure) setAttempt((n) => n + 1);
      return;
    }
    if (chosen.length === 0 || importing) return;
    setImporting(true);
    try {
      const report = await api.knownHostsImport(chosen.map(pickOf));
      onClose();
      onImported(report);
    } catch (error) {
      setFailure(errorMessage(error));
      setImporting(false);
    }
  };

  return (
    <Sheet label={t("importKnownHosts.label")} width={720} refusal={candidates ? failure : null} onClose={onClose} onSubmit={() => void submit()}>
      <SheetTitle mark={<Download size={16} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>{t("importKnownHosts.title")}</SheetTitle>

      <div className="flex min-h-0 flex-col gap-3 px-6 pb-5">
        {!candidates ? (
          failure ? (
            <Refusal className="flex-none !basis-auto">{failure}</Refusal>
          ) : (
            <p className="flex items-center gap-2 text-[13px] leading-[18px] text-ink2">
              <Spinner />
              {t("importKnownHosts.reading")}
            </p>
          )
        ) : candidates.length === 0 ? (
          <p className="text-[13px] leading-[18px] text-ink2">{t("importKnownHosts.nothing")}</p>
        ) : (
          <>
            <p className="text-[13px] leading-[18px] text-ink2">
              {ready.length === candidates.length
                ? t("importKnownHosts.found", { count: candidates.length })
                : t("importKnownHosts.foundNew", { count: candidates.length, ready: ready.length })}
            </p>

            <div
              role="table"
              aria-label={t("importKnownHosts.tableLabel")}
              className="flex max-h-[300px] min-h-0 flex-col overflow-y-auto rounded-[5px] bg-well shadow-(--sunk)"
            >
              <div role="row" className="th bar th-sticky">
                <div role="columnheader" style={COLUMNS.check} aria-label={t("importKnownHosts.columns.import")} />
                <div role="columnheader" style={COLUMNS.address}>
                  {t("importKnownHosts.columns.address")}
                </div>
                <div role="columnheader" style={COLUMNS.type}>
                  {t("importKnownHosts.columns.type")}
                </div>
                <div role="columnheader" style={COLUMNS.fingerprint}>
                  {t("importKnownHosts.columns.fingerprint")}
                </div>
                <div role="columnheader" style={COLUMNS.note} aria-label={t("importKnownHosts.columns.note")} />
              </div>
              {candidates.map((c, index) => {
                const enabled = c.state === "ready";
                const key = tickKey(c);
                const unnamed = c.hashed && !c.host;
                const address = unnamed ? t("importKnownHosts.hashed") : addressOf(c);
                const note = c.state === "ready" ? undefined : t(NOTE[c.state]);
                return (
                  <div
                    key={`${c.line}:${index}`}
                    role="row"
                    className={cx("tr", index % 2 === 1 && "tr-alt", !enabled && "text-ink3")}
                    onMouseDown={(event) => {
                      if (!enabled || (event.target as Element).closest("input")) return;
                      event.preventDefault();
                      toggle(key);
                    }}
                  >
                    <div role="cell" style={COLUMNS.check} className="flex items-center">
                      <input
                        type="checkbox"
                        className="check"
                        aria-label={t("importKnownHosts.importAddress", { address })}
                        checked={enabled && ticked.has(key)}
                        disabled={!enabled}
                        onChange={() => toggle(key)}
                      />
                    </div>
                    <div role="cell" style={COLUMNS.address} className="flex min-w-0 items-center gap-1.5" title={unnamed ? undefined : address}>
                      <span data-clip className={cx("truncate", unnamed ? "text-[12px]" : "font-mono text-[12px]")}>{address}</span>
                      {c.hashed && c.host && <Tag>{t("importKnownHosts.hashed")}</Tag>}
                    </div>
                    <div role="cell" style={COLUMNS.type} className="truncate text-[12px]">
                      {c.algorithm ? formatAlgorithm(c.algorithm) : "–"}
                    </div>
                    <div role="cell" data-clip style={COLUMNS.fingerprint} className="truncate font-mono text-[12px]" title={c.fingerprint || undefined}>
                      {c.fingerprint ? shortFingerprint(c.fingerprint) : "–"}
                    </div>
                    {/* Two lines where a note is long (Russian), not cut off: the row's 28 px hold two lines of 14. */}
                    <div role="cell" style={COLUMNS.note} className="line-clamp-2 !whitespace-normal text-[12px] leading-[14px]" title={note}>
                      {note}
                    </div>
                  </div>
                );
              })}
            </div>
            <Refusal className="flex-none !basis-auto">{failure}</Refusal>
          </>
        )}
      </div>

      <SheetFooter
        danger={
          candidates &&
          candidates.length > 0 && (
            <span className="text-[12px] text-ink2 tnum">{t("importKnownHosts.selected", { chosen: chosen.length, count: ready.length })}</span>
          )
        }
      >
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        {!candidates && failure ? (
          <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
            {t("common.tryAgain")}
          </Button>
        ) : (
          <Button kind="primary" size="lg" type="submit" keys="↵" disabled={chosen.length === 0 || importing} data-autofocus>
            {chosen.length === 0 ? t("importKnownHosts.import") : t("importKnownHosts.importKeys", { count: chosen.length })}
          </Button>
        )}
      </SheetFooter>
    </Sheet>
  );
}
