import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type Host, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { panesMoving } from "../lib/paneMotion";
import { forgetRendererChoice } from "../lib/renderer";
import { TERMINAL_COLOURS } from "../lib/terminalLook";
import { applyAppearanceSetting } from "../lib/theme";
import { type TerminalPane, type TerminalTab, singlePaneTab, useStore } from "../lib/store";
import { TerminalView } from "./TerminalView";

// The screen is xterm.js, which jsdom cannot draw: a stand-in records what
// the view asks of it. The core is not there either: opening a session
// never finishes, so the tab shows what it was given.

const fits = vi.hoisted(() => ({ count: 0 }));
/** The screens made, newest last, with the options they were last given. */
const screens = vi.hoisted(() => [] as { options: { theme?: { foreground?: string } } }[]);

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
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      screens.push(this);
    }
    modes = { bracketedPasteMode: false };
    loadAddon() {}
    open() {}
    focus() {}
    write() {}
    clear() {}
    paste() {}
    dispose() {}
    clearSelection() {}
    hasSelection() {
      return false;
    }
    attachCustomKeyEventHandler() {}
    onData() {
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
    onTitleChange() {
      return { dispose() {} };
    }
    parser = {
      registerOscHandler(_code: number, handler: (data: string) => boolean) {
        void handler;
        return { dispose() {} };
      },
    };
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {
      fits.count += 1;
    }
  },
}));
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
/** The WebGL renderers loaded, newest last: the screen's context can be lost through them. */
const webgls = vi.hoisted(() => [] as { lose(): void; disposed: boolean }[]);
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    disposed = false;
    lose = () => {};
    constructor() {
      webgls.push(this);
    }
    onContextLoss(handler: () => void) {
      this.lose = handler;
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

function host(label: string, address: string, port: number, jumpHostId: string | null = null): Host {
  return {
    id: `h-${label}`,
    label,
    address,
    port,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId,
    tags: [],
    color: "blue",
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  } as Host;
}

function pane(patch: Partial<TerminalPane> = {}): TerminalPane {
  return {
    id: "t1",
    title: "db-primary",
    target: "deploy@10.0.4.12:5022",
    color: "#5B9DF5",
    hostId: "h-db-primary",
    status: "open",
    note: null,
    attempt: 1,
    initialInput: null,
    opened: true,
    lostAt: null,
    failedAt: null,
    retries: 0,
    ...patch,
  };
}

function tab(patch: Partial<TerminalPane> = {}): TerminalTab {
  return singlePaneTab(pane(patch));
}

// ---- a pretend animation engine and layout ----------------------------------------

interface FakeAnimation {
  element: HTMLElement;
  frames: Keyframe[];
  finish(): void;
}
let animations: FakeAnimation[] = [];
const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
/** The resize observers the screens set up; `resize()` tells them their box changed. */
let observers: (() => void)[] = [];

function resize() {
  for (const callback of observers) callback();
}

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Lets microtasks and settled promises run, then one animation frame, then
 * what that frame set going. By order, not by time: what the view asked a
 * frame for while the microtasks ran (the screen's fit once a pane has
 * stopped, say) was asked before this frame, and jsdom runs a frame's
 * callbacks together in the order they were asked for. A fixed wait could
 * end before that frame on a busy computer.
 */
const tick = () =>
  act(async () => {
    await macrotask();
    await frame();
    await macrotask();
  });

beforeEach(async () => {
  await i18n.changeLanguage("en");
  fits.count = 0;
  screens.length = 0;
  animations = [];
  observers = [];
  prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    let finish = () => {};
    const finished = new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
    const animation = { element: this, frames, finish, finished, cancel: vi.fn() };
    animations.push(animation);
    return animation;
  };
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
  window.ResizeObserver = class {
    constructor(callback: () => void) {
      observers.push(callback);
    }
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(282);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(api, "terminalOpenSsh").mockReturnValue(new Promise(() => {}));
  vi.spyOn(api, "connectCancel").mockResolvedValue(undefined);

  const vault = useStore.getState().vault;
  useStore.setState({
    info: INFO,
    vault: {
      ...vault,
      hosts: [host("db-primary", "10.0.4.12", 5022, "h-bastion"), host("bastion", "bastion.example.net", 22), host("web-01", "fe80::1", 2222)],
      snippets: [],
    },
  });
});

afterEach(async () => {
  for (const animation of animations) animation.finish();
  await tick();
  delete prototype.animate;
  delete (window as Partial<Window>).matchMedia;
});

function renderTerminal(at: TerminalTab = tab()) {
  return render(
    <WindowChrome mac>
      <TerminalView tab={at} active />
    </WindowChrome>,
  );
}

describe("TerminalView: how the screen is drawn", () => {
  /** WebGL 2 on a device whose renderer is `gpu`. */
  function withWebgl(gpu: string) {
    const gl = {
      RENDERER: 0x1f01,
      getExtension: (name: string) => (name === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null),
      getParameter: () => gpu,
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) => (kind === "webgl2" ? gl : null)) as never);
  }
  const drawnWith = (container: HTMLElement) => container.querySelector("[data-renderer]")?.getAttribute("data-renderer");

  beforeEach(() => {
    webgls.length = 0;
    localStorage.clear();
    forgetRendererChoice();
  });
  afterEach(() => {
    localStorage.clear();
    forgetRendererChoice();
    useStore.setState((s) => ({ settings: { ...s.settings, terminal: { ...s.settings.terminal, renderer: "auto" } } }));
  });

  it("is WebGL on a GPU, and the browser's text from the moment its context is lost", () => {
    withWebgl("Adreno (TM) 740");
    const first = renderTerminal();
    expect(drawnWith(first.container)).toBe("webgl");
    expect(webgls).toHaveLength(1);
    act(() => webgls[0].lose());
    expect(webgls[0].disposed).toBe(true);
    expect(drawnWith(first.container)).toBe("dom");
    first.unmount();
    // The next screen does not try WebGL again.
    const second = renderTerminal();
    expect(drawnWith(second.container)).toBe("dom");
    expect(webgls).toHaveLength(1);
  });

  it("is the browser's text under SwiftShader, which draws the glyphs wrong", () => {
    withWebgl("Google SwiftShader");
    const { container } = renderTerminal();
    expect(drawnWith(container)).toBe("dom");
    expect(webgls).toHaveLength(0);
  });

  it("follows the hidden setting, there and then", () => {
    withWebgl("Google SwiftShader");
    const { container } = renderTerminal();
    act(() => useStore.setState((s) => ({ settings: { ...s.settings, terminal: { ...s.settings.terminal, renderer: "webgl" } } })));
    expect(drawnWith(container)).toBe("webgl");
    act(() => useStore.setState((s) => ({ settings: { ...s.settings, terminal: { ...s.settings.terminal, renderer: "dom" } } })));
    expect(drawnWith(container)).toBe("dom");
    expect(webgls[0].disposed).toBe(true);
  });
});

