// One session of a terminal tab: its screen, and around it what only this
// session has to say. In a split tab it has a header of its own, and a
// connection that drops or ends here says so here, not in the other panes.

import { Box, Radio, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { type ConnectEvent, type CoreError, type Host, api } from "../../lib/api";
import { hostColor } from "../../lib/colors";
import { type Connecting, NOT_STARTED, applyConnectEvent, positionText } from "../../lib/connectProgress";
import { offeredActions } from "../../lib/errors";
import { lostNote } from "../../lib/persistent";
import { formatSeconds, hostTarget } from "../../lib/format";
import { punctuation, t } from "../../lib/i18n";
import { plannedSteps } from "../../lib/lastTabs";
import { onThisMachine, useOs } from "../../lib/platform";
import { type TerminalPane, allPanes, mutate, notifyError, paneTitle, reconnectDelays, showInKnownHosts, unsavedHost, useStore } from "../../lib/store";
import { chosenTheme, terminalColours, terminalGround } from "../../lib/terminalLook";
import { useTheme } from "../../lib/theme";
import { HostEditor } from "../../views/HostEditor";
import { ConnectProgress } from "../ConnectProgress";
import { Button, Confirm, HostMark, ToolButton, cx } from "../ui";
import { type FindResults, Screen, type ScreenControl, clock } from "./Screen";
import { ProgramIcon, nameLines, useLocalBranch, usePaneName } from "./paneName";
import { type Heard, NOTHING_HEARD, sessionState } from "./session";

/** What a pane tells its tab for the title and status bars. */
export interface PaneReport {
  size: { cols: number; rows: number } | null;
  heard: Heard;
  /** Where a first connection is, or stopped: "Step 3 of 5". `null` once it is up. */
  position: string | null;
}

/** A clock that ticks every second while `running`. */
export function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

export function SessionPane({
  pane,
  split,
  focused,
  active,
  control,
  receiving,
  findBar,
  onReport,
  onPaste,
  onTyped,
  onFindResults,
  onMenu,
  touch = false,
}: {
  pane: TerminalPane;
  /** Whether the tab has other panes: then this one has a header. */
  split: boolean;
  /** Whether it is the pane with the keyboard. */
  focused: boolean;
  /** Whether its tab is the one in front. */
  active: boolean;
  control: RefObject<ScreenControl | null>;
  /** While typing goes to several panes: whether it goes to this one, and the way to change that. */
  receiving: { member: boolean; toggle(): void } | null;
  /** The find bar, over the pane with the keyboard. */
  findBar: ReactNode;
  onReport(report: PaneReport): void;
  /** See `Screen`: a paste, before it reaches the shell; true when it was taken care of. */
  onPaste(text: string, lines: string[]): boolean;
  /** What is typed here, when it goes to several panes. */
  onTyped?(data: string): void;
  onFindResults(results: FindResults): void;
  /** The terminal's context menu is asked for, at the pointer. */
  onMenu?(at: { x: number; y: number }): void;
  /** On a tablet: the head and what is in it are a finger tall (docs/ui-rules.md, section 13). */
  touch?: boolean;
}) {
  const host = useStore((s) => s.vault.hosts.find((h) => h.id === pane.hostId));
  const jump = useStore((s) => s.vault.hosts.find((h) => h.id === host?.jumpHostId));
  const closePane = useStore((s) => s.closePane);
  const requestClosePane = useStore((s) => s.requestClosePane);
  const release = useStore((s) => s.release);
  const vault = useStore((s) => s.vault);
  const focusPane = useStore((s) => s.focusPane);
  const reconnect = useStore((s) => s.reconnect);
  const os = useOs();
  const profile = useStore((s) => (pane.hostId ? undefined : s.environments?.profiles.find((p) => p.id === pane.profileId)));
  const scheme = useTheme((s) => s.scheme);
  const look = useStore(s=>s.settings.terminal);
  const ground = terminalGround(terminalColours(chosenTheme(look,pane.hostId,pane.profileId),scheme,look.themes),scheme);
  const delays = reconnectDelays(useStore((s) => s.settings));
  const { t } = useTranslation();

  const [size, setSize] = useState<{ cols: number; rows: number } | null>(null);
  const [heard, setHeard] = useState<Heard>(NOTHING_HEARD);
  const [editing, setEditing] = useState(false);
  const [savingHost, setSavingHost] = useState(false);
  const [deleting, setDeleting] = useState<Host | null>(null);

  // The steps of the attempt the pane is on, and why it stopped if it did.
  const [attempt, setAttempt] = useState<{ number: number; connecting: Connecting; error: CoreError | null }>({
    number: pane.attempt,
    connecting: NOT_STARTED,
    error: null,
  });
  const current = attempt.number === pane.attempt ? attempt : { connecting: NOT_STARTED, error: null };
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

  const title = paneTitle(pane);
  // What runs in it and where, for the pane's head (and the tab's name, the title and status bars).
  const name = usePaneName(pane);
  useLocalBranch(pane);
  const where = [name.program, name.folder, name.branch].filter(Boolean).join(" · ");
  const state = sessionState(pane, delays);
  const { remote, connecting, stopped, lost, waiting, retrying, ended, due } = state;
  const position = connecting || stopped ? positionText(current.connecting.steps, stopped) : null;
  // While connecting, the progress says which way the connection goes.
  const target = (connecting || stopped) && jump ? t("connect.targetVia", { target: pane.target, host: jump.label }) : pane.target;
  // Besides trying again, what the reason it stopped asks for: the host's settings, its saved key.
  const endedActions =
    ended && pane.status === "failed" && current.error
      ? offeredActions(current.error, { editHost: host ? () => setEditing(true) : undefined, showInKnownHosts })
      : [];

  // A container that stopped under the shell, or was not running: Elti does not start it by itself.
  const box = ended && pane.status === "failed" ? containerEnd(current.error) : null;
  const [starting, setStarting] = useState(false);
  const startAndReopen = () => {
    if (!pane.profileId) return;
    setStarting(true);
    api
      .containerStart(pane.profileId)
      .then(() => reconnect(pane.id))
      .catch((error) => notifyError(error))
      .finally(() => setStarting(false));
  };
  const inContainer = profile?.group === "container" ? profile : null;

  // The tab hears what it shows in its bars.
  useEffect(() => onReport({ size, heard, position }), [size, heard, position]); // eslint-disable-line react-hooks/exhaustive-deps

  // A keep-alive that went unanswered before the connection came back says nothing now.
  useEffect(() => {
    if (pane.status === "open") setHeard((last) => (last.silent === null ? last : { ...last, silent: null }));
  }, [pane.status]);

  // A clock for the banner's countdown, ticking only while there is one.
  const now = useClock(waiting || retrying);

  // The next attempt, when its time comes.
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => reconnect(pane.id), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due, reconnect, pane.id]);

  // Whether what is typed reaches this pane: the one with the keyboard, or one typing goes to as well.
  const quiet = split && !focused && !receiving?.member;

  return (
    <section
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      // A click anywhere in the pane gives it the keyboard; on its screen, the screen takes it itself.
      onMouseDown={() => focused || focusPane(pane.id)}
    >
      {split && (
        <div className={cx("pane-head flex flex-none items-center gap-2 pl-2.5", touch ? "h-11 text-[13px]" : "h-6 pr-2 text-[12px]", focused && "pane-head-focused")}>
          {pane.color ? (
            <HostMark color={pane.color} size={9} />
          ) : name.kind ? (
            <ProgramIcon kind={name.kind} size={12} className="text-ink3" />
          ) : inContainer ? (
            <Box size={12} className="flex-none text-ink3" />
          ) : (
            <SquareTerminal size={12} className="flex-none text-ink3" />
          )}
          <span className={cx("max-w-[40%] truncate font-semibold", focused ? "text-ink" : "text-ink2")}>{title}</span>
          {/* The user's own (an address, a folder, an image): it ends in an ellipsis in a narrow pane. */}
          <span data-clip className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink3" title={where ? nameLines(name, pane.target || title) : undefined}>
            {where ||
              (inContainer
                ? [inContainer.program, inContainer.container?.current?.image, inContainer.groupLabel].filter(Boolean).join(" · ")
                : pane.target || onThisMachine(os, { mac: t("terminal.shellOnMac"), windows: t("terminal.shellOnPc"), other: t("terminal.shellOnComputer") }))}
          </span>
          {inContainer?.container?.root && <span className="flex-none text-[11px] text-ink3">{t("terminal.container.asRoot")}</span>}
          {receiving && (
            <button
              type="button"
              aria-pressed={receiving.member}
              title={receiving.member ? t("terminal.split.stopReceiving", { host: title }) : t("terminal.split.receiveToo", { host: title })}
              className={cx(
                "flex flex-none items-center gap-[5px] rounded-[4px] text-[11px] font-semibold whitespace-nowrap",
                touch && "h-11 min-w-11 justify-center",
                receiving.member ? (pane.status === "open" ? "text-warn" : "text-ink3") : "text-ink3 hover:text-ink2",
              )}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={receiving.toggle}
            >
              <Radio size={13} style={{ strokeWidth: 1.9 }} />
              {/* Out of the group only the icon is left, to bring the pane back in. */}
              <span className={cx(!receiving.member && "sr-only")}>{t("terminal.split.receives")}</span>
            </button>
          )}
          <ToolButton
            label={t("terminal.split.closePane", { host: title })}
            className={touch ? "!size-11" : "!h-[18px] !w-[22px]"}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => requestClosePane(pane.id)}
          >
            <X size={touch ? 16 : 12} />
          </ToolButton>
        </div>
      )}

      {(waiting || retrying) && pane.lostAt !== null && (
        <div role="status" className="banner">
          <TriangleAlert size={16} className="text-warn" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] leading-[18px]">
              <strong className="font-semibold">{t("terminal.lost.title", { host: title, ago: formatSeconds(now - pane.lostAt) })}</strong>
              {punctuation().gap}
              {waiting && due !== null
                ? t("terminal.lost.tryingIn", {
                    after: formatSeconds(Math.max(1000, due - now)),
                    attempt: pane.retries + 1,
                    count: delays.length,
                  })
                : delays.length > 0
                  ? t("terminal.lost.reconnectingAttempt", { attempt: pane.retries, count: delays.length })
                  : t("terminal.lost.reconnecting")}
            </p>
            <p className="text-[11px] leading-[15px] text-ink2">{lostNote(pane, vault.hosts.find((h) => h.id === pane.hostId))}</p>
          </div>
          <Button size="sm" disabled={retrying} onClick={() => reconnect(pane.id)}>
            {t("terminal.reconnectNow")}
          </Button>
          <Button size="sm" onClick={() => closePane(pane.id)}>
            {t("terminal.closeSession")}
          </Button>
        </div>
      )}

      {box && (
        <div role="status" className="banner">
          <TriangleAlert size={16} className="text-warn" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] leading-[18px]">
              <strong className="font-semibold">{box.title}</strong>
              {box.why && <> {box.why}</>}
            </p>
            <p className="text-[11px] leading-[15px] text-ink2">{box.note}</p>
          </div>
          {box.start && (
            <Button size="sm" disabled={starting || !pane.profileId} onClick={startAndReopen}>
              {t("terminal.container.startAndReopen")}
            </Button>
          )}
          {box.reopen && (
            <Button size="sm" onClick={() => reconnect(pane.id)}>
              {t("terminal.container.reopen")}
            </Button>
          )}
          <Button size="sm" onClick={() => closePane(pane.id)}>
            {split ? t("terminal.split.closePaneButton") : t("terminal.ended.closeTab")}
          </Button>
        </div>
      )}

      {ended && !box && (
        <div role="status" className="banner">
          <TriangleAlert size={16} className={pane.status === "failed" ? "text-bad" : "text-warn"} />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] leading-[18px] font-semibold">
              {pane.status === "failed"
                ? remote
                  ? t("terminal.ended.notConnected", { host: title })
                  : t("terminal.ended.notStarted")
                : remote
                  ? t("terminal.ended.sessionEnded", { host: title })
                  : t("terminal.ended.shellEnded")}
            </p>
            {pane.note && <p className="selectable text-[11px] leading-[14px] break-words text-ink2">{pane.note}</p>}
          </div>
          {/* A connection that failed is tried again (ui-rules §11); one that ended is reconnected, or reopened when the
              server ended it without an exit code on a connection that held. */}
          <Button size="sm" onClick={() => reconnect(pane.id)}>
            {!remote
              ? t("terminal.ended.restart")
              : pane.status === "failed"
                ? t("common.tryAgain")
                : pane.withoutStatus
                  ? t("terminal.ended.reopen")
                  : t("terminal.ended.reconnect")}
          </Button>
          {endedActions.map((offered) => (
            <Button key={offered.action} size="sm" onClick={offered.run}>
              {offered.label}
            </Button>
          ))}
          <Button size="sm" onClick={() => closePane(pane.id)}>
            {split ? t("terminal.split.closePaneButton") : t("terminal.ended.closeTab")}
          </Button>
        </div>
      )}

      {unsavedHost(pane) && (
        <div className="bar flex flex-none items-center justify-between gap-2 px-3 py-1 text-[12px] text-ink2">
          <span>{t("terminal.quick.hostUnsaved")}</span>
          <Button size="sm" onClick={() => setSavingHost(true)}>{t("terminal.quick.saveHost")}</Button>
        </div>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden bg-term" style={ground ? { background: ground } : undefined}>
        {/* A pane your typing does not reach is a shade dimmer; the change is instant, like the switch. */}
        <div className={cx("h-full", quiet && "opacity-90")}>
          {/* While the connection is being made there is nothing to show but a cursor. */}
          {/* Output from before a lost connection stays, dimmed, until a shell is back. */}
          <div
            className={cx("h-full transition-opacity", (connecting || stopped) && "invisible", lost && "opacity-[0.62]")}
            onContextMenu={
              onMenu &&
              ((event) => {
                // The system's menu is kept away either way. A program that asked for the
                // mouse gets the click itself; with Shift held, as for selecting there, the menu opens.
                event.preventDefault();
                if (control.current?.mouseTracking && !event.shiftKey) return;
                focusPane(pane.id);
                onMenu({ x: event.clientX, y: event.clientY });
              })
            }
          >
            <Screen
              pane={pane}
              active={active && focused}
              control={control}
              onSize={setSize}
              onFindResults={onFindResults}
              onPaste={onPaste}
              onTyped={onTyped}
              onFocus={() => focusPane(pane.id)}
              onConnectEvent={onConnectEvent}
              onConnectFailed={onConnectFailed}
            />
          </div>
        </div>

        {!connecting && !stopped && findBar}

        {(connecting || stopped) && (
          <div className="absolute inset-0">
            <ConnectProgress
              host={title}
              color={pane.color}
              target={target}
              connecting={pane.held && host ? { steps: plannedSteps(host, vault), log: [] } : current.connecting}
              error={stopped ? (current.error ?? { code: "invalid", args: {}, message: pane.note ?? "" }) : null}
              active={active && focused}
              onCancel={() => closePane(pane.id)}
              onTryAgain={() => reconnect(pane.id)}
              onConnect={pane.held ? () => release(pane.id) : undefined}
              onEditHost={host ? () => setEditing(true) : undefined}
              onShowKnownHosts={showInKnownHosts}
              onClose={() => closePane(pane.id)}
            />
          </div>
        )}
      </div>

      {savingHost && pane.quickTarget && unsavedHost(pane) && (
        <HostEditor
          host={null}
          quickTarget={pane.quickTarget}
          onSaved={(saved) => useStore.getState().updateTerminal(pane.id, {
            hostId: saved.id, title: saved.label, target: hostTarget(saved), color: hostColor(saved),
          })}
          onClose={() => setSavingHost(false)}
        />
      )}
      {editing && host && (
        <HostEditor
          host={host}
          onSaved={(saved) => {
            // Every session on the host takes its new name, address and colour.
            const { tabs, updateTerminal } = useStore.getState();
            for (const other of allPanes(tabs)) {
              if (other.hostId === saved.id) updateTerminal(other.id, { title: saved.label, target: hostTarget(saved), color: hostColor(saved) });
            }
          }}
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
              closePane(pane.id);
            })
          }
          onClose={() => setDeleting(null)}
        >
          {t("hosts.delete.text")}
        </Confirm>
      )}
    </section>
  );
}

