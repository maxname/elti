// A session on a phone (PhoneTerminal.dc.html): ‹ Hosts, the host's name with
// how it is connected and how quickly it answers, the snippets; the screen
// sized to what the keyboard and the safe areas leave; and above the keyboard
// the keys it lacks. A dropped connection says so over the screen and comes
// back by itself, as on the desktop (SessionPane).

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Braces, Circle, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { HostMark, Lamp, cx } from "../../components/ui";
import { AssistantButton } from "../../components/terminal/Assistant";
import { type ScreenControl, asTyped } from "../../components/terminal/Screen";
import { type PaneReport, SessionPane } from "../../components/terminal/SessionPane";
import { NOTHING_HEARD, sessionState } from "../../components/terminal/session";
import { pasteAction } from "../../components/terminal/typing";
import { type TerminalTab, HOME, focusedPane, paneTitle, reconnectDelays, useStore } from "../../lib/store";
import { onTerminalRequest } from "../../lib/terminalRequests";
import { PasteSheet } from "../TerminalView";
import { CastSheet } from "../CastSheet";
import { type Modifier, type Modifiers, NO_MODIFIERS, type RowKey, afterKey, anyHeld, rowKeyText, tapModifier, typedText } from "./keys";
import { PhoneNav } from "./parts";
import { PhoneSnippetPicker } from "./PhoneSnippets";

export function PhoneTerminal({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const pane = focusedPane(tab);
  const delays = reconnectDelays(useStore((s) => s.settings));
  const activate = useStore((s) => s.activate);
  const { t } = useTranslation();

  const control = useRef<ScreenControl | null>(null);
  const [report, setReport] = useState<PaneReport>({ size: null, heard: NOTHING_HEARD, position: null });
  const [modifiers, setModifiers] = useState<Modifiers>(NO_MODIFIERS);
  const [picking, setPicking] = useState(false);
  const [recordings, setRecordings] = useState(false);
  const [pasting, setPasting] = useState<{ text: string; lines: string[] } | null>(null);
  const held = useRef(modifiers);
  held.current = modifiers;

  const state = sessionState(pane, delays);
  const open = pane.status === "open";
  const title = paneTitle(pane);

  // Snippets run from the picker or the palette are typed into this session.
  useEffect(
    () =>
      onTerminalRequest((request) => {
        if (request.tabId !== tab.id) return;
        if (request.kind === "clear") control.current?.clear();
        else control.current?.send(asTyped(request.script, request.run));
      }),
    [tab.id],
  );

  /** What the keyboard types, with Ctrl or Alt from the row on it. */
  const onTyped = (data: string) => {
    const now = held.current;
    control.current?.send(typedText(data, now));
    if (anyHeld(now)) setModifiers(afterKey(now));
  };

  const pressKey = (key: RowKey) => {
    const screen = control.current;
    if (!screen?.open) return;
    screen.send(rowKeyText(key, held.current, screen.applicationCursor));
    setModifiers(afterKey(held.current));
  };

  const onPaste = (text: string, lines: string[]) => {
    const screen = control.current;
    const ask = useStore.getState().settings.terminal.askBeforeMultilinePaste;
    if (!screen || pasteAction(lines.length, [screen], ask) !== "ask") return false;
    setPasting({ text, lines });
    return true;
  };

  // How it is connected, under the name: "Connected, 24 ms" while the server answers.
  const word = t(`terminal.state.${state.remote ? state.lamp.word : open ? "running" : state.lamp.word}`);
  const status = state.remote && open && report.heard.ms !== null ? t("phone.terminal.answersIn", { state: word, ms: report.heard.ms }) : word;
  const tone = state.lamp.tone === "good" ? "text-good" : state.lamp.tone === "warn" ? "text-warn" : state.lamp.tone === "bad" ? "text-bad" : "text-ink3";

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-session={pane.id}>
      <div className="bar">
        <PhoneNav
          compact
          back={pane.hostId ? t("phone.hosts") : t("phone.environments")}
          onBack={() => activate(HOME)}
          title={
            <>
              <span className="flex max-w-full min-w-0 items-center gap-2">
                {pane.color ? <HostMark color={pane.color} size={12} /> : <SquareTerminal size={15} className="flex-none text-ink2" />}
                <span className="truncate text-[17px] leading-[22px] font-semibold" data-clip>{title}</span>
              </span>
              <span role="status" className={cx("flex max-w-full min-w-0 items-center gap-1.5 text-[13px] leading-4", tone)}>
                <Lamp tone={state.lamp.tone} hollow={state.lamp.hollow} />
                <span className="min-w-0 wrap-anywhere">{status}</span>
                {open && pane.recording && <span className="text-bad" aria-label={t("terminal.cast.active")}>●</span>}
              </span>
            </>
          }
        >
          <AssistantButton key={`${pane.id}:${pane.attempt}`} screen={() => control.current} host={pane.hostId}
            note={pane.note} open={open} active={active} phone />
          <button type="button" aria-label={t("terminal.cast.title")} aria-haspopup="dialog" className="flex size-11 items-center justify-center text-ink2" onClick={() => setRecordings(true)}><Circle size={17} /></button>
          <button
            type="button"
            className="flex size-11 items-center justify-center text-ink2"
            aria-label={t("terminal.showSnippets")}
            aria-haspopup="dialog"
            onClick={() => setPicking(true)}
          >
            <Braces size={22} />
          </button>
        </PhoneNav>
      </div>

      <div className="flex min-h-0 flex-1 pr-(--safe-right) pl-(--safe-left)">
        <SessionPane
          pane={pane}
          split={false}
          focused
          active={active}
          control={control}
          receiving={null}
          findBar={null}
          onReport={setReport}
          onPaste={onPaste}
          onTyped={onTyped}
          onFindResults={() => undefined}
        />
      </div>

      <KeyRow modifiers={modifiers} enabled={open} onKey={pressKey} onModifier={(which) => setModifiers((now) => tapModifier(now, which))} />

      {picking && <PhoneSnippetPicker tabId={tab.id} enabled={open} onClose={() => setPicking(false)} />}
      {recordings && <CastSheet pane={pane} size={report.size} close={() => setRecordings(false)} />}
      {pasting && (
        <PasteSheet
          lines={pasting.lines}
          target={state.remote ? title : t("terminal.paste.thisShell")}
          onPaste={() => control.current?.paste(pasting.text)}
          onClose={() => {
            setPasting(null);
            control.current?.focus();
          }}
        />
      )}
    </div>
  );
}

