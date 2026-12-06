import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScreenControl } from "../../components/terminal/Screen";
import { type Host, type JournalEntry, api } from "../../lib/api";
import { goBack } from "../../lib/back";
import { i18n } from "../../lib/i18n";
import { useJournal } from "../../lib/journal";
import { type TerminalPane, useStore } from "../../lib/store";
import { PhoneTerminal } from "./PhoneTerminal";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("../../components/terminal/Assistant", () => ({ AssistantButton: () => null }));
// The recording's player draws with xterm.js, which jsdom cannot.
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    open() {}
    dispose() {}
    write() {}
    resize() {}
    reset() {}
  },
}));
// The session's screen: what is typed into it is kept, to be looked at.
const typed = vi.hoisted(() => [] as string[]);
vi.mock("../../components/terminal/SessionPane", () => ({
  SessionPane: ({ pane, control }: { pane: TerminalPane; control: RefObject<ScreenControl | null> }) => {
    control.current = { send: (text: string) => typed.push(text), focus: () => undefined } as unknown as ScreenControl;
    return <p data-pane-body={pane.id}>terminal</p>;
  },
}));

const HOST: Host = {
  id: "web",
  label: "web-01",
  address: "web.example",
  port: 22,
  username: "deploy",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: null,
  agentAccess: false,
  journal: true,
  lastConnectedAt: null,
  updatedAt: 0,
};

function entry(id: number, patch: Partial<JournalEntry> = {}): JournalEntry {
  return {
    journal: "elti-1-a",
    id,
    command: `echo ${id}`,
    startedAt: Date.UTC(2026, 11, 5, 9, 0, id),
    endedAt: Date.UTC(2026, 11, 5, 9, 0, id) + 1200,
    exitCode: 0,
    folder: "/srv/app",
    host: "web-01",
    cast: null,
    file: null,
    ...patch,
  };
}

const initial = useStore.getState();
let overlay: HTMLDivElement;

function openSession(host: Host = HOST) {
  useStore.setState({ vault: { ...initial.vault, hosts: [host] }, tabs: [] });
  useStore.getState().openTerminal(host);
  const tab = useStore.getState().tabs[0];
  if (tab.kind !== "terminal") throw new Error("Expected a terminal tab");
  const paneId = tab.panes[0].id;
  useStore.getState().updateTerminal(paneId, { status: "open", sessionId: "s1" });
  function Harness() {
    const now = useStore((state) => state.tabs[0]);
    return now?.kind === "terminal" ? <PhoneTerminal tab={now} active /> : null;
  }
  // As in the app: the sheets' #overlay after the window's content.
  render(<Harness />, { container: document.body.insertBefore(document.createElement("div"), overlay) });
  return paneId;
}

const page = () => document.querySelector<HTMLElement>("[data-phone-journal]");
const rows = () => within(page()!).getAllByRole("listitem");

beforeEach(async () => {
  await i18n.changeLanguage("en");
  overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useJournal.setState({ byPane: {} });
  typed.length = 0;
});

afterEach(() => {
  cleanup();
  overlay.remove();
  useStore.setState(initial);
  vi.restoreAllMocks();
});

