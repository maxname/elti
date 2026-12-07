import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Host, type Settings, type TransferProgress, api } from "./api";
import { type FilesTab, HOME, type TerminalTab, type Transfer, reconnectDelays, useStore } from "./store";

function row(id: string, tabId: string, state: TransferProgress["state"] | null, partial: string | null = null): Transfer {
  return {
    id,
    tabId,
    direction: "upload",
    name: `${id}.bin`,
    source: `/local/${id}.bin`,
    from: "/local",
    to: "/srv",
    progress:
      state === null
        ? null
        : { id, state, transferred: 10, total: 20, current: `${id}.bin`, error: state === "failed" ? { code: "invalid", args: {}, message: "lost" } : null, partial },
  };
}

describe("Clear Finished", () => {
  beforeEach(() => useStore.setState({ transfers: [] }));

  it("clears only the completed transfers of its tab", () => {
    const { addTransfer, clearTransfers } = useStore.getState();
    for (const transfer of [
      row("done", "t1", "done"),
      row("failed", "t1", "failed", "failed.bin.part"),
      row("cancelled", "t1", "cancelled", "cancelled.bin.part"),
      row("cancelledEarly", "t1", "cancelled"),
      row("running", "t1", "running"),
      row("starting", "t1", null),
      row("otherTab", "t2", "done"),
    ]) {
      addTransfer(transfer);
    }

    clearTransfers("t1");

    // Stopped rows stay: only they can carry on from their `.part` or remove it.
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual([
      "failed",
      "cancelled",
      "cancelledEarly",
      "running",
      "starting",
      "otherTab",
    ]);
  });
});

describe("transfer speed in the store", () => {
  beforeEach(() => useStore.setState({ transfers: [] }));

  const report = (transferred: number, patch: Partial<TransferProgress> = {}): TransferProgress => ({
    id: "t",
    state: "running",
    transferred,
    total: 10_000_000,
    current: "t.bin",
    error: null,
    partial: null,
    ...patch,
  });

  it("works out bytes per second from the reports, leaving out what an earlier attempt copied", () => {
    const now = vi.spyOn(Date, "now");
    const { addTransfer, updateTransfer } = useStore.getState();
    addTransfer(row("t", "t1", null));
    // Carrying on from 4 MB: those were not moved now.
    now.mockReturnValue(1000);
    updateTransfer(report(4_000_000, { resumed: 4_000_000 }));
    expect(useStore.getState().transfers[0].rate).toBeNull();
    now.mockReturnValue(2000);
    updateTransfer(report(6_400_000, { resumed: 4_000_000 }));
    expect(useStore.getState().transfers[0].rate).toBeCloseTo(2_400_000);

    now.mockReturnValue(2100);
    updateTransfer(report(10_000_000, { state: "done", resumed: 4_000_000 }));
    expect(useStore.getState().transfers[0].rate).toBeNull();
  });

  it("starts a row that waited, keeping how it treats a taken name", () => {
    const { addTransfer, patchTransfer } = useStore.getState();
    addTransfer({ ...row("q", "t1", null), wait: "waiting", size: 2100 });
    patchTransfer("q", { wait: "asking" });
    expect(useStore.getState().transfers[0].wait).toBe("asking");
    patchTransfer("q", { wait: undefined, onExisting: "keepBoth" });
    const started = useStore.getState().transfers[0];
    expect(started.wait).toBeUndefined();
    expect(started.onExisting).toBe("keepBoth");
    expect(started.size).toBe(2100);
  });

  it("keeps waiting rows when finished ones are cleared", () => {
    const { addTransfer, clearTransfers } = useStore.getState();
    addTransfer({ ...row("q", "t1", null), wait: "waiting" });
    addTransfer(row("done", "t1", "done"));
    clearTransfers("t1");
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual(["q"]);
  });
});

// ---- after a lost connection --------------------------------------------------

function withConnections(patch: Partial<Settings["connections"]>): Settings {
  return { ...DEFAULT_SETTINGS, connections: { ...DEFAULT_SETTINGS.connections, ...patch } };
}

