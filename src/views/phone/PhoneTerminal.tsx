// A session on a phone (PhoneTerminal.dc.html): ‹ Hosts, the host's name with
// how it is connected and how quickly it answers, the snippets; the screen
// sized to what the keyboard and the safe areas leave; and above the keyboard
// the keys it lacks. A dropped connection says so over the screen and comes
// back by itself, as on the desktop (SessionPane).
//
// A phone shows one shell of a split tab at a time, under tabs "Terminal 1",
// "Terminal 2". A tablet (`tablet`) shows them all side by side, laid out by
// the tab's own tree as on a computer, with lines between them to drag. The
// screens are drawn flat, in the same places of the tree either way, so that
// going from one to the other (a tablet turned, or taken into Split View)
// never draws a screen again: that would close its connection.

import { Braces, Circle, Columns2, Folder, History, Plus, Radio, Rows2, SquareTerminal, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useContextMenu } from "../../components/ContextMenu";
import { NoticeSlot } from "../../components/Notice";
import { HostMark, Lamp, LayerProvider, cx } from "../../components/ui";
import { AssistantButton } from "../../components/terminal/Assistant";
import { type PaneDirection, layoutBoxes, paneShortcut, paneToward, stepPane } from "../../components/terminal/layout";
import { terminalActions } from "../../components/terminal/menu";
import { PaneDividers } from "../../components/terminal/PaneDividers";
import { type ScreenControl, asTyped } from "../../components/terminal/Screen";
import type { CastMoment } from "../../lib/api";
import { SEPARATOR } from "../../lib/contextMenu";
import { type PaneReport, SessionPane } from "../../components/terminal/SessionPane";
import { NOTHING_HEARD, sessionState } from "../../components/terminal/session";
import { SplitSheet } from "../../components/terminal/SplitSheet";
import { pasteAction, typingTargets } from "../../components/terminal/typing";
import { locale } from "../../lib/i18n";
import { usesCommandKey } from "../../lib/platform";
import { ariaShortcut } from "../../lib/shortcuts";
import { type PaneLayout, type SplitDirection, type TerminalTab, HOME, focusedPane, layoutOrder, paneTitle, panesInOrder, reconnectDelays, useStore } from "../../lib/store";
import { onTerminalRequest } from "../../lib/terminalRequests";
import { PasteSheet } from "../TerminalView";
import { CastSheet } from "../CastSheet";
import { type Modifiers, NO_MODIFIERS, type RowKey, afterKey, anyHeld, configuredKeys, rowKeyText, tapModifier, typedText } from "./keys";
import { KeyRow } from "./KeyRow";
import { PhoneNav } from "./parts";
import { PhoneJournal } from "./PhoneJournal";
import { PhoneSnippetPicker } from "./PhoneSnippets";

/** What a screen not yet drawn (or gone) says it is, for a paste that would go to it. */
const NO_SCREEN = { open: false, bracketed: false };

/** How wide a line between a tablet's panes is to a finger, in px. */
const TOUCH_GRIP = 24;

/** As a CSS length, a fraction of the tab's room. */
function share(fraction: number): string {
  return `${fraction * 100}%`;
}

