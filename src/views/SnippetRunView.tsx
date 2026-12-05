// A snippet run on several hosts (SnippetRun.dc.html): how it went on each
// host in a table, the output of the selected one under it, and a line
// about the whole run at the bottom. The run itself is in src/lib/runs.ts;
// Run Again goes the way every run goes (`startSnippet`), so a snippet
// marked "Ask before running" asks once, and the run is noted.

import { Braces, Check, Copy, RotateCw, Square, X } from "lucide-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaletteButton, StatusRow, Title, TitleTools } from "../components/chrome";
import { Cell, type Column, List, Row, StatusBar, StatusItem, TableHeader } from "../components/panes";
import { Button, HostMark, Lamp, Popup, Refusal, ToolButton, cx } from "../components/ui";
import { hostColor } from "../lib/colors";
import { errorText, offeredActions } from "../lib/errors";
import { hostTarget } from "../lib/format";
import { t as words } from "../lib/i18n";
import {
  type HostRun,
  type LineOf,
  type ResultKind,
  type Run,
  exitOf,
  includeHost,
  lineOf,
  plainText,
  resultOf,
  runReport,
  runTime,
  selectHost,
  stopRun,
  summaryOf,
  tally,
  useRuns,
} from "../lib/runs";
import { savedSnippet, startSnippet } from "../lib/snippetRun";
import { type SortKeys, type SortOrder, sortRows, useTableSort } from "../lib/sort";
import { type RunTab, showInKnownHosts, useStore } from "../lib/store";
import { chosenTheme, terminalColours, terminalGround } from "../lib/terminalLook";
import { useTheme } from "../lib/theme";

// Widths from SnippetRun.dc.html.
const COLUMNS = {
  run: { label: "snippetRun.columns.run", width: 48 },
  host: { label: "snippetRun.columns.host", flex: "1 1 150px" },
  result: { label: "snippetRun.columns.result", width: 124 },
  exit: { label: "snippetRun.columns.exit", width: 56, align: "right" },
  time: { label: "snippetRun.columns.time", width: 76, align: "right" },
  lastLine: { label: "snippetRun.columns.lastLine", flex: "3.2 1 380px" },
} satisfies Record<string, Column>;

type RunColumn = keyof typeof COLUMNS;
// The box says whether a host runs next time; it is not an order.
const SORTABLE: RunColumn[] = ["host", "result", "exit", "time", "lastLine"];
/** By host until a header is clicked, as the copied report lists them. */
const BY_HOST: SortOrder<RunColumn> = { column: "host", direction: "ascending" };
/** What went wrong first, then what is still going, then what went well, then those left out. */
const RESULT_RANK: Record<ResultKind, number> = { failed: 0, notReached: 1, stopped: 2, waiting: 3, running: 4, connecting: 5, done: 6, skipped: 7 };
const KEYS: SortKeys<RunColumn, HostRun> = {
  host: (row) => row.host.label,
  result: (row) => RESULT_RANK[resultOf(row)],
  // A code as a number, a signal by its name; nothing while the host has not finished.
  exit: (row) => (row.state === "finished" && row.outcome?.kind === "exited" ? (row.outcome.exitCode ?? row.outcome.signal) : null),
  time: (row) => row.ms,
  lastLine: (row) => lineOf(row).text,
};

const TONE: Record<ResultKind, string> = {
  connecting: "r2",
  running: "r2",
  waiting: "text-warn",
  done: "text-good",
  failed: "text-bad",
  notReached: "text-bad",
  stopped: "r2",
  skipped: "r3",
};

function ResultMark({ kind }: { kind: ResultKind }) {
  switch (kind) {
    case "connecting":
    case "running":
    case "waiting":
      return <Lamp tone="warn" hollow />;
    case "done":
      return <Check size={13} className="flex-none" style={{ strokeWidth: 2.6 }} />;
    case "failed":
    case "notReached":
      return <X size={13} className="flex-none" style={{ strokeWidth: 2.8 }} />;
    case "stopped":
      return <Square size={10} className="flex-none" style={{ strokeWidth: 2.4 }} />;
    case "skipped":
      return null;
  }
}

