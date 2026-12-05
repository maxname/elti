import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CastPlayer } from "./CastSheet";
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
const io = vi.hoisted(() => ({ write: vi.fn(), resize: vi.fn(), reset: vi.fn() }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    open() {}
    dispose() {}
    write = io.write;
    resize = io.resize;
    reset = io.reset;
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
it("plays output at the selected speed, pauses and restores the screen on backward seek", () => {
  vi.useFakeTimers();
  render(
    <CastPlayer
      cast={{
        header: { width: 80, height: 24 },
        events: [
          [0, "o", "first"],
          [1, "o", "second"],
          [3, "r", "40x20"],
        ],
      }}
    />,
  );
  expect(io.write).toHaveBeenCalledWith("first");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  act(() => vi.advanceTimersByTime(600));
  expect(io.write).toHaveBeenCalledWith("second");
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  act(() => vi.advanceTimersByTime(5000));
  expect(io.resize).not.toHaveBeenCalledWith(40, 20);
  fireEvent.change(screen.getByRole("slider"), { target: { value: "3" } });
  expect(io.resize).toHaveBeenCalledWith(40, 20);
  fireEvent.change(screen.getByRole("slider"), { target: { value: "0" } });
  expect(io.reset).toHaveBeenCalledOnce();
  expect(io.write).toHaveBeenLastCalledWith("first");
});

it("starts SSH recording with input disabled, even when the destination chooser is cancelled first", async () => {
  const { CastSheet } = await import("./CastSheet");
  const { api } = await import("../lib/api");
  const dialog = await import("@tauri-apps/plugin-dialog");
  const { newPane } = await import("../lib/store");
  const chosen = vi.mocked(dialog.open).mockResolvedValueOnce(null).mockResolvedValueOnce("/chosen");
  const start=vi.spyOn(api,"castStart").mockResolvedValue(undefined);
  const overlay=document.createElement("div");overlay.id="overlay";document.body.append(overlay);
  try {
    const pane = {...newPane("pane",null,null),hostId:"host",sessionId:"session",status:"open" as const};
    const close=vi.fn();render(<CastSheet pane={pane} size={{cols:100,rows:30}} close={close}/>);
    expect(screen.queryByRole("checkbox")).toBeNull();
    const button=screen.getByRole("button",{name:/Record to folder/});
    await act(async()=>{fireEvent.click(button);});expect(start).not.toHaveBeenCalled();
    await act(async()=>{fireEvent.click(button);});expect(start).toHaveBeenCalledWith("session","/chosen",100,30,false);expect(close).toHaveBeenCalledOnce();
  } finally {overlay.remove();chosen.mockRestore();start.mockRestore();}
});

it("opens at the moment of a journal's command, and says when that part of the recording rotated away", async () => {
  const { CastSheet } = await import("./CastSheet");
  const { api } = await import("../lib/api");
  const { newPane } = await import("../lib/store");
  const read = vi.spyOn(api, "castRead").mockResolvedValueOnce({
    header: { width: 80, height: 24 },
    events: [
      [0, "o", "before"],
      [5, "o", "journal-42"],
      [9, "o", "after"],
    ],
  });
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  try {
    const pane = { ...newPane("pane", null, null), hostId: "host", sessionId: "session", status: "open" as const };
    const { unmount } = render(<CastSheet pane={pane} size={null} moment={{ path: "/casts/a-0002.cast", at: 5 }} close={vi.fn()} />);
    await act(async () => {});
    expect(read).toHaveBeenCalledWith("/casts/a-0002.cast");
    expect(screen.getByRole("slider")).toHaveValue("5");
    expect(io.write).toHaveBeenCalledWith("journal-42");
    expect(io.write).not.toHaveBeenCalledWith("after");
    unmount();

    read.mockRejectedValueOnce({ code: "io.notFound", args: {}, message: "gone" });
    render(<CastSheet pane={pane} size={null} moment={{ path: "/casts/a-0001.cast", at: 1 }} close={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByText(/This part of the recording is no longer there/)).toBeInTheDocument();
    expect(screen.queryByRole("slider")).toBeNull();
  } finally {
    overlay.remove();
    read.mockRestore();
  }
});
