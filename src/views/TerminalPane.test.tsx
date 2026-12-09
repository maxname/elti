// A terminal of one pane on a stand-in core. A paste: when it asks first,
// what the sheet shows, and what reaches the shell (a paste into several
// panes at once is in TerminalSplit.test.tsx, the decision alone in
// layout.test.ts). A connection that fails or is lost: what the pane says,
// and that trying again opens a new session.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TabStrip, WindowChrome } from "../components/chrome";
import { asTyped, cwdOfOsc7, pastedLines } from "../components/terminal/Screen";
import { type AppInfo, DEFAULT_SETTINGS, type Host, type Settings, type TerminalMessage, api } from "../lib/api";
import { assistant } from "../lib/assistant";
import { i18n } from "../lib/i18n";
import { useJournal } from "../lib/journal";
import { snapshotTabs } from "../lib/lastTabs";
import { dockerList, macList } from "../test/environments";
import { type TerminalTab, allPanes, useStore } from "../lib/store";
import { TerminalView } from "./TerminalView";

// The screen is xterm.js, which jsdom cannot draw: a stand-in keeps what it
// hands on as typed, and says whether the shell asked for bracketed paste.

interface FakeScreen {
  element: HTMLElement | null;
  data: ((data: string) => void) | null;
  focused: boolean;
  modes: { bracketedPasteMode: boolean };
  title: ((title: string) => void) | null;
}

const fake = vi.hoisted(() => ({
  screens: [] as FakeScreen[],
  bracketed: false,
  osc: new Map<number, (data: string) => boolean>(),
  lines: [] as string[],
  written: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
  Channel: class {
    onmessage: (message: unknown) => void = () => {};
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    modes = { bracketedPasteMode: fake.bracketed };
    element: HTMLElement | null = null;
    data: ((data: string) => void) | null = null;
    focused = false;
    constructor() {
      fake.screens.push(this);
    }
    loadAddon() {}
    open(element: HTMLElement) {
      this.element = element;
    }
    focus() {
      this.focused = true;
    }
    write(data: string | Uint8Array) {
      fake.written.push(typeof data === "string" ? data : new TextDecoder().decode(data));
    }
    clear() { fake.lines = []; }
    // As xterm.js does: a paste is handed on like typing.
    paste(text: string) {
      this.data?.(text);
    }
    dispose() {}
    clearSelection() {}
    hasSelection() {
      return false;
    }
    getSelection() {
      return "";
    }
    registerMarker() {
      return { line: fake.lines.length, dispose() {} };
    }
    buffer = {
      active: {
        type: "normal",
        baseY: 0,
        get cursorY() { return fake.lines.length - 1; },
        getLine: (line: number) => ({ translateToString: () => fake.lines[line] }),
      },
    };
    attachCustomKeyEventHandler() {}
    onData(handler: (data: string) => void) {
      this.data = handler;
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    onSelectionChange() {
      return { dispose() {} };
    }
    onBell() {
      return { dispose() {} };
    }
    title: ((title: string) => void) | null = null;
    onTitleChange(handler: (title: string) => void) {
      this.title = handler;
      return { dispose() {} };
    }
    parser = {
      registerOscHandler(code: number, handler: (data: string) => boolean) {
        // Every handler of a code, called newest first until one takes the
        // sequence, as xterm does; `osc.get(code)` runs them.
        type Chain = ((data: string) => boolean) & { handlers?: ((data: string) => boolean)[] };
        const handlers = (fake.osc.get(code) as Chain | undefined)?.handlers ?? [];
        handlers.push(handler);
        const run: Chain = (data: string) => [...handlers].reverse().some((each) => each(data));
        run.handlers = handlers;
        fake.osc.set(code, run);
        return { dispose() {} };
      },
    };
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {
      return { dispose() {} };
    }
    findNext() {}
    findPrevious() {}
    clearDecorations() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} } }));

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const DB: Host = {
  id: "db",
  label: "db-primary",
  address: "10.0.4.12",
  port: 22,
  username: "deploy",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: "blue",
  agentAccess: false,
  lastConnectedAt: null,
  updatedAt: 0,
};

let writes: string[];
let channel: { onmessage(message: TerminalMessage): void } | null;
let saved: Settings[];

const tick = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const theScreen = () => fake.screens.at(-1)!;

function paste(text: string) {
  return fireEvent.paste(theScreen().element!, { clipboardData: { getData: () => text } });
}

function Live() {
  const now = useStore((s) => s.tabs.find((t) => t.kind === "terminal")) as TerminalTab | undefined;
  return now ? <TerminalView tab={now} active /> : null;
}

async function openOn(host: Host | null) {
  useStore.getState().openTerminal(host);
  render(
    <WindowChrome mac>
      <Live />
      <div id="overlay" />
    </WindowChrome>,
  );
  await tick();
}