export function SnippetRunView({ tab }: { tab: RunTab }) {
  const run = useRuns((s) => s.runs[tab.id]);
  const hosts = useStore((s) => s.vault.hosts);
  const snippets = useStore((s) => s.vault.snippets);
  const notify = useStore((s) => s.notify);
  const { t } = useTranslation();
  const sort = useTableSort("snippetRun", COLUMNS, SORTABLE, BY_HOST);

  const [picked, setPicked] = useState<{ runId: string; step: number } | null>(null);
  if (!run) return null;
  const step = picked?.runId === run.id ? picked.step : run.recipe?.current ?? 0;
  const displayed = run.recipe?.completed[step] ?? run.hosts;
  const rows = sortRows(displayed, sort.order, KEYS, BY_HOST);
  const selected = rows.find((row) => row.host.id === run.selected) ?? rows[0] ?? null;
  const going = run.finishedAt === null;
  // Run Again takes the snippet as it is saved now, on the ticked hosts that are still there.
  const saved = snippets.find((s) => s.id === run.snippet.id) ?? null;
  const next = run.hosts.filter((row) => run.include.includes(row.host.id) && hosts.some((h) => h.id === row.host.id));
  const canRunAgain = !going && saved !== null && next.length > 0;

  const runAgain = () => {
    const snippet = savedSnippet(run.snippet.id);
    if (!canRunAgain || !snippet) return;
    startSnippet(snippet, { kind: "exec", hosts: next.map((row) => row.host), tabId: tab.id });
  };
  const copy = () =>
    void navigator.clipboard.writeText(runReport(run)).then(
      () => notify(t("snippetRun.copied")),
      () => undefined,
    );
  const openTerminal = (row: HostRun) => {
    const host = useStore.getState().vault.hosts.find((h) => h.id === row.host.id);
    if (host) useStore.getState().openTerminal(host);
  };

  const shown = saved ?? run.snippet;
  return (
    <>
      <Title mark={<Braces size={14} className="text-ink2" />} detail={shown.script.trim().split("\n", 1)[0]}>
        {shown.name}
      </Title>
      <TitleTools>
        {going ? (
          <Button icon={<Square size={11} style={{ strokeWidth: 2.4 }} />} disabled={run.stopping} onClick={() => stopRun(tab.id)}>
            {t("snippetRun.stop")}
          </Button>
        ) : (
          <Button icon={<RotateCw size={13} style={{ strokeWidth: 1.9 }} />} disabled={!canRunAgain} onClick={runAgain}>
            {t("snippetRun.runAgain")}
          </Button>
        )}
        <ToolButton label={t("snippetRun.copyResults")} onClick={copy}>
          <Copy size={15} />
        </ToolButton>
        <PaletteButton />
      </TitleTools>

      <section aria-label={t("snippetRun.label")} className="flex min-h-0 flex-1 flex-col">
        {run.recipe && run.error && <Refusal className="mx-4 my-2 flex-none">{errorText(run.error)}</Refusal>}
        {run.recipe && (
          <label className="flex items-center gap-2 px-4 py-2 text-[12px] text-ink2">
            {t("snippetRecipe.resultStep")}
            <Popup className="max-w-52" value={step} onChange={(event) => setPicked({ runId: run.id, step: Number(event.target.value) })}>
              {run.recipe.scripts.slice(0, run.recipe.current + 1).map((_, index) =>
                <option key={index} value={index}>{t("snippetRecipe.step", { index: index + 1 })}</option>,
              )}
            </Popup>
          </label>
        )}
        <List
          label={t("snippetRun.results")}
          ids={rows.map((row) => row.host.id)}
          selected={selected?.host.id ?? null}
          onSelect={(id) => id && selectHost(tab.id, id)}
          onActivate={(id) => {
            const row = rows.find((r) => r.host.id === id);
            if (row) openTerminal(row);
          }}
          header={<TableHeader columns={Object.values(COLUMNS)} sort={sort} />}
          minWidth={860}
          focusOnMount
        >
          {rows.map((row, index) => (
            <ResultRow
              key={row.host.id}
              row={row}
              alt={index % 2 === 1}
              selected={row.host.id === selected?.host.id}
              included={run.include.includes(row.host.id)}
              onSelect={() => selectHost(tab.id, row.host.id)}
              onInclude={(include) => includeHost(tab.id, row.host.id, include)}
              canOpen={hosts.some((h) => h.id === row.host.id)}
              onActivate={() => openTerminal(row)}
            />
          ))}
        </List>
        {selected && (
          <Output
            row={selected}
            script={run.recipe?.scripts[step] ?? run.snippet.script}
            canOpen={hosts.some((h) => h.id === selected.host.id)}
            onOpenTerminal={() => openTerminal(selected)}
          />
        )}
      </section>

      <StatusRow>
        <StatusBar left={summaryItems({ ...run, hosts: displayed })} right={going || run.ms === null ? [] : [<StatusItem>{t(run.recipe ? "snippetRecipe.totalTime" : "snippetRun.summary.atOnce", { time: runTime(run.ms, 1) })}</StatusItem>]} />
      </StatusRow>
    </>
  );
}

