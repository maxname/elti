// The xterm.js screen of a terminal session and the session wired to it: one
// per connection attempt, so the scrollback outlives the connection.

import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { type ISearchOptions, SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type IMarker, type ITerminalAddon, type ITerminalOptions, Terminal } from "@xterm/xterm";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

import { Channel, type ConnectEvent, type CoreError, type Id, type RendererSetting, type Settings, type TerminalMessage, api, asCoreError } from "../../lib/api";
import { readClipboardText, writeClipboardText } from "../../lib/clipboard";
import { isConnectEvent } from "../../lib/connectProgress";
import { errorText } from "../../lib/errors";
import { i18n, locale, t } from "../../lib/i18n";
import { useJournal } from "../../lib/journal";
import { onPanesSettled, panesMoving } from "../../lib/paneMotion";
import { usesCommandKey } from "../../lib/platform";
import { rendererFor, webglFailed } from "../../lib/renderer";
import { pasteKey, terminalKey } from "./keys";
import { listenToShell, patchPane } from "./shellReports";
import { clientFailed, onHost, sessionFor } from "../../lib/persistent";
import { type TerminalPane, allPanes, useStore } from "../../lib/store";
import { chosenTheme, findDecorations, terminalColours, terminalFont } from "../../lib/terminalLook";
import { type Scheme, useTheme } from "../../lib/theme";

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
  /** Pastes text into this shell alone, the way the clipboard would: in the shell's bracketed paste if it asked for it. */
  paste(text: string): void;
  /** A snapshot for the assistant preview, taken only when explicitly requested. */
  assistantContext?(): { selection: string; lastError: string };
  /** Clears the screen and the scrollback. */
  clear(): void;
  /** Copies what is selected, as the copy key does; nothing when nothing is. */
  copy(): void;
  /**
   * Reads the clipboard through the app and follows the usual paste path,
   * including confirmation when several lines could run one by one.
   */
  pasteClipboard(): void;
  /** Selects everything: the screen and the scrollback. */
  selectAll(): void;
  /** Whether some of the output is selected. */
  readonly hasSelection: boolean;
  /** Whether the program in the shell asked for the mouse (vim, htop, tmux): clicks are then its own. */
  readonly mouseTracking: boolean;
  /** Whether keystrokes go anywhere: a shell is open. */
  readonly open: boolean;
  /** Whether the shell takes a paste as text (bracketed paste) rather than running it line by line. */
  readonly bracketed: boolean;
  /** Whether the program asked for the arrows' application form (`ESC O A`, as vim and less do): the phone's key row sends what it asked for. */
  readonly applicationCursor: boolean;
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

