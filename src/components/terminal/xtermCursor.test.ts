// Screen draws the hollow cursor of a pane that has never had the keyboard
// by setting a field xterm.js keeps to itself (`Screen.tsx`). This fails if
// an update of @xterm/xterm renames or moves it, instead of the hollow
// cursors quietly going missing.

import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";

describe("xterm.js", () => {
  it("still keeps whether the cursor is shown where Screen sets it", () => {
    const term = new Terminal();
    const core = (term as unknown as { _core?: { coreService?: { isCursorInitialized?: unknown } } })._core;
    expect(typeof core?.coreService?.isCursorInitialized).toBe("boolean");
    term.dispose();
  });
});