/** What the banner says of a container that went from under its shell, and whether Start and Reopen helps. */
function containerEnd(error: CoreError | null): { title: string; why: string | null; note: string; start: boolean; reopen?: boolean } | null {
  if (!error) return null;
  const name = error.args.name ?? "";
  // A virtual machine (Proxmox VM): its console ended, and it is called what it is.
  const vm = error.args.kind === "vm";
  if (error.code === "containerStopped") {
    const at = Number(error.args.at);
    const why = error.args.why;
    const time = clock(Number.isFinite(at) && at > 0 ? at : Date.now());
    return {
      title: vm ? t("terminal.vm.stoppedTitle", { name, time }) : t("terminal.container.stoppedTitle", { name, time }),
      why: why && error.args.code ? t(`terminal.container.why.${why}` as "terminal.container.why.failed", { code: error.args.code }) : null,
      note: vm ? t("terminal.vm.stoppedNote") : t("terminal.container.stoppedNote"),
      start: true,
    };
  }
  if (error.code === "containerNotRunning") {
    return { title: t("terminal.container.notRunningTitle", { name }), why: null, note: t("terminal.container.notRunningNote"), start: true };
  }
  if (error.code === "containerEngineLost") {
    // Docker Desktop or colima went away: the container may be there still, once it is back.
    const engine = error.args.engine ?? "";
    return {
      title: t("terminal.container.engineLostTitle", { name, engine }),
      why: null,
      note: t("terminal.container.engineLostNote", { engine }),
      start: false,
      reopen: true,
    };
  }
  if (error.code === "containerRemoved" || error.code === "containerGone") {
    return {
      title: vm ? t("terminal.vm.removedTitle", { name }) : t("terminal.container.removedTitle", { name }),
      why: null,
      note: vm ? t("terminal.vm.removedNote") : t("terminal.container.removedNote"),
      start: false,
    };
  }
  return null;
}
