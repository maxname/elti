// The xterm.js screen of a terminal session and the session wired to it: one
// per connection attempt, so the scrollback outlives the connection.

import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { type ISearchOptions, SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ITerminalOptions, Terminal } from "@xterm/xterm";
import { type RefObject, useEffect, useRef } from "react";

import { Channel, type ConnectEvent, type CoreError, type Id, type Settings, type TerminalMessage, api, asCoreError } from "../../lib/api";
import { isConnectEvent } from "../../lib/connectProgress";
import { errorText } from "../../lib/errors";
import { locale, t } from "../../lib/i18n";
import { onPanesSettled, panesMoving } from "../../lib/paneMotion";
import { type TerminalTab, useStore } from "../../lib/store";
import { terminalColours, terminalFont } from "../../lib/terminalLook";

/** What the rest of the view can ask of a live screen. */
export interface ScreenControl {
  /** Types text into the shell, as if from the keyboard. */
  send(text: string): void;
  focus(): void;
  /**
   * Highlights every match of `query` in the output and moves to one:
   * the nearest as the query is typed, or the next or previous one.
   * False when `query` is not a valid regular expression.
   */
  find(query: string, options: FindOptions, step: FindStep): boolean;
  /** Takes the highlights away. */
  stopFinding(): void;
  /** Pastes text the way the clipboard would, in the shell's bracketed paste if it asked for it. */
  paste(text: string): void;
  /** Clears the screen and the scrollback. */
  clear(): void;
}

export interface FindOptions {
  caseSensitive: boolean;
  regex: boolean;
}
export type FindStep = "here" | "next" | "previous";
/** Where the find bar is: match `index` (from 0) of `count`; -1 when none is current. */
export interface FindResults {
  index: number;
  count: number;
}

/** Matches beyond this many are found but not all highlighted. */
export const FIND_LIMIT = 1000;

// Matches are tinted sand, the current one gets the ember tint and accent
// line of a selected row. The addon wants opaque colours: these are the
// tints laid over the terminal's ground.
const FIND_DECORATIONS: ISearchOptions["decorations"] = {
  matchBackground: "#55472D",
  matchOverviewRuler: "#E9C063",
  activeMatchBackground: "#8A3F22",
  activeMatchBorder: "#E8703C",
  activeMatchColorOverviewRuler: "#E8703C",
};

/** A paste of this many lines or more asks first, unless the shell takes pastes as text. */
const PASTE_ASK_LINES = 2;

/** The options of a screen that come from the settings. */
function lookOf(settings: Settings): ITerminalOptions {
  const look = settings.terminal;
  return {
    fontFamily: terminalFont(look.font).family,
    fontSize: look.fontSize,
    theme: terminalColours(look.colours).theme,
    cursorStyle: look.cursor,
    cursorBlink: look.cursorBlink,
    scrollback: look.scrollback,
    macOptionIsMeta: look.optionIsMeta,
  };
}

/** A line of Elti's own in the output, set apart from the shell's in yellow. */
function notice(text: string): string {
  return `\x1b[33m${text}\x1b[0m`;
}