/** The options of a screen that come from the settings, in a window that is `scheme`. */
export function lookOf(settings: Settings, scheme: Scheme, host?:string|null, profile?:string|null): ITerminalOptions {
  const look = settings.terminal;
  return {
    fontFamily: terminalFont(look.font).family,
    fontSize: look.fontSize,
    theme: terminalColours(chosenTheme(look,host,profile), scheme,look.themes).theme,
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
export function clock(time: number): string {
  return new Date(time).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export { cwdOfOsc7 } from "../../lib/osc";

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
 * as its pane; every connection attempt ("Reconnect", or a retry after the
 * connection was lost) wires a new session to it, so the scrollback stays.
 */
export function Screen({
  pane,
  active,
  control,
  onSize,
  onFindResults,
  onPaste,
  onTyped,
  onFocus,
  onConnectEvent,
  onConnectFailed,
}: {
  pane: TerminalPane;
  /** Whether it has the keyboard: its tab is in front and it is the pane with the keyboard. */
  active: boolean;
  control: RefObject<ScreenControl | null>;
  onSize(size: { cols: number; rows: number }): void;
  onFindResults(results: FindResults): void;
  /**
   * A paste from the clipboard, before it reaches the shell. True when it
   * was taken care of: it waits for a yes (several lines that the shell
   * would run one by one), or it went to several panes.
   */
  onPaste(text: string, lines: string[]): boolean;
  /**
   * What is typed on the keyboard, on its way to the shell; it goes
   * wherever this says, as typing may go to several panes. Without it, to
   * this shell. Answers to the shell's own queries never come here.
   */
  onTyped?(data: string): void;
  /** The screen took the keyboard (it was clicked, or tabbed into). */
  onFocus?(): void;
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
  const callbacks = useRef({ onFindResults, onPaste, onTyped, onFocus, onSize, onConnectEvent, onConnectFailed });
  callbacks.current = { onFindResults, onPaste, onTyped, onFocus, onSize, onConnectEvent, onConnectFailed };

  // Disk-full or a missing destination stops only the recorder, not the PTY.
  useEffect(() => {
    if (!pane.recording || !pane.sessionId || pane.status !== "open") return;
    let disposed = false;
    const id = pane.sessionId;
    const timer = window.setInterval(() => {
      void api.castActive(id).then(on => {
        if (!disposed && !on) {
          useStore.getState().updateTerminal(pane.id, { recording: false });
          useStore.getState().notify(t("terminal.cast.interrupted"), "error");
        }
      }).catch(() => {});
    }, 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [pane.id, pane.recording, pane.sessionId, pane.status]);

  // The screen.
  useEffect(() => {
    const element = mount.current;
    if (!element) return;
    // An iPad's keyboard has a Mac's keys: ⌘C and ⌘V are the web view's own there too.
    const mac = usesCommandKey(useStore.getState().info?.capabilities.os);

    const term = new Terminal({
      ...lookOf(useStore.getState().settings, useTheme.getState().scheme,pane.hostId,pane.profileId),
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
    // WebGL where it draws right on this device, the browser's own text
    // (xterm's DOM renderer) elsewhere, and from the moment WebGL fails
    // (src/lib/renderer.ts). The screen says which it is, for support and
    // the tests: `data-renderer`.
    let webgl: WebglAddon | null = null;
    const markRenderer = () => (element.dataset.renderer = webgl ? "webgl" : "dom");
    const loadWebgl = () => {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          if (webgl !== addon) return;
          webgl = null;
          webglFailed("contextLost");
          markRenderer();
        });
        term.loadAddon(addon);
        webgl = addon;
      } catch {
        webglFailed("noContext");
      }
      markRenderer();
    };
    const useRenderer = (setting: RendererSetting | undefined) => {
      const wanted = rendererFor(setting).renderer === "webgl";
      if (wanted && !webgl) loadWebgl();
      else if (!wanted && webgl) {
        webgl.dispose();
        webgl = null;
      }
      markRenderer();
    };
    // Ligatures (Settings › Terminal): the addon is fetched the first time
    // they are turned on. WebGL draws from glyphs it made earlier, so it is
    // loaded again after the addon comes or goes, to draw the joined forms.
    let ligatures: ITerminalAddon | null = null;
    let wantLigatures = false;
    let disposed = false;
    const setLigatures = (on: boolean) => {
      wantLigatures = on;
      if (on === (ligatures !== null)) return;
      if (!on) {
        ligatures?.dispose();
        ligatures = null;
        if (webgl) {
          webgl.dispose();
          webgl = null;
          loadWebgl();
        }
        return;
      }
      void import("@xterm/addon-ligatures").then(
        ({ LigaturesAddon }) => {
          if (disposed || !wantLigatures || ligatures) return;
          try {
            const addon = new LigaturesAddon();
            term.loadAddon(addon);
            ligatures = addon;
          } catch {
            // Text is drawn unjoined, as without the setting.
            return;
          }
          if (webgl) {
            webgl.dispose();
            webgl = null;
            loadWebgl();
          }
        },
        () => undefined,
      );
    };
    useRenderer(useStore.getState().settings.terminal.renderer);
    setLigatures(useStore.getState().settings.terminal.ligatures);
    fit.fit();
    callbacks.current.onSize({ cols: term.cols, rows: term.rows });
    // xterm.js draws no cursor in a screen that has never had the keyboard;
    // a pane beside the one with the keyboard shows its hollow cursor all the
    // same (ui-rules §7). There is no public way to say so.
    const core = (term as unknown as { _core?: { coreService?: { isCursorInitialized: boolean } } })._core;
    if (core?.coreService) core.coreService.isCursorInitialized = true;

    // xterm.js says the same way what is typed and what it answers the shell
    // (where the cursor is, what kind of terminal it is). Only what comes of
    // a key, typed text or a paste may go to other panes: those happen while
    // the browser hands it such an event (an input method a moment later).
    let typing = false;
    let typingTimer = 0;
    const onTypingEvent = (event: Event) => {
      typing = true;
      clearTimeout(typingTimer);
      typingTimer = window.setTimeout(() => (typing = false), event.type === "compositionend" ? 20 : 0);
    };
    const typingEvents = ["keydown", "keypress", "input", "compositionend", "paste"];
    for (const type of typingEvents) element.addEventListener(type, onTypingEvent, true);
    // What is pasted into this shell alone (`control.paste`) goes nowhere else.
    let alone = false;
    const onData = term.onData((data) => {
      const route = callbacks.current.onTyped;
      // A key, a paste or a composed text gives one piece of data: the first
      // that comes of it takes the mark, so that an answer parsed a moment
      // later, before the mark would have lapsed, still goes here alone.
      const typed = typing && !alone;
      if (typed) {
        typing = false;
        clearTimeout(typingTimer);
      }
      if (typed && route) route(data);
      else wire.current?.send(data);
    });
    const onFocusIn = () => callbacks.current.onFocus?.();
    element.addEventListener("focusin", onFocusIn);
    const onResize = term.onResize(({ cols, rows }) => {
      callbacks.current.onSize({ cols, rows });
      wire.current?.resize(cols, rows);
    });
    let commandStart: IMarker | undefined;
    let lastError = "";
    const clear = () => {
      term.clear();
      commandStart?.dispose();
      commandStart = undefined;
      lastError = "";
    };
    // The paste key leaves pasting to the web view and sees that it pasted, once (./keys.ts).
    // The way of any paste: asked about first when it would run several
    // lines, into every pane typing goes to, otherwise into this shell.
    const pasteText = (text: string) => {
      if (!disposed && !callbacks.current.onPaste(text, pastedLines(text))) term.paste(text);
    };
    const pasteFailed = () => disposed || useStore.getState().notify(t("terminal.paste.unavailable"), "error");
    const pasting = pasteKey({ paste: pasteText, failed: pasteFailed });
    const copy = () => {
      if (term.hasSelection()) void writeClipboardText(term.getSelection()).catch(() => undefined);
    };
    term.attachCustomKeyEventHandler((event) => terminalKey(event, mac, { clear, copy, paste: pasting.pressed }));

    // A paste of several lines into a shell that would run them one by one
    // waits for a yes, and one that goes to several panes is pasted into
    // each. This listener comes before xterm's own, on its textarea.
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      // Dropped when the paste key already pasted this text itself, or taken care of by the view.
      if (pasting.pasteEvent(text) && !callbacks.current.onPaste(text, pastedLines(text))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    element.addEventListener("paste", onPaste, true);

    // What is selected goes to the clipboard as it is selected, when the settings say so.
    const onSelection = term.onSelectionChange(() => {
      if (!useStore.getState().settings.terminal.copyOnSelect || !term.hasSelection()) return;
      void writeClipboardText(term.getSelection()).catch(() => undefined);
    });

    // Settings changed in their window apply to the screens already open, and
    // so does the appearance, which colours that follow it change with.
    let look = useStore.getState().settings.terminal;
    let scheme = useTheme.getState().scheme;
    const restyle = () => {
      Object.assign(term.options, lookOf(useStore.getState().settings, scheme,pane.hostId,pane.profileId));
      if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    };
    const offSettings = useStore.subscribe((state) => {
      if (state.settings.terminal === look) return;
      const renderer = look.renderer;
      look = state.settings.terminal;
      restyle();
      setLigatures(look.ligatures);
      if (look.renderer !== renderer) useRenderer(look.renderer);
    });
    // The bell flashes the tab, as the settings say.
    const onBell = term.onBell(() => useStore.getState().ring(pane.id));
    // What the shell says of itself (folder, command, branch, title) names the tab.
    const offShell = listenToShell(term, pane.id, pane.hostId !== null || !!pane.quickTarget || !!pane.kubernetes);
    // A failed command's output, for the assistant. Registered after the
    // tab's handlers: xterm asks the newest first, and this one passes each
    // mark on to them.
    const onCommand = term.parser.registerOscHandler(133, (data) => {
      if (data === "C" || data.startsWith("C;")) {
        commandStart?.dispose();
        commandStart = term.registerMarker(0);
      } else if (data.startsWith("D;")) {
        const status = data.split(";")[1];
        if (/^[0-9]{1,3}$/.test(status) && Number(status) !== 0) {
          const buffer = term.buffer.active;
          const end = buffer.baseY + buffer.cursorY;
          const first = commandStart?.line ?? -1;
          const start = first >= 0 && buffer.type === "normal" ? Math.max(end - 48, first) : end + 1;
          const lines = [];
          for (let line = start; line <= end; line++) lines.push(buffer.getLine(line)?.translateToString(true) ?? "");
          lastError = lines.join("\n").trim().slice(-8000) || t("terminal.notice.exited", { code: status });
        }
        commandStart?.dispose();
        commandStart = undefined;
      }
      return false;
    });
    const offTheme = useTheme.subscribe((state) => {
      if (state.scheme === scheme) return;
      scheme = state.scheme;
      restyle();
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

    let readingClipboard = false;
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
          decorations: findDecorations(terminalColours(chosenTheme(look,pane.hostId,pane.profileId), scheme,look.themes)),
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
      paste: (text) => {
        alone = true;
        try {
          term.paste(text);
        } finally {
          alone = false;
        }
      },
      assistantContext: () => ({ selection: term.getSelection(), lastError }),
      clear,
      copy,
      pasteClipboard: () => {
        // Paste from the menu or key row. No keyboard shortcut ran, so the web view pastes
        // nothing by itself, and a page may not read the clipboard
        // (../../lib/clipboard.ts): the shell reads it, and its text goes
        // the way of any paste.
        const target = wire.current;
        if (!target?.open || readingClipboard) return;
        const wasActive = isActive.current;
        readingClipboard = true;
        term.focus();
        void readClipboardText().then((text) => {
          readingClipboard = false;
          if (disposed || wire.current !== target || !target.open || (wasActive && !isActive.current)) return;
          if (text === null) pasteFailed();
          else if (text) pasteText(text);
        });
      },
      selectAll: () => term.selectAll(),
      get hasSelection() {
        return term.hasSelection();
      },
      get mouseTracking() {
        return term.modes.mouseTrackingMode !== "none";
      },
      get open() {
        return wire.current?.open ?? false;
      },
      get bracketed() {
        return term.modes.bracketedPasteMode;
      },
      get applicationCursor() {
        return term.modes.applicationCursorKeysMode;
      },
    };

    return () => {
      disposed = true;
      onBell.dispose();
      offShell();
      onCommand.dispose();
      commandStart?.dispose();
      observer.disconnect();
      offSettled();
      cancelAnimationFrame(frame);
      element.removeEventListener("paste", onPaste, true);
      for (const type of typingEvents) element.removeEventListener(type, onTypingEvent, true);
      element.removeEventListener("focusin", onFocusIn);
      clearTimeout(typingTimer);
      onSelection.dispose();
      offSettings();
      offTheme();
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
    // A pane reopened from last time on a host that would ask something waits for Connect.
    if (!term || pane.held) return;
    const { updateTerminal, closePane } = useStore.getState();
    const remote = pane.hostId !== null || !!pane.quickTarget || !!pane.kubernetes;
    // A shell that comes back says so, under the output of the one before.
    const again = pane.opened;
    // A new shell has said nothing of itself yet: what the one before said goes with it. A host's
    // folder and branch go too, as its shell may not say them again; here the core tells anew.
    patchPane(pane.id, {
      program: null,
      command: null,
      hooked: false,
      shellTitle: null,
      ...(remote ? { cwd: null, branch: null, detached: false } : { seenCwd: null }),
    });

    let session: Id | null = null;
    let disposed = false;
    let over = false;

    // Keystrokes are sent one request at a time so they cannot overtake each
    // other; whatever is typed while a request is in flight goes in the next.
    // What comes before the session is open waits for it: the shell may speak
    // first, and xterm answer it at once. On Windows that answer is awaited:
    // ConPTY asks where the cursor is (ESC[6n) before the shell shows anything.
    let outbox = "";
    let sending = false;
    const send = (data: string) => {
      if (over) return;
      outbox += data;
      flush();
    };
    const flush = () => {
      if (!session || over || sending || !outbox) return;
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
    let pending = pane.initialInput;
    let sawOutput = false;
    const sendPending = () => {
      if (!pending || !session) return;
      const text = asTyped(pending, true);
      pending = null;
      send(text);
    };

    const number = pane.attempt;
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
      if (typeof message === "object" && "type" in message && message.type === "process") {
        // What runs in a terminal here, as the core sees it.
        patchPane(pane.id, { program: message.program, seenCwd: message.cwd, ...(message.program ? {} : { command: null }) });
        return;
      }
      if (typeof message === "object" && "type" in message && message.type === "journal") {
        // A command the shell's hooks said, for the pane's Journal.
        useJournal.getState().note(pane.id, message.entry);
        return;
      }
      if (typeof message === "object" && "type" in message && message.type === "note") {
        // Elti's own line before the shell's first: bash was not there, so sh.
        const key = `terminal.notes.${message.note.code}`;
        term.write(`${notice(i18n.exists(key) ? t(key as "terminal.notes.noBash") : errorText(message.note))}\r\n`);
        return;
      }
      if (typeof message === "object" && "type" in message && message.type === "closed") {
        over = true;
        const now = Date.now();
        // The container went from under the shell: the screen says when, the banner what now.
        if (message.error?.code === "containerStopped") {
          const at = Number(message.error.args.at) || now;
          const code = message.error.args.code;
          const said =
            message.error.args.kind === "vm"
              ? t("terminal.notice.vmStopped", { time: clock(at) })
              : code
                ? t("terminal.notice.containerStopped", { time: clock(at), code })
                : t("terminal.notice.containerStoppedNoCode", { time: clock(at) });
          term.write(`\r\n${notice(said)}\r\n`);
        }
        if (message.withoutStatus) {
          // Over without a word on how the shell ended, on a connection that held: nothing was lost, so nothing
          // is tried again by itself; the banner offers to open it again.
          const note = message.signal
            ? t("terminal.notice.endedBySignal", { signal: message.signal })
            : t("terminal.notice.noExitCode");
          updateTerminal(pane.id, { status: "closed", note, failedAt: now, withoutStatus: true });
        } else if (!message.error && (message.exitCode ?? 0) === 0) {
          // The shell was left on purpose (`exit`, Ctrl-D): the pane goes with it, and the tab with its last pane.
          closePane(pane.id);
        } else if (message.error && remote && session && !clientFailed(message.error.code)) {
          // The connection went away underneath an open shell. The view tries again.
          term.write(`\r\n${notice(t("terminal.notice.lost", { time: clock(now) }))}\r\n`);
          updateTerminal(pane.id, { status: "failed", note: errorText(message.error), lostAt: now, failedAt: now, retries: 0 });
        } else {
          // Why it ended decides what the banner offers besides trying again.
          if (message.error) callbacks.current.onConnectFailed(number, message.error);
          updateTerminal(pane.id, {
            status: message.error ? "failed" : "closed",
            note: message.error ? errorText(message.error) : t("terminal.notice.exited", { code: message.exitCode }),
            failedAt: now,
          });
        }
      }
    };

    const requested = { cols: term.cols, rows: term.rows };
    // Closing the pane while this is connecting (Cancel does) gives up on it in the core.
    const attemptId = crypto.randomUUID();
    const folder = pane.hostId ? localStorage.getItem(`elti.cast.host.${pane.hostId}`) : null;
    // On a host with tmux or screen the pane attaches to its own session there, named once and kept.
    const state = useStore.getState();
    const host = pane.hostId ? state.vault.hosts.find((h) => h.id === pane.hostId) : undefined;
    const ssh = !host?.transport || host.transport.kind === "ssh";
    const attachTo = ssh && onHost(host?.persistentSession) ? sessionFor(pane, allPanes(state.tabs)) : null;
    if (attachTo && attachTo !== pane.session) updateTerminal(pane.id, { session: attachTo });
    const opening = pane.kubernetes
      ? api.terminalOpenKube(pane.kubernetes, requested.cols, requested.rows, events, attemptId)
      : pane.hostId
        ? api.terminalOpenSsh(pane.hostId, requested.cols, requested.rows, events, attemptId, folder ?? undefined, attachTo)
        : pane.quickTarget
          ? api.terminalOpenQuickSsh(pane.quickTarget, requested.cols, requested.rows, events, attemptId)
          : api.terminalOpenLocal(pane.profileId ?? null, requested.cols, requested.rows, events);
    opening.then(
      (id) => {
        if (disposed) {
          void api.terminalClose(id);
          return;
        }
        session = id;
        if (over) return;
        flush();
        if (again) {
          const time = clock(Date.now());
          term.write(`${notice(remote ? t("terminal.notice.reconnected", { time }) : t("terminal.notice.restarted", { time }))}\r\n`);
        }
        // Back after a drop, it is the same session as far as the time open goes.
        const openedAt = pane.lostAt !== null && pane.openedAt ? pane.openedAt : Date.now();
        updateTerminal(pane.id, { sessionId:id, recording:!!folder, status: "open", note: null, opened: true, openedAt, lostAt: null, failedAt: null, retries: 0, withoutStatus: false });
        // Connecting may have added a known host and stamped the host's last use.
        if (pane.hostId || pane.quickTarget) void useStore.getState().refreshVault();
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
        updateTerminal(pane.id, { status: "failed", note: errorText(error), failedAt: Date.now() });
      },
    );

    return () => {
      disposed = true;
      if (wire.current === here) wire.current = null;
      if (session) void api.terminalClose(session);
      else if (remote && !over) void api.connectCancel(attemptId);
    };
    // A new attempt is what opens a new session; the pane is read as it was then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.attempt]);

  // The pane with the keyboard, in the tab in front, has it: at once when
  // the keyboard moves between panes, so that no keystroke goes astray, and
  // again a frame later for a tab that is only now coming into view.
  useLayoutEffect(() => {
    if (!active) return;
    terminal.current?.focus();
    const frame = requestAnimationFrame(() => terminal.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div className="h-full w-full pt-3 pr-1 pb-1 pl-3">
      <div ref={mount} className="h-full w-full" />
    </div>
  );
}