function settingsWith(terminal: Partial<Settings["terminal"]>): Settings {
  return { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, ...terminal } };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  fake.screens = [];
  fake.osc.clear();
  fake.lines = [];
  fake.written = [];
  fake.bracketed = false;
  writes = [];
  saved = [];
  channel = null;
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(api, "terminalOpenSsh").mockImplementation(async (_host, _cols, _rows, events) => {
    channel = events as unknown as typeof channel;
    return "s-db";
  });
  vi.spyOn(api, "terminalOpenLocal").mockResolvedValue("s-local");
  vi.spyOn(api, "terminalWrite").mockImplementation(async (_id, data) => {
    writes.push(data);
  });
  vi.spyOn(api, "terminalClose").mockResolvedValue(undefined);
  vi.spyOn(api, "terminalResize").mockResolvedValue(undefined);
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => {
    saved.push(settings);
    return settings;
  });
  const vault = useStore.getState().vault;
  useStore.setState({ info: INFO, tabs: [], settings: DEFAULT_SETTINGS, vault: { ...vault, hosts: [DB], snippets: [] } });
});

afterEach(async () => {
  await tick();
  useStore.setState({ tabs: [], environments: null });
});

describe("an unsaved SSH terminal", () => {
  const target = { address: "203.0.113.10", username: "deploy", port: 2222 };

  async function openQuick() {
    useStore.getState().openQuickSsh(target);
    render(
      <WindowChrome mac>
        <TabStrip />
        <Live />
        <div id="overlay" />
      </WindowChrome>,
    );
    await tick();
  }

  it("uses the SSH attempt ID to cancel an unfinished session", async () => {
    const opening = vi.spyOn(api, "terminalOpenQuickSsh").mockReturnValue(new Promise(() => {}));
    vi.spyOn(api, "connectCancel").mockResolvedValue(undefined);
    await openQuick();
    expect(opening).toHaveBeenCalledWith(target, expect.any(Number), expect.any(Number), expect.anything(), expect.any(String));
    expect(api.terminalOpenLocal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    expect(api.connectCancel).toHaveBeenCalledWith(opening.mock.calls[0][4]);
    expect(useStore.getState().tabs).toHaveLength(0);
  });

  it("shows a refused host key and reconnects to the same target after a retry or drop", async () => {
    const opening = vi.spyOn(api, "terminalOpenQuickSsh").mockImplementation(async (_target, _cols, _rows, events) => {
      channel = events as unknown as typeof channel;
      return "quick";
    });
    opening.mockRejectedValueOnce({ code: "hostKeyRejected", args: { target: "203.0.113.10" }, message: "refused" });
    await openQuick();
    expect(screen.getByRole("heading", { name: "Could not connect to 203.0.113.10" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Try Again/ }));
    await tick();
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: { code: "io", args: {}, message: "reset" } }));
    fireEvent.click(screen.getByRole("button", { name: "Reconnect Now" }));
    await tick();
    expect(opening.mock.calls.map(([destination]) => destination)).toEqual([target, target, target]);
  });

  it("marks the tab and journal as unsaved, then saves without reopening its shell", async () => {
    const opening = vi.spyOn(api, "terminalOpenQuickSsh").mockResolvedValue("quick");
    const savedHost = { ...DB, ...target, id: "saved-quick", label: "My SSH host" };
    const save = vi.spyOn(api, "hostSave").mockResolvedValue(savedHost);
    vi.spyOn(api, "vault").mockImplementation(async () => ({
      ...useStore.getState().vault,
      hosts: save.mock.calls.length ? [DB, savedHost] : [DB],
    }));
    vi.spyOn(api, "persistentTools").mockResolvedValue({ mosh: false, et: false, supported: true });
    await openQuick();
    const store = useStore.getState();
    const pane = allPanes(store.tabs)[0];
    expect(snapshotTabs(store.tabs, store.activeTab).tabs).toHaveLength(0);
    expect(screen.getByRole("button", { name: /203.0.113.10.*Unsaved/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show journal" }));
    expect(screen.getByRole("complementary", { name: "Journal" })).toHaveTextContent("This host is unsaved.");
    fireEvent.click(screen.getByRole("button", { name: "Save Host…" }));
    let editor = screen.getByRole("dialog");
    expect(within(editor).getByLabelText("Address")).toHaveValue(target.address);
    expect(within(editor).getByLabelText("Port")).toHaveValue(String(target.port));
    expect(within(editor).getByLabelText("User")).toHaveValue(target.username);
    fireEvent.click(within(editor).getByRole("button", { name: /Cancel/ }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save Host…" }));
    editor = screen.getByRole("dialog");
    fireEvent.change(within(editor).getByLabelText("Label"), { target: { value: savedHost.label } });
    await act(async () => fireEvent.submit(editor));
    expect(save).toHaveBeenCalledWith(expect.objectContaining(target));
    expect(opening).toHaveBeenCalledTimes(1);
    expect(allPanes(useStore.getState().tabs)[0]).toMatchObject({ hostId: savedHost.id, status: "open", id: pane.id });
    expect(screen.queryByRole("button", { name: "Save Host…" })).toBeNull();

    act(() => useStore.getState().reconnect(pane.id));
    await tick();
    expect(api.terminalOpenSsh).toHaveBeenCalledWith(savedHost.id, expect.any(Number), expect.any(Number), expect.anything(), expect.any(String), undefined, null);
  });
});

describe("pastedLines", () => {
  it("counts lines however they end, without the empty one after a final break", () => {
    expect(pastedLines("one")).toEqual(["one"]);
    expect(pastedLines("one\n")).toEqual(["one"]);
    expect(pastedLines("one\r\ntwo\rthree\n")).toEqual(["one", "two", "three"]);
    expect(pastedLines("one\n\n")).toEqual(["one", ""]);
    expect(pastedLines("")).toEqual([""]);
    expect(pastedLines("\n")).toEqual([""]);
  });
});

describe("asTyped", () => {
  it("turns line breaks into the Return a terminal expects", () => {
    expect(asTyped("cd /srv\nls -la", false)).toBe("cd /srv\rls -la");
    expect(asTyped("cd /srv\r\nls", false)).toBe("cd /srv\rls");
  });

  it("presses Return once at the end to run it, however the script ends", () => {
    expect(asTyped("uptime", true)).toBe("uptime\r");
    expect(asTyped("uptime\n", true)).toBe("uptime\r");
  });

  it("leaves the last line waiting when only pasted, even after several breaks", () => {
    expect(asTyped("uptime\n", false)).toBe("uptime");
    expect(asTyped("uptime\n\n\n", false)).toBe("uptime");
  });

  it("types nothing for nothing, and runs an empty line as Return", () => {
    expect(asTyped("", false)).toBe("");
    expect(asTyped("", true)).toBe("\r");
  });
});

describe("cwdOfOsc7", () => {
  it("reads the folder a shell says it is in, on a Mac, on Linux and on Windows", () => {
    expect(cwdOfOsc7("file://studio.local/Users/dev/projects/acme-api")).toBe("/Users/dev/projects/acme-api");
    expect(cwdOfOsc7("file:///home/dev/%D0%BF%D1%80%D0%BE%D0%B5%D0%BA%D1%82%20x")).toBe("/home/dev/проект x");
    expect(cwdOfOsc7("file://DESKTOP/C:/Users/dev/source")).toBe("C:\\Users\\dev\\source");
    expect(cwdOfOsc7("file://host")).toBeNull();
    expect(cwdOfOsc7("http://host/x")).toBeNull();
    expect(cwdOfOsc7("file://host/%E0%A4%A")).toBeNull();
  });
});

describe("a local tab", () => {
  it("starts the profile it was opened with, and shows the folder its shell is in", async () => {
    useStore.setState({ environments: macList() });
    useStore.getState().openEnvironment("p-zsh");
    render(
      <WindowChrome mac>
        <Live />
        <div id="overlay" />
      </WindowChrome>,
    );
    await tick();
    expect(api.terminalOpenLocal).toHaveBeenCalledWith("p-zsh", expect.any(Number), expect.any(Number), expect.anything());
    act(() => {
      expect(fake.osc.get(7)!("file://studio.local/Users/test/code/api")).toBe(true);
    });
    const tab = useStore.getState().tabs[0] as TerminalTab;
    expect(tab.panes[0].cwd).toBe("/Users/test/code/api");
    expect(screen.getByRole("banner")).toHaveTextContent("zsh~/code/api");
    expect(screen.getByText("zsh 5.9")).toBeInTheDocument();
    expect(screen.getByText("this Mac")).toBeInTheDocument();
  });

  it("asks before several lines go into it, as a session does", async () => {
    await openOn(null);
    expect(paste("make\nmake install\n")).toBe(false);
    expect(screen.getByRole("dialog", { name: "Paste 2 lines" })).toBeInTheDocument();
  });

  it("answers what the shell asks before the session is open: ConPTY waits for it before anything shows", async () => {
    let open: (id: string) => void = () => {};
    vi.mocked(api.terminalOpenLocal).mockImplementation(
      (_profile, _cols, _rows, events) =>
        new Promise((resolve) => {
          channel = events as unknown as typeof channel;
          open = resolve;
        }),
    );
    await openOn(null);
    // Windows asks where the cursor is (ESC[6n) as the shell starts, and
    // xterm answers at once, while the open is still on its way back.
    act(() => {
      channel!.onmessage(new TextEncoder().encode("\x1b[6n") as unknown as TerminalMessage);
      theScreen().data!("\x1b[1;1R");
    });
    expect(writes).toEqual([]);
    await act(async () => open("s-local"));
    await tick();
    expect(writes).toEqual(["\x1b[1;1R"]);
  });

  it("takes the folder from a remote shell's OSC 7 as well", async () => {
    await openOn(DB);
    act(() => {
      fake.osc.get(7)!("file://db/srv");
    });
    expect((useStore.getState().tabs[0] as TerminalTab).panes[0].cwd).toBe("/srv");
  });

  it("only pre-fills the failed command's reported output for the assistant", async () => {
    vi.spyOn(assistant, "status").mockResolvedValue({
      allowed: true, hostedAvailable: false,
      config: { provider: "local", model: "fake", endpoint: "", hasKey: false },
    });
    await openOn(DB);
    const osc = fake.osc.get(133)!;
    fake.lines = ["unrelated previous output"];
    osc("C");
    fake.lines.push("connection refused", "request failed");
    osc("D;1");
    osc("C");
    fake.lines.push("success");
    osc("D;0");
    fireEvent.click(screen.getByRole("button", { name: "Terminal Assistant" }));
    expect(await screen.findByLabelText("Terminal output")).toHaveValue("connection refused\nrequest failed");
  });
});

describe("a paste into one shell", () => {
  it("lets one line through as it is, without asking", async () => {
    await openOn(DB);
    expect(paste("uptime")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks before several lines go into a shell that would run each one, and shows them numbered", async () => {
    await openOn(DB);
    expect(paste("cd /srv\nmake\nmake install\n")).toBe(false);
    const sheet = screen.getByRole("dialog", { name: "Paste 3 lines" });
    expect(sheet).toHaveTextContent("Paste 3 lines into db-primary?");
    expect(sheet).toHaveTextContent("Each line runs as soon as it arrives");
    const lines = within(sheet).getByRole("list", { name: "The lines on the clipboard" });
    expect(within(lines).getAllByRole("listitem").map((line) => line.textContent)).toEqual(["1cd /srv", "2make", "3make install"]);
    expect(within(sheet).getByRole("button", { name: /Paste 3 Lines/ })).toHaveFocus();
    expect(writes).toEqual([]);
  });

  it("pastes the lines as they were copied on Return, and gives the keyboard back to the shell", async () => {
    await openOn(DB);
    paste("make\nmake install\n");
    theScreen().focused = false;
    fireEvent.submit(screen.getByRole("dialog"));
    expect(writes).toEqual(["make\nmake install\n"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(theScreen().focused).toBe(true);
  });

  it("pastes nothing on Cancel or Escape", async () => {
    await openOn(DB);
    paste("make\nmake install");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    paste("make\nmake install");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes).toEqual([]);
    expect(theScreen().focused).toBe(true);
  });

  it("calls a local shell this shell", async () => {
    await openOn(null);
    paste("a\nb");
    expect(screen.getByRole("dialog")).toHaveTextContent("Paste 2 lines into this shell?");
  });

  it("does not ask when the shell takes a paste as text", async () => {
    fake.bracketed = true;
    await openOn(DB);
    expect(paste("make\nmake install\n")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not ask when the settings say not to", async () => {
    useStore.setState({ settings: settingsWith({ askBeforeMultilinePaste: false }) });
    await openOn(DB);
    paste("make\nmake install\n");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not ask while nothing is connected to take the lines", async () => {
    vi.mocked(api.terminalOpenSsh).mockReturnValue(new Promise(() => {}));
    await openOn(DB);
    paste("make\nmake install\n");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not ask once the connection is lost", async () => {
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: { code: "io", args: {}, message: "reset" } }));
    paste("make\nmake install\n");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stops asking from then on when the box is cleared, but only once the lines are pasted", async () => {
    await openOn(DB);
    paste("a\nb");
    let sheet = screen.getByRole("dialog");
    const ask = within(sheet).getByRole("checkbox", { name: "Ask before pasting several lines" });
    expect(ask).toBeChecked();
    fireEvent.click(ask);
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));
    expect(useStore.getState().settings.terminal.askBeforeMultilinePaste).toBe(true);
    expect(saved).toEqual([]);

    paste("a\nb");
    sheet = screen.getByRole("dialog");
    // Asked again, the box is ticked again.
    expect(within(sheet).getByRole("checkbox", { name: "Ask before pasting several lines" })).toBeChecked();
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Ask before pasting several lines" }));
    fireEvent.submit(sheet);
    expect(writes).toEqual(["a\nb"]);
    expect(useStore.getState().settings.terminal.askBeforeMultilinePaste).toBe(false);
    await tick();
    expect(saved.at(-1)?.terminal.askBeforeMultilinePaste).toBe(false);

    paste("c\nd");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the first hundred lines of a long paste and says how many more there are", async () => {
    await openOn(DB);
    const text = Array.from({ length: 250 }, (_, i) => `echo ${i + 1}`).join("\n");
    paste(text);
    const sheet = screen.getByRole("dialog", { name: "Paste 250 lines" });
    expect(within(sheet).getAllByRole("listitem")).toHaveLength(100);
    expect(sheet).toHaveTextContent("and 150 more lines");
    fireEvent.submit(sheet);
    // All of it goes, not only what was shown.
    expect(writes).toEqual([text]);
  });

  it("keeps a very long line whole, and shows an empty line as a line", async () => {
    await openOn(DB);
    const long = "x".repeat(10_000);
    paste(`${long}\n\nls`);
    const items = within(screen.getByRole("dialog")).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent(long);
    expect(items[1].textContent).toBe("2 ");
  });

  it("says it in Russian, with the plural the number needs", async () => {
    await i18n.changeLanguage("ru");
    await openOn(DB);
    paste("a\nb\nc\nd\ne");
    expect(screen.getByRole("dialog")).toHaveTextContent("Вставить 5 строк в db-primary?");
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: /Вставить 5 строк/ })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    paste("a\nb");
    expect(screen.getByRole("dialog")).toHaveTextContent("Вставить 2 строки в db-primary?");
  });
});