describe("reconnectDelays", () => {
  it("waits 3, 5, 10, 20 and 30 seconds, and 30 for every attempt after", () => {
    expect(reconnectDelays(withConnections({ reconnect: true, reconnectAttempts: 5 }))).toEqual([3, 5, 10, 20, 30]);
    expect(reconnectDelays(withConnections({ reconnect: true, reconnectAttempts: 8 }))).toEqual([3, 5, 10, 20, 30, 30, 30, 30]);
  });

  it("makes only as many attempts as the settings allow", () => {
    expect(reconnectDelays(withConnections({ reconnect: true, reconnectAttempts: 1 }))).toEqual([3]);
    expect(reconnectDelays(withConnections({ reconnect: true, reconnectAttempts: 0 }))).toEqual([]);
  });

  it("makes none when the settings say not to try again by itself", () => {
    expect(reconnectDelays(withConnections({ reconnect: false, reconnectAttempts: 5 }))).toEqual([]);
  });
});

describe("trying a session again", () => {
  const HOST = {
    id: "h1",
    label: "db-primary",
    address: "10.0.4.12",
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  } satisfies Host;

  const pane = () => (useStore.getState().tabs[0] as TerminalTab).panes[0];

  beforeEach(() => {
    useStore.setState({ tabs: [], settings: withConnections({ reconnect: true, reconnectAttempts: 3 }) });
    useStore.getState().openTerminal(HOST, "htop");
  });

  it("starts a new attempt, without the note of the last one or the input meant for the first", () => {
    const id = pane().id;
    useStore.getState().updateTerminal(id, { status: "failed", note: "Connection refused", failedAt: 1 });
    useStore.getState().reconnect(id);
    expect(pane()).toMatchObject({ status: "connecting", note: null, attempt: 1, initialInput: null, retries: 0 });
  });

  it("counts every attempt while the connection is lost", () => {
    const id = pane().id;
    useStore.getState().updateTerminal(id, { status: "failed", lostAt: 1000, failedAt: 1000, retries: 0 });
    useStore.getState().reconnect(id);
    expect(pane().retries).toBe(1);
    useStore.getState().updateTerminal(id, { status: "failed", failedAt: 2000 });
    useStore.getState().reconnect(id);
    expect(pane()).toMatchObject({ retries: 2, attempt: 2 });
  });

  it("starts the count over when asked for after it gave up", () => {
    const id = pane().id;
    useStore.getState().updateTerminal(id, { status: "failed", lostAt: 1000, failedAt: 9000, retries: 3 });
    useStore.getState().reconnect(id);
    expect(pane().retries).toBe(1);
  });

  it("starts over at once when the settings make no attempts of their own", () => {
    useStore.setState({ settings: withConnections({ reconnect: false }) });
    const id = pane().id;
    useStore.getState().updateTerminal(id, { status: "failed", lostAt: 1000, failedAt: 1000, retries: 0 });
    useStore.getState().reconnect(id);
    expect(pane().retries).toBe(1);
  });

  it("does nothing for a pane that is not there", () => {
    const before = useStore.getState().tabs;
    useStore.getState().reconnect("gone");
    expect(useStore.getState().tabs).toEqual(before);
  });
});

// ---- tabs -----------------------------------------------------------------------

