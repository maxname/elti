// Which shell the main window gets: the phone's on iOS and Android whatever
// their size, and in a window as narrow as a phone; the desktop's otherwise.

import { describe, expect, it } from "vitest";

import { PHONE_WIDTH, chooseShell, isMobileOs, phoneSections } from "./layout";

describe("chooseShell", () => {
  it("lays out iOS and Android as a phone, a tablet's width or not", () => {
    for (const os of ["ios", "android"]) {
      expect(isMobileOs(os)).toBe(true);
      expect(chooseShell(os, 390)).toBe("phone");
      expect(chooseShell(os, 1366)).toBe("phone");
    }
  });

  it("lays out the desktops as a desktop", () => {
    for (const os of ["macos", "windows", "linux"]) {
      expect(isMobileOs(os)).toBe(false);
      expect(chooseShell(os, 1280)).toBe("desktop");
      expect(chooseShell(os, PHONE_WIDTH)).toBe("desktop");
    }
  });

  it("lays out a window narrower than a phone held sideways as a phone", () => {
    expect(chooseShell("macos", PHONE_WIDTH - 1)).toBe("phone");
    expect(chooseShell("linux", 375)).toBe("phone");
  });
});

describe("phoneSections", () => {
  it("has Environments where the core lists them", () => {
    // Everywhere now: on iOS, the containers on the saved hosts.
    expect(phoneSections({ environments: true })).toEqual(["hosts", "environments", "snippets", "forwards", "settings"]);
    // A core from before them.
    expect(phoneSections({ environments: false })).toEqual(["hosts", "snippets", "forwards", "settings"]);
    // Before the core has answered, nothing is promised.
    expect(phoneSections(null)).toEqual(["hosts", "snippets", "forwards", "settings"]);
  });
});