describe("a connection that fails", () => {
  const REFUSED = { code: "io.connectionRefused", args: { detail: "Connection refused" }, message: "Connection refused" };

  it("says where it stopped and why, and Try Again makes a new attempt", async () => {
    vi.mocked(api.terminalOpenSsh).mockRejectedValueOnce(REFUSED);
    await openOn(DB);
    expect(await screen.findByRole("heading", { name: "Could not connect to db-primary" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("The connection was refused: nothing is listening on that port.");
    const [tab] = useStore.getState().tabs;
    expect(tab.kind === "terminal" && tab.panes[0].status).toBe("failed");
    // Nothing is connected to paste into.
    paste("a\nb");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Try Again/ }));
    await tick();
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("heading", { name: "Could not connect to db-primary" })).toBeNull();
    paste("a\nb");
    expect(screen.getByRole("dialog")).toHaveTextContent("Paste 2 lines into db-primary?");
  });

  it("tries again by itself after a lost connection, and Reconnect Now does not wait", async () => {
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: { code: "io", args: {}, message: "reset" } }));
    const banner = screen.getByText(/Connection to db-primary lost/).closest("[role=status]") as HTMLElement;
    expect(banner).toHaveTextContent(/attempt 1 of 5/);
    fireEvent.click(within(banner).getByRole("button", { name: "Reconnect Now" }));
    await tick();
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Connection to db-primary lost/)).toBeNull();
  });

  it("waits to be asked when the settings say not to try again by itself", async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, connections: { ...DEFAULT_SETTINGS.connections, reconnect: false } } });
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: { code: "io", args: {}, message: "reset" } }));
    await tick();
    expect(screen.queryByText(/Trying again in/)).toBeNull();
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(1);
    const again = screen.getAllByRole("button").find((b) => /Try Again|Reconnect/.test(b.textContent ?? ""))!;
    fireEvent.click(again);
    await tick();
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(2);
  });

  it("tells a session the server ended without an exit code from a lost one, and offers Reopen", async () => {
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: null, withoutStatus: true }));
    await tick();
    // Ended, not lost: no reconnecting banner, nothing tried by itself, and the pane stays to read.
    expect(screen.queryByText(/Connection to db-primary lost/)).toBeNull();
    const banner = screen.getByText("The session on db-primary has ended.").closest("[role=status]") as HTMLElement;
    expect(banner).toHaveTextContent("The server closed the session without an exit code. The connection was not lost.");
    expect(within(banner).queryByRole("button", { name: /Reconnect/ })).toBeNull();
    const [tab] = useStore.getState().tabs;
    expect(tab.kind === "terminal" && tab.panes[0]).toMatchObject({ status: "closed", lostAt: null, withoutStatus: true });
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(1);

    fireEvent.click(within(banner).getByRole("button", { name: "Reopen" }));
    await tick();
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("The session on db-primary has ended.")).toBeNull();
    const [reopened] = useStore.getState().tabs;
    expect(reopened.kind === "terminal" && reopened.panes[0]).toMatchObject({ status: "open", withoutStatus: false });
  });

  it("names the signal that ended the shell, when the server says", async () => {
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: null, withoutStatus: true, signal: "KILL" }));
    await tick();
    expect(screen.queryByText(/Connection to db-primary lost/)).toBeNull();
    const banner = screen.getByText("The session on db-primary has ended.").closest("[role=status]") as HTMLElement;
    expect(banner).toHaveTextContent("The shell was ended by signal KILL, without an exit code. The connection was not lost.");
    expect(within(banner).getByRole("button", { name: "Reopen" })).toBeInTheDocument();
  });

  it("still closes a pane whose shell exited on purpose", async () => {
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: 0, error: null, withoutStatus: false }));
    await tick();
    expect(useStore.getState().tabs).toHaveLength(0);
  });

  it("says it in Russian", async () => {
    await i18n.changeLanguage("ru");
    vi.mocked(api.terminalOpenSsh).mockRejectedValueOnce(REFUSED);
    await openOn(DB);
    expect(await screen.findByRole("heading", { name: "Не удалось подключиться к db-primary" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Повторить/ })).toBeInTheDocument();
  });

  it("says a session ended without an exit code in Russian and Chinese", async () => {
    await i18n.changeLanguage("ru");
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: null, withoutStatus: true }));
    await tick();
    expect(screen.getByText("Сервер закрыл сеанс, не сообщив код завершения. Связь не прерывалась.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Открыть снова" })).toBeInTheDocument();
    await act(() => i18n.changeLanguage("zh-Hans"));
    expect(screen.getByRole("button", { name: "重新打开" })).toBeInTheDocument();
  });

  it("names the signal in Russian and Chinese", async () => {
    await i18n.changeLanguage("ru");
    await openOn(DB);
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: null, withoutStatus: true, signal: "HUP" }));
    await tick();
    expect(screen.getByText("Оболочка завершена сигналом HUP, без кода завершения. Связь не прерывалась.")).toBeInTheDocument();
    await i18n.changeLanguage("zh-Hans");
    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: null, withoutStatus: true, signal: "HUP" }));
    await tick();
    expect(screen.getByText("Shell 被信号 HUP 终止，没有退出代码。连接并未中断。")).toBeInTheDocument();
  });
});

