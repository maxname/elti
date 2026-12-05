import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Host, type JournalEntry, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { useJournal } from "../lib/journal";
import { type TerminalPane, newPane, singlePaneTab, useStore } from "../lib/store";
import { JournalPanel, journalAbsence } from "./JournalPanel";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const HOST = {
  id: "h-web",
  label: "web",
  address: "10.0.0.5",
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
} as Host;

const today = new Date();
today.setHours(14, 20, 5, 0);
const T = today.getTime();

function entry(id: number, patch: Partial<JournalEntry> = {}): JournalEntry {
  return {
    journal: "elti-1-a",
    id,
    command: `echo ${id}`,
    startedAt: T + id * 1000,
    endedAt: T + id * 1000 + 400,
    exitCode: 0,
    folder: "/srv/app",
    host: "web",
    cast: null,
    file: "/data/journals/elti-1-a.journal.jsonl",
    ...patch,
  };
}

function thePane(patch: Partial<TerminalPane> = {}): TerminalPane {
  return { ...newPane("p1", HOST, null), status: "open", sessionId: "s1", ...patch };
}

let overlay: HTMLDivElement;
const onRun = vi.fn();
const onOpenRecording = vi.fn();

function renderPanel(pane = thePane()) {
  useStore.setState({ tabs: [singlePaneTab(pane)] });
  return render(<JournalPanel tabId="tab" pane={pane} onRun={onRun} onOpenRecording={onOpenRecording} />);
}

const rows = () => within(screen.getByRole("listbox", { name: "Journal" })).queryAllByRole("option");

beforeEach(async () => {
  await i18n.changeLanguage("en");
  overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  const vault = useStore.getState().vault;
  useStore.setState({ vault: { ...vault, hosts: [HOST] } });
  useJournal.setState({ byPane: {} });
});

