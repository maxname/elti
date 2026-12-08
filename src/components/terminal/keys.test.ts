import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PASTE_LATE_MS, PASTE_WAIT_MS, clipboardText, pasteKey, terminalKey } from "./keys";

const press = (code: string, held: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}, type = "keydown") => ({
  type,
  code,
  key: code.replace(/^Key/, "").toLowerCase(),
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  preventDefault: vi.fn(),
  ...held,
});
const actions = () => ({ clear: vi.fn(), copy: vi.fn(), paste: vi.fn() });

describe("the keys a terminal keeps, on Windows and Linux", () => {
  it("copies with Ctrl+Shift+C and keeps the key from the shell and the web view", () => {
    const does = actions();
    const event = press("KeyC", { ctrlKey: true, shiftKey: true });
    expect(terminalKey(event, false, does)).toBe(false);
    expect(does.copy).toHaveBeenCalledTimes(1);
    expect(does.paste).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("leaves Ctrl+Shift+V to the web view, which pastes it, and keeps it from the shell", () => {
    const does = actions();
    const event = press("KeyV", { ctrlKey: true, shiftKey: true });
    expect(terminalKey(event, false, does)).toBe(false);
    expect(does.paste).toHaveBeenCalledTimes(1);
    // Held back, the web view would not paste: WebKitGTK lets the page read no clipboard by itself.
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("matches the letter on a layout that types something else (Russian)", () => {
    const does = actions();
    expect(terminalKey({ ...press("KeyC", { ctrlKey: true, shiftKey: true }), key: "С" }, false, does)).toBe(false);
    expect(does.copy).toHaveBeenCalledTimes(1);
  });

  it("leaves Ctrl+C and Ctrl+V to the shell", () => {
    const does = actions();
    for (const code of ["KeyC", "KeyV"]) {
      const event = press(code, { ctrlKey: true });
      expect(terminalKey(event, false, does)).toBe(true);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(does.copy).not.toHaveBeenCalled();
    expect(does.paste).not.toHaveBeenCalled();
  });

  it("acts once for a key, on the way down", () => {
    const does = actions();
    expect(terminalKey(press("KeyC", { ctrlKey: true, shiftKey: true }, "keyup"), false, does)).toBe(true);
    expect(terminalKey(press("KeyV", { ctrlKey: true, shiftKey: true }, "keypress"), false, does)).toBe(true);
    expect(does.copy).not.toHaveBeenCalled();
    expect(does.paste).not.toHaveBeenCalled();
  });

  it("still clears with Ctrl+Shift+K", () => {
    const does = actions();
    expect(terminalKey(press("KeyK", { ctrlKey: true, shiftKey: true }), false, does)).toBe(false);
    expect(does.clear).toHaveBeenCalledTimes(1);
  });
});

describe("the keys a terminal keeps, on a Mac", () => {
  it("leaves ⌘C and ⌘V to the Edit menu, and Ctrl+Shift+C and V to the shell", () => {
    const does = actions();
    for (const held of [{ metaKey: true }, { ctrlKey: true, shiftKey: true }, { ctrlKey: true }]) {
      expect(terminalKey(press("KeyC", held), true, does)).toBe(true);
      expect(terminalKey(press("KeyV", held), true, does)).toBe(true);
    }
    expect(does.copy).not.toHaveBeenCalled();
    expect(does.paste).not.toHaveBeenCalled();
  });

  it("clears with ⌥⌘K", () => {
    const does = actions();
    expect(terminalKey(press("KeyK", { metaKey: true, altKey: true }), true, does)).toBe(false);
    expect(does.clear).toHaveBeenCalledTimes(1);
  });
});

describe("reading the clipboard", () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  afterEach(() => {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("gives its text", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: () => Promise.resolve("uptime\nwhoami\n") } });
    expect(await clipboardText()).toBe("uptime\nwhoami\n");
  });

  it("says so when the web view refuses, or has no clipboard at all", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) } });
    expect(await clipboardText()).toBeNull();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    expect(await clipboardText()).toBeNull();
  });
});

