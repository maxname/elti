// How the last action went, in the status bar and in the phone's strip: an
// error stays until it is closed, anything else goes by itself; words that
// do not fit open in full and can be copied; an error not closed is not lost
// under what is said next; and on a phone the page in front shows the strip.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyLanguageSetting } from "../lib/i18n";
import { NOTICE_STAYS_MS, notifyError, unreadMessageErrors, useStore } from "../lib/store";
import { MessageHistory } from "./MessageHistory";
import { NoticeSlot, PhoneNoticeProvider } from "./Notice";
import { StatusBar } from "./panes";
import { LayerProvider } from "./ui";

const refused = { code: "io.connectionRefused", args: { detail: "Connection refused (os error 111)" }, message: "Connection refused (os error 111)" };
const LONG = `The import skipped 3 keys: ${"id_ed25519_backup is protected by a passphrase that was not given; ".repeat(6)}`.trim();

/** Stands in for a layout in which the words do not fit their line. */
function clip(on: boolean) {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => (on ? 900 : 0) });
}

const notify = (...args: Parameters<ReturnType<typeof useStore.getState>["notify"]>) => act(() => useStore.getState().notify(...args));

beforeEach(() => {
  applyLanguageSetting("en");
  vi.useFakeTimers();
  useStore.setState({ notice: null, noticesWaiting: [], messageHistory: [], messageHistoryOpen: false, messagesReadThrough: 0 });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clip(false);
  applyLanguageSetting("system");
  useStore.setState({ notice: null, noticesWaiting: [] });
});

