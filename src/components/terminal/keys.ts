// The keys a terminal screen keeps for itself rather than hand to the shell
// (xterm.js asks through attachCustomKeyEventHandler before it does anything
// with a key): clearing, and on Windows and Linux copying and pasting.
//
// On a Mac ⌘C and ⌘V belong to the Edit menu (src-tauri/src/menu.rs), which
// has the web view copy and paste; no key comes here. Elsewhere there is no
// menu, and Ctrl+C is the shell's (it interrupts), so the terminal takes
// Ctrl+Shift+C and Ctrl+Shift+V, as GNOME Terminal, Konsole and Windows
// Terminal do.

import { readClipboardText } from "../../lib/clipboard";
import { type KeyLike, whichShortcut } from "../../lib/shortcuts";

/** What a screen does for the keys it keeps. */
export interface TerminalKeyActions {
  clear(): void;
  /** Copies what is selected; nothing when nothing is. */
  copy(): void;
  /** The paste key went down: the web view pastes by itself, and this sees that it did. */
  paste(): void;
}

/**
 * Whether xterm.js may go on with the key: false when the screen kept it.
 *
 * Copying is the screen's own doing, and the key is kept from the web view
 * (Ctrl+Shift+C opens the inspector's element picker in some). Pasting is
 * left to the web view: WebKitGTK and Chromium (WebView2) both take
 * Ctrl+Shift+V for "paste as plain text" and hand the page a paste event,
 * which goes the way of any paste (Screen.tsx). The key is not held back:
 * the web view's own paste is the first way, and only where none comes is
 * the clipboard read through the shell (the page itself may not: WebKitGTK
 * refuses `navigator.clipboard.readText()`, seen in a real build, MAK-153).
 */
export function terminalKey(event: KeyLike & Pick<KeyboardEvent, "type"> & Partial<Pick<KeyboardEvent, "preventDefault">>, mac: boolean, actions: TerminalKeyActions): boolean {
  if (event.type !== "keydown") return true;
  // Option+Cmd+K on a Mac, where Cmd+K opens the palette; Ctrl+Shift+K elsewhere.
  const which = whichShortcut(event, mac ? ["clearTerminal"] : ["clearTerminal", "copySelection", "pasteClipboard"], mac);
  if (which === null) return true;
  if (which === "clearTerminal") actions.clear();
  else if (which === "copySelection") {
    event.preventDefault?.();
    actions.copy();
  } else actions.paste();
  return false;
}

/** How long the web view has to paste after the key before the screen tries by itself. */
export const PASTE_WAIT_MS = 300;

/** What the clipboard holds as text, read by the shell (../../lib/clipboard.ts); null when it cannot be read. */
export const clipboardText = readClipboardText;

/** How long after the screen pasted by itself the web view's own paste of the same text is still taken for the same key. */
export const PASTE_LATE_MS = 5000;

/** The paste key of one screen: what it does once the key is down, and what it makes of the web view's paste events. */
export interface PasteKey {
  /** The paste key went down. */
  pressed(): void;
  /**
   * The web view handed over a paste of `text`. False when it is to be
   * dropped: the screen already pasted this text for the same key.
   */
  pasteEvent(text: string): boolean;
}

/**
 * Sees that the paste key pastes, once. The web view is given PASTE_WAIT_MS
 * to hand over its paste event; in one that does not paste on this key, the
 * clipboard is read through the shell and its text pasted, and if that fails too,
 * `failed()` says so rather than leave the key dead.
 *
 * A web view may be slow rather than silent: its paste event then comes
 * after the screen has pasted by itself. In a terminal a second paste runs
 * the commands again, so for PASTE_LATE_MS after its own paste the screen
 * drops one paste event with the same text. And a paste event that came
 * first, even while the clipboard was being read, leaves the screen nothing
 * to do.
 */
export function pasteKey({ paste, failed, read = clipboardText }: { paste(text: string): void; failed(): void; read?(): Promise<string | null> }): PasteKey {
  /** The web view's paste events so far. */
  let events = 0;
  /** What the screen pasted by itself, each until the web view's paste of it is no longer expected. */
  let own: { text: string; until: number }[] = [];
  return {
    pressed() {
      const before = events;
      setTimeout(() => {
        if (events !== before) return;
        void read().then((text) => {
          if (events !== before) return;
          if (text === null) failed();
          else if (text) {
            own.push({ text, until: Date.now() + PASTE_LATE_MS });
            paste(text);
          }
        });
      }, PASTE_WAIT_MS);
    },
    pasteEvent(text) {
      const now = Date.now();
      own = own.filter((pasted) => pasted.until > now);
      const late = own.findIndex((pasted) => pasted.text === text);
      if (late >= 0) {
        own.splice(late, 1);
        return false;
      }
      events += 1;
      return true;
    },
  };
}
