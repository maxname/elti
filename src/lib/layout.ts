// Which shell the main window is: the desktop one (title bar, tab strip,
// sidebar) or the phone one (a bar on top, the sections in a bar at the
// bottom, a session on the whole screen).
//
// A phone or tablet (iOS, Android) always gets the phone shell; so does a
// window narrower than a phone held sideways, which only a browser can make
// (desktop windows are kept 760 px wide or more), for working on the phone
// shell without a phone.

import { useEffect, useState } from "react";

import type { Capabilities } from "./api";
import type { Os } from "./platform";

export type Shell = "desktop" | "phone";

/** Narrower than this, the window is laid out as a phone. */
export const PHONE_WIDTH = 600;

/** iOS and Android: phones and tablets. */
export function isMobileOs(os: Os): boolean {
  return os === "ios" || os === "android";
}

export function chooseShell(os: Os, width: number): Shell {
  return isMobileOs(os) || width < PHONE_WIDTH ? "phone" : "desktop";
}

function viewportWidth(): number {
  return typeof window === "undefined" ? Number.POSITIVE_INFINITY : window.innerWidth;
}

/** The shell for the system, chosen again when the window is resized or the phone turned. */
export function useShell(os: Os): Shell {
  const [width, setWidth] = useState(viewportWidth);
  useEffect(() => {
    const resized = () => setWidth(viewportWidth());
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  return chooseShell(os, width);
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