describe("a shell in a container", () => {
  let local: { onmessage(message: TerminalMessage): void } | null;

  async function openBox(id = "c-db") {
    useStore.setState({ environments: dockerList() });
    vi.mocked(api.terminalOpenLocal).mockImplementation(async (_profile, _cols, _rows, events) => {
      local = events as unknown as typeof local;
      return "s-box";
    });
    useStore.getState().openEnvironment(id);
    render(
      <WindowChrome mac>
        <Live />
        <div id="overlay" />
      </WindowChrome>,
    );
    await tick();
  }

  it("says in a yellow first line that there is no bash, and which container and engine in the bars", async () => {
    await openBox();
    expect(api.terminalOpenLocal).toHaveBeenCalledWith("c-db", expect.any(Number), expect.any(Number), expect.anything());
    act(() => local!.onmessage({ type: "note", note: { code: "noBash", args: { name: "postgres-16" }, message: "no bash" } }));
    expect(fake.written.join("")).toContain("\x1b[33mbash is not in this container, so Elti opened sh.");
    expect(screen.getByRole("banner")).toHaveTextContent("postgres-16postgres:16-alpine");
    expect(screen.getByText("Docker Desktop")).toBeInTheDocument();
  });

  it("says when the container stopped under the shell, and Start and Reopen starts it and opens it again", async () => {
    vi.spyOn(api, "containerStart").mockResolvedValue(undefined);
    await openBox();
    const at = new Date(2026, 11, 4, 14, 2, 11).getTime();
    act(() =>
      local!.onmessage({
        type: "closed",
        exitCode: 137,
        error: { code: "containerStopped", args: { name: "postgres-16", at: String(at), code: "137", why: "killed" }, message: "stopped" },
      }),
    );
    expect(fake.written.join("")).toContain("The container stopped at 14:02:11 (exit code 137).");
    // On a line of its own from the first column: CR and LF both, as the terminal turns no LF into CR LF.
    expect(fake.written.at(-1)).toMatch(/^\r\n.*The container stopped at 14:02:11 \(exit code 137\)\..*\r\n$/);
    const banner = screen.getByText(/The container postgres-16 stopped at 14:02:11\./).closest("[role=status]") as HTMLElement;
    expect(banner).toHaveTextContent("Its exit code is 137: it ran out of memory or was killed.");
    expect(banner).toHaveTextContent("Elti does not start containers by itself.");
    expect(within(banner).queryByRole("button", { name: /Restart/ })).toBeNull();
    fireEvent.click(within(banner).getByRole("button", { name: "Start and Reopen" }));
    await tick();
    expect(api.containerStart).toHaveBeenCalledWith("c-db");
    expect(api.terminalOpenLocal).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/stopped at 14:02:11\./)).toBeNull();
  });

  it("calls a virtual machine what it is when it stopped under its console, and says how to leave the console", async () => {
    await openBox();
    act(() => local!.onmessage({ type: "note", note: { code: "vmConsoleNote", args: { name: "ubuntu" }, message: "console" } }));
    expect(fake.written.join("")).toContain("Ctrl+O leaves the console; everything else you type goes to the guest.");
    const at = new Date(2026, 11, 4, 14, 2, 11).getTime();
    act(() => local!.onmessage({ type: "closed", exitCode: 0, error: { code: "containerStopped", args: { name: "ubuntu", at: String(at), kind: "vm" }, message: "stopped" } }));
    expect(fake.written.at(-1)).toMatch(/^\r\n.*The virtual machine stopped at 14:02:11\..*\r\n$/);
    const banner = screen.getByText("The virtual machine ubuntu stopped at 14:02:11.").closest("[role=status]") as HTMLElement;
    expect(banner).toHaveTextContent("Elti does not start virtual machines by itself.");
    expect(banner).not.toHaveTextContent(/container/i);
    expect(within(banner).getByRole("button", { name: "Start and Reopen" })).toBeInTheDocument();
  });

  it("does not call the container removed when its engine stopped answering, and Reopen opens it again", async () => {
    await openBox();
    act(() =>
      local!.onmessage({
        type: "closed",
        exitCode: 1,
        error: { code: "containerEngineLost", args: { name: "postgres-16", engine: "Docker Desktop" }, message: "lost" },
      }),
    );
    const banner = screen.getByText("Docker Desktop stopped answering, and the shell in postgres-16 ended with it.").closest("[role=status]") as HTMLElement;
    expect(screen.queryByText(/was removed/)).toBeNull();
    expect(within(banner).getAllByRole("button").map((b) => b.textContent)).toEqual(["Reopen", "Close Tab"]);
    fireEvent.click(within(banner).getByRole("button", { name: "Reopen" }));
    await tick();
    expect(api.terminalOpenLocal).toHaveBeenCalledTimes(2);
  });

  it("offers only Close Tab when the container was removed", async () => {
    await openBox();
    act(() => local!.onmessage({ type: "closed", exitCode: null, error: { code: "containerRemoved", args: { name: "postgres-16" }, message: "removed" } }));
    const banner = screen.getByText("The container postgres-16 was removed.").closest("[role=status]") as HTMLElement;
    expect(within(banner).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close Tab"]);
  });
});