function ResultRow({
  row,
  alt,
  selected,
  included,
  onSelect,
  canOpen,
  onInclude,
  onActivate,
}: {
  row: HostRun;
  alt: boolean;
  selected: boolean;
  included: boolean;
  /** The host is still in the vault, so a terminal can be opened on it. */
  canOpen: boolean;
  onSelect(): void;
  onInclude(include: boolean): void;
  /** Opens a terminal on the host. */
  onActivate(): void;
}) {
  const { t } = useTranslation();
  const kind = resultOf(row);
  const line = lineOf(row);
  return (
    <Row id={row.host.id} selected={selected} alt={alt} onSelect={onSelect} onActivate={onActivate}>
      <Cell column={COLUMNS.run} row>
        <input
          type="checkbox"
          className="check"
          checked={included}
          aria-label={t("snippetRun.include", { host: row.host.label })}
          onChange={(event) => onInclude(event.target.checked)}
        />
      </Cell>
      <Cell column={COLUMNS.host} row>
        <HostMark color={hostColor(row.host)} />
        <span className="truncate font-medium">{row.host.label}</span>
      </Cell>
      <Cell column={COLUMNS.result} row className={cx("!gap-1.5", TONE[kind])}>
        <ResultMark kind={kind} />
        <span className="truncate">{t(row.dependencySkipped ? "snippetRecipe.result.skipped" : `snippetRun.state.${kind}`)}</span>
      </Cell>
      <Cell column={COLUMNS.exit} className="r2 font-mono text-[12px]">
        {exitOf(row)}
      </Cell>
      <Cell column={COLUMNS.time} className="r2 font-mono text-[12px]">
        {row.ms === null ? "" : runTime(row.ms)}
      </Cell>
      <Cell
        column={COLUMNS.lastLine}
        title={line.text}
        row={line.input}
        className={cx(line.mono && "font-mono text-[12px] whitespace-pre", lineTone(line))}
      >
        {line.input ? (
          <>
            <span className="min-w-0 flex-1 truncate">{line.text}</span>
            {/* What wanted input can be done in a terminal: the way there is on the row. */}
            <Button size="xs" className="flex-none" disabled={!canOpen} onClick={onActivate}>
              {t("snippetRun.openTerminal")}
            </Button>
          </>
        ) : (
          line.text
        )}
      </Cell>
    </Row>
  );
}

/** The colour of the Last line words. */
function lineTone(line: LineOf): string | false {
  switch (line.tone) {
    case "bad":
      return "text-bad";
    case "warn":
      return "text-warn";
    case "faint":
      return "r3";
    case "plain":
      return false;
  }
}

/** What the header of the output says about how the host's run ended. */
function endOf(row: HostRun): string {
  if (row.state === "connecting") return words("snippetRun.state.connecting");
  if (row.state === "running") return words("snippetRun.state.running");
  if (row.state === "skipped" || row.ms === null || !row.outcome) return "";
  const time = runTime(row.ms);
  switch (row.outcome.kind) {
    case "exited":
      return row.outcome.exitCode !== null ? words("snippetRun.exitIn", { code: row.outcome.exitCode, time }) : words("snippetRun.endedIn", { time });
    case "failed":
      return words("snippetRun.endedIn", { time });
    case "notReached":
      return words("snippetRun.notReachedIn", { time });
    case "stopped":
      return words("snippetRun.stoppedIn", { time });
  }
}