afterEach(() => {
  overlay.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("the journal pane", () => {
  it("lists the newest command first, with when, how long, where and how it ended", () => {
    renderPanel();
    act(() => {
      useJournal.getState().note("p1", entry(1, { command: "make build" }));
      useJournal.getState().note("p1", entry(2, { command: "sh -c 'exit 3'", exitCode: 3 }));
      useJournal.getState().note("p1", entry(3, { command: "sleep 100", endedAt: null, exitCode: null }));
      useJournal.getState().note("p1", entry(4, { command: "exit", exitCode: null }));
    });
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining("exit"),
      expect.stringContaining("sleep 100"),
      expect.stringContaining("sh -c 'exit 3'"),
      expect.stringContaining("make build"),
    ]);
    const [ended, running, failed, done] = rows();
    expect(within(ended).getByTitle("Ended with the session, no exit code")).toBeInTheDocument();
    expect(within(running).getByTitle("Running")).toBeInTheDocument();
    expect(within(failed).getByTitle("Exit code 3")).toHaveTextContent("3");
    expect(within(done).getByLabelText("Exit code 0")).toBeInTheDocument();
    expect(done).toHaveTextContent("14:20:06");
    expect(done).toHaveTextContent("0.4 s");
    expect(done).toHaveTextContent("/srv/app");
  });

  it("finds commands by what they say, their folder or their exit code", () => {
    useJournal.getState().note("p1", entry(1, { command: "make build" }));
    useJournal.getState().note("p1", entry(2, { command: "git push", folder: "/srv/Build" }));
    useJournal.getState().note("p1", entry(3, { command: "ls", exitCode: 2 }));
    renderPanel();
    const search = screen.getByRole("textbox", { name: "Search the journal" });
    fireEvent.change(search, { target: { value: "build" } });
    expect(rows()).toHaveLength(2);
    fireEvent.change(search, { target: { value: "2" } });
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("ls")]);
    fireEvent.change(search, { target: { value: "nothing-like-it" } });
    expect(screen.getByText("No commands match “nothing-like-it”")).toBeInTheDocument();
  });

  it("copies the selected command as it was run", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    useJournal.getState().note("p1", entry(1, { command: "grep -r 'a;b' ." }));
    renderPanel();
    expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
    fireEvent.mouseDown(rows()[0]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith("grep -r 'a;b' .");
    expect(screen.getByText("Copied")).toBeInTheDocument();
  });

  it("runs a command again only once asked, and not when the question is cancelled", () => {
    useJournal.getState().note("p1", entry(1, { command: "systemctl restart nginx", folder: "/etc/nginx" }));
    renderPanel();
    fireEvent.mouseDown(rows()[0]);
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    const sheet = screen.getByRole("dialog", { name: "Run this command again on web?" });
    expect(sheet).toHaveTextContent("Last time it ran in /etc/nginx.");
    expect(within(sheet).getByLabelText("Command")).toHaveTextContent("systemctl restart nginx");
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));
    expect(onRun).not.toHaveBeenCalled();

    // From the keyboard, Enter on the list asks the same.
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Journal" }), { key: "Enter" });
    fireEvent.click(within(screen.getByRole("dialog", { name: /Run this command again/ })).getByRole("button", { name: /^Run/ }));
    expect(onRun).toHaveBeenCalledExactlyOnceWith("systemctl restart nginx");
  });

  it("does not run again a command too long to have been kept whole, and says why", () => {
    useJournal.getState().note("p1", entry(1, { command: "printf '%s' aaaa…", truncated: true }));
    renderPanel();
    fireEvent.mouseDown(rows()[0]);
    expect(screen.getByRole("button", { name: "Run again" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
    expect(screen.getByText("Only the start of this long command was kept: it cannot be run again.")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Journal" }), { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not offer to run anything while the session is not open", () => {
    useJournal.getState().note("p1", entry(1));
    renderPanel(thePane({ status: "failed" }));
    fireEvent.mouseDown(rows()[0]);
    expect(screen.getByRole("button", { name: "Run again" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
  });

  it("opens the recording at the moment a recorded command started", () => {
    const cast = { path: "/casts/elti-1-x-0001.cast", at: 12.5 };
    useJournal.getState().note("p1", entry(1, { command: "unrecorded" }));
    useJournal.getState().note("p1", entry(2, { command: "recorded", cast }));
    renderPanel();
    fireEvent.mouseDown(rows()[1]);
    expect(screen.getByRole("button", { name: "Recording" })).toBeDisabled();
    fireEvent.mouseDown(rows()[0]);
    fireEvent.click(screen.getByRole("button", { name: "Recording" }));
    expect(onOpenRecording).toHaveBeenCalledWith(cast);
  });

  it("exports the commands found, oldest first, to the file chosen", async () => {
    const dialog = await import("@tauri-apps/plugin-dialog");
    vi.mocked(dialog.save).mockResolvedValue("/tmp/out.json");
    const exported = vi.spyOn(api, "journalExport").mockResolvedValue(undefined);
    useJournal.getState().note("p1", entry(1, { command: "make a" }));
    useJournal.getState().note("p1", entry(2, { command: "ls" }));
    useJournal.getState().note("p1", entry(3, { command: "make b" }));
    renderPanel();
    fireEvent.change(screen.getByRole("textbox", { name: "Search the journal" }), { target: { value: "make" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Export to CSV or JSON…" })));
    expect(vi.mocked(dialog.save)).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: expect.stringMatching(/^web-journal-\d{4}-\d\d-\d\d\.csv$/) }),
    );
    expect(exported).toHaveBeenCalledWith([expect.objectContaining({ command: "make a" }), expect.objectContaining({ command: "make b" })], "/tmp/out.json");
  });

  it("says why there is nothing in it", () => {
    renderPanel();
    expect(screen.getByText("Commands you run in this session show up here as they start and end.")).toBeInTheDocument();
    expect(screen.getByText(/nothing typed while echo is off/)).toBeInTheDocument();
  });
});

describe("why a pane has no journal", () => {
  const pane = thePane();
  it("is said for each reason, the host's own setting first", () => {
    expect(journalAbsence({ ...pane, hostId: null }, undefined, true)).toBe("local");
    expect(journalAbsence(pane, { ...HOST, transport: { kind: "telnet" } }, true)).toBe("notSsh");
    expect(journalAbsence(pane, { ...HOST, journal: false }, true)).toBe("off");
    expect(journalAbsence(pane, { ...HOST, journal: undefined }, true)).toBe("off");
    expect(journalAbsence(pane, HOST, false)).toBe("noIntegration");
    expect(journalAbsence(pane, { ...HOST, shellIntegration: false }, true)).toBe("noIntegration");
    expect(journalAbsence(pane, { ...HOST, persistentSession: "tmux" }, true)).toBe("persistent");
    expect(journalAbsence(pane, { ...HOST, persistentSession: "mosh" }, true)).toBe("persistent");
    expect(journalAbsence(pane, { ...HOST, persistentSession: "off" }, true)).toBeNull();
    expect(journalAbsence(pane, HOST, true)).toBeNull();
  });

  it("shows in the pane", () => {
    useStore.setState({ vault: { ...useStore.getState().vault, hosts: [{ ...HOST, journal: false }] } });
    renderPanel();
    expect(screen.getByText("This host keeps no journal. Turn it on in the host's settings, under Journal.")).toBeInTheDocument();
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