const ARROWS: { key: RowKey; Icon: typeof ArrowLeft }[] = [
  { key: "left", Icon: ArrowLeft },
  { key: "down", Icon: ArrowDown },
  { key: "up", Icon: ArrowUp },
  { key: "right", Icon: ArrowRight },
];

/**
 * Esc, Tab, Ctrl, Alt and the arrows, in a row over the keyboard. They never
 * take the keyboard away from the screen: a tap on them does not move the
 * focus, so the keyboard stays up.
 */
export function KeyRow({
  modifiers,
  enabled,
  onKey,
  onModifier,
}: {
  modifiers: Modifiers;
  enabled: boolean;
  onKey(key: RowKey): void;
  onModifier(which: Modifier): void;
}) {
  const { t } = useTranslation();
  const arrowLabel: Record<RowKey, string> = {
    left: t("phone.keys.left"),
    down: t("phone.keys.down"),
    up: t("phone.keys.up"),
    right: t("phone.keys.right"),
    esc: "esc",
    tab: "tab",
  };
  const keep = { onPointerDown: (event: { preventDefault(): void }) => event.preventDefault(), onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() };
  const modifier = (which: Modifier) => {
    const stick = modifiers[which];
    return (
      <button
        type="button"
        className="phone-key"
        aria-pressed={stick !== "off"}
        aria-label={t(stick === "locked" ? "phone.keys.locked" : "phone.keys.held", { key: which })}
        data-locked={stick === "locked" || undefined}
        disabled={!enabled}
        {...keep}
        onClick={() => onModifier(which)}
      >
        {which}
      </button>
    );
  };
  return (
    <div role="toolbar" aria-label={t("phone.keys.label")} className="phone-keys">
      <button type="button" className="phone-key" disabled={!enabled} {...keep} onClick={() => onKey("esc")}>
        esc
      </button>
      <button type="button" className="phone-key" disabled={!enabled} {...keep} onClick={() => onKey("tab")}>
        tab
      </button>
      {modifier("ctrl")}
      {modifier("alt")}
      {ARROWS.map(({ key, Icon }) => (
        <button key={key} type="button" className="phone-key" aria-label={arrowLabel[key]} disabled={!enabled} {...keep} onClick={() => onKey(key)}>
          <Icon size={19} />
        </button>
      ))}
    </div>
  );
}
