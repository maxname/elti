// The title bar on Windows (WinHosts.dc.html, WinTerminal.dc.html): the
// window's own buttons at its right end, Snap Layouts from Maximize, the
// system menu, and the words that differ by system.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppInfo } from "../lib/api";
import { i18n } from "../lib/i18n";
import { useStore } from "../lib/store";
import { PaletteButton, RESIZE_SETTLES_MS, SNAP_LAYOUTS_AFTER_MS, SearchField, Title, TitleTools, VaultNote, WindowChrome } from "./chrome";
import { LayerProvider } from "./ui";

/** The commands the window sent, with their arguments. */
let sent: { cmd: string; args: unknown }[];
let maximized: boolean;

function info(os: string): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, localTerminal: true, sshAgent: true, sshConfigImport: true },
    home: "C:\\Users\\test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

const initial = useStore.getState();

beforeEach(async () => {
  await i18n.changeLanguage("en");
  sent = [];
  maximized = false;
  mockWindows("main");
  // The mock answers `unlisten` but leaves out the half of it that runs in the page.
  Object.assign(window, { __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
  mockIPC(
    (cmd, args) => {
      sent.push({ cmd, args });
      if (cmd === "plugin:window|is_maximized") return maximized;
      return null;
    },
    { shouldMockEvents: true },
  );
  useStore.setState({ ...initial, info: info("windows") });
});

afterEach(() => {
  vi.useRealTimers();
  // Unmounted while the stand-in core is still there to stop listening.
  cleanup();
  clearMocks();
  useStore.setState(initial, true);
});

const commands = () => sent.map(({ cmd }) => cmd).filter((cmd) => !cmd.startsWith("plugin:event|"));

function windowBar(os: string) {
  useStore.setState({ info: info(os) });
  render(
    <WindowChrome os={os}>
      <LayerProvider value={true}>
        <Title>Hosts</Title>
        <TitleTools>
          <SearchField placeholder="Search hosts" />
          <PaletteButton />
        </TitleTools>
      </LayerProvider>
    </WindowChrome>,
  );
  return screen.getByRole("banner");
}

describe("the title bar on Windows", () => {
  it("ends with Minimize, Maximize and Close, after the tools", () => {
    const bar = windowBar("windows");
    const buttons = within(bar).getAllByRole("button");
    expect(buttons.slice(-3).map((button) => button.getAttribute("aria-label"))).toEqual(["Minimize", "Maximize", "Close"]);
    // The palette's button stays the last of the tools, just before them.
    expect(buttons.at(-4)).toHaveTextContent("Search or jump to…");
  });

  it("puts the title on the left, after the tools there, and lets the bar move the window", () => {
    const bar = windowBar("windows");
    expect(bar).toHaveAttribute("data-tauri-drag-region");
    const heading = within(bar).getByRole("heading", { name: "Hosts" });
    // The title takes no clicks: a press on it is a press on the bar (drag, double click to maximize).
    expect(heading.parentElement).toHaveClass("pointer-events-none");
    expect(bar.firstElementChild?.nextElementSibling).toBe(heading.parentElement);
    // The empty space between the title and the tools moves the window too.
    expect(heading.parentElement?.nextElementSibling).toHaveAttribute("data-tauri-drag-region");
  });

  it("keeps the window's buttons out of the Tab order, as the system's are", () => {
    const bar = windowBar("windows");
    for (const name of ["Minimize", "Maximize", "Close"]) {
      expect(within(bar).getByRole("button", { name })).toHaveAttribute("tabindex", "-1");
    }
  });

  it("minimizes, maximizes and closes the window", async () => {
    const bar = windowBar("windows");
    fireEvent.click(within(bar).getByRole("button", { name: "Minimize" }));
    fireEvent.click(within(bar).getByRole("button", { name: "Maximize" }));
    fireEvent.click(within(bar).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(commands()).toEqual(expect.arrayContaining(["plugin:window|minimize", "plugin:window|toggle_maximize", "plugin:window|close"])));
  });

  it("offers Restore Down once the window is maximized, however it got there", async () => {
    const bar = windowBar("windows");
    await waitFor(() => expect(commands()).toContain("plugin:window|is_maximized"));
    expect(within(bar).getByRole("button", { name: "Maximize" })).toBeInTheDocument();
    // A double click on the bar, Win+Up or a drag to the top: the window says it was resized.
    maximized = true;
    // Sent until the bar is listening, less often than a resize takes to settle.
    await waitFor(
      async () => {
        await act(() => emit("tauri://resize", { width: 1920, height: 1040 }));
        expect(within(bar).getByRole("button", { name: "Restore Down" })).toBeInTheDocument();
      },
      { interval: RESIZE_SETTLES_MS * 2, timeout: RESIZE_SETTLES_MS * 20 },
    );
    maximized = false;
    await act(() => emit("tauri://resize", { width: 1280, height: 820 }));
    await waitFor(() => expect(within(bar).getByRole("button", { name: "Maximize" })).toBeInTheDocument());
  });

  it("dims the buttons while the window is not in front", async () => {
    const bar = windowBar("windows");
    const buttons = within(bar).getByRole("button", { name: "Close" }).parentElement;
    expect(buttons).not.toHaveClass("caption-away");
    // Sent until the bar is listening: it starts to as it is drawn.
    await waitFor(async () => {
      await act(() => emit("tauri://blur"));
      expect(buttons).toHaveClass("caption-away");
    });
    await act(() => emit("tauri://focus"));
    expect(buttons).not.toHaveClass("caption-away");
  });

  it("writes keys in words", () => {
    const bar = windowBar("windows");
    const keys = [...bar.querySelectorAll("kbd")].map((kbd) => kbd.textContent);
    expect(keys).toEqual(["Ctrl+F", "Ctrl+Shift+P"]);
    expect(bar.textContent).not.toMatch(/[⌘⌥⇧⌃]/);
  });
});

describe("while the window is resized", () => {
  it("asks whether it is maximized once the resizing has settled, not on every step", async () => {
    vi.useFakeTimers();
    windowBar("windows");
    const asked = () => commands().filter((cmd) => cmd === "plugin:window|is_maximized").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const before = asked();
    for (let step = 0; step < 20; step += 1) {
      await act(() => emit("tauri://resize", { width: 1000 + step, height: 800 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RESIZE_SETTLES_MS / 4);
      });
    }
    expect(asked()).toBe(before);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RESIZE_SETTLES_MS);
    });
    expect(asked()).toBe(before + 1);
  });
});

