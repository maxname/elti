// A terminal session: an xterm.js screen wired to a shell in the core. The
// title bar says whose it is, the status bar how it is doing.

import { Activity, ArrowDown, ArrowUp, Braces, Folder, Plus, Search, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaletteButton, Title, TitleTools } from "../components/chrome";
import { ConnectProgress } from "../components/ConnectProgress";
import { StatusBar, StatusItem, usePaneSlide, usePaneToggle } from "../components/panes";
import { FIND_LIMIT, type FindOptions, type FindResults, type FindStep, Screen, type ScreenControl, asTyped } from "../components/terminal/Screen";
import {
  Button,
  Checkbox,
  Confirm,
  HostMark,
  Lamp,
  Para,
  Sheet,
  SheetFooter,
  SheetQuestion,
  TextField,
  ToolButton,
  cx,
  useLeaveAsGhost,
} from "../components/ui";
import { type ConnectEvent, type CoreError, type Host, type Id, type Snippet, api } from "../lib/api";
import { type Connecting, NOT_STARTED, applyConnectEvent, positionText } from "../lib/connectProgress";
import { hostColor } from "../lib/colors";
import { formatSeconds, hostAddress, hostTarget } from "../lib/format";
import { offeredActions } from "../lib/errors";
import { type TerminalTab, mutate, reconnectDelays, showInKnownHosts, tabTitle, useStore } from "../lib/store";
import { startSnippet } from "../lib/snippetRun";
import { terminalColours } from "../lib/terminalLook";
import { onTerminalRequest } from "../lib/terminalRequests";
import { HostEditor } from "./HostEditor";
import { SnippetSheet } from "./SnippetsView";

/** The name of a tab's snippets pane: unique among the panes on screen (see usePaneToggle). */
function snippetsPaneOf(tabId: string): string {
  return `snippets:${tabId}`;
}

/** How long the find bar takes to go (--t-leave). */
const FIND_LEAVE_MS = 130;

/** How many of the lines the paste sheet shows. */
const PASTE_PREVIEW_LINES = 100;

const STATE = {
  connecting: { tone: "warn", hollow: true, word: "connecting" },
  open: { tone: "good", hollow: false, word: "connected" },
  closed: { tone: "off", hollow: true, word: "ended" },
  failed: { tone: "bad", hollow: false, word: "notConnected" },
} as const;
const RECONNECTING = { tone: "warn", hollow: true, word: "reconnecting" } as const;