describe("the tab's name", () => {
  const osc = (code: number, data: string) => act(() => void fake.osc.get(code)!(data));
  const theTab = () => screen.getByRole("navigation", { name: "Tabs" }).querySelector<HTMLButtonElement>(".tab:not(:first-child) > button:first-child")!;
  const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

  async function openWithTabs(open: () => void) {
    open();
    render(
      <WindowChrome mac>
        <TabStrip />
        <Live />
        <div id="overlay" />
      </WindowChrome>,
    );
    await tick();
  }

  it("on a host, is the folder its shell is in, then the branch and the host, and the program while one runs", async () => {
    await openWithTabs(() => useStore.getState().openTerminal(DB));
    expect(theTab()).toHaveTextContent(/^db-primary$/);
    act(() => channel!.onmessage(new TextEncoder().encode("$ ") as unknown as TerminalMessage));
    // What Elti's hooks say at a prompt.
    osc(7, "file://db/home/deploy/projects/acme-api");
    osc(1337, "SetUserVar=gitBranch=bWFpbg==");
    osc(133, "A");
    expect(theTab()).toHaveTextContent("~/projects/acme-api · main · db-primary");
    expect(theTab()).toHaveAccessibleName("~/projects/acme-api · main · db-primary");
    expect(theTab().title).toBe("~/projects/acme-api\nBranch: main\ndb-primary (deploy@10.0.4.12)");
    // The title bar and the status bar say the same.
    expect(screen.getByRole("banner")).toHaveTextContent("db-primary~/projects/acme-api · main");
    expect(screen.getByTitle("Git branch")).toHaveTextContent("main");

    // A command that is over at once never shows; one that goes on does, with its icon.
    osc(133, "C;cmdline_url=ls");
    osc(133, "D;0");
    await wait(350);
    expect(theTab()).toHaveTextContent(/^~\/projects/);
    osc(133, "C;cmdline_url=sudo vim%20%2Fetc%2Fhosts");
    await wait(350);
    expect(theTab()).toHaveTextContent("vim · main · db-primary");
    expect(theTab().querySelector("svg.lucide-file-pen")).not.toBeNull();
    expect(theTab().title).toBe("vim\nFolder: ~/projects/acme-api\nRunning: sudo vim /etc/hosts\nBranch: main\ndb-primary (deploy@10.0.4.12)");
    osc(133, "D;0");
    expect(theTab()).toHaveTextContent("~/projects/acme-api · main · db-primary");
  });

  it("on a host keeping a journal, reads the marks with the session's token as any, and keeps the commands for the pane", async () => {
    await openWithTabs(() => useStore.getState().openTerminal(DB));
    act(() => channel!.onmessage(new TextEncoder().encode("$ ") as unknown as TerminalMessage));
    osc(7, "file://db/srv/app");
    osc(133, "A");
    osc(133, "C;elti=0123456789abcdef0123456789abcdef;cmdline_url=sudo vim%20%2Fetc%2Fhosts");
    await wait(350);
    expect(theTab()).toHaveTextContent("vim · db-primary");
    const entry = {
      journal: "elti-1-a",
      id: 1,
      command: "sudo vim /etc/hosts",
      startedAt: 1000,
      endedAt: null,
      exitCode: null,
      folder: "/srv/app",
      host: "db-primary",
      cast: null,
      file: null,
    };
    act(() => channel!.onmessage({ type: "journal", entry }));
    osc(133, "D;0;elti=0123456789abcdef0123456789abcdef");
    act(() => channel!.onmessage({ type: "journal", entry: { ...entry, endedAt: 2000, exitCode: 0 } }));
    expect(theTab()).toHaveTextContent("/srv/app · db-primary");
    const paneId = allPanes(useStore.getState().tabs)[0].id;
    expect(useJournal.getState().byPane[paneId]).toEqual([{ ...entry, endedAt: 2000, exitCode: 0 }]);
  });

  it("on a host without hooks, takes the folder from the prompt's title", async () => {
    await openWithTabs(() => useStore.getState().openTerminal(DB));
    act(() => theScreen().title?.("deploy@db-primary: /var/log"));
    expect(theTab()).toHaveTextContent("/var/log · db-primary");
  });

  it("here, is the program in the terminal's foreground, or the folder and the branch read from it", async () => {
    vi.mocked(api.terminalOpenLocal).mockImplementation(async (_profile, _cols, _rows, events) => {
      channel = events as unknown as typeof channel;
      return "s-local";
    });
    const heads = vi.spyOn(api, "gitHead").mockResolvedValue({ name: "feature/tabs", detached: false });
    useStore.setState({ environments: macList() });
    await openWithTabs(() => useStore.getState().openEnvironment("p-zsh"));
    act(() => channel!.onmessage({ type: "process", program: null, cwd: "/Users/test/code/api" }));
    await tick();
    expect(heads).toHaveBeenCalledWith("/Users/test/code/api");
    expect(theTab()).toHaveTextContent("~/code/api · feature/tabs · zsh");
    act(() => channel!.onmessage({ type: "process", program: "sleep", cwd: "/Users/test/code/api" }));
    expect(theTab()).toHaveTextContent("sleep · feature/tabs · zsh");
    act(() => channel!.onmessage({ type: "process", program: null, cwd: "/Users/test/code/api" }));
    expect(theTab()).toHaveTextContent("~/code/api · feature/tabs · zsh");
  });

  it("shows only what the settings ask for", async () => {
    useStore.setState({ settings: settingsWith({ tabShows: { folder: true, program: true, branch: false, environment: false } }) });
    await openWithTabs(() => useStore.getState().openTerminal(DB));
    osc(7, "file://db/srv/app");
    osc(1337, "SetUserVar=gitBranch=bWFpbg==");
    expect(theTab()).toHaveTextContent(/^\/srv\/app$/);
  });
});

