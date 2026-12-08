// Which shell the main window is: the desktop one (title bar, tab strip,
// sidebar), the phone one (a bar on top, the sections in a bar at the
// bottom, a session on the whole screen) or the tablet one (the phone's
// sections in a column on the left, the sessions beside it, split into panes
// as on a computer).
//
// iOS and Android get the phone shell, and from TABLET_WIDTH on, on a screen
// that is not a phone's, the tablet one: the same pages in two columns. A
// desktop window narrower than a phone held sideways, which only a browser
// can make (desktop windows are kept 760 px wide or more), gets the phone
// shell too, for working on it without a phone.

import { useEffect, useState } from "react";

import type { Capabilities } from "./api";
import type { Os } from "./platform";

export type Shell = "desktop" | "phone" | "tablet";

/** Narrower than this, a desktop window is laid out as a phone. */
export const PHONE_WIDTH = 600;

/**
 * From this width on, iOS and Android get two columns. It sits between what
 * the systems themselves call narrow and wide. Narrow, one column: Slide Over
 * (320 and 375 pt), a third and a half of an 11-inch iPad in Split View (375
 * and 592 pt), a 7-inch Android tablet upright (600 dp). Wide, two columns:
 * a half of a 13-inch iPad (678 pt), an opened foldable (673 dp and up), an
 * iPad mini upright (744 pt), two thirds of an 11-inch iPad (809 pt), and
 * every full screen beyond. The column of sections is 280 pt there, which
 * leaves the session a phone's width at the least.
 */
export const TABLET_WIDTH = 660;

/**
 * A screen whose short side is under this is a phone's, however wide it is
 * held sideways (the largest are 440 pt; the smallest tablets 600): it keeps
 * the phone shell, since two columns and a keyboard leave no room in 400 pt
 * of height. The screen's size, not the window's: a keyboard or Split View
 * changes the window, never the screen.
 */
export const TABLET_SHORT_SIDE = 500;

/** iOS and Android: phones and tablets. */
export function isMobileOs(os: Os): boolean {
  return os === "ios" || os === "android";
}

/**
 * The shell for a window `width` wide on `os`. `screenShort` is the short side
 * of the screen the window is on, where it is known.
 */
export function chooseShell(os: Os, width: number, screenShort: number = Number.POSITIVE_INFINITY): Shell {
  if (!isMobileOs(os)) return width < PHONE_WIDTH ? "phone" : "desktop";
  return width >= TABLET_WIDTH && screenShort >= TABLET_SHORT_SIDE ? "tablet" : "phone";
}

function viewportWidth(): number {
  return typeof window === "undefined" ? Number.POSITIVE_INFINITY : window.innerWidth;
}

/** The short side of the screen; unknown (a test, a web view that does not say) counts as large. */
function screenShortSide(): number {
  if (typeof window === "undefined" || !window.screen) return Number.POSITIVE_INFINITY;
  const short = Math.min(window.screen.width, window.screen.height);
  return short > 0 ? short : Number.POSITIVE_INFINITY;
}

/**
 * The shell for the system, chosen again when the window is resized or the
 * device turned: an iPad taken into Split View goes from two columns to one
 * and back, with its sessions open throughout (src/views/phone/PhoneShell.tsx
 * draws both from the same tree).
 */
export function useShell(os: Os): Shell {
  const [size, setSize] = useState(() => ({ width: viewportWidth(), short: screenShortSide() }));
  useEffect(() => {
    const resized = () =>
      setSize((last) => {
        const next = { width: viewportWidth(), short: screenShortSide() };
        return next.width === last.width && next.short === last.short ? last : next;
      });
    window.addEventListener("resize", resized);
    window.addEventListener("orientationchange", resized);
    return () => {
      window.removeEventListener("resize", resized);
      window.removeEventListener("orientationchange", resized);
    };
  }, []);
  return chooseShell(os, size.width, size.short);
}

/** Whether a phone's bottom sheets and whole-screen pages are in use: the phone shell on iOS and Android, not the tablet's two columns. */
export function useIsPhoneLayout(os: Os): boolean {
  return useShell(os) === "phone" && isMobileOs(os);
}

/** The sections of the phone shell's bottom bar. */
export type PhoneSection = "hosts" | "environments" | "snippets" | "forwards" | "settings";

/**
 * The sections there are on this system: Environments where the core lists
 * them (everywhere now: on iOS, the containers on the saved hosts), not with a
 * core from before them. Port Forwarding is a section, not a page of
 * Settings: tunnels are switched on and off every day. Five at the most,
 * which is as many as a bar 320 pt wide has room to name.
 */
export function phoneSections(capabilities: Pick<Capabilities, "environments"> | null | undefined): PhoneSection[] {
  return capabilities?.environments ? ["hosts", "environments", "snippets", "forwards", "settings"] : ["hosts", "snippets", "forwards", "settings"];
}

/** More than this much of the layout hidden at the bottom: the keyboard is up. */
const KEYBOARD_MIN = 120;

/** Whether a screen `visible` tall out of a layout `layout` tall has the keyboard over it. */
export function keyboardUp(layout: number, visible: number): boolean {
  return layout - visible > KEYBOARD_MIN;
}

/**
 * Keeps the phone shell to the part of the screen the keyboard leaves
 * (`--phone-height`), so that the key row and the cursor stay above it: iOS
 * lays the keyboard over the page rather than making the page shorter.
 * Says whether the keyboard is up.
 */
export function usePhoneViewport(on: boolean): boolean {
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const viewport = typeof window === "undefined" ? null : window.visualViewport;
    if (!on || !viewport) return;
    const root = document.documentElement;
    const update = () => {
      root.style.setProperty("--phone-height", `${Math.round(viewport.height)}px`);
      setKeyboard(keyboardUp(window.innerHeight, viewport.height));
      // iOS scrolls the page to bring a field into view; the page is the screen.
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      root.style.removeProperty("--phone-height");
    };
  }, [on]);
  return keyboard;
}

/**
 * Whether a key came from a keyboard with keys of its own, going by what an
 * on-screen one never sends while it is down: a chord with Cmd, Ctrl or Alt,
 * an arrow, Escape, Tab, a function key or a character. Enter and Backspace
 * say nothing (Android's on-screen keyboards send them as they are), nor do
 * the modifiers by themselves or a key the system does not name.
 */
export function isHardwareKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "isComposing">): boolean {
  const { key } = event;
  if (event.isComposing || !key || key === "Unidentified" || key === "Process" || key === "Dead") return false;
  if (key === "Meta" || key === "Control" || key === "Alt" || key === "Shift" || key === "CapsLock") return false;
  if (key === "Enter" || key === "Backspace") return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  return key.length === 1 || key.startsWith("Arrow") || key === "Escape" || key === "Tab" || /^F\d+$/.test(key);
}

/**
 * Whether a keyboard with keys of its own is in use (an iPad's Magic
 * Keyboard): one of its keys was pressed while the on-screen keyboard was
 * down. The on-screen keyboard coming up says it is gone. There is no way to
 * ask the system, so until a key is pressed the answer is no.
 */
export function useHardwareKeyboard(on: boolean, screenKeyboardUp: boolean): boolean {
  const [hardware, setHardware] = useState(false);
  useEffect(() => {
    if (!on || screenKeyboardUp) {
      setHardware(false);
      return;
    }
    const pressed = (event: KeyboardEvent) => {
      if (isHardwareKey(event)) setHardware(true);
    };
    window.addEventListener("keydown", pressed, true);
    return () => window.removeEventListener("keydown", pressed, true);
  }, [on, screenKeyboardUp]);
  return hardware;
}
