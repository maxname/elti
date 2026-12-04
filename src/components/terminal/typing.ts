// Where what is typed and pasted in a pane of a split terminal goes: to that
// pane, or to every pane typing goes to while it goes to several.

import { type TerminalTab, layoutOrder } from "../../lib/store";

/** A paste of this many lines or more asks first, unless the shell takes pastes as text. */
export const PASTE_ASK_LINES = 2;

/** What a paste needs to know of a screen it would go to. */
export interface PasteTarget {
  /** A shell is open: keystrokes go somewhere. */
  readonly open: boolean;
  /** The shell takes a paste as text (bracketed paste). */
  readonly bracketed: boolean;
}

/**
 * The panes that what is typed in pane `from` goes to: while typing goes to
 * several panes and `from` is one of them, all of them (left to right, top
 * to bottom); otherwise `from` alone. Panes not connected are left in: they
 * take nothing (their wire is closed) and say so.
 */
export function typingTargets(tab: TerminalTab, from: string): string[] {
  if (!tab.broadcast?.includes(from)) return [from];
  return layoutOrder(tab.layout).filter((id) => tab.broadcast?.includes(id));
}

/**
 * What becomes of a paste of `lines` lines that goes to `targets`: asked
 * about first (once, for all of them) when several lines would run one by
 * one in an open shell that does not take pastes as text and the settings
 * say to ask; pasted into each when there are several; otherwise left to
 * xterm.js in the screen it was pasted into.
 */
export function pasteAction(
  lines: number,
  targets: readonly PasteTarget[],
  askFirst: boolean,
): "ask" | "each" | "here" {
  if (askFirst && lines >= PASTE_ASK_LINES && targets.some((target) => target.open && !target.bracketed)) return "ask";
  return targets.length > 1 ? "each" : "here";
}