describe("a host with a persistent session", () => {
  const TMUX: Host = { ...DB, persistentSession: "tmux" };
  const MOSH: Host = { ...DB, persistentSession: "mosh" };
  const LOST = { code: "terminalConnectionLost", args: { target: "deploy@10.0.4.12:22" }, message: "lost" };
  const sessions = () => vi.mocked(api.terminalOpenSsh).mock.calls.map((call) => call[6]);
  const withHost = (host: Host) => useStore.setState({ vault: { ...useStore.getState().vault, hosts: [host] } });

  it("attaches to its tmux session, comes back to it after a lost connection, and says what ran goes on", async () => {
    withHost(TMUX);
    await openOn(TMUX);
    expect(sessions()).toEqual(["elti"]);
    const [tab] = useStore.getState().tabs;
    expect(tab.kind === "terminal" && tab.panes[0].session).toBe("elti");

    act(() => channel!.onmessage({ type: "closed", exitCode: null, error: LOST }));
    const banner = screen.getByText(/Connection to db-primary lost/).closest("[role=status]") as HTMLElement;
    expect(banner).toHaveTextContent("When the connection is back, Elti attaches to the tmux session elti again: what ran in it goes on.");
    expect(banner).not.toHaveTextContent("A new shell starts");
    fireEvent.click(within(banner).getByRole("button", { name: "Reconnect Now" }));
    await tick();
    expect(sessions()).toEqual(["elti", "elti"]);
  });

  it("gives a second pane on the host a session of its own", async () => {
    withHost(TMUX);
    await openOn(TMUX);
    const [tab] = useStore.getState().tabs;
    act(() => useStore.getState().splitPane(tab.kind === "terminal" ? tab.panes[0].id : "", "right", TMUX));
    await tick();
    expect(sessions()).toEqual(["elti", "elti-2"]);
  });

  it("opens the session chosen in the inspector", async () => {
    withHost(TMUX);
    useStore.getState().openTerminal(TMUX, undefined, undefined, "work room");
    render(
      <WindowChrome mac>
        <Live />
        <div id="overlay" />
      </WindowChrome>,
    );
    await tick();
    expect(sessions()).toEqual(["work room"]);
  });

  it("asks for no session on a host without one", async () => {
    await openOn(DB);
    expect(sessions()).toEqual([null]);
  });

  it("does not try again by itself when mosh-client never got going, and says why", async () => {
    withHost(MOSH);
    await openOn(MOSH);
    expect(sessions()).toEqual([null]);
    act(() =>
      channel!.onmessage({
        type: "closed",
        exitCode: 1,
        error: { code: "persistentClientFailed", args: { tool: "mosh-client", code: "1" }, message: "x" },
      }),
    );
    await tick();
    expect(screen.queryByText(/Connection to db-primary lost/)).toBeNull();
    expect(screen.getAllByText(/mosh-client ended as soon as it started, with code 1/i).length).toBeGreaterThan(0);
    expect(api.terminalOpenSsh).toHaveBeenCalledTimes(1);
  });
});