export function TerminalView({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const host = useStore((s) => s.vault.hosts.find((h) => h.id === tab.hostId));
  const jump = useStore((s) => s.vault.hosts.find((h) => h.id === host?.jumpHostId));
  const openFiles = useStore((s) => s.openFiles);
  const closeTab = useStore((s) => s.closeTab);
  const reconnect = useStore((s) => s.reconnect);
  const updateTerminal = useStore((s) => s.updateTerminal);
  const mac = useStore((s) => s.info?.capabilities.os === "macos");

  const control = useRef<ScreenControl | null>(null);
  const [size, setSize] = useState<{ cols: number; rows: number } | null>(null);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  usePaneToggle(snippetsPaneOf(tab.id), snippetsOpen);

  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [findOptions, setFindOptions] = useState<FindOptions>({ caseSensitive: false, regex: false });
  const [results, setResults] = useState<FindResults | null>(null);
  const [invalid, setInvalid] = useState(false);
  const findField = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState<{ text: string; lines: string[] } | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<Host | null>(null);

  // How quickly the server answers keep-alives: the last round trip, when it
  // came, and how long the one in flight has gone unanswered.
  const [heard, setHeard] = useState<{ ms: number | null; at: number | null; silent: number | null }>({ ms: null, at: null, silent: null });

  // The steps of the attempt the tab is on, and why it stopped if it did.
  const [attempt, setAttempt] = useState<{ number: number; connecting: Connecting; error: CoreError | null }>({
    number: tab.attempt,
    connecting: NOT_STARTED,
    error: null,
  });
  const current = attempt.number === tab.attempt ? attempt : { connecting: NOT_STARTED, error: null };
  const onConnectEvent = (number: number, event: ConnectEvent) => {
    if (event.type === "latency") {
      setHeard({ ms: event.ms, at: Date.now(), silent: null });
      return;
    }
    if (event.type === "noReply") {
      setHeard((heard) => ({ ...heard, silent: event.seconds }));
      return;
    }
    setAttempt((last) => {
      const base = last.number === number ? last : { number, connecting: NOT_STARTED, error: null };
      return { ...base, connecting: applyConnectEvent(base.connecting, event) };
    });
  };
  const onConnectFailed = (number: number, error: CoreError) =>
    setAttempt((last) => (last.number === number ? { ...last, error } : { number, connecting: NOT_STARTED, error }));

  const { t } = useTranslation();
  const title = tabTitle(tab);
  const remote = tab.hostId !== null;
  const ground = terminalColours(useStore((s) => s.settings.terminal.colours)).ground;
  // Until a shell has been open there is no output to show, only the connection being made.
  const connecting = tab.status === "connecting" && remote && !tab.opened;
  // A first connection that did not come up shows where it stopped, with the log.
  const stopped = tab.status === "failed" && remote && !tab.opened;
  const position = connecting || stopped ? positionText(current.connecting.steps, stopped) : null;
  // While connecting, the title says which way the connection goes.
  const target = (connecting || stopped) && jump ? t("connect.targetVia", { target: tab.target, host: jump.label }) : tab.target;
  // A lost connection is tried again a few times on its own, under a banner that counts down.
  const lost = remote && tab.lostAt !== null && tab.status !== "open";
  const delays = reconnectDelays(useStore((s) => s.settings));
  const waiting = lost && tab.status === "failed" && tab.retries < delays.length;
  const retrying = lost && tab.status === "connecting";
  const ended = (tab.status === "closed" || tab.status === "failed") && !waiting && !stopped;
  const state = waiting || retrying ? RECONNECTING : STATE[tab.status];
  // Besides trying again, what the reason it stopped asks for: the host's
  // settings, its saved key.
  const endedActions =
    ended && tab.status === "failed" && current.error
      ? offeredActions(current.error, {
          editHost: host ? () => setEditing(true) : undefined,
          showInKnownHosts,
        })
      : [];

  // A keep-alive that went unanswered before the connection came back says nothing now.
  useEffect(() => {
    if (tab.status === "open") setHeard((last) => (last.silent === null ? last : { ...last, silent: null }));
  }, [tab.status]);

  // A clock for the banner's countdown, ticking only while there is one.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting && !retrying) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting, retrying]);

  // The next attempt, when its time comes.
  const due = waiting && tab.failedAt !== null ? tab.failedAt + delays[tab.retries] * 1000 : null;
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => reconnect(tab.id), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due, reconnect, tab.id]);

  const find = (text: string, options: FindOptions, step: FindStep) => {
    if (!text) {
      control.current?.stopFinding();
      setResults(null);
      setInvalid(false);
      return;
    }
    const valid = control.current?.find(text, options, step) ?? true;
    setInvalid(!valid);
    if (!valid) setResults(null);
  };
  const closeFind = () => {
    setFinding(false);
    control.current?.stopFinding();
    setResults(null);
    control.current?.focus();
  };

  // The palette runs snippets and clears the screen of the session in front.
  useEffect(
    () =>
      onTerminalRequest((request) => {
        if (request.tabId !== tab.id) return;
        if (request.kind === "clear") control.current?.clear();
        else control.current?.send(asTyped(request.script, request.run));
        control.current?.focus();
      }),
    [tab.id],
  );

  // The latest of these, for the key handler below.
  const latest = useRef({ finding, query, findOptions, find });
  latest.current = { finding, query, findOptions, find };

  // Find: Cmd+F on a Mac and Ctrl+Shift+F elsewhere, where Ctrl+F belongs to
  // the shell. Cmd+G and F3 step to the next match, with Shift to the previous.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.defaultPrevented) return;
      const mac = useStore.getState().info?.capabilities.os === "macos";
      const key = event.key.toLowerCase();
      const open = mac
        ? event.metaKey && !event.ctrlKey && !event.shiftKey && key === "f"
        : event.ctrlKey && event.shiftKey && !event.metaKey && key === "f";
      const again = mac ? event.metaKey && !event.ctrlKey && key === "g" : event.key === "F3" && !event.ctrlKey && !event.metaKey;
      const now = latest.current;
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        // An open bar takes the keyboard back; a new one takes it as it appears.
        if (findField.current) {
          findField.current.focus();
          findField.current.select();
        } else {
          setFinding(true);
        }
        if (now.query) now.find(now.query, now.findOptions, "here");
      } else if (again && now.finding && now.query) {
        event.preventDefault();
        event.stopPropagation();
        now.find(now.query, now.findOptions, event.shiftKey ? "previous" : "next");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);

  return (
    <>
      <Title
        mark={tab.color ? <HostMark color={tab.color} size={10} /> : <SquareTerminal size={14} className="text-ink2" />}
        detail={remote ? target : undefined}
      >
        {title}
      </Title>
      <TitleTools>
        {host && (
          <ToolButton label={t("terminal.browseFiles")} onClick={() => openFiles(host)}>
            <Folder size={16} />
          </ToolButton>
        )}
        <ToolButton
          label={snippetsOpen ? t("terminal.hideSnippets") : t("terminal.showSnippets")}
          pressed={snippetsOpen}
          onClick={() => setSnippetsOpen(!snippetsOpen)}
        >
          <Braces size={16} />
        </ToolButton>
        <PaletteButton />
      </TitleTools>

      {(waiting || retrying) && tab.lostAt !== null && (
        <div role="status" className="banner">
          <TriangleAlert size={16} className="text-warn" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] leading-[18px]">
              <strong className="font-semibold">
                {t("terminal.lost.title", { host: title, ago: formatSeconds(now - tab.lostAt) })}
              </strong>{" "}
              {waiting && due !== null
                ? t("terminal.lost.tryingIn", {
                    after: formatSeconds(Math.max(1000, due - now)),
                    attempt: tab.retries + 1,
                    count: delays.length,
                  })
                : delays.length > 0
                  ? t("terminal.lost.reconnectingAttempt", { attempt: tab.retries, count: delays.length })
                  : t("terminal.lost.reconnecting")}
            </p>
            <p className="text-[11px] leading-[15px] text-ink2">{t("terminal.lost.note")}</p>
          </div>
          <Button size="sm" disabled={retrying} onClick={() => reconnect(tab.id)}>
            {t("terminal.reconnectNow")}
          </Button>
          <Button size="sm" onClick={() => closeTab(tab.id)}>
            {t("terminal.closeSession")}
          </Button>
        </div>
      )}

      {ended && (
        <div role="status" className="banner">
          <TriangleAlert size={16} className={tab.status === "failed" ? "text-bad" : "text-warn"} />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] leading-[18px] font-semibold">
              {tab.status === "failed"
                ? remote
                  ? t("terminal.ended.notConnected", { host: title })
                  : t("terminal.ended.notStarted")
                : remote
                  ? t("terminal.ended.sessionEnded", { host: title })
                  : t("terminal.ended.shellEnded")}
            </p>
            {tab.note && <p className="selectable text-[11px] leading-[14px] break-words text-ink2">{tab.note}</p>}
          </div>
          {/* A connection that failed is tried again (ui-rules §11); one that ended is reconnected. */}
          <Button size="sm" onClick={() => reconnect(tab.id)}>
            {!remote ? t("terminal.ended.restart") : tab.status === "failed" ? t("common.tryAgain") : t("terminal.ended.reconnect")}
          </Button>
          {endedActions.map((offered) => (
            <Button key={offered.action} size="sm" onClick={offered.run}>
              {offered.label}
            </Button>
          ))}
          <Button size="sm" onClick={() => closeTab(tab.id)}>
            {t("terminal.ended.closeTab")}
          </Button>
        </div>
      )}

      {/* While the snippets come or go the screen keeps its size, cut off or with room to spare, and fits once they are in place. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="relative min-w-0 flex-1 overflow-hidden bg-term" style={ground ? { background: ground } : undefined}>
          {/* While the connection is being made there is nothing to show but a cursor. */}
          {/* Output from before a lost connection stays, dimmed, until a shell is back. */}
          <div className={cx("h-full transition-opacity", (connecting || stopped) && "invisible", lost && "opacity-[0.62]")}>
            <Screen
              tab={tab}
              active={active}
              control={control}
              onSize={setSize}
              onFindResults={setResults}
              onPasteLines={(text, lines) => setPasting({ text, lines })}
              onConnectEvent={onConnectEvent}
              onConnectFailed={onConnectFailed}
            />
          </div>

          {finding && !connecting && !stopped && (
            <FindBar
              field={findField}
              query={query}
              options={findOptions}
              results={results}
              invalid={invalid}
              onQuery={(text) => {
                setQuery(text);
                find(text, findOptions, "here");
              }}
              onOptions={(options) => {
                setFindOptions(options);
                find(query, options, "here");
              }}
              onStep={(step) => find(query, findOptions, step)}
              onClose={closeFind}
            />
          )}

          {(connecting || stopped) && (
            <div className="absolute inset-0">
              <ConnectProgress
                host={title}
                color={tab.color}
                target={target}
                connecting={current.connecting}
                error={stopped ? (current.error ?? { code: "invalid", args: {}, message: tab.note ?? "" }) : null}
                active={active}
                onCancel={() => closeTab(tab.id)}
                onTryAgain={() => reconnect(tab.id)}
                onEditHost={host ? () => setEditing(true) : undefined}
                onShowKnownHosts={showInKnownHosts}
                onClose={() => closeTab(tab.id)}
              />
            </div>
          )}
        </div>

        {snippetsOpen && (
          <SnippetPanel
            tabId={tab.id}
            enabled={tab.status === "open"}
            onSend={(text) => {
              control.current?.send(text);
              control.current?.focus();
            }}
          />
        )}
      </div>

      {pasting && (
        <PasteSheet
          lines={pasting.lines}
          target={remote ? title : t("terminal.paste.thisShell")}
          onPaste={() => control.current?.paste(pasting.text)}
          onClose={() => {
            setPasting(null);
            control.current?.focus();
          }}
        />
      )}

      {editing && host && (
        <HostEditor
          host={host}
          onSaved={(saved) => updateTerminal(tab.id, { title: saved.label, target: hostTarget(saved), color: hostColor(saved) })}
          onDelete={(doomed) => setDeleting(doomed)}
          onClose={() => setEditing(false)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("hosts.delete.title", { name: deleting.label })}
          confirm={t("hosts.delete.confirm")}
          onConfirm={() =>
            mutate(async () => {
              await api.hostDelete(deleting.id);
              closeTab(tab.id);
            })
          }
          onClose={() => setDeleting(null)}
        >
          {t("hosts.delete.text")}
        </Confirm>
      )}

      <StatusBar
        left={[
          <StatusItem className={state.tone === "warn" ? "text-warn" : state.tone === "bad" ? "text-bad" : undefined}>
            {/* A connection that went away by itself pulses the lamp once; closing, or a first connection that fails, does not. */}
            <Lamp tone={state.tone} hollow={state.hollow} pulse={tab.lostAt} />
            <span>{t(`terminal.state.${remote ? state.word : tab.status === "open" ? "running" : state.word}`)}</span>
          </StatusItem>,
          ...(remote && host
            ? [
                // Long names end in an ellipsis; the title bar and the host's inspector have them whole.
                <StatusItem className="selectable font-mono">
                  <span className="truncate">{`${host.username}@${title}`}</span>
                </StatusItem>,
                <StatusItem className="selectable font-mono text-ink3">
                  <span className="truncate">
                    {jump ? t("terminal.addressVia", { address: hostAddress(host), host: jump.label }) : hostAddress(host)}
                  </span>
                </StatusItem>,
              ]
            : [
                <StatusItem className="selectable font-mono">
                  {remote ? tab.target : mac ? t("terminal.shellOnMac") : t("terminal.shellOnComputer")}
                </StatusItem>,
              ]),
        ]}
        right={
          position !== null
            ? [<StatusItem>{position}</StatusItem>]
            : [
                remote && <Liveness heard={heard} open={tab.status === "open"} lost={waiting || retrying} lostAt={tab.lostAt} now={now} />,
                size && (
                  <StatusItem className="font-mono">
                    {size.cols} × {size.rows}
                  </StatusItem>
                ),
                <StatusItem className="font-mono">xterm-256color</StatusItem>,
                <StatusItem className="font-mono">UTF-8</StatusItem>,
              ]
        }
      />
    </>
  );
}