export function PhoneTerminal({ tab, active, tablet = false }: { tab: TerminalTab; active: boolean; /** Every pane at once, side by side. */ tablet?: boolean }) {
  const { t } = useTranslation();
  const pane = focusedPane(tab);
  const host = useStore((s) => s.vault.hosts.find((host) => host.id === pane.hostId));
  const os = useStore((s) => s.info?.capabilities.os);
  const command = usesCommandKey(os);
  const delays = reconnectDelays(useStore((s) => s.settings));
  const panes = panesInOrder(tab);
  const split = tab.panes.length > 1;
  const touch = useRef<{ x: number; y: number } | null>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const store = useStore.getState;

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
  const [reports, setReports] = useState<Record<string, PaneReport>>({});
  const report = reports[pane.id] ?? { size: null, heard: NOTHING_HEARD, position: null };

  // A pane that closes is forgotten.
  const paneIds = tab.panes.map((item) => item.id).join(" ");
  useEffect(() => {
    const kept = new Set(paneIds.split(" "));
    for (const id of controls.current.keys()) if (!kept.has(id)) controls.current.delete(id);
    setReports((all) => (Object.keys(all).every((id) => kept.has(id)) ? all : Object.fromEntries(Object.entries(all).filter(([id]) => kept.has(id)))));
  }, [paneIds]);

  const [modifiers, setModifiers] = useState<Modifiers>(NO_MODIFIERS);
  const [picking, setPicking] = useState(false);
  const [recordings, setRecordings] = useState(false);
  // The recording opened at a moment of the journal.
  const [castAt, setCastAt] = useState<CastMoment | null>(null);
  // A paste that is asked about, and the connection of the pane it was made in: one that has dropped since is not asked about.
  const [pasting, setPasting] = useState<{ text: string; lines: string[]; targets: string[]; from: string; attempt: number } | null>(null);
  // The pane whose journal is open over it, as a page of its own.
  const [journalOf, setJournalOf] = useState<string | null>(null);
  const journalPane = tab.panes.find((item) => item.id === journalOf);
  // A tablet asks where the new pane connects, as a computer does.
  const [splitting, setSplitting] = useState<SplitDirection | null>(null);
  // While a line between panes is dragged the panes follow it; the tab keeps the layout it is let go at.
  const [preview, setPreview] = useState<PaneLayout | null>(null);
  const held = useRef(modifiers);
  const latest = useRef({ tab, tablet });
  latest.current = { tab, tablet };

  useEffect(() => {
    tabList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [pane.id, active]);

  const pastedIn = pasting && tab.panes.find((item) => item.id === pasting.from);
  const state = sessionState(pane, delays);
  const open = pane.status === "open";
  const title = paneTitle(pane);

  const keyPreference = useStore((s) => s.settings.terminal.mobileKeys);
  const keys = configuredKeys(keyPreference);
  const keepModifiers = (next: Modifiers) => {
    held.current = next;
    setModifiers(next);
  };
  useEffect(() => {
    if (!open || !active) {
      keepModifiers(NO_MODIFIERS);
      setPasting(null);
    }
  }, [open, active]);

  /** Another shell beside the pane with the keyboard, on the same host; `ask` (or a host deleted since) asks which. */
  const splitHere = (direction: SplitDirection, ask: boolean) => {
    const from = focusedPane(latest.current.tab);
    const on = store().vault.hosts.find((item) => item.id === from.hostId) ?? null;
    if (ask || ((from.hostId !== null || from.quickTarget) && !on)) setSplitting(direction);
    else store().splitPane(from.id, direction, on);
  };

  const moveFocus = (direction: PaneDirection | "next" | "previous") => {
    const now = latest.current.tab;
    const to =
      direction === "next" || direction === "previous"
        ? stepPane(now, now.focus, direction === "next" ? 1 : -1)
        : paneToward(layoutBoxes(now.layout), now.focus, direction);
    if (to) store().focusPane(to);
  };

  // Snippets run from the picker or the palette are typed into this session: the pane with the keyboard.
  useEffect(
    () =>
      onTerminalRequest((request) => {
        if (!active || request.tabId !== tab.id) return;
        if (request.kind === "split") {
          // A phone has one shell on the screen: nothing is split from the palette there.
          if (latest.current.tablet) splitHere(request.direction, false);
          return;
        }
        const screen = screenOf(latest.current.tab.focus);
        if (request.kind === "clear") screen?.clear();
        else screen?.send(asTyped(request.script, request.run));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, tab.id],
  );

  // With a keyboard of its own, a tablet splits and moves between its panes by the keys a computer has.
  useEffect(() => {
    if (!active || !tablet) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[role="dialog"][aria-modal]')) return;
      const which = paneShortcut(event, command);
      if (!which) return;
      event.preventDefault();
      event.stopPropagation();
      if (which === "splitRight" || which === "splitDown") splitHere(which === "splitRight" ? "right" : "down", false);
      else moveFocus(which);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, tablet, command]);

  /** What the keyboard types in pane `from`, with Ctrl or Alt from the row on it, to every pane typing goes to. */
  const onTyped = (from: string, data: string) => {
    const now = held.current;
    const text = typedText(data, now);
    for (const id of typingTargets(latest.current.tab, from)) screenOf(id)?.send(text);
    if (data && anyHeld(now)) keepModifiers(afterKey(now));
  };

  const pressKey = (key: RowKey) => {
    const from = latest.current.tab.focus;
    const screen = screenOf(from);
    if (!screen?.open) return;
    const text = rowKeyText(key, held.current, screen.applicationCursor);
    for (const id of typingTargets(latest.current.tab, from)) screenOf(id)?.send(text);
    if (anyHeld(held.current)) keepModifiers(afterKey(held.current));
  };

  // A paste asks once for every pane it goes to, and goes into each the way that shell takes pastes.
  const onPaste = (from: string, text: string, lines: string[]) => {
    const targets = typingTargets(latest.current.tab, from).filter((id) => id === from || screenOf(id)?.open);
    const ask = store().settings.terminal.askBeforeMultilinePaste;
    const action = pasteAction(lines.length, targets.map((id) => screenOf(id) ?? NO_SCREEN), ask);
    if (action === "here") return false;
    if (action === "each") for (const id of targets) screenOf(id)?.paste(text);
    else setPasting({ text, lines, targets, from, attempt: tab.panes.find((item) => item.id === from)?.attempt ?? 0 });
    return true;
  };

  // A tablet's terminal has the menu a computer's has: a long press where the web view says so, a mouse's right button.
  const menu = useContextMenu();
  const openMenu = (item: TerminalTab["panes"][number], at: { x: number; y: number }) => {
    // Find has no bar here: the menu goes without it.
    const actions = terminalActions(screenOf(item.id), command, () => undefined);
    menu.open(t("contextMenu.terminal", { name: paneTitle(item) }), at, [actions.copy, actions.paste, actions.selectAll, SEPARATOR, actions.clear]);
  };

  // How it is connected, under the name: "Connected, 24 ms" while the server answers.
  const word = t(`terminal.state.${state.remote ? state.lamp.word : open ? "running" : state.lamp.word}`);
  const status = state.remote && open && report.heard.ms !== null ? t("phone.terminal.answersIn", { state: word, ms: report.heard.ms }) : word;
  const tone = state.lamp.tone === "good" ? "text-good" : state.lamp.tone === "warn" ? "text-warn" : state.lamp.tone === "bad" ? "text-bad" : "text-ink3";
  const ssh = pane.quickTarget || (host && (!host.transport || host.transport.kind === "ssh"));

  const name = (
    <>
      <span className="flex max-w-full min-w-0 items-center gap-2">
        {pane.color ? <HostMark color={pane.color} size={12} /> : <SquareTerminal size={15} className="flex-none text-ink2" />}
        <span className="truncate text-[17px] leading-[22px] font-semibold" data-clip>{title}</span>
      </span>
      <span role="status" className={cx("flex max-w-full min-w-0 items-center gap-1.5 text-[13px] leading-4", tone)}>
        <Lamp tone={state.lamp.tone} hollow={state.lamp.hollow} />
        <span className={cx("min-w-0", tablet ? "truncate" : "wrap-anywhere")}>{split && tablet ? t("terminal.split.panes", { count: tab.panes.length }) : status}</span>
        {open && pane.recording && <span className="text-bad" aria-label={t("terminal.cast.active")}>●</span>}
      </span>
    </>
  );
  const tool = "flex size-11 flex-none items-center justify-center text-ink2";
  const assistant = (
    <AssistantButton key={`${pane.id}:${pane.attempt}`} screen={() => screenOf(pane.id)} host={pane.hostId} note={pane.note} open={open} active={active} phone />
  );
  const cast = (
    <button type="button" aria-label={t("terminal.cast.title")} aria-haspopup="dialog" className={tool} onClick={() => setRecordings(true)}><Circle size={17} /></button>
  );
  const snippets = (
    <button type="button" className={tool} aria-label={t("terminal.showSnippets")} aria-haspopup="dialog" onClick={() => setPicking(true)}>
      <Braces size={22} />
    </button>
  );
  const files = host && (
    <button type="button" className={tool} aria-label={t("files.title")} onClick={() => store().openFiles(host, tab.id)}><Folder size={19} /></button>
  );
  const journal = ssh && (
    <button type="button" className={tool} aria-label={t("terminal.journal.title")} onClick={() => setJournalOf(pane.id)}><History size={19} /></button>
  );

  // A phone's tabs of the shells in this session, and what opens beside them.
  const strip = !tablet && (host || pane.quickTarget || split) ? (
    <div className="bar flex min-h-11 items-center gap-1 border-b border-edge px-1 pr-(--safe-right) pl-(--safe-left)">
      <div ref={tabList} role="tablist" aria-label={t("phone.terminal.tabs")} className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {panes.map((item, index) => {
          const label = t("phone.terminal.tab", { number: index + 1 });
          return (
            <div key={item.id} className={cx("flex flex-none items-center border-b-2", pane.id === item.id ? "border-accent text-ink" : "border-transparent text-ink3")}>
              <button type="button" role="tab" aria-selected={pane.id === item.id} aria-controls={`phone-terminal-${item.id}`} className="min-h-11 px-2.5 text-[13px]" onClick={() => store().focusPane(item.id)}>{label}</button>
              {split && <button type="button" aria-label={t("tabs.close", { label })} className="grid size-11 place-items-center" onClick={() => store().requestClosePane(item.id)}><X size={15} /></button>}
            </div>
          );
        })}
      </div>
      {host && <button type="button" className="grid size-11 flex-none place-items-center text-ink2" aria-label={t("phone.terminal.new")} onClick={() => store().splitPane(pane.id, "right", host)}><Plus size={19} /></button>}
      {files}
      {journal}
    </div>
  ) : null;

  // The layout as drawn on a tablet: the tab's, or the one a drag has got to (stale once a pane came or went).
  const layout = preview && layoutOrder(preview).join(" ") === layoutOrder(tab.layout).join(" ") ? preview : tab.layout;
  const boxes = layoutBoxes(layout);
  const listed = (names: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-session={pane.id}>
      {tablet ? (
        <header className="bar tablet-session">
          {/* In a room as narrow as a phone the name keeps its place and the tools scroll. */}
          <div className="flex min-w-[min(132px,40%)] flex-1 flex-col items-start">{name}</div>
          <div className="flex min-w-0 items-center overflow-x-auto">
            {files}
            <button type="button" className={tool} aria-label={t("terminal.split.right")} aria-keyshortcuts={ariaShortcut("splitRight", command)} onClick={() => splitHere("right", true)}>
              <Columns2 size={19} />
            </button>
            <button type="button" className={tool} aria-label={t("terminal.split.down")} aria-keyshortcuts={ariaShortcut("splitDown", command)} onClick={() => splitHere("down", true)}>
              <Rows2 size={19} />
            </button>
            {split && (
              <button
                type="button"
                className={cx(tool, tab.broadcast !== null && "!text-warn")}
                aria-label={t("terminal.split.broadcast")}
                aria-pressed={tab.broadcast !== null}
                onClick={() => store().setBroadcast(tab.id, tab.broadcast ? null : panes.map((item) => item.id))}
              >
                <Radio size={19} />
              </button>
            )}
            {journal}
            {assistant}
            {cast}
            {snippets}
          </div>
        </header>
      ) : (
        <div className="bar touch-pan-y" onTouchStart={(event) => {
          const point = event.touches[0];
          if (event.touches.length === 1 && point) touch.current = { x: point.clientX, y: point.clientY };
        }} onTouchEnd={(event) => {
          const point = event.changedTouches[0];
          const start = touch.current;
          touch.current = null;
          if (!point || !start || Math.abs(point.clientX - start.x) < 55 || Math.abs(point.clientX - start.x) < 2 * Math.abs(point.clientY - start.y)) return;
          const next = panes[panes.findIndex((entry) => entry.id === pane.id) + (point.clientX < start.x ? 1 : -1)];
          if (next) store().focusPane(next.id);
        }}>
          <PhoneNav compact back={pane.hostId || pane.quickTarget ? t("phone.hosts") : t("phone.environments")} onBack={() => store().activate(HOME)} title={name}>
            {assistant}
            {cast}
            {snippets}
          </PhoneNav>
        </div>
      )}
      {strip}

      {/* The panes are drawn flat: a phone shows the one with the keyboard, a tablet places them all by the layout. */}
      <div ref={room} className="relative min-h-0 flex-1 overflow-hidden" data-panes={tablet && split ? tab.panes.length : undefined}>
        {tablet && split && <PaneDividers tabId={tab.id} layout={layout} panes={tab.panes} room={room} grip={TOUCH_GRIP} onPreview={setPreview} />}
        {tab.panes.map((item) => {
          const front = item.id === pane.id;
          const shown = active && (tablet || front);
          const box = tablet ? boxes.get(item.id) : undefined;
          return (
            <div
              key={item.id}
              id={`phone-terminal-${item.id}`}
              role={strip ? "tabpanel" : undefined}
              aria-hidden={!shown}
              inert={!shown}
              className={cx(
                "absolute box-border flex min-h-0",
                !box && "inset-0 pr-(--safe-right) pl-(--safe-left)",
                !tablet && !front && "invisible",
                box && box.left > 0 && "border-l border-edge",
                box && box.top > 0 && "border-t border-edge",
              )}
              style={box ? { left: share(box.left), top: share(box.top), width: share(box.right - box.left), height: share(box.bottom - box.top) } : undefined}
            >
              <LayerProvider value={shown}>
                <SessionPane
                  pane={item}
                  split={tablet && split}
                  focused={front}
                  active={shown}
                  control={controlOf(item.id)}
                  receiving={
                    tablet && tab.broadcast
                      ? {
                          member: tab.broadcast.includes(item.id),
                          toggle: () => {
                            const now = latest.current.tab.broadcast ?? [];
                            const next = now.includes(item.id) ? now.filter((id) => id !== item.id) : [...now, item.id];
                            // The last pane out of the group turns sending to several off.
                            store().setBroadcast(tab.id, next.length > 0 ? next : null);
                          },
                        }
                      : null
                  }
                  findBar={null}
                  onReport={(next) => setReports((all) => ({ ...all, [item.id]: next }))}
                  onPaste={(text, lines) => onPaste(item.id, text, lines)}
                  onTyped={(data) => onTyped(item.id, data)}
                  onFindResults={() => undefined}
                  onMenu={tablet ? (at) => openMenu(item, at) : undefined}
                  touch={tablet}
                />
              </LayerProvider>
            </div>
          );
        })}
      </div>

      {/* A tablet says it under the room (PhoneShell). */}
      <NoticeSlot active={active && !tablet} />
      {keys.length > 0 && (
        <KeyRow
          keys={keys}
          modifiers={modifiers}
          enabled={open && active}
          onKey={pressKey}
          onModifier={(which) => keepModifiers(tapModifier(held.current, which))}
          onPaste={() => screenOf(latest.current.tab.focus)?.pasteClipboard()}
        />
      )}

      {menu.element}
      {picking && <PhoneSnippetPicker tabId={tab.id} enabled={open} onClose={() => setPicking(false)} />}
      {journalPane && (
        <PhoneJournal
          pane={journalPane}
          onBack={() => {
            setJournalOf(null);
            screenOf(journalPane.id)?.focus();
          }}
          onRun={(command) => {
            // Back to the session, to see it run.
            setJournalOf(null);
            screenOf(journalPane.id)?.send(asTyped(command, true));
            screenOf(journalPane.id)?.focus();
          }}
          onOpenRecording={(moment) => {
            setCastAt(moment);
            setRecordings(true);
          }}
        />
      )}
      {recordings && (
        <CastSheet
          pane={pane}
          size={report.size}
          moment={castAt}
          close={() => {
            setRecordings(false);
            setCastAt(null);
          }}
        />
      )}
      {splitting && (
        <SplitSheet
          direction={splitting}
          hostId={pane.hostId}
          onSplit={(on) => store().splitPane(pane.id, splitting, on)}
          onClose={() => {
            setSplitting(null);
            screenOf(latest.current.tab.focus)?.focus();
          }}
        />
      )}
      {pasting && active && pastedIn?.status === "open" && pastedIn.attempt === pasting.attempt && (
        <PasteSheet
          lines={pasting.lines}
          target={
            pasting.targets.length > 1
              ? listed(panes.filter((item) => pasting.targets.includes(item.id)).map(paneTitle))
              : state.remote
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
    </div>
  );
}