/** A time of day to the second, "23:14:02". */
function clock(time: number): string {
  return new Date(time).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** The lines a paste would type, without the empty one after a final line break. */
export function pastedLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** A script as keystrokes: Enter is a carriage return to a terminal. */
export function asTyped(script: string, run: boolean): string {
  const typed = script.replace(/\r?\n/g, "\r");
  if (!run) return typed.replace(/\r+$/, "");
  return typed.endsWith("\r") ? typed : `${typed}\r`;
}

function bytesOf(message: TerminalMessage): Uint8Array | null {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (ArrayBuffer.isView(message)) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  return null;
}

/** The session a screen is wired to. A new connection brings a new one. */
interface Wire {
  send(data: string): void;
  resize(cols: number, rows: number): void;
  /** Whether keystrokes go anywhere. */
  readonly open: boolean;
}

/**
 * The xterm.js instance and the session behind it. The screen lives as long
 * as the tab; every connection attempt ("Reconnect", or a retry after the
 * connection was lost) wires a new session to it, so the scrollback stays.
 */
export function Screen({
  tab,
  active,
  control,
  onSize,
  onFindResults,
  onPasteLines,
  onConnectEvent,
  onConnectFailed,
}: {
  tab: TerminalTab;
  active: boolean;
  control: RefObject<ScreenControl | null>;
  onSize(size: { cols: number; rows: number }): void;
  onFindResults(results: FindResults): void;
  /** A paste of several lines that the shell would run line by line: it waits for a yes. */
  onPasteLines(text: string, lines: string[]): void;
  /** The steps of connecting of attempt `attempt`, and later how quickly the server answers. */
  onConnectEvent(attempt: number, event: ConnectEvent): void;
  /** Why attempt `attempt` did not open a session. */
  onConnectFailed(attempt: number, error: CoreError): void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const wire = useRef<Wire | null>(null);
  const isActive = useRef(active);
  isActive.current = active;
  // The callbacks of the latest render, for listeners set up once.
  const callbacks = useRef({ onFindResults, onPasteLines, onSize, onConnectEvent, onConnectFailed });
  callbacks.current = { onFindResults, onPasteLines, onSize, onConnectEvent, onConnectFailed };

  // The screen.
  useEffect(() => {
    const element = mount.current;
    if (!element) return;
    const mac = useStore.getState().info?.capabilities.os === "macos";

    const term = new Terminal({
      ...lookOf(useStore.getState().settings),
      lineHeight: 1.12,
      cursorInactiveStyle: "outline",
      allowTransparency: true,
      macOptionClickForcesSelection: true,
      // Find highlights its matches with decorations, which are still a proposed API.
      allowProposedApi: true,
      // Where the matches are in the whole scrollback, marked along the right edge.
      overviewRuler: { width: 10 },
    });
    terminal.current = term;

    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon({ highlightLimit: FIND_LIMIT });
    term.loadAddon(search);
    const onResults = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      callbacks.current.onFindResults({ index: resultIndex, count: resultCount }),
    );
    // Links open with Cmd/Ctrl held, so that selecting text never launches a browser.
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (event.metaKey || event.ctrlKey) void openUrl(uri);
      }),
    );
    term.open(element);
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // No WebGL: xterm falls back to its DOM renderer.
    }
    fit.fit();
    callbacks.current.onSize({ cols: term.cols, rows: term.rows });

    const onData = term.onData((data) => wire.current?.send(data));
    const onResize = term.onResize(({ cols, rows }) => {
      callbacks.current.onSize({ cols, rows });
      wire.current?.resize(cols, rows);
    });
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      // Option+Cmd+K on a Mac, where Cmd+K opens the palette; Ctrl+Shift+K elsewhere.
      const clear = mac
        ? event.metaKey && event.altKey && !event.shiftKey && !event.ctrlKey
        : event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
      if (clear && event.code === "KeyK") {
        term.clear();
        return false;
      }
      return true;
    });

    // A paste of several lines into a shell that would run them one by one
    // waits for a yes. This listener comes before xterm's own, on its textarea.
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const lines = pastedLines(text);
      if (!useStore.getState().settings.terminal.askBeforeMultilinePaste) return;
      if (lines.length < PASTE_ASK_LINES || term.modes.bracketedPasteMode || !wire.current?.open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      callbacks.current.onPasteLines(text, lines);
    };
    element.addEventListener("paste", onPaste, true);

    // What is selected goes to the clipboard as it is selected, when the settings say so.
    const onSelection = term.onSelectionChange(() => {
      if (!useStore.getState().settings.terminal.copyOnSelect || !term.hasSelection()) return;
      void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined);
    });

    // Settings changed in their window apply to the screens already open.
    let look = useStore.getState().settings.terminal;
    const offSettings = useStore.subscribe((state) => {
      if (state.settings.terminal === look) return;
      look = state.settings.terminal;
      Object.assign(term.options, lookOf(state.settings));
      if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    });

    // The screen fits the room it has, once per frame at most. While a pane
    // beside it comes or goes, it waits and fits once the pane is in place.
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      if (panesMoving()) return;
      frame = requestAnimationFrame(() => {
        if (!panesMoving() && element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
      });
    };
    const observer = new ResizeObserver(refit);
    observer.observe(element);
    const offSettled = onPanesSettled(refit);

    // The addon redraws its highlights when the query changes but not when
    // only the options do: those are cleared by hand.
    let lastOptions = "";

    control.current = {
      send: (text) => wire.current?.send(text),
      focus: () => term.focus(),
      find: (query, options, step) => {
        const optionsKey = `${options.caseSensitive}:${options.regex}`;
        if (optionsKey !== lastOptions) {
          lastOptions = optionsKey;
          search.clearDecorations();
        }
        const searchOptions: ISearchOptions = {
          caseSensitive: options.caseSensitive,
          regex: options.regex,
          // As the query is typed the current match stays put while it still fits.
          incremental: step === "here",
          decorations: FIND_DECORATIONS,
        };
        try {
          // A pattern that does not compile is reported, before the addon trips over it.
          if (options.regex) new RegExp(query);
          if (step === "previous") search.findPrevious(query, searchOptions);
          else search.findNext(query, searchOptions);
          return true;
        } catch {
          search.clearDecorations();
          term.clearSelection();
          return false;
        }
      },
      stopFinding: () => {
        search.clearDecorations();
        term.clearSelection();
      },
      paste: (text) => term.paste(text),
      clear: () => term.clear(),
    };

    return () => {
      observer.disconnect();
      offSettled();
      cancelAnimationFrame(frame);
      element.removeEventListener("paste", onPaste, true);
      onSelection.dispose();
      offSettings();
      onResults.dispose();
      onData.dispose();
      onResize.dispose();
      control.current = null;
      terminal.current = null;
      term.dispose();
    };
    // The screen is made once; what changes is read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The session: one per connection attempt, wired to the same screen.
  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    const { updateTerminal, closeTab } = useStore.getState();
    const remote = tab.hostId !== null;
    // A shell that comes back says so, under the output of the one before.
    const again = tab.opened;

    let session: Id | null = null;
    let disposed = false;
    let over = false;

    // Keystrokes are sent one request at a time so they cannot overtake each
    // other; whatever is typed while a request is in flight goes in the next.
    let outbox = "";
    let sending = false;
    const send = (data: string) => {
      if (!session || over) return;
      outbox += data;
      if (sending) return;
      sending = true;
      void (async () => {
        while (outbox && session && !over) {
          const chunk = outbox;
          outbox = "";
          try {
            await api.terminalWrite(session, chunk);
          } catch {
            break;
          }
        }
        sending = false;
      })();
    };

    const here: Wire = {
      send,
      resize: (cols, rows) => {
        if (session && !over) void api.terminalResize(session, cols, rows);
      },
      get open() {
        return session !== null && !over;
      },
    };
    wire.current = here;

    // A snippet to run waits for the shell to say something first.
    let pending = tab.initialInput;
    let sawOutput = false;
    const sendPending = () => {
      if (!pending || !session) return;
      const text = asTyped(pending, true);
      pending = null;
      send(text);
    };

    const number = tab.attempt;
    const events = new Channel<TerminalMessage>();
    events.onmessage = (message) => {
      if (disposed) return;
      if (isConnectEvent(message)) {
        callbacks.current.onConnectEvent(number, message);
        return;
      }
      const bytes = bytesOf(message);
      if (bytes) {
        term.write(bytes);
        if (!sawOutput) {
          sawOutput = true;
          sendPending();
        }
        return;
      }
      if (typeof message === "object" && "type" in message && message.type === "closed") {
        over = true;
        const now = Date.now();
        if (!message.error && (message.exitCode ?? 0) === 0) {
          // The shell was left on purpose (`exit`, Ctrl-D): the tab goes with it.
          closeTab(tab.id);
        } else if (message.error && remote && session) {
          // The connection went away underneath an open shell. The view tries again.
          term.write(`\r\n${notice(t("terminal.notice.lost", { time: clock(now) }))}\r\n`);
          updateTerminal(tab.id, { status: "failed", note: errorText(message.error), lostAt: now, failedAt: now, retries: 0 });
        } else {
          // Why it ended decides what the banner offers besides trying again.
          if (message.error) callbacks.current.onConnectFailed(number, message.error);
          updateTerminal(tab.id, {
            status: message.error ? "failed" : "closed",
            note: message.error ? errorText(message.error) : t("terminal.notice.exited", { code: message.exitCode }),
            failedAt: now,
          });
        }
      }
    };

    const requested = { cols: term.cols, rows: term.rows };
    // Closing the tab while this is connecting (Cancel does) gives up on it in the core.
    const attemptId = crypto.randomUUID();
    const opening = tab.hostId
      ? api.terminalOpenSsh(tab.hostId, requested.cols, requested.rows, events, attemptId)
      : api.terminalOpenLocal(requested.cols, requested.rows, events);
    opening.then(
      (id) => {
        if (disposed) {
          void api.terminalClose(id);
          return;
        }
        session = id;
        if (over) return;
        if (again) {
          const time = clock(Date.now());
          term.write(`${notice(remote ? t("terminal.notice.reconnected", { time }) : t("terminal.notice.restarted", { time }))}\r\n`);
        }
        updateTerminal(tab.id, { status: "open", note: null, opened: true, lostAt: null, failedAt: null, retries: 0 });
        // Connecting may have added a known host and stamped the host's last use.
        if (tab.hostId) void useStore.getState().refreshVault();
        // The window may have been resized while the connection was being made.
        if (term.cols !== requested.cols || term.rows !== requested.rows) {
          void api.terminalResize(id, term.cols, term.rows);
        }
        if (sawOutput) sendPending();
        else setTimeout(sendPending, 1500);
        if (isActive.current) term.focus();
      },
      (error) => {
        if (disposed) return;
        over = true;
        callbacks.current.onConnectFailed(number, asCoreError(error));
        updateTerminal(tab.id, { status: "failed", note: errorText(error), failedAt: Date.now() });
      },
    );

    return () => {
      disposed = true;
      if (wire.current === here) wire.current = null;
      if (session) void api.terminalClose(session);
      else if (tab.hostId && !over) void api.connectCancel(attemptId);
    };
    // A new attempt is what opens a new session; the tab is read as it was then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.attempt]);

  // The tab in front owns the keyboard.
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => terminal.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div className="h-full w-full pt-3 pr-1 pb-1 pl-3">
      <div ref={mount} className="h-full w-full" />
    </div>
  );
}