describe("TerminalView: title bar", () => {
  it("puts Files, the splits and Snippets first and the search field last, as in the mockup", () => {
    const { container } = renderTerminal();
    const tools = container.querySelector("header")!.lastElementChild!;
    const names = [...tools.children].map((element) => element.getAttribute("aria-label") ?? element.textContent);
    expect(names).toEqual(["Browse files", "Split right", "Split down", "Show snippets", "Show journal", "Terminal Assistant", "Session recording", expect.stringContaining("Search or jump to…")]);
  });
});

describe("TerminalView: status bar", () => {
  it("says who is signed in where, and the address with the jump host apart", () => {
    const { container } = renderTerminal();
    const bar = container.querySelector("footer")!;
    expect(bar).toHaveTextContent("Connected");
    expect(screen.getByText("deploy@db-primary").parentElement).toHaveClass("font-mono");
    expect(screen.getByText("10.0.4.12:5022 via bastion").parentElement).toHaveClass("font-mono", "text-ink3");
  });

  it("leaves the jump host out when there is none, and puts an IPv6 address in brackets", () => {
    renderTerminal(tab({ title: "web-01", target: "deploy@fe80::1:2222", hostId: "h-web-01" }));
    expect(screen.getByText("deploy@web-01")).toBeInTheDocument();
    expect(screen.getByText("[fe80::1]:2222")).toBeInTheDocument();
  });

  it("falls back to the target the tab was opened with once the host is deleted", () => {
    const { container } = renderTerminal(tab({ hostId: "h-gone" }));
    expect(within(container.querySelector("footer")!).getByText("deploy@10.0.4.12:5022")).toBeInTheDocument();
  });

  it("says it in Russian too", async () => {
    await i18n.changeLanguage("ru");
    renderTerminal();
    expect(screen.getByText("10.0.4.12:5022 через bastion")).toBeInTheDocument();
  });
});

