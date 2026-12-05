// Which tmux or screen session a pane attaches to, and what is said of each kind.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyLanguageSetting } from "./i18n";
import { DEFAULT_SESSION, PERSISTENT_KINDS, clientFailed, kindLabel, lostNote, onHost, roams, sessionFor } from "./persistent";

beforeEach(() => applyLanguageSetting("en"));
afterEach(() => applyLanguageSetting("system"));

describe("the session a pane attaches to", () => {
  it("is elti for the first pane on a host, then the first number no other pane there has", () => {
    const pane = { id: "p1", hostId: "h1" };
    expect(sessionFor(pane, [pane])).toBe(DEFAULT_SESSION);
    const others = [
      { id: "p2", hostId: "h1", session: "elti" },
      { id: "p3", hostId: "h1", session: "elti-3" },
      // Another host's panes take nothing from this one.
      { id: "p4", hostId: "h2", session: "elti-2" },
      // A pane not yet connected has no name to take.
      { id: "p5", hostId: "h1", session: null },
    ];
    expect(sessionFor(pane, [pane, ...others])).toBe("elti-2");
  });

  it("is kept once it has one, whatever else is open: a pane comes back to its own", () => {
    const pane = { id: "p1", hostId: "h1", session: "elti" };
    expect(sessionFor(pane, [pane, { id: "p2", hostId: "h1", session: "elti" }])).toBe("elti");
    expect(sessionFor({ id: "p1", hostId: "h1", session: "work room" }, [])).toBe("work room");
  });

  it("does not count the pane itself as taking its name", () => {
    const pane = { id: "p1", hostId: "h1", session: null };
    expect(sessionFor(pane, [{ ...pane, session: "elti" }])).toBe("elti");
  });
});

describe("the kinds", () => {
  it("are offered in order, and tell where the session lives", () => {
    expect(PERSISTENT_KINDS).toEqual(["off", "tmux", "screen", "mosh", "eternalTerminal"]);
    expect(PERSISTENT_KINDS.filter(onHost)).toEqual(["tmux", "screen"]);
    expect(PERSISTENT_KINDS.filter(roams)).toEqual(["mosh", "eternalTerminal"]);
    expect(onHost(undefined)).toBe(false);
    expect(PERSISTENT_KINDS.map(kindLabel)).toEqual(["Plain shell", "tmux", "screen", "Mosh", "Eternal Terminal"]);
    expect(kindLabel(undefined)).toBe("Plain shell");
  });

  it("say after a lost connection whether what ran goes on", () => {
    expect(lostNote({ session: "elti-2" }, { persistentSession: "tmux" })).toBe(
      "When the connection is back, Elti attaches to the tmux session elti-2 again: what ran in it goes on.",
    );
    // No session named yet, another kind, or no host: a new shell starts.
    const plain = "A new shell starts when the connection is back. Programs that ran outside tmux or screen have been stopped by the server.";
    expect(lostNote({ session: null }, { persistentSession: "tmux" })).toBe(plain);
    expect(lostNote({ session: "elti" }, { persistentSession: "off" })).toBe(plain);
    expect(lostNote({ session: "elti" }, undefined)).toBe(plain);
    applyLanguageSetting("ru");
    expect(lostNote({ session: "elti" }, { persistentSession: "screen" })).toBe(
      "Когда связь вернётся, Elti снова присоединится к сессии screen «elti»: всё, что в ней запущено, продолжает работать.",
    );
  });

  it("tell a local client that never got going from a lost connection", () => {
    expect(clientFailed("persistentClientFailed")).toBe(true);
    expect(clientFailed("exitedAtOnce")).toBe(true);
    expect(clientFailed("terminalConnectionLost")).toBe(false);
    expect(clientFailed(undefined)).toBe(false);
  });
});