/** The selected host's output, as a terminal would have shown it, under the line it was typed on. */
function Output({ row, script, canOpen, onOpenTerminal }: { row: HostRun; script: string; canOpen: boolean; onOpenTerminal(): void }) {
  const terminal = useStore((s) => s.settings.terminal);
  const { t } = useTranslation();
  // The colours of a terminal, as the settings and the appearance have them.
  const scheme = useTheme((s) => s.scheme);
  const set = terminalColours(chosenTheme(terminal,row.host.id), scheme,terminal.themes);
  const look = set.theme;
  const ground = terminalGround(set, scheme);
  const text = useMemo(() => plainText(row.output), [row.output]);
  const line = lineOf(row);
  const problem = row.outcome?.kind === "notReached" || row.outcome?.kind === "failed" ? row.outcome.error : null;
  const actions = problem ? offeredActions(problem, { showInKnownHosts }) : [];

  // New output keeps the end in sight, unless the reader has scrolled up.
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const node = log.current;
    if (node && atEnd.current) node.scrollTop = node.scrollHeight;
  }, [text, row.host.id]);

  // A note under the output when there is something to say that the output does not.
  let note: ReactNode = null;
  if (row.state === "skipped" || (row.state === "finished" && line.tone !== "plain" && !text.trim()) || problem || line.input) {
    note = (
      <div className={cx("font-sans text-[12px]", line.tone === "bad" ? "text-bad" : line.tone === "warn" ? "text-warn" : "opacity-60")}>
        {line.text}
      </div>
    );
  } else if (row.state === "running" && !text) {
    note = <div className="font-sans text-[12px] opacity-60">{t("snippetRun.waiting")}</div>;
  } else if (row.outcome?.kind === "stopped" && row.outcome.sent) {
    note = <div className="font-sans text-[12px] opacity-60">{t("snippetRun.stoppedWhile")}</div>;
  }

  return (
    <div className="flex min-h-[140px] flex-[0_1_262px] flex-col border-t border-edge">
      <div className="bar flex min-h-8 flex-none items-center gap-2 pr-2 pl-2.5 text-[12px]">
        <HostMark color={hostColor(row.host)} />
        <h2 className="flex-none text-[12px] leading-4 font-semibold">{row.host.label}</h2>
        <span className="selectable min-w-0 truncate font-mono text-[11.5px] text-ink3">{hostTarget(row.host)}</span>
        <span className="min-w-0 flex-1" />
        <span className="flex-none truncate font-mono text-[11.5px] text-ink2">{endOf(row)}</span>
        {actions.map((action) => (
          <Button key={action.action} size="sm" className="flex-none" onClick={action.run}>
            {action.label}
          </Button>
        ))}
        <Button size="sm" className="flex-none" disabled={!canOpen} onClick={onOpenTerminal}>
          {t("snippetRun.openTerminal")}
        </Button>
      </div>
      <div
        ref={log}
        role="log"
        aria-label={t("snippetRun.outputOf", { host: row.host.label })}
        className="selectable min-h-0 flex-1 overflow-auto bg-term px-3 py-2.5 font-mono text-[13px] leading-[19px] break-all whitespace-pre-wrap"
        style={{ color: look.foreground, background: ground ?? undefined, fontVariantLigatures: "none" } as CSSProperties}
        onScroll={(event) => {
          const node = event.currentTarget;
          atEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 4;
        }}
      >
        <div>
          <span style={{ color: look.green, fontWeight: 700 }}>
            {row.host.username}@{row.host.label}
          </span>
          :<span style={{ color: look.blue, fontWeight: 700 }}>~</span>$ {script.trim()}
        </div>
        {text && <div>{text.endsWith("\n") ? text.slice(0, -1) : text}</div>}
        {note}
      </div>
    </div>
  );
}

/** The left of the status bar: how the run is going, or how it went. */
function summaryItems(run: Run): ReactNode[] {
  const parts = summaryOf(run);
  if (run.finishedAt === null) {
    return [
      <StatusItem>
        <Lamp tone="warn" hollow />
        {parts[0]}
      </StatusItem>,
      <StatusItem>{parts[1]}</StatusItem>,
    ];
  }
  const counts = tally(run);
  const items: ReactNode[] = [];
  let at = 0;
  if (counts.done) {
    items.push(
      <StatusItem>
        <Check size={12} className="text-good" style={{ strokeWidth: 2.4 }} />
        {parts[at++]}
      </StatusItem>,
    );
  }
  for (const count of [counts.failed, counts.notReached]) {
    if (!count) continue;
    items.push(
      <StatusItem className="text-bad">
        <Lamp tone="bad" />
        {parts[at++]}
      </StatusItem>,
    );
  }
  if (counts.stopped) items.push(<StatusItem>{parts[at++]}</StatusItem>);
  items.push(<StatusItem>{parts[at]}</StatusItem>);
  return items;
}
