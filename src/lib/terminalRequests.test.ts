import { describe, expect, it, vi } from "vitest";
import { type TerminalRequest, askTerminal, onTerminalRequest } from "./terminalRequests";

describe("terminal requests", () => {
  it("delivers each request to every listener", () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = onTerminalRequest(first);
    const stopSecond = onTerminalRequest(second);

    const request: TerminalRequest = { tabId: "t1", kind: "type", script: "ls -la", run: true };
    askTerminal(request);
    askTerminal({ tabId: "t2", kind: "clear" });

    expect(first).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenNthCalledWith(1, request);
    expect(first).toHaveBeenNthCalledWith(2, { tabId: "t2", kind: "clear" });
    expect(second).toHaveBeenCalledTimes(2);
    stopFirst();
    stopSecond();
  });

  it("stops delivering once the listener is removed", () => {
    const listener = vi.fn();
    const stop = onTerminalRequest(listener);
    stop();
    askTerminal({ tabId: "t1", kind: "clear" });
    expect(listener).not.toHaveBeenCalled();
  });
});