describe("Snap Layouts", () => {
  const snaps = () => commands().filter((cmd) => cmd === "window_snap_layouts").length;

  it("come up when the pointer rests on Maximize", () => {
    vi.useFakeTimers();
    const maximize = within(windowBar("windows")).getByRole("button", { name: "Maximize" });
    fireEvent.pointerEnter(maximize);
    act(() => vi.advanceTimersByTime(SNAP_LAYOUTS_AFTER_MS - 1));
    expect(snaps()).toBe(0);
    act(() => vi.advanceTimersByTime(1));
    expect(snaps()).toBe(1);
    // Once per rest: staying on the button does not ask again.
    act(() => vi.advanceTimersByTime(SNAP_LAYOUTS_AFTER_MS * 4));
    expect(snaps()).toBe(1);
  });

  it("do not when the pointer only passes over it, or presses it", () => {
    vi.useFakeTimers();
    const maximize = within(windowBar("windows")).getByRole("button", { name: "Maximize" });
    fireEvent.pointerEnter(maximize);
    act(() => vi.advanceTimersByTime(SNAP_LAYOUTS_AFTER_MS / 2));
    fireEvent.pointerLeave(maximize);
    act(() => vi.advanceTimersByTime(SNAP_LAYOUTS_AFTER_MS * 2));
    fireEvent.pointerEnter(maximize);
    fireEvent.pointerDown(maximize);
    act(() => vi.advanceTimersByTime(SNAP_LAYOUTS_AFTER_MS * 2));
    expect(snaps()).toBe(0);
  });

  it("are not asked for once the bar is gone", () => {
    vi.useFakeTimers();
    windowBar("windows");
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Maximize" }));
    cleanup();
    act(() => vi.advanceTimersByTime(SNAP_LAYOUTS_AFTER_MS * 2));
    expect(snaps()).toBe(0);
  });
});