/**
 * How quickly the server answers keep-alives: "24 ms" while it does, "No
 * reply for 12 s" while one goes unanswered or the connection is lost.
 */
function Liveness({
  heard,
  open,
  lost,
  lostAt,
  now,
}: {
  heard: { ms: number | null; at: number | null; silent: number | null };
  open: boolean;
  lost: boolean;
  lostAt: number | null;
  now: number;
}) {
  const { t } = useTranslation();
  // Silent since the last answer, or since the loss was noticed if nothing was ever heard.
  const since = lost ? (heard.at ?? lostAt) : null;
  const silent = lost && since !== null ? now - since : open && heard.silent !== null ? heard.silent * 1000 : null;
  if (silent !== null) {
    return (
      <StatusItem className="text-warn">
        <Activity size={11} style={{ strokeWidth: 2 }} />
        <span>{t("terminal.noReply", { after: formatSeconds(silent) })}</span>
      </StatusItem>
    );
  }
  if (!open || heard.ms === null) return null;
  return (
    <StatusItem>
      <Activity size={11} style={{ strokeWidth: 2 }} aria-label={t("terminal.latency")} />
      <span title={t("terminal.latency")}>{t("connect.detail.ms", { ms: heard.ms })}</span>
    </StatusItem>
  );
}

/**
 * Snippets beside the terminal: run one in the session of tab `tabId`
 * without leaving it. A run goes the one way every run goes
 * (`startSnippet`), so a snippet marked so asks first and the run is noted;
 * `onSend` only pastes. It slides in from the right edge as the tab's pane
 * (`snippetsPaneOf`).
 */
