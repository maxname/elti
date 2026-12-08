// A terminal tab: one session, or several side by side in panes, each an
// xterm.js screen wired to a shell in the core. The title bar says whose it
// is, the status bar how it is doing.

import { Activity, ArrowDown, ArrowUp, Box, Braces, Circle, Columns2, Folder, History, Laptop, Plus, Radio, Rows2, Search, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaletteButton, Title, TitleTools } from "../components/chrome";
import { ProfileMark } from "../components/ProfileMenu";
import { StatusBar, StatusItem, usePaneSlide, usePaneToggle } from "../components/panes";
import { AssistantButton } from "../components/terminal/Assistant";
import { type PaneDirection, layoutBoxes, paneShortcut, paneToward, stepPane } from "../components/terminal/layout";
import { FIND_LIMIT, type FindOptions, type FindResults, type FindStep, type ScreenControl, asTyped } from "../components/terminal/Screen";
import { type PaneReport, SessionPane, useClock } from "../components/terminal/SessionPane";
import { useContextMenu } from "../components/ContextMenu";
import { terminalActions, terminalMenu } from "../components/terminal/menu";
import { type Heard, NOTHING_HEARD, STATE, sessionState, tabLamp } from "../components/terminal/session";
import { PaneDividers } from "../components/terminal/PaneDividers";
import { BranchMark, ProgramIcon, usePaneName } from "../components/terminal/paneName";
import { SplitSheet } from "../components/terminal/SplitSheet";
import { pasteAction, typingTargets } from "../components/terminal/typing";
import {
  Button,
  Checkbox,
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
import { api, type CastMoment, type Id, type Snippet } from "../lib/api";
import { paneProfile, shortVersion } from "../lib/environments";
import { formatSeconds, hostAddress } from "../lib/format";
import { locale } from "../lib/i18n";
import { onThisMachine, useOs } from "../lib/platform";
import {
  type PaneLayout,
  type SplitDirection,
  type TerminalTab,
  focusedPane, notifyError,
  layoutOrder,
  paneTitle,
  panesInOrder,
  reconnectDelays,
  profileOf,
  useStore,
} from "../lib/store";
import { ariaShortcut, isShortcut } from "../lib/shortcuts";
import { startSnippet } from "../lib/snippetRun";
import { hasRecipe } from "../lib/snippetParameters";
import { onTerminalRequest } from "../lib/terminalRequests";
import { CastSheet } from "./CastSheet";
import { JournalPanel, journalPaneOf } from "./JournalPanel";
import { SnippetSheet } from "./SnippetsView";

/** The name of a tab's snippets pane: unique among the panes on screen (see usePaneToggle). */
function snippetsPaneOf(tabId: string): string {
  return `snippets:${tabId}`;
}

/** How long the find bar takes to go (--t-leave). */
const FIND_LEAVE_MS = 130;

/** How many of the lines the paste sheet shows. */
const PASTE_PREVIEW_LINES = 100;

/** What a screen not yet drawn (or gone) says it is, for a paste that would go to it. */
const NO_SCREEN = { open: false, bracketed: false };

/** As a CSS length, a fraction of the tab's room. */
function share(fraction: number): string {
  return `${fraction * 100}%`;
}

/**
 * The largest value `value` has had, so that a lamp pulses for a new drop
 * and not when an older one comes back into view.
 */
function useHighWater(value: number | null): number | null {
  const high = useRef<number | null>(null);
  if (value !== null && (high.current === null || value > high.current)) high.current = value;
  return high.current;
}

export function TerminalView({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const focused = focusedPane(tab);
  const name = usePaneName(focused);
  const [castOpen,setCastOpen]=useState(false);
  // The recording opened at a moment of the journal.
  const [castAt, setCastAt] = useState<CastMoment | null>(null);
  const recording=tab.panes.some(p=>p.status==="open" && p.recording);
  const host = useStore((s) => s.vault.hosts.find((h) => h.id === focused.hostId));
  const jump = useStore((s) => s.vault.hosts.find((h) => h.id === host?.jumpHostId));
  const openFiles = useStore((s) => s.openFiles);
  const splitPane = useStore((s) => s.splitPane);
  const focusPane = useStore((s) => s.focusPane);
  const setBroadcast = useStore((s) => s.setBroadcast);
  const os = useOs();
  const mac = os === "macos";
  const environments = useStore((s) => s.environments);
  const delays = reconnectDelays(useStore((s) => s.settings));
  const { t } = useTranslation();

  const split = tab.panes.length > 1;
  const ordered = panesInOrder(tab);

  // Each pane's screen, by the pane's id; the refs stay as long as the tab.
  const controls = useRef(new Map<string, RefObject<ScreenControl | null>>());
  const controlOf = (id: string) => {
    let control = controls.current.get(id);
    if (!control) {
      control = { current: null };
      controls.current.set(id, control);
    }
    return control;
  };
  const screenOf = (id: string) => controls.current.get(id)?.current ?? null;

  // What each pane has to say in the title and status bars.
  const [reports, setReports] = useState<Record<string, PaneReport>>({});
  const report = reports[focused.id] ?? { size: null, heard: NOTHING_HEARD, position: null };

  // A pane that closes is forgotten.
  const paneIds = tab.panes.map((pane) => pane.id).join(" ");
  useEffect(() => {
    const kept = new Set(paneIds.split(" "));
    for (const id of controls.current.keys()) if (!kept.has(id)) controls.current.delete(id);
    setReports((all) => (Object.keys(all).every((id) => kept.has(id)) ? all : Object.fromEntries(Object.entries(all).filter(([id]) => kept.has(id)))));
  }, [paneIds]);

  const [snippetsOpen, setSnippetsOpen] = useState(false);
  usePaneToggle(snippetsPaneOf(tab.id), snippetsOpen);
  // The journal and the snippets take the same place beside the terminal: one at a time.
  const [journalOpen, setJournalOpen] = useState(false);
  usePaneToggle(journalPaneOf(tab.id), journalOpen);
  const [splitting, setSplitting] = useState<SplitDirection | null>(null);
  const room = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<PaneLayout | null>(null);

  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [findOptions, setFindOptions] = useState<FindOptions>({ caseSensitive: false, regex: false });
  const [results, setResults] = useState<FindResults | null>(null);
  const [invalid, setInvalid] = useState(false);
  const findField = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState<{ text: string; lines: string[]; targets: string[] } | null>(null);

  const state = sessionState(focused, delays);
  const { remote, connecting, stopped, waiting, retrying } = state;
  // While connecting, the title says which way the connection goes.
  const target = (connecting || stopped) && jump ? t("connect.targetVia", { target: focused.target, host: jump.label }) : focused.target;
  // A clock for "No reply for 12 s" while the connection is lost.
  const now = useClock(!split && (waiting || retrying));
  const many = tabLamp(tab.panes, delays);
  const pulse = useHighWater(split ? many.pulse : focused.lostAt);

  // The latest of these, for listeners set up once.
  const latest = useRef({ tab, finding, query, findOptions });
  latest.current = { tab, finding, query, findOptions };

  const find = (text: string, options: FindOptions, step: FindStep) => {
    const screen = screenOf(latest.current.tab.focus);
    if (!text) {
      screen?.stopFinding();
      setResults(null);
      setInvalid(false);
      return;
    }
    const valid = screen?.find(text, options, step) ?? true;
    setInvalid(!valid);
    if (!valid) setResults(null);
  };
  const closeFind = () => {
    setFinding(false);
    screenOf(tab.focus)?.stopFinding();
    setResults(null);
    screenOf(tab.focus)?.focus();
  };

  // The find bar belongs to the pane with the keyboard: when the keyboard
  // moves to another pane, it goes, and its highlights with it.
  const lastFocus = useRef(tab.focus);
  useEffect(() => {
    if (lastFocus.current === tab.focus) return;
    screenOf(lastFocus.current)?.stopFinding();
    lastFocus.current = tab.focus;
    setFinding(false);
    setResults(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.focus]);

  // What is typed in a pane that typing goes to several panes from goes to each of them that is connected.
  const onTyped = (from: string, data: string) => {
    for (const id of typingTargets(latest.current.tab, from)) screenOf(id)?.send(data);
  };

  // A paste asks once for every pane it goes to, and goes into each the way that shell takes pastes.
  const onPaste = (from: string, text: string, lines: string[]) => {
    // A pane not connected takes nothing, and is not named in the question.
    const targets = typingTargets(latest.current.tab, from).filter((id) => id === from || screenOf(id)?.open);
    const ask = useStore.getState().settings.terminal.askBeforeMultilinePaste;
    const action = pasteAction(lines.length, targets.map((id) => screenOf(id) ?? NO_SCREEN), ask);
    if (action === "here") return false;
    if (action === "each") for (const id of targets) screenOf(id)?.paste(text);
    else setPasting({ text, lines, targets });
    return true;
  };

  /** Opens a new session beside the pane with the keyboard: on the same host, or asks which. */
  const splitHere = (direction: SplitDirection, ask: boolean) => {
    const pane = focusedPane(latest.current.tab);
    const on = useStore.getState().vault.hosts.find((h) => h.id === pane.hostId) ?? null;
    // A host deleted since cannot be connected to again: then it asks.
    if (ask || ((pane.hostId !== null || pane.quickTarget) && !on)) setSplitting(direction);
    else splitPane(pane.id, direction, on);
  };

  const moveFocus = (direction: PaneDirection | "next" | "previous") => {
    const now = latest.current.tab;
    const to =
      direction === "next" || direction === "previous"
        ? stepPane(now, now.focus, direction === "next" ? 1 : -1)
        : paneToward(layoutBoxes(now.layout), now.focus, direction);
    if (to) focusPane(to);
  };

  // The palette runs snippets and clears the screen of the session in front: the pane with the keyboard.
  useEffect(
    () =>
      onTerminalRequest((request) => {
        if (request.tabId !== tab.id) return;
        if (request.kind === "split") {
          splitHere(request.direction, false);
          return;
        }
        const screen = screenOf(latest.current.tab.focus);
        if (request.kind === "clear") screen?.clear();
        else screen?.send(asTyped(request.script, request.run));
        screen?.focus();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tab.id],
  );

  /** Opens the find bar over the pane with the keyboard: the find key, and Find… in the terminal's menu. */
  const openFind = () => {
    const now = latest.current;
    // An open bar takes the keyboard back; a new one takes it as it appears.
    if (findField.current) {
      findField.current.focus();
      findField.current.select();
    } else {
      setFinding(true);
    }
    if (now.query) find(now.query, now.findOptions, "here");
  };

  const menu = useContextMenu();
  /** The terminal's context menu, of the pane that was clicked (it has the keyboard by then). */
  const openMenu = (pane: TerminalTab["panes"][number], at: { x: number; y: number }) =>
    menu.open(t("contextMenu.terminal", { name: paneTitle(pane) }), at, terminalMenu(terminalActions(screenOf(pane.id), mac, openFind)));

  // Find: Cmd+F on a Mac and Ctrl+Shift+F elsewhere, where Ctrl+F belongs to
  // the shell. Cmd+G and F3 step to the next match, with Shift to the previous.
  // Splitting and moving between panes have keys of their own (`paneShortcut`).
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const mac = useStore.getState().info?.capabilities.os === "macos";
      // Under a sheet the keys are the sheet's.
      const sheet = document.querySelector('[role="dialog"][aria-modal]') !== null;
      const pane = sheet ? null : paneShortcut(event, mac);
      if (pane) {
        event.preventDefault();
        event.stopPropagation();
        if (pane === "splitRight" || pane === "splitDown") splitHere(pane === "splitRight" ? "right" : "down", false);
        else moveFocus(pane);
        return;
      }
      const open = isShortcut(event, "findInTerminal", mac);
      const again = isShortcut(event, "findNext", mac) || isShortcut(event, "findPrevious", mac);
      const now = latest.current;
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        openFind();
      } else if (again && now.finding && now.query) {
        event.preventDefault();
        event.stopPropagation();
        find(now.query, now.findOptions, event.shiftKey ? "previous" : "next");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const findBar = finding ? (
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
  ) : null;

  // Who typing goes to, while it goes to several panes: those of them that are connected.
  const receivers = tab.broadcast ? ordered.filter((pane) => tab.broadcast?.includes(pane.id) && pane.status === "open") : [];
  const listed = (names: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);
  // While a line between panes is dragged the panes follow it; the tab keeps the layout it is let go at.
  // A pane that came or went meanwhile makes the preview stale: the kept layout is drawn.
  const layout = preview && layoutOrder(preview).join(" ") === layoutOrder(tab.layout).join(" ") ? preview : tab.layout;
  const boxes = layoutBoxes(layout);
  const title = paneTitle(focused);
  // A local pane: the profile it runs. Any pane: the folder it is in, what runs there, the branch.
  const profile = remote ? null : profileOf(environments, paneProfile(focused, environments));
  const cwd = name.folder;
  const where = (first: string | null | undefined) => [name.program, first, name.branch].filter(Boolean).join(" · ") || undefined;
  // A shell whose container stopped under it has ended, not failed to connect.
  const boxEnded = profile?.group === "container" && focused.status === "failed" && profile.container?.current?.state !== "running";
  const lamp = boxEnded ? STATE.closed : state.lamp;

  return (
    <>
      <Title
        mark={
          focused.color ? (
            <HostMark color={focused.color} size={10} />
          ) : name.kind && !split ? (
            <ProgramIcon kind={name.kind} size={14} className="text-ink2" />
          ) : profile ? (
            <ProfileMark group={profile.group} size={14} />
          ) : (
            <SquareTerminal size={14} className="text-ink2" />
          )
        }
        detail={
          split
            ? t("terminal.split.panes", { count: tab.panes.length })
            : remote
              ? where(cwd ?? target)
              : profile?.group === "container"
                ? where(profile.container?.current?.image ?? cwd)
                : where(cwd)
        }
        mono={!split}
      >
        {title}
      </Title>
      {castOpen && <CastSheet pane={focused} size={report.size} moment={castAt} close={()=>{setCastOpen(false);setCastAt(null);}} />}
      <TitleTools>
        {host?.transport?.kind === "serial" && <ToolButton label={t("hostEditor.line.sendBreak")} disabled={!focused.sessionId || focused.status!=="open"} onClick={()=>{if(focused.sessionId)void api.terminalBreak(focused.sessionId).catch(e=>notifyError(e));}}><Activity size={16}/></ToolButton>}
        {host && (!host.transport || host.transport.kind==="ssh") && (
          <ToolButton label={t("terminal.browseFiles")} onClick={() => openFiles(host)}>
            <Folder size={16} />
          </ToolButton>
        )}
        <ToolButton label={t("terminal.split.right")} aria-keyshortcuts={ariaShortcut("splitRight", mac)} onClick={() => splitHere("right", true)}>
          <Columns2 size={16} />
        </ToolButton>
        <ToolButton label={t("terminal.split.down")} aria-keyshortcuts={ariaShortcut("splitDown", mac)} onClick={() => splitHere("down", true)}>
          <Rows2 size={16} />
        </ToolButton>
        {split && (
          <>
            <span aria-hidden className="h-4 w-px flex-none bg-sep" />
            <ToolButton
              label={t("terminal.split.broadcast")}
              pressed={tab.broadcast !== null}
              className={cx(tab.broadcast !== null && "!text-warn")}
              onClick={() => setBroadcast(tab.id, tab.broadcast ? null : layoutOrderOf(tab))}
            >
              <Radio size={16} />
            </ToolButton>
          </>
        )}
        <ToolButton
          label={snippetsOpen ? t("terminal.hideSnippets") : t("terminal.showSnippets")}
          pressed={snippetsOpen}
          onClick={() => {
            setSnippetsOpen(!snippetsOpen);
            setJournalOpen(false);
          }}
        >
          <Braces size={16} />
        </ToolButton>
        {(journalOpen || focused.quickTarget || (host && (!host.transport || host.transport.kind === "ssh"))) && (
          <ToolButton
            label={journalOpen ? t("terminal.journal.hide") : t("terminal.journal.show")}
            pressed={journalOpen}
            onClick={() => {
              setJournalOpen(!journalOpen);
              setSnippetsOpen(false);
            }}
          >
            <History size={16} />
          </ToolButton>
        )}
        <AssistantButton key={`${focused.id}:${focused.attempt}`} screen={() => screenOf(focused.id)} host={focused.hostId}
          note={focused.note} open={focused.status === "open"} active={active} />
        <ToolButton label={t("terminal.cast.title")} onClick={() => setCastOpen(true)}><Circle size={16} /></ToolButton>
        <PaletteButton />
      </TitleTools>

      {/* While the snippets come or go the screens keep their size, cut off or with room to spare, and fit once they are in place. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* The panes are drawn flat and placed by the layout, so that a split never draws a screen again. */}
        <div ref={room} className="relative min-w-0 flex-1 overflow-hidden">
          {split && <PaneDividers tabId={tab.id} layout={layout} panes={tab.panes} room={room} onPreview={setPreview} />}
          {tab.panes.map((pane) => {
            const box = boxes.get(pane.id);
            if (!box) return null;
            return (
              <div
                key={pane.id}
                className={cx("absolute box-border flex", box.left > 0 && "border-l border-edge", box.top > 0 && "border-t border-edge")}
                style={{ left: share(box.left), top: share(box.top), width: share(box.right - box.left), height: share(box.bottom - box.top) }}
              >
                <SessionPane
                  pane={pane}
                  split={split}
                  focused={pane.id === focused.id}
                  active={active}
                  control={controlOf(pane.id)}
                  receiving={
                    tab.broadcast
                      ? {
                          member: tab.broadcast.includes(pane.id),
                          toggle: () => {
                            const now = latest.current.tab.broadcast ?? [];
                            const next = now.includes(pane.id) ? now.filter((id) => id !== pane.id) : [...now, pane.id];
                            // The last pane out of the group turns sending to several off.
                            setBroadcast(tab.id, next.length > 0 ? next : null);
                          },
                        }
                      : null
                  }
                  findBar={pane.id === focused.id ? findBar : null}
                  onReport={(next) => setReports((all) => ({ ...all, [pane.id]: next }))}
                  onPaste={(text, lines) => onPaste(pane.id, text, lines)}
                  onTyped={tab.broadcast?.includes(pane.id) ? (data) => onTyped(pane.id, data) : undefined}
                  onFindResults={(next) => latest.current.tab.focus === pane.id && setResults(next)}
                  onMenu={(at) => openMenu(pane, at)}
                />
              </div>
            );
          })}
        </div>

        {snippetsOpen && (
          <SnippetPanel
            tabId={tab.id}
            enabled={focused.status === "open"}
            onSend={(text) => {
              screenOf(tab.focus)?.send(text);
              screenOf(tab.focus)?.focus();
            }}
          />
        )}
        {journalOpen && (
          <JournalPanel
            tabId={tab.id}
            pane={focused}
            onRun={(command) => {
              screenOf(focused.id)?.send(asTyped(command, true));
              screenOf(focused.id)?.focus();
            }}
            onOpenRecording={(moment) => {
              setCastAt(moment);
              setCastOpen(true);
            }}
          />
        )}
      </div>

      {menu.element}
      {pasting && (
        <PasteSheet
          lines={pasting.lines}
          target={
            pasting.targets.length > 1
              ? listed(ordered.filter((pane) => pasting.targets.includes(pane.id)).map(paneTitle))
              : remote
                ? title
                : t("terminal.paste.thisShell")
          }
          onPaste={() => {
            for (const id of pasting.targets) screenOf(id)?.paste(pasting.text);
          }}
          onClose={() => {
            setPasting(null);
            screenOf(latest.current.tab.focus)?.focus();
          }}
        />
      )}

      {splitting && (
        <SplitSheet
          direction={splitting}
          hostId={focused.hostId}
          onSplit={(on) => splitPane(focused.id, splitting, on)}
          onClose={() => {
            setSplitting(null);
            screenOf(latest.current.tab.focus)?.focus();
          }}
        />
      )}

      {split ? (
        <StatusBar
          left={[
            recording && <StatusItem className="text-bad">● {t("terminal.cast.active")}</StatusItem>,
            <StatusItem className={many.lamp.tone === "warn" ? "text-warn" : many.lamp.tone === "bad" ? "text-bad" : undefined}>
              <Lamp tone={many.lamp.tone} hollow={many.lamp.hollow} pulse={pulse} />
              <span>
                {many.connected === tab.panes.length
                  ? t("terminal.split.allConnected", { count: tab.panes.length })
                  : t("terminal.split.someConnected", { connected: many.connected, count: tab.panes.length })}
              </span>
            </StatusItem>,
            tab.broadcast && (
              <StatusItem className="text-warn">
                <Radio size={13} style={{ strokeWidth: 1.9 }} />
                <span className="truncate font-semibold">
                  {receivers.length > 0
                    ? t("terminal.split.typingGoesTo", { panes: listed(receivers.map(paneTitle)) })
                    : t("terminal.split.typingGoesNowhere")}
                </span>
                <Button size="xs" onClick={() => setBroadcast(tab.id, null)}>
                  {t("terminal.split.stop")}
                </Button>
              </StatusItem>
            ),
          ]}
          right={[
            <StatusItem className="selectable font-mono">
              <span data-clip className="truncate">{title}</span>
            </StatusItem>,
            report.position !== null ? (
              <StatusItem>{report.position}</StatusItem>
            ) : (
              report.size && (
                <StatusItem className="font-mono">
                  {report.size.cols} × {report.size.rows}
                </StatusItem>
              )
            ),
            <StatusItem>UTF-8</StatusItem>,
          ]}
        />
      ) : (
        <StatusBar
          left={[
            recording && <StatusItem className="text-bad">● {t("terminal.cast.active")}</StatusItem>,
            <StatusItem className={lamp.tone === "warn" ? "text-warn" : lamp.tone === "bad" ? "text-bad" : undefined}>
              {/* A connection that went away by itself pulses the lamp once; closing, or a first connection that fails, does not. */}
              <Lamp tone={lamp.tone} hollow={lamp.hollow} pulse={pulse} />
              <span>{t(`terminal.state.${remote ? lamp.word : focused.status === "open" ? "running" : lamp.word}`)}</span>
            </StatusItem>,
            ...(remote && host
              ? [
                  // Long names end in an ellipsis; the title bar and the host's inspector have them whole.
                  <StatusItem className="selectable font-mono">
                    <span data-clip className="truncate">{`${host.username}@${title}`}</span>
                  </StatusItem>,
                  <StatusItem className="selectable font-mono text-ink3">
                    <span className="truncate">
                      {jump ? t("terminal.addressVia", { address: hostAddress(host), host: jump.label }) : hostAddress(host)}
                    </span>
                  </StatusItem>,
                  cwd && (
                    <StatusItem className="selectable font-mono">
                      <span data-clip className="truncate">{cwd}</span>
                    </StatusItem>
                  ),
                  name.branch && (
                    <StatusItem className="selectable font-mono" title={t("terminal.gitBranch")}>
                      <BranchMark name={name.branch} />
                    </StatusItem>
                  ),
                ]
              : remote
                ? [<StatusItem className="selectable font-mono">{focused.target}</StatusItem>]
                : profile?.group === "container"
                  ? [
                      // In a container: which one, its shell, and the engine it runs in.
                      <StatusItem className="selectable">
                        <Box size={12} className="text-ink3" style={{ strokeWidth: 2 }} />
                        <span className="truncate">{profile.name}</span>
                      </StatusItem>,
                      <StatusItem className="selectable font-mono">{profile.program}</StatusItem>,
                      profile.groupLabel && <StatusItem>{profile.groupLabel}</StatusItem>,
                    ]
                  : [
                    profile && (
                      <StatusItem className="selectable">
                        <span className="truncate">{profile.version ? `${profile.name} ${shortVersion(profile.version)}` : profile.name}</span>
                      </StatusItem>
                    ),
                    cwd && (
                      <StatusItem className="selectable font-mono">
                        <span data-clip className="truncate">{cwd}</span>
                      </StatusItem>
                    ),
                    name.branch && (
                      <StatusItem className="selectable font-mono" title={t("terminal.gitBranch")}>
                        <BranchMark name={name.branch} />
                      </StatusItem>
                    ),
                    <StatusItem>
                      <Laptop size={12} className="text-ink3" style={{ strokeWidth: 2 }} />
                      <span>{os === "android" ? t("terminal.onPhone") : onThisMachine(os, { mac: t("terminal.onMac"), windows: t("terminal.onPc"), other: t("terminal.onComputer") })}</span>
                    </StatusItem>,
                  ]),
          ]}
          right={
            report.position !== null
              ? [<StatusItem>{report.position}</StatusItem>]
              : [
                  remote && (
                    <Liveness heard={report.heard} open={focused.status === "open"} lost={waiting || retrying} lostAt={focused.lostAt} now={now} />
                  ),
                  // A container that went from under its shell: how it ended.
                  profile?.group === "container" && focused.status !== "open" && profile.container?.current && profile.container.current.state !== "running" && (
                    <StatusItem>{t("terminal.container.exited", { code: profile.container.current.exitCode ?? 0 })}</StatusItem>
                  ),
                  report.size && (
                    <StatusItem className="font-mono">
                      {report.size.cols} × {report.size.rows}
                    </StatusItem>
                  ),
                  <StatusItem className="font-mono">xterm-256color</StatusItem>,
                  <StatusItem className="font-mono">UTF-8</StatusItem>,
                ]
          }
        />
      )}
    </>
  );
}

/** The ids of a tab's panes in reading order: typing goes to all of them at first. */
function layoutOrderOf(tab: TerminalTab): string[] {
  return panesInOrder(tab).map((pane) => pane.id);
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
  heard: Heard;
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
                <span data-clip className="r3 font-mono text-[11px] leading-[14px]">{firstLine(s.script)}</span>
              </div>
            ))}
            {shown.length === 0 && <p className="p-3.5 text-[12px] leading-4 text-ink3">{t("snippets.noMatch", { query: filter.trim() })}</p>}
          </div>
          <div className="bar-foot flex h-9 flex-none items-center gap-2 pr-2 pl-2.5">
            {/* Two lines where the words are long (Russian): the strip is 36 px tall. */}
            <span className="line-clamp-2 min-w-0 flex-1 text-[11px] leading-[14px] text-ink2">
              {snippet ? snippet.name : enabled ? t("terminal.snippets.select") : t("terminal.snippets.notOpen")}
            </span>
            <Button size="sm" disabled={!snippet || !enabled || hasRecipe(snippet)} onClick={() => snippet && paste(snippet)}>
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
      <span aria-hidden="true" className="h-4 w-px flex-none bg-sep" />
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
export function PasteSheet({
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

export function firstLine(script: string): string {
  return script.trim().split("\n", 1)[0];
}