describe("the journal on a phone", () => {
  it("is a page over the session, from its strip, newest command first, and Back goes back to the session", () => {
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "make build" }));
    useJournal.getState().note(paneId, entry(2, { command: "sh -c 'exit 3'", exitCode: 3 }));
    expect(page()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    expect(page()).not.toBeNull();
    expect(within(page()!).getByRole("heading", { name: "Journal" })).toBeInTheDocument();
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("sh -c 'exit 3'"), expect.stringContaining("make build")]);
    expect(within(rows()[0]).getByTitle("Exit code 3")).toHaveTextContent("3");
    expect(rows()[1]).toHaveTextContent("1.2 s");
    // The session is still there under it.
    expect(document.querySelector("[data-pane-body]")).not.toBeNull();
    fireEvent.click(within(page()!).getByRole("button", { name: "Back to Session" }));
    expect(page()).toBeNull();
  });

  it("closes with the system's Back, a command's sheet first, and the session stays", () => {
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "make build" }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.click(within(rows()[0]).getByRole("button"));
    expect(screen.getByRole("dialog", { name: "Command" })).toBeInTheDocument();
    act(() => void goBack());
    expect(page()).not.toBeNull();
    act(() => void goBack());
    expect(page()).toBeNull();
    expect(document.querySelector("[data-pane-body]")).not.toBeNull();
    expect(useStore.getState().activeTab).toBe(useStore.getState().tabs[0].id);
  });

  it("finds commands by what they say", () => {
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "make build" }));
    useJournal.getState().note(paneId, entry(2, { command: "git push" }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.change(within(page()!).getByRole("searchbox", { name: "Search the journal" }), { target: { value: "push" } });
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("git push")]);
  });

  it("copies a command from its sheet", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "grep -r 'a;b' ." }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.click(within(rows()[0]).getByRole("button"));
    const sheet = screen.getByRole("dialog", { name: "Command" });
    expect(sheet).toHaveTextContent("/srv/app");
    expect(sheet).toHaveTextContent("Exit code 0");
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith("grep -r 'a;b' .");
    expect(within(sheet).getByRole("status")).toHaveTextContent("Copied");
  });

  it("runs a command again only once asked, back in the session", () => {
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "systemctl restart nginx", folder: "/etc/nginx" }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.click(within(rows()[0]).getByRole("button"));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Command" })).getByRole("button", { name: "Run again" }));
    const question = screen.getByRole("dialog", { name: "Run this command again on web-01?" });
    expect(question).toHaveTextContent("Last time it ran in /etc/nginx.");
    fireEvent.click(within(question).getByRole("button", { name: /Cancel/ }));
    expect(typed).toEqual([]);
    expect(page()).not.toBeNull();

    fireEvent.click(within(rows()[0]).getByRole("button"));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Command" })).getByRole("button", { name: "Run again" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: /Run this command again/ })).getByRole("button", { name: /^Run/ }));
    expect(typed).toEqual(["systemctl restart nginx\r"]);
    expect(page()).toBeNull();
  });

  it("does not run again a command cut short, or anything while the session is not open", () => {
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "printf aaaa…", truncated: true }));
    useJournal.getState().note(paneId, entry(2, { command: "uptime" }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.click(within(rows()[1]).getByRole("button"));
    const sheet = screen.getByRole("dialog", { name: "Command" });
    expect(within(sheet).getByRole("button", { name: "Run again" })).toBeDisabled();
    expect(sheet).toHaveTextContent("Only the start of this long command was kept");
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => useStore.getState().updateTerminal(paneId, { status: "failed" }));
    fireEvent.click(within(rows()[0]).getByRole("button"));
    expect(within(screen.getByRole("dialog", { name: "Command" })).getByRole("button", { name: "Run again" })).toBeDisabled();
  });

  it("opens the recording at the moment a recorded command started", async () => {
    const read = vi.spyOn(api, "castRead").mockResolvedValue({ header: { width: 80, height: 24 }, events: [[0, "o", "x"], [9, "o", "y"]] });
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { cast: { path: "/casts/a-0001.cast", at: 4 } }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.click(within(rows()[0]).getByRole("button"));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog", { name: "Command" })).getByRole("button", { name: "Recording" })));
    expect(read).toHaveBeenCalledWith("/casts/a-0001.cast");
    expect(screen.getByRole("dialog", { name: "Session recording" })).toBeInTheDocument();
  });

  it("exports the commands found as the format chosen, through the phone's own save dialog", async () => {
    const exported = vi.spyOn(api, "phoneJournalExport").mockResolvedValue(true);
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1, { command: "make a" }));
    useJournal.getState().note(paneId, entry(2, { command: "ls" }));
    useJournal.getState().note(paneId, entry(3, { command: "make b" }));
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    fireEvent.change(within(page()!).getByRole("searchbox", { name: "Search the journal" }), { target: { value: "make" } });
    fireEvent.click(within(page()!).getByRole("button", { name: "Export to CSV or JSON…" }));
    const sheet = screen.getByRole("dialog", { name: "Export to CSV or JSON…" });
    expect(sheet).toHaveTextContent("Export 2 commands");
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: "JSON" })));
    expect(exported).toHaveBeenCalledWith(
      [expect.objectContaining({ command: "make a" }), expect.objectContaining({ command: "make b" })],
      expect.stringMatching(/^web-01-journal-\d{4}-\d\d-\d\d\.json$/),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why it is empty", () => {
    openSession({ ...HOST, journal: false });
    fireEvent.click(screen.getByRole("button", { name: "Journal" }));
    expect(page()).toHaveTextContent("No commands yet");
    expect(page()).toHaveTextContent("This host keeps no journal.");
    expect(within(page()!).getByRole("button", { name: "Export to CSV or JSON…" })).toBeDisabled();
  });

  it("is not offered for a host over Telnet", () => {
    openSession({ ...HOST, transport: { kind: "telnet" } });
    expect(screen.queryByRole("button", { name: "Journal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Files" })).toBeInTheDocument();
  });

  it("is said in Russian", async () => {
    await i18n.changeLanguage("ru");
    const paneId = openSession();
    useJournal.getState().note(paneId, entry(1));
    fireEvent.click(screen.getByRole("button", { name: "Журнал" }));
    expect(within(page()!).getByRole("button", { name: "Экспорт в CSV или JSON…" })).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent("1,2 с");
  });
});
