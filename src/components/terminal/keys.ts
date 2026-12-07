// The keys a terminal screen keeps for itself rather than hand to the shell
// (xterm.js asks through attachCustomKeyEventHandler before it does anything
// with a key): clearing, and on Windows and Linux copying and pasting.
//
// On a Mac ⌘C and ⌘V belong to the Edit menu (src-tauri/src/menu.rs), which
// has the web view copy and paste; no key comes here. Elsewhere there is no
// menu, and Ctrl+C is the shell's (it interrupts), so the terminal takes
// Ctrl+Shift+C and Ctrl+Shift+V, as GNOME Terminal, Konsole and Windows
// Terminal do.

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
 * which goes the way of any paste (Screen.tsx). The page may not read the
 * clipboard by itself there: WebKitGTK refuses `navigator.clipboard.readText()`
 * (seen in a real build, MAK-153), so the key must not be held back.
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

/** What the clipboard holds as text; null when the web view will not say. */
export async function clipboardText(): Promise<string | null> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

/**
 * Sees that the paste key pasted. The web view is given PASTE_WAIT_MS to
 * hand over its paste event (`pastes()` counts them); in one that does not
 * paste on this key, the clipboard is read and its text pasted, and if that
 * is refused too, `failed()` says so rather than leave the key dead.
 */
export function pasteAfterKey({ pastes, paste, failed, read = clipboardText }: { pastes(): number; paste(text: string): void; failed(): void; read?(): Promise<string | null> }): void {
  const before = pastes();
  setTimeout(() => {
    if (pastes() !== before) return;
    void read().then((text) => {
      if (pastes() !== before) return;
      if (text === null) failed();
      else if (text) paste(text);
    });
  }, PASTE_WAIT_MS);
}