describe("closing a tab", () => {
  const files = (id: string): FilesTab => ({ id, kind: "files", hostId: id, title: id, target: `deploy@${id}`, color: null });

  beforeEach(() => useStore.setState({ tabs: ["a", "b", "c"].map(files), activeTab: "b", transfers: [] }));

  it("brings the tab after the one in front forward, like a browser", () => {
    useStore.getState().closeTab("b");
    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(["a", "c"]);
    expect(useStore.getState().activeTab).toBe("c");
  });

  it("brings the one before forward when the last tab closes", () => {
    useStore.setState({ activeTab: "c" });
    useStore.getState().closeTab("c");
    expect(useStore.getState().activeTab).toBe("b");
  });

  it("goes back to the vault when the only tab closes", () => {
    useStore.setState({ tabs: [files("a")], activeTab: "a" });
    useStore.getState().closeTab("a");
    expect(useStore.getState().tabs).toEqual([]);
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("leaves the tab in front where it is when one behind closes", () => {
    useStore.getState().closeTab("a");
    expect(useStore.getState().activeTab).toBe("b");
    useStore.setState({ activeTab: HOME });
    useStore.getState().closeTab("c");
    expect(useStore.getState().activeTab).toBe(HOME);
  });

  it("takes its transfers with it and leaves those of other tabs", () => {
    useStore.setState({ transfers: [row("t1", "b", "done"), row("t2", "a", "running")] });
    useStore.getState().closeTab("b");
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual(["t2"]);
  });

  it("does nothing for a tab that is not there", () => {
    const before = useStore.getState();
    useStore.getState().closeTab("gone");
    expect(useStore.getState().tabs).toBe(before.tabs);
    expect(useStore.getState().activeTab).toBe("b");
  });
});

describe("moving a tab", () => {
  const files = (id: string): FilesTab => ({ id, kind: "files", hostId: id, title: id, target: `deploy@${id}`, color: null });
  const order = () => useStore.getState().tabs.map((t) => t.id);

  beforeEach(() => useStore.setState({ tabs: ["a", "b", "c", "d"].map(files), activeTab: "b", transfers: [] }));

  it("puts it at its new place, and the tab in front stays in front", () => {
    useStore.getState().moveTab("a", 2);
    expect(order()).toEqual(["b", "c", "a", "d"]);
    useStore.getState().moveTab("d", 0);
    expect(order()).toEqual(["d", "b", "c", "a"]);
    expect(useStore.getState().activeTab).toBe("b");
  });

  it("stops at the ends", () => {
    useStore.getState().moveTab("b", 99);
    expect(order()).toEqual(["a", "c", "d", "b"]);
    useStore.getState().moveTab("c", -3);
    expect(order()).toEqual(["c", "a", "d", "b"]);
  });

  it("changes nothing for a tab already there, or one that is not open", () => {
    const before = useStore.getState().tabs;
    useStore.getState().moveTab("b", 1);
    useStore.getState().moveTab("a", -1);
    useStore.getState().moveTab("gone", 2);
    expect(useStore.getState().tabs).toBe(before);
  });
});

// ---- the settings, saved one change at a time --------------------------------

describe("saving the settings", () => {
  const fontSize = (size: number) => (s: Settings) => ({ ...s, terminal: { ...s.terminal, fontSize: size } });
  /** The saves the core has been asked for, each answered when the test says. */
  let saves: { settings: Settings; answer(kept: Settings): void; refuse(error: unknown): void }[];
  /** Saves not answered yet: the queue is the module's, so a test must not leave one waiting. */
  let waiting: Set<(kept: Settings) => void>;

  beforeEach(() => {
    saves = [];
    waiting = new Set();
    useStore.setState({ settings: DEFAULT_SETTINGS, notice: null });
    vi.spyOn(api, "settingsSave").mockImplementation(
      (settings) =>
        new Promise((resolve, reject) => {
          const answer = (kept: Settings) => {
            waiting.delete(answer);
            resolve(kept);
          };
          waiting.add(answer);
          saves.push({
            settings,
            answer,
            refuse: (error) => {
              waiting.delete(answer);
              reject(error);
            },
          });
        }),
    );
  });

  afterEach(async () => {
    // Answers whatever is still waiting, until the queue has run dry.
    for (let round = 0; round < 20; round += 1) {
      await settle();
      if (waiting.size === 0) break;
      for (const answer of [...waiting]) answer(DEFAULT_SETTINGS);
    }
  });

  /** Lets the queue move on to the next save. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("shows a change at once, before the core has kept it", () => {
    void useStore.getState().saveSettings(fontSize(15));
    expect(useStore.getState().settings.terminal.fontSize).toBe(15);
  });

  it("sends one change at a time, in the order made, each on top of the last", async () => {
    const first = useStore.getState().saveSettings(fontSize(15));
    const second = useStore.getState().saveSettings((s) => ({ ...s, terminal: { ...s.terminal, cursorBlink: !s.terminal.cursorBlink } }));
    await settle();
    // The second waits for the first.
    expect(saves).toHaveLength(1);
    expect(saves[0].settings.terminal.fontSize).toBe(15);
    saves[0].answer(saves[0].settings);
    await first;
    await settle();
    expect(saves).toHaveLength(2);
    // It carries the first change too: nothing is undone by a later save.
    expect(saves[1].settings.terminal).toMatchObject({ fontSize: 15, cursorBlink: !DEFAULT_SETTINGS.terminal.cursorBlink });
    saves[1].answer(saves[1].settings);
    await second;
  });

  it("shows what the core kept only once nothing newer is on the way", async () => {
    void useStore.getState().saveSettings(fontSize(99));
    const last = useStore.getState().saveSettings(fontSize(16));
    await settle();
    // The core brings 99 into range; by then 16 is on its way and stays shown.
    saves[0].answer({ ...saves[0].settings, terminal: { ...saves[0].settings.terminal, fontSize: 32 } });
    await settle();
    expect(useStore.getState().settings.terminal.fontSize).toBe(16);
    saves[1].answer({ ...saves[1].settings, terminal: { ...saves[1].settings.terminal, fontSize: 16 } });
    await last;
    expect(useStore.getState().settings.terminal.fontSize).toBe(16);

    void useStore.getState().saveSettings(fontSize(99));
    await settle();
    saves[2].answer({ ...saves[2].settings, terminal: { ...saves[2].settings.terminal, fontSize: 32 } });
    await settle();
    expect(useStore.getState().settings.terminal.fontSize).toBe(32);
  });

  it("does not let settings from another window overwrite a change on its way", async () => {
    const saving = useStore.getState().saveSettings(fontSize(15));
    useStore.getState().receiveSettings(fontSize(11)(DEFAULT_SETTINGS));
    expect(useStore.getState().settings.terminal.fontSize).toBe(15);
    await settle();
    saves[0].answer(saves[0].settings);
    await saving;
    useStore.getState().receiveSettings(fontSize(11)(DEFAULT_SETTINGS));
    expect(useStore.getState().settings.terminal.fontSize).toBe(11);
  });

  it("puts back what the core has when a change is refused, and says so", async () => {
    vi.spyOn(api, "settings").mockResolvedValue(DEFAULT_SETTINGS);
    const saving = useStore.getState().saveSettings(fontSize(15));
    await settle();
    saves[0].refuse({ code: "settingsNotWritten", args: { reason: "disk full" }, message: "the settings could not be written" });
    await saving;
    expect(useStore.getState().settings.terminal.fontSize).toBe(DEFAULT_SETTINGS.terminal.fontSize);
    expect(useStore.getState().notice?.text).toMatch(/settings/i);
  });

  it("keeps going after a refusal: the next change is still sent", async () => {
    vi.spyOn(api, "settings").mockResolvedValue(DEFAULT_SETTINGS);
    const first = useStore.getState().saveSettings(fontSize(15));
    const second = useStore.getState().saveSettings(fontSize(16));
    await settle();
    saves[0].refuse(new Error("gone"));
    await first;
    await settle();
    expect(saves).toHaveLength(2);
    saves[1].answer(saves[1].settings);
    await second;
    expect(useStore.getState().settings.terminal.fontSize).toBe(16);
    // The refused save did not read the core's settings over the newer change.
    expect(api.settings).not.toHaveBeenCalled();
  });

  it("keeps what it shows when the core cannot be asked for its settings either", async () => {
    vi.spyOn(api, "settings").mockRejectedValue(new Error("gone"));
    const saving = useStore.getState().saveSettings(fontSize(15));
    await settle();
    saves[0].refuse(new Error("gone"));
    await saving;
    expect(useStore.getState().settings.terminal.fontSize).toBe(15);
  });
});