describe("the system menu", () => {
  const menus = () => sent.filter(({ cmd }) => cmd === "window_system_menu").map(({ args }) => args);

  it("opens where the bar is right-clicked, on its own ground", async () => {
    const bar = windowBar("windows");
    const ground = within(bar).getByRole("heading", { name: "Hosts" }).parentElement!.nextElementSibling!;
    // Not a menu of the page's: the system's, at the pointer.
    expect(fireEvent.contextMenu(ground, { clientX: 400, clientY: 20 })).toBe(false);
    expect(fireEvent.contextMenu(bar, { clientX: 8, clientY: 4 })).toBe(false);
    await waitFor(() => expect(menus()).toEqual([{ x: 400, y: 20 }, { x: 8, y: 4 }]));
  });

  it("is not what a right click on a button or a field of the bar opens", async () => {
    const bar = windowBar("windows");
    fireEvent.contextMenu(within(bar).getByRole("button", { name: "Close" }));
    fireEvent.contextMenu(within(bar).getByRole("button", { name: /Search or jump to/ }));
    fireEvent.contextMenu(within(bar).getByPlaceholderText("Search hosts"));
    await act(async () => {});
    expect(menus()).toEqual([]);
  });

  it("opens under the bar's left end on Alt+Space, before the page hears the key", async () => {
    const heard = vi.fn();
    useStore.setState({ info: info("windows") });
    render(
      <WindowChrome os="windows">
        <textarea aria-label="Terminal input" onKeyDown={heard} />
      </WindowChrome>,
    );
    const input = screen.getByRole("textbox", { name: "Terminal input" });
    expect(fireEvent.keyDown(input, { key: " ", code: "Space", altKey: true })).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    // jsdom lays nothing out: the bar ends at 0 here, at 40 in the window.
    await waitFor(() => expect(menus()).toEqual([{ x: 0, y: 0 }]));
    // Held down, the key asks once; with Ctrl or Shift it is someone else's.
    fireEvent.keyDown(input, { key: " ", code: "Space", altKey: true, repeat: true });
    fireEvent.keyDown(input, { key: " ", code: "Space", altKey: true, ctrlKey: true });
    fireEvent.keyDown(input, { key: " ", code: "Space", altKey: true, shiftKey: true });
    fireEvent.keyDown(input, { key: " ", code: "Space" });
    await act(async () => {});
    expect(menus()).toHaveLength(1);
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("is the system's own on a Mac and elsewhere, and gone with the bar", async () => {
    for (const os of ["macos", "linux"]) {
      const bar = windowBar(os);
      expect(fireEvent.contextMenu(bar)).toBe(true);
      expect(fireEvent.keyDown(document.body, { key: " ", code: "Space", altKey: true })).toBe(true);
      cleanup();
    }
    windowBar("windows");
    cleanup();
    expect(fireEvent.keyDown(document.body, { key: " ", code: "Space", altKey: true })).toBe(true);
    await act(async () => {});
    expect(menus()).toEqual([]);
  });
});

describe("the title bar elsewhere", () => {
  it("has no window buttons on a Mac or on Linux: the system draws them", () => {
    for (const os of ["macos", "linux"]) {
      const bar = windowBar(os);
      expect(within(bar).queryByRole("button", { name: "Minimize" })).toBeNull();
      expect(within(bar).queryByRole("button", { name: "Close" })).toBeNull();
      cleanup();
    }
  });

  it("leaves room for the traffic lights on a Mac", () => {
    expect(windowBar("macos").style.paddingLeft).toBe("80px");
  });
});

describe("the machine in front of the user", () => {
  it("is this PC on Windows, this Mac on a Mac, this computer elsewhere", () => {
    const say = (os: string) => {
      useStore.setState({ info: info(os) });
      const { container, unmount } = render(<VaultNote />);
      const text = container.textContent;
      unmount();
      return text;
    };
    expect(say("windows")).toBe("Vault encrypted on this PC");
    expect(say("macos")).toBe("Vault encrypted on this Mac");
    expect(say("linux")).toBe("Vault encrypted on this computer");
  });

  it("is «этот компьютер» on Windows in Russian, as Windows itself says", async () => {
    await i18n.changeLanguage("ru");
    useStore.setState({ info: info("windows") });
    const { container } = render(<VaultNote />);
    expect(container.textContent).toBe("Хранилище зашифровано на этом компьютере");
  });
});
