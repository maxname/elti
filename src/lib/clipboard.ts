// The clipboard's text, through the shell (tauri-plugin-clipboard-manager)
// rather than the web view. A web view does not let a page read the
// clipboard by itself: WebKitGTK refuses `navigator.clipboard.readText()`
// (seen in a real build, MAK-153), the others ask the user first, and a
// page that asks for a paste (`document.execCommand("paste")`) is as a rule
// refused too. The shell may.
//
// Only text, and only these two commands are allowed (capabilities/default.json).
// Outside the shell (the site's screens, the tests) the web view's own
// clipboard is asked instead.

import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

/** Whether the page is in the shell, which has the plugin. */
const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** What the clipboard holds as text ("" when it holds none); null when it cannot be read. */
export async function readClipboardText(): Promise<string | null> {
  if (isTauri()) {
    try {
      return (await readText()) ?? "";
    } catch (error) {
      // An empty clipboard, or one holding a picture, is an error to the shell: nothing to paste, not a failure.
      // The web view is not asked after the shell: where it answers at all, it first shows a prompt of its own.
      return /empty|not available/i.test(String(error)) ? "" : null;
    }
  }
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

/** Puts `text` on the clipboard; rejects when neither the shell nor the web view would. */
export async function writeClipboardText(text: string): Promise<void> {
  if (isTauri()) {
    try {
      await writeText(text);
      return;
    } catch {
      // The web view is asked next.
    }
  }
  await navigator.clipboard.writeText(text);
}