export function SnippetPanel({
  tabId,
  enabled,
  onSend,
}: {
  tabId: string;
  enabled: boolean;
  onSend(text: string): void;
}) {
  const aside = useRef<HTMLElement>(null);
  usePaneSlide(aside, snippetsPaneOf(tabId), "right");
  const snippets = useStore((s) => s.vault.snippets);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Id | null>(null);
  const [adding, setAdding] = useState(false);
  const { t } = useTranslation();

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return [...snippets]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((s) => !needle || s.name.toLowerCase().includes(needle) || s.script.toLowerCase().includes(needle));
  }, [snippets, filter]);
  const snippet = shown.find((s) => s.id === selected) ?? null;

  const run = (target: Snippet) => enabled && startSnippet(target, { kind: "session", tabId });
  const paste = (target: Snippet) => enabled && onSend(asTyped(target.script, false));

  return (
    <aside ref={aside} aria-label={t("snippets.title")} className="flex w-[282px] flex-none flex-col border-l border-edge bg-panel">
      <div className="bar flex h-7 flex-none items-center gap-2 pr-0.5 pl-2.5 text-[12px]">
        <h2 className="font-semibold">{t("snippets.title")}</h2>
        <span className="tnum text-[11px] text-ink3">{snippets.length}</span>
        <span className="flex-1" />
        <ToolButton label={t("snippets.addLabel")} onClick={() => setAdding(true)}>
          <Plus size={14} style={{ strokeWidth: 1.9 }} />
        </ToolButton>
      </div>

      {snippets.length === 0 ? (
        <div className="flex flex-1 flex-col items-start gap-3 p-3.5">
          <p className="text-[12px] leading-4 text-ink2">{t("terminal.snippets.empty")}</p>
          <Button size="sm" onClick={() => setAdding(true)}>
            {t("snippets.newSnippet")}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex-none p-1.5">
            <TextField
              value={filter}
              placeholder={t("terminal.snippets.filter")}
              aria-label={t("terminal.snippets.filterLabel")}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
          <div
            role="listbox"
            aria-label={t("snippets.title")}
            tabIndex={0}
            className="list min-h-0 flex-1 overflow-y-auto border-t border-edge outline-none"
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              const at = shown.findIndex((s) => s.id === selected);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next = Math.max(0, Math.min(shown.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
                if (shown[next]) setSelected(shown[next].id);
              } else if (event.key === "Enter" && snippet) {
                event.preventDefault();
                run(snippet);
              }
            }}
          >
            {shown.map((s) => (
              <div
                key={s.id}
                role="option"
                aria-selected={s.id === selected}
                title={t("terminal.snippets.doubleClick")}
                className="tr !h-[42px] flex-col !items-stretch justify-center gap-px border-b border-edge"
                onMouseDown={() => setSelected(s.id)}
                onDoubleClick={() => run(s)}
              >
                <span className="text-[13px] leading-4 font-medium">{s.name}</span>
                <span className="r3 font-mono text-[11px] leading-[14px]">{firstLine(s.script)}</span>
              </div>
            ))}
            {shown.length === 0 && <p className="p-3.5 text-[12px] leading-4 text-ink3">{t("snippets.noMatch", { query: filter.trim() })}</p>}
          </div>
          <div className="bar-foot flex h-9 flex-none items-center gap-2 pr-2 pl-2.5">
            <span className="min-w-0 flex-1 truncate text-[11px] text-ink2">
              {snippet ? snippet.name : enabled ? t("terminal.snippets.select") : t("terminal.snippets.notOpen")}
            </span>
            <Button size="sm" disabled={!snippet || !enabled} onClick={() => snippet && paste(snippet)}>
              {t("palette.paste")}
            </Button>
            <Button size="sm" kind="primary" disabled={!snippet || !enabled} onClick={() => snippet && run(snippet)}>
              {t("snippets.run.run")}
            </Button>
          </div>
        </>
      )}

      {adding && <SnippetSheet snippet={null} onSaved={(saved) => setSelected(saved.id)} onClose={() => setAdding(false)} />}
    </aside>
  );
}

