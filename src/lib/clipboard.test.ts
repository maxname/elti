import { afterEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => plugin);

import { readClipboardText, writeClipboardText } from "./clipboard";

const own = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const web = { readText: vi.fn(), writeText: vi.fn() };
const inShell = (yes: boolean) => {
  if (yes) (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  else delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
};

afterEach(() => {
  inShell(false);
  vi.resetAllMocks();
  if (own) Object.defineProperty(navigator, "clipboard", own);
  else delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("the clipboard's text in the shell", () => {
  it("is read by the shell, and the web view is not asked", async () => {
    inShell(true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: web });
    plugin.readText.mockResolvedValue("uptime\nwhoami\n");
    expect(await readClipboardText()).toBe("uptime\nwhoami\n");
    expect(web.readText).not.toHaveBeenCalled();
  });

  it("is empty, not a failure, when the clipboard holds no text", async () => {
    inShell(true);
    plugin.readText.mockRejectedValue("The clipboard contents were not available in the requested format or the clipboard is empty.");
    expect(await readClipboardText()).toBe("");
  });

  it("is null when the shell cannot read it, without the web view's prompt", async () => {
    inShell(true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: web });
    plugin.readText.mockRejectedValue("clipboard-manager.read_text not allowed");
    expect(await readClipboardText()).toBeNull();
    expect(web.readText).not.toHaveBeenCalled();
  });

  it("is written by the shell, and by the web view when the shell would not", async () => {
    inShell(true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: web });
    plugin.writeText.mockResolvedValue(undefined);
    await writeClipboardText("ls -la");
    expect(plugin.writeText).toHaveBeenCalledWith("ls -la");
    expect(web.writeText).not.toHaveBeenCalled();
    plugin.writeText.mockRejectedValue("no clipboard");
    web.writeText.mockResolvedValue(undefined);
    await writeClipboardText("pwd");
    expect(web.writeText).toHaveBeenCalledWith("pwd");
  });
});

describe("the clipboard's text outside the shell", () => {
  it("is the web view's, and null when it refuses", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: web });
    web.readText.mockResolvedValue("uptime");
    expect(await readClipboardText()).toBe("uptime");
    expect(plugin.readText).not.toHaveBeenCalled();
    web.readText.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    expect(await readClipboardText()).toBeNull();
    web.writeText.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    await expect(writeClipboardText("x")).rejects.toThrow();
  });
});