describe("a notice in the status bar", () => {
  it("stays for as long as it takes when it is an error, and is closed by hand", () => {
    render(<StatusBar left={["Ready"]} />);
    act(() => notifyError(refused));
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByRole("alert")).toHaveTextContent("The connection was refused");
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
  });

  it("goes by itself when it is not an error", () => {
    render(<StatusBar left={["Ready"]} />);
    notify("Copied");
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
    act(() => void vi.advanceTimersByTime(NOTICE_STAYS_MS - 1));
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("has nothing to open when the words fit", () => {
    render(<StatusBar left={[]} />);
    notify("Copied");
    expect(screen.queryByRole("button", { name: "Show the whole message" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();
  });

  it("opens words that do not fit in full, to read and to copy, and folds them again", async () => {
    clip(true);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<StatusBar left={[]} />);
    notify(LONG, "error");
    const words = screen.getByText(LONG);
    expect(words).toHaveClass("truncate");
    expect(screen.getByRole("button", { name: "Show the whole message" })).toHaveAttribute("aria-expanded", "false");

    // A press on the words themselves opens them.
    fireEvent.click(words);
    expect(screen.getByText(LONG)).not.toHaveClass("truncate");
    expect(screen.getByText(LONG)).toHaveClass("whitespace-pre-wrap");
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith(LONG);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByText(LONG)).toHaveClass("truncate");
    expect(screen.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();
  });

  it("selects the words when the clipboard refuses them", async () => {
    clip(true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    render(<StatusBar left={[]} />);
    notify(LONG, "error");
    fireEvent.click(screen.getByRole("button", { name: "Show the whole message" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(window.getSelection()?.toString()).toBe(LONG);
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("starts folded again with the next notice", () => {
    clip(true);
    render(<StatusBar left={[]} />);
    notify(LONG, "error");
    fireEvent.click(screen.getByRole("button", { name: "Show the whole message" }));
    notify(`${LONG} Again.`, "error");
    expect(screen.getByRole("button", { name: "Show the whole message" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("an error nobody closed", () => {
  it("waits under what is said next, counted beside it, and comes back when that goes", () => {
    render(<StatusBar left={[]} />);
    notify("The key could not be installed.", "error");
    notify("Copied");
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
    expect(screen.getByRole("status")).toHaveTextContent("+1 more");
    expect(screen.getByTitle("1 more error has not been closed")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(NOTICE_STAYS_MS));
    expect(screen.getByRole("alert")).toHaveTextContent("The key could not be installed.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("more");
  });

  it("is shown again, the latest first, as the ones over it are closed", () => {
    render(<StatusBar left={[]} />);
    notify("First.", "error");
    notify("Second.", "error");
    notify("Third.", "error");
    expect(screen.getByRole("alert")).toHaveTextContent("Third.");
    expect(screen.getByTitle("2 more errors have not been closed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Second.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByRole("alert")).toHaveTextContent("First.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("is not counted twice when it is said again: the newer one, with its action, takes its place", () => {
    const again = vi.fn();
    notify("The server did not answer.", "error");
    notify("Something else.", "error");
    notify("The server did not answer.", "error", { label: "Try Again", run: again });
    const { notice, noticesWaiting } = useStore.getState();
    expect(notice?.action?.run).toBe(again);
    expect(noticesWaiting.map((waiting) => waiting.text)).toEqual(["Something else."]);
  });

  it("is not kept without end: the oldest of more than twenty go", () => {
    for (let i = 0; i < 30; i++) notify(`Error ${i}.`, "error");
    const { notice, noticesWaiting } = useStore.getState();
    expect(notice?.text).toBe("Error 29.");
    expect(noticesWaiting).toHaveLength(20);
    expect(noticesWaiting[0].text).toBe("Error 9.");
  });

  it("is said in Russian with the right ending", () => {
    applyLanguageSetting("ru");
    render(<StatusBar left={[]} />);
    for (let i = 0; i < 3; i++) notify(`Ошибка ${i}.`, "error");
    expect(screen.getByRole("alert")).toHaveTextContent("ещё 2");
    expect(screen.getByTitle("Ещё 2 ошибки не закрыты")).toBeInTheDocument();
  });
});

describe("message history", () => {
  const history = () => {
    render(<><StatusBar left={[]} /><div id="overlay" /><MessageHistory locked={false} /></>);
  };
  const dialog = () => screen.getByRole("dialog", { name: "Message History" });

  it("opens an empty history without recording a blank notice", () => {
    history();
    notify("  ", "error");
    fireEvent.click(screen.getByRole("button", { name: "Message History" }));
    expect(dialog()).toHaveTextContent("No messages yet.");
  });

  it("keeps the last 20 successes and errors with their arrival times independently of the banner", () => {
    vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
    for (let i = 0; i < 24; i++) {
      notify(`Message ${i}.`, i % 2 ? "error" : "info");
      act(() => void vi.advanceTimersByTime(1000));
    }
    const state = useStore.getState();
    expect(state.messageHistory).toHaveLength(20);
    expect(state.messageHistory[0]).toMatchObject({ text: "Message 4.", tone: "info", receivedAt: Date.parse("2026-12-08T10:00:04Z") });
    expect(state.messageHistory.at(-1)).toMatchObject({ text: "Message 23.", tone: "error", receivedAt: Date.parse("2026-12-08T10:00:23Z") });
    expect(unreadMessageErrors(state)).toBe(10);
  });

  it("marks errors read on opening, counts later errors, and clears only the history", () => {
    history();
    notify("An error.", "error");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    notify("A success.");
    fireEvent.click(screen.getByRole("button", { name: "Message History (1 unread error)" }));
    expect(within(dialog()).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      expect.stringContaining("A success."),
      expect.stringContaining("An error."),
    ]);
    expect(screen.getByRole("button", { name: "Message History" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    notify("Another error.", "error");
    fireEvent.click(screen.getByRole("button", { name: "Message History (1 unread error)" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Clear History" }));
    expect(within(dialog()).getByText("No messages yet.")).toBeInTheDocument();
    expect(within(dialog()).getByRole("button", { name: "Clear History" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Another error.");
    expect(unreadMessageErrors(useStore.getState())).toBe(0);
  });

  it("copies full text but keeps credentials from a diagnostic out of the notice and history", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    history();
    act(() => notifyError(new Error(`request to https://user:pw@example.com/?token=csrf123 failed\nAuthorization: Bearer abc123\n${LONG}`)));
    expect(screen.getByRole("alert")).not.toHaveTextContent(/user:pw|csrf123|abc123/);
    fireEvent.click(screen.getByRole("button", { name: /unread error/ }));
    expect(dialog()).not.toHaveTextContent(/user:pw|csrf123|abc123/);
    await act(async () => fireEvent.click(within(dialog()).getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith(`Request to https://example.com/?token=… failed\nAuthorization: Bearer …\n${LONG}.`);
  });

  it("runs an eligible action once and never replays an expired or context-dependent action", () => {
    history();
    const run = vi.fn();
    notify("Could not save.", "error", { label: "Save Again", run });
    notify("Out of date.", "error", { label: "Old Retry", run, availableInHistory: () => false });
    notify("Connection lost.", "error", { label: "Try Again", run, availableInHistory: () => true });
    fireEvent.click(screen.getByRole("button", { name: "Message History (3 unread errors)" }));
    expect(within(dialog()).queryByRole("button", { name: /Save Again|Old Retry/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Try Again" }));
    expect(run).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Message History" }));
    expect(within(dialog()).queryByRole("button", { name: "Try Again" })).not.toBeInTheDocument();
  });
});

describe("the place for the phone's strip", () => {
  it("is nothing on the desktop", () => {
    render(<NoticeSlot />);
    notify("Failed.", "error");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the strip on the page in front only: the one that came last among those on the screen", () => {
    function Pages({ sheet, session }: { sheet: boolean; session: boolean }) {
      return (
        <PhoneNoticeProvider value={true}>
          <div data-page="sections">
            <NoticeSlot active={!session} />
          </div>
          <LayerProvider value={session}>
            <div data-page="session">
              <NoticeSlot />
            </div>
          </LayerProvider>
          {sheet && (
            <div data-page="sheet">
              <NoticeSlot />
            </div>
          )}
        </PhoneNoticeProvider>
      );
    }
    const page = () => screen.getByRole("alert").closest("[data-page]")?.getAttribute("data-page");
    const { rerender } = render(<Pages sheet={false} session={false} />);
    notify("Failed.", "error");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(page()).toBe("sections");
    rerender(<Pages sheet session={false} />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(page()).toBe("sheet");
    rerender(<Pages sheet={false} session />);
    expect(page()).toBe("session");
    rerender(<Pages sheet={false} session={false} />);
    expect(page()).toBe("sections");
  });
});