/** Find in the output: a bar floating over the top right of the terminal. */
function FindBar({
  field,
  query,
  options,
  results,
  invalid,
  onQuery,
  onOptions,
  onStep,
  onClose,
}: {
  field: RefObject<HTMLInputElement | null>;
  query: string;
  options: FindOptions;
  results: FindResults | null;
  invalid: boolean;
  onQuery(query: string): void;
  onOptions(options: FindOptions): void;
  onStep(step: FindStep): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  // Closed, it rises 8 px and fades out in 130 ms; the keyboard is already back in the terminal.
  const bar = useRef<HTMLDivElement>(null);
  useLeaveAsGhost(bar, FIND_LEAVE_MS);
  // The keyboard moves into the field before the next keystroke can reach the shell.
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [field]);

  const found = !invalid && results !== null && results.count > 0;
  const count = !query
    ? ""
    : invalid
      ? t("terminal.find.invalid")
      : !results || results.count === 0
        ? t("terminal.find.none")
        : results.index < 0
          ? results.count >= FIND_LIMIT
            ? t("terminal.find.atLeast", { count: FIND_LIMIT })
            : t("terminal.find.matches", { count: results.count })
          : t("terminal.find.indexOf", { index: results.index + 1, count: results.count });

  return (
    <div
      ref={bar}
      role="search"
      className="findbar"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <Search size={14} className="flex-none text-ink3" style={{ strokeWidth: 2 }} />
      <TextField
        ref={field}
        mono
        value={query}
        aria-label={t("terminal.find.label")}
        aria-invalid={invalid || undefined}
        className="!w-[180px]"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          onStep(event.shiftKey ? "previous" : "next");
        }}
      />
      <span
        role="status"
        className={cx("min-w-[52px] text-center text-[11px] whitespace-nowrap tnum", invalid ? "text-bad" : "text-ink2")}
      >
        {count}
      </span>
      <ToolButton
        label={t("terminal.find.matchCase")}
        pressed={options.caseSensitive}
        className="!w-[26px] font-mono text-[12px]"
        onClick={() => onOptions({ ...options, caseSensitive: !options.caseSensitive })}
      >
        Aa
      </ToolButton>
      <ToolButton
        label={t("terminal.find.regex")}
        pressed={options.regex}
        className="!w-[26px] font-mono text-[12px]"
        onClick={() => onOptions({ ...options, regex: !options.regex })}
      >
        .*
      </ToolButton>
      <span aria-hidden="true" className="h-4 w-px flex-none bg-white/12" />
      <ToolButton label={t("terminal.find.previous")} className="!w-[26px]" disabled={!found} onClick={() => onStep("previous")}>
        <ArrowUp size={14} />
      </ToolButton>
      <ToolButton label={t("terminal.find.next")} className="!w-[26px]" disabled={!found} onClick={() => onStep("next")}>
        <ArrowDown size={14} />
      </ToolButton>
      <ToolButton label={t("terminal.find.close")} className="!w-[26px]" onClick={onClose}>
        <X size={14} />
      </ToolButton>
    </div>
  );
}

