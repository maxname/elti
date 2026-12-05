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
export type PhoneSection = "hosts" | "environments" | "snippets" | "settings";

/**
 * The sections there are on this system: Environments only where there are
 * shells to open (not on iOS).
 */
export function phoneSections(capabilities: Pick<Capabilities, "environments"> | null | undefined): PhoneSection[] {
  return capabilities?.environments ? ["hosts", "environments", "snippets", "settings"] : ["hosts", "snippets", "settings"];
}