describe("the paste key", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const wait = (ms = PASTE_WAIT_MS + 1) => vi.advanceTimersByTimeAsync(ms);
  const screen = (read: () => Promise<string | null>) => {
    const paste = vi.fn();
    const failed = vi.fn();
    return { paste, failed, key: pasteKey({ paste, failed, read }) };
  };

  it("does nothing more when the web view pasted", async () => {
    const read = vi.fn(() => Promise.resolve("again"));
    const { key, paste, failed } = screen(read);
    key.pressed();
    expect(key.pasteEvent("uptime")).toBe(true);
    await wait(10_000);
    expect(read).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });

  it("pastes the clipboard itself in a web view that did not", async () => {
    const { key, paste, failed } = screen(() => Promise.resolve("uptime\nwhoami\n"));
    key.pressed();
    expect(paste).not.toHaveBeenCalled();
    await wait();
    expect(paste).toHaveBeenCalledExactlyOnceWith("uptime\nwhoami\n");
    expect(failed).not.toHaveBeenCalled();
  });

  it("says so when the clipboard cannot be read either, and pastes nothing of an empty one", async () => {
    const refused = screen(() => Promise.resolve(null));
    refused.key.pressed();
    await wait();
    expect(refused.failed).toHaveBeenCalledTimes(1);
    expect(refused.paste).not.toHaveBeenCalled();
    const empty = screen(() => Promise.resolve(""));
    empty.key.pressed();
    await wait();
    expect(empty.paste).not.toHaveBeenCalled();
    expect(empty.failed).not.toHaveBeenCalled();
  });

  it("pastes once when the web view's paste comes a second late: the commands do not run twice", async () => {
    const text = "sudo systemctl restart nginx\n";
    const { key, paste } = screen(() => Promise.resolve(text));
    key.pressed();
    await wait();
    expect(paste).toHaveBeenCalledExactlyOnceWith(text);
    await wait(1000);
    // The web view's paste of the same text, at last: dropped.
    expect(key.pasteEvent(text)).toBe(false);
    await wait(10_000);
    expect(paste).toHaveBeenCalledTimes(1);
  });

  it("drops one late paste for each of its own, and only of the same text, and only for a while", async () => {
    const { key, paste } = screen(() => Promise.resolve("uptime"));
    key.pressed();
    await wait();
    // Something else pasted meanwhile (the mouse, a menu) is a paste of its own.
    expect(key.pasteEvent("whoami")).toBe(true);
    expect(key.pasteEvent("uptime")).toBe(false);
    // The same text pasted again on purpose goes through.
    expect(key.pasteEvent("uptime")).toBe(true);

    key.pressed();
    await wait();
    expect(paste).toHaveBeenCalledTimes(2);
    await wait(PASTE_LATE_MS);
    expect(key.pasteEvent("uptime")).toBe(true);
  });

  it("drops the late paste of each key when the key was pressed twice", async () => {
    const { key, paste } = screen(() => Promise.resolve("uptime"));
    key.pressed();
    await wait();
    key.pressed();
    await wait();
    expect(paste).toHaveBeenCalledTimes(2);
    expect(key.pasteEvent("uptime")).toBe(false);
    expect(key.pasteEvent("uptime")).toBe(false);
    expect(key.pasteEvent("uptime")).toBe(true);
  });

  it("does not paste when the web view's paste comes while the clipboard is read", async () => {
    let answer: (text: string) => void = () => undefined;
    const { key, paste, failed } = screen(() => new Promise<string>((resolve) => (answer = resolve)));
    key.pressed();
    await wait();
    expect(key.pasteEvent("late")).toBe(true);
    answer("late");
    await wait(10_000);
    expect(paste).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    // Nothing of its own was pasted, so the next paste of that text is not dropped.
    expect(key.pasteEvent("late")).toBe(true);
  });
});