describe("TerminalView: the snippets pane", () => {
  it("does not move when the session opens", async () => {
    renderTerminal();
    await tick();
    expect(animations).toHaveLength(0);
  });

  it("slides in and out, and the screen fits once, when it has stopped", async () => {
    const { container } = renderTerminal();
    await tick();
    const before = fits.count;

    fireEvent.click(screen.getByRole("button", { name: "Show snippets" }));
    const pane = screen.getByRole("complementary", { name: "Snippets" });
    expect(animations.map((a) => [a.element, a.frames])).toEqual([[pane, [{ marginRight: "-282px" }, { marginRight: "0px" }]]]);
    expect(panesMoving()).toBe(true);

    // Every frame of the way the box beside it changes size; the screen waits.
    resize();
    resize();
    await tick();
    expect(fits.count).toBe(before);

    animations[0].finish();
    await tick();
    expect(panesMoving()).toBe(false);
    expect(fits.count).toBe(before + 1);

    fireEvent.click(screen.getByRole("button", { name: "Hide snippets" }));
    expect(screen.queryByRole("complementary", { name: "Snippets" })).toBeNull();
    await tick();
    const copy = container.querySelector<HTMLElement>("aside.leaving");
    expect(copy).not.toBeNull();
    expect(animations[1].element).toBe(copy);
    expect(animations[1].frames).toEqual([{ marginRight: "0px" }, { marginRight: "-282px" }]);
    resize();
    await tick();
    expect(fits.count).toBe(before + 1);

    animations[1].finish();
    await tick();
    expect(container.querySelector("aside.leaving")).toBeNull();
    expect(fits.count).toBe(before + 2);
  });
});

