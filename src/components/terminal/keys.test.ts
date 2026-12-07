import { afterEach, describe, expect, it, vi } from "vitest";

import { PASTE_WAIT_MS, clipboardText, pasteAfterKey, terminalKey } from "./keys";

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

describe("seeing that the paste key pasted", () => {
  const wait = async () => {
    await vi.advanceTimersByTimeAsync(PASTE_WAIT_MS + 1);
  };

  it("does nothing more when the web view pasted", async () => {
    vi.useFakeTimers();
    let pastes = 0;
    const read = vi.fn(() => Promise.resolve("again"));
    const paste = vi.fn();
    const failed = vi.fn();
    pasteAfterKey({ pastes: () => pastes, paste, failed, read });
    pastes += 1;
    await wait();
    expect(read).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("pastes the clipboard itself in a web view that did not", async () => {
    vi.useFakeTimers();
    const paste = vi.fn();
    const failed = vi.fn();
    pasteAfterKey({ pastes: () => 0, paste, failed, read: () => Promise.resolve("uptime\nwhoami\n") });
    expect(paste).not.toHaveBeenCalled();
    await wait();
    expect(paste).toHaveBeenCalledExactlyOnceWith("uptime\nwhoami\n");
    expect(failed).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("says so when the clipboard cannot be read either, and pastes nothing of an empty one", async () => {
    vi.useFakeTimers();
    const paste = vi.fn();
    const failed = vi.fn();
    pasteAfterKey({ pastes: () => 0, paste, failed, read: () => Promise.resolve(null) });
    await wait();
    expect(failed).toHaveBeenCalledTimes(1);
    pasteAfterKey({ pastes: () => 0, paste, failed, read: () => Promise.resolve("") });
    await wait();
    expect(paste).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("does not paste twice when the web view's paste comes while the clipboard is read", async () => {
    vi.useFakeTimers();
    let pastes = 0;
    let answer: (text: string) => void = () => undefined;
    const paste = vi.fn();
    pasteAfterKey({ pastes: () => pastes, paste, failed: vi.fn(), read: () => new Promise<string>((resolve) => (answer = resolve)) });
    await wait();
    pastes += 1;
    answer("late");
    await wait();
    expect(paste).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