/**
 * Asks before several lines go into a shell that would run each one as it
 * arrives. Shells that asked for bracketed paste take a paste as text, and
 * are not asked about.
 */
function PasteSheet({
  lines,
  target,
  onPaste,
  onClose,
}: {
  lines: string[];
  target: string;
  onPaste(): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const shown = lines.slice(0, PASTE_PREVIEW_LINES);
  const more = lines.length - shown.length;
  const digits = String(shown.length).length;
  // Turning the question off takes effect with the paste; Cancel leaves it on.
  const [ask, setAsk] = useState(true);
  const paste = () => {
    if (!ask) {
      void useStore
        .getState()
        .saveSettings((settings) => ({ ...settings, terminal: { ...settings.terminal, askBeforeMultilinePaste: false } }));
    }
    onPaste();
    onClose();
  };

  return (
    <Sheet label={t("terminal.paste.label", { count: lines.length })} width={620} onClose={onClose} onSubmit={paste}>
      <SheetQuestion
        icon={<TriangleAlert size={30} className="text-warn" style={{ strokeWidth: 1.6 }} />}
        title={t("terminal.paste.title", { count: lines.length, target })}
      >
        <Para>{t("terminal.paste.text")}</Para>
      </SheetQuestion>
      <div className="min-h-0 overflow-y-auto pr-6 pb-5 pl-[68px]">
        <ol
          aria-label={t("terminal.paste.lines")}
          className="selectable rounded-[5px] bg-well px-2.5 py-[7px] font-mono text-[12px] leading-[19px] shadow-[var(--sunk)]"
        >
          {shown.map((line, index) => (
            <li key={index} className="flex gap-3">
              <span className="flex-none text-right text-ink3 tnum" style={{ width: `${digits}ch` }}>
                {index + 1}
              </span>
              <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{line || " "}</span>
            </li>
          ))}
        </ol>
        {more > 0 && (
          <p className="mt-1.5 text-[12px] leading-4 text-ink3">
            {t("terminal.paste.more", { count: more })}
          </p>
        )}
      </div>
      <SheetFooter danger={<Checkbox label={t("settings.terminal.askBeforePaste")} checked={ask} onChange={setAsk} />}>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("terminal.paste.confirm", { count: lines.length })}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function firstLine(script: string): string {
  return script.trim().split("\n", 1)[0];
}