describe("TerminalView: the journal pane", () => {
  it("takes the snippets' place beside the terminal, one at a time", async () => {
    renderTerminal();
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Show snippets" }));
    fireEvent.click(screen.getByRole("button", { name: "Show journal" }));
    expect(screen.getByRole("complementary", { name: "Journal" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Snippets" })).toBeNull();
    // The host keeps no journal: the pane says where to turn it on.
    expect(screen.getByText(/This host keeps no journal/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show snippets" }));
    expect(screen.queryByRole("complementary", { name: "Journal" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Snippets" })).toBeInTheDocument();
  });

  it("is not offered for a shell on this computer", () => {
    renderTerminal(tab({ hostId: null, title: "", target: "" }));
    expect(screen.queryByRole("button", { name: "Show journal" })).toBeNull();
  });
});

describe("TerminalView: find", () => {
  it("leaves a copy of the bar to go up and fade when closed, with the keyboard already back", async () => {
    const { container } = renderTerminal();
    await tick();
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    const field = screen.getByRole("textbox", { name: "Find in the output" });
    expect(field).toHaveFocus();

    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("search")).toBeNull();
    await tick();
    const copy = container.querySelector(".findbar.leaving");
    expect(copy).not.toBeNull();
    expect(copy).toHaveAttribute("inert");
  });
});

describe("TerminalView: the lamp when the connection drops", () => {
  const lamp = (container: HTMLElement) => container.querySelector("footer .lamp")!;

  it("pulses once when an open session's connection goes away by itself, and again on the next drop", () => {
    const { container, rerender } = renderTerminal();
    expect(lamp(container)).not.toHaveClass("lamp-pulse");

    const at = (patch: Partial<TerminalPane>) =>
      rerender(
        <WindowChrome mac>
          <TerminalView tab={tab(patch)} active />
        </WindowChrome>,
      );
    // The core says the connection is gone: the view records when.
    at({ status: "failed", lostAt: 1000, failedAt: 1000 });
    expect(lamp(container)).toHaveClass("lamp-pulse");

    // Reconnected, then lost again: a new drop, a new pulse.
    at({ status: "open", lostAt: null, failedAt: null });
    lamp(container).classList.remove("lamp-pulse");
    at({ status: "failed", lostAt: 9000, failedAt: 9000 });
    expect(lamp(container)).toHaveClass("lamp-pulse");
  });

  it("does not pulse for a first connection that failed or a shell that ended", () => {
    const failed = renderTerminal(tab({ status: "connecting", opened: false }));
    failed.rerender(
      <WindowChrome mac>
        <TerminalView tab={tab({ status: "failed", opened: false, failedAt: 1000 })} active />
      </WindowChrome>,
    );
    expect(lamp(failed.container)).not.toHaveClass("lamp-pulse");
    failed.unmount();

    const ended = renderTerminal();
    ended.rerender(
      <WindowChrome mac>
        <TerminalView tab={tab({ status: "closed", note: "exit 1", failedAt: 1000 })} active />
      </WindowChrome>,
    );
    expect(lamp(ended.container)).not.toHaveClass("lamp-pulse");
  });

  it("holds still under Reduce Motion: the stylesheet drops the pulse there", async () => {
    // Vitest hands CSS over empty, so the stylesheet is read from disk (as in
    // csp.test.ts), from the repository root that the tests run in.
    const { readFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
      readFileSync: (path: string, encoding: "utf8") => string;
    };
    const css = readFileSync("src/styles.css", "utf8");
    const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/\.lamp-pulse::after\s*\{\s*animation:\s*none;/);
  });
});

describe("TerminalView: colours and the appearance", () => {
  const foreground = () => screens.at(-1)?.options.theme?.foreground;
  /** The inline ground of the pane under the screen; empty while the window's terminal veil shows. */
  const ground = (container: HTMLElement) => (container.querySelector(".bg-term") as HTMLElement).style.background;
  const withColours = (colours: string) =>
    useStore.setState((state) => ({ settings: { ...state.settings, terminal: { ...state.settings.terminal, colours } } }));

  afterEach(() => {
    act(() => applyAppearanceSetting("system"));
    withColours("match");
  });

  it("follow the appearance by default, and a running terminal changes with it at once", async () => {
    withColours("match");
    act(() => applyAppearanceSetting("dark"));
    const { container } = renderTerminal();
    await tick();
    expect(screens).toHaveLength(1);
    expect(foreground()).toBe(TERMINAL_COLOURS.ember.theme.foreground);
    expect(ground(container)).toBe("");

    act(() => applyAppearanceSetting("light"));
    expect(screens).toHaveLength(1);
    expect(foreground()).toBe(TERMINAL_COLOURS.paper.theme.foreground);
    // Paper on a light window shows through the paper veil, as LightTerminal draws it.
    expect(ground(container)).toBe("");

    act(() => applyAppearanceSetting("dark"));
    expect(foreground()).toBe(TERMINAL_COLOURS.ember.theme.foreground);
  });

  it("keep a chosen set in both appearances, on its own ground where the window is the other way", async () => {
    withColours("ember");
    act(() => applyAppearanceSetting("light"));
    const { container } = renderTerminal();
    await tick();
    expect(foreground()).toBe(TERMINAL_COLOURS.ember.theme.foreground);
    expect(ground(container)).not.toBe("");

    act(() => applyAppearanceSetting("dark"));
    expect(foreground()).toBe(TERMINAL_COLOURS.ember.theme.foreground);
    expect(ground(container)).toBe("");

    act(() => withColours("slate"));
    act(() => applyAppearanceSetting("light"));
    expect(foreground()).toBe(TERMINAL_COLOURS.slate.theme.foreground);
  });

  it("change at once when the choice comes back to following the appearance", async () => {
    withColours("moss");
    act(() => applyAppearanceSetting("light"));
    renderTerminal();
    await tick();
    expect(foreground()).toBe(TERMINAL_COLOURS.moss.theme.foreground);
    act(() => withColours("match"));
    expect(foreground()).toBe(TERMINAL_COLOURS.paper.theme.foreground);
  });
});
