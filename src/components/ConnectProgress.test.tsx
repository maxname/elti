import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type ConnectEvent, type ConnectStep, type CoreError, Channel, api } from "../lib/api";
import { type Connecting, NOT_STARTED, applyConnectEvent } from "../lib/connectProgress";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { ConnectProgress } from "./ConnectProgress";

function step(patch: Partial<ConnectStep>): ConnectStep {
  return {
    kind: "reach",
    host: "backup",
    address: "192.0.2.61",
    port: 2222,
    user: "root",
    via: null,
    target: true,
    state: "pending",
    ms: null,
    outcome: null,
    error: null,
    ...patch,
  };
}

const refused: CoreError = { code: "io.connectionRefused", args: { detail: "Connection refused" }, message: "Connection refused" };

const underWay: Connecting = {
  steps: [step({ state: "done", ms: 8 }), step({ kind: "hostKey", state: "running" }), step({ kind: "signIn" }), step({ kind: "shell" })],
  log: [{ at: 0, code: "connecting", args: { address: "192.0.2.61", port: "2222" } }],
};

const stopped: Connecting = {
  steps: [step({ state: "failed", ms: 3, error: refused }), step({ kind: "hostKey" }), step({ kind: "signIn" }), step({ kind: "shell" })],
  log: [
    { at: 0, code: "connecting", args: { address: "192.0.2.61", port: "2222" } },
    { at: 3, code: "failed", args: {}, error: refused },
  ],
};

function renderProgress(connecting: Connecting, error: CoreError | null, handlers: Partial<Record<"onCancel" | "onTryAgain" | "onEditHost" | "onClose", () => void>> = {}) {
  const props = { onTryAgain: vi.fn(), onCancel: vi.fn(), onEditHost: vi.fn(), onClose: vi.fn(), ...handlers };
  render(
    <ConnectProgress host="backup" color="#5CC17E" target="root@192.0.2.61:2222" connecting={connecting} error={error} active {...props} />,
  );
  return props;
}

afterEach(() => {
  applyLanguageSetting("en");
  clearMocks();
});

describe("ConnectProgress", () => {
  it("waits for Connect on a tab reopened from last time: every step to come, nothing started, ↵ connects", () => {
    applyLanguageSetting("en");
    const onConnect = vi.fn();
    const onTryAgain = vi.fn();
    const onCancel = vi.fn();
    const waiting: Connecting = { steps: [step({}), step({ kind: "hostKey" }), step({ kind: "signIn" }), step({ kind: "shell" })], log: [] };
    render(
      <ConnectProgress
        host="backup"
        color="#5CC17E"
        target="root@192.0.2.61:2222"
        connecting={waiting}
        error={null}
        active
        onConnect={onConnect}
        onTryAgain={onTryAgain}
        onCancel={onCancel}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Not connected to backup yet" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close Tab" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onConnect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    expect(onConnect).toHaveBeenCalledTimes(2);
    expect(onTryAgain).not.toHaveBeenCalled();
  });

  it("lists the steps with the one under way and offers Cancel while connecting", () => {
    applyLanguageSetting("en");
    const props = renderProgress(underWay, null);
    expect(screen.getByRole("heading", { name: "Connecting to backup" })).toBeInTheDocument();
    const steps = screen.getAllByRole("listitem");
    expect(steps.map((s) => s.textContent)).toEqual([
      "Reached 192.0.2.61 on port 22228 ms",
      "Checking the host key",
      "Signing in as root",
      "Opening a shell",
    ]);
    expect(steps[1]).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Step 2 of 4")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Try Again/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onCancel).toHaveBeenCalledOnce();
  });

  it("waits for the server before the core has reported a step", () => {
    renderProgress(NOT_STARTED, null);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText("Waiting for the server")).toBeInTheDocument();
  });

  it("says where it stopped and why, with the actions named as everywhere else", () => {
    applyLanguageSetting("en");
    const props = renderProgress(stopped, refused);
    expect(screen.getByRole("heading", { name: "Could not connect to backup" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "192.0.2.61 refused the connection on port 2222. The SSH server there may not be running, or it listens on another port.",
    );
    expect(screen.getByText("refused")).toBeInTheDocument();
    expect(screen.getByText("Stopped at step 1 of 4")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Try Again/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Host…" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Tab" }));
    expect(props.onTryAgain).toHaveBeenCalledOnce();
    expect(props.onEditHost).toHaveBeenCalledOnce();
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("tries again on ↵, but not while a sheet is open over it or the key is someone else's", () => {
    const props = renderProgress(stopped, refused);
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(props.onTryAgain).toHaveBeenCalledOnce();

    // Focus left in another view (a row of the host list) keeps its ↵.
    const elsewhere = document.createElement("div");
    elsewhere.tabIndex = 0;
    document.body.append(elsewhere);
    fireEvent.keyDown(elsewhere, { key: "Enter" });
    expect(props.onTryAgain).toHaveBeenCalledOnce();
    elsewhere.remove();

    const sheet = document.createElement("div");
    sheet.setAttribute("role", "dialog");
    document.body.append(sheet);
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(props.onTryAgain).toHaveBeenCalledOnce();
    sheet.remove();
  });

  it("copies the log, a line each with its time", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderProgress(stopped, refused);
    expect(screen.getByRole("region", { name: "Log" })).toHaveTextContent("connecting to 192.0.2.61:2222");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy Log" }));
    });
    expect(writeText).toHaveBeenCalledOnce();
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toMatch(/^\d\d:\d\d:\d\d  connecting to 192\.0\.2\.61:2222\n\d\d:\d\d:\d\d  the connection was refused: nothing is listening on that port$/);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("says so when the log cannot be copied", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderProgress(stopped, refused);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy Log" }));
    });
    expect(screen.getByText("The log could not be copied.")).toBeInTheDocument();
  });

  it("offers Show in Known Hosts when the host's key is why it stopped", () => {
    applyLanguageSetting("en");
    const changed: CoreError = {
      code: "hostKeyChanged",
      args: { host: "192.0.2.61", port: "2222", expected: "SHA256:a", actual: "SHA256:b" },
      message: "the host key of 192.0.2.61:2222 has changed",
    };
    const onShowKnownHosts = vi.fn();
    const failed: Connecting = { steps: [step({ state: "done", ms: 3 }), step({ kind: "hostKey", state: "failed", error: changed })], log: [] };
    render(
      <ConnectProgress
        host="backup"
        color={null}
        target="root@192.0.2.61:2222"
        connecting={failed}
        error={changed}
        active
        onTryAgain={vi.fn()}
        onShowKnownHosts={onShowKnownHosts}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show in Known Hosts" }));
    expect(onShowKnownHosts).toHaveBeenCalledWith(changed);
  });

  it("does not offer Known Hosts for a refused connection", () => {
    applyLanguageSetting("en");
    render(
      <ConnectProgress host="backup" color={null} target="root@192.0.2.61:2222" connecting={stopped} error={refused} active onTryAgain={vi.fn()} onShowKnownHosts={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "Show in Known Hosts" })).not.toBeInTheDocument();
  });

  it("speaks Russian with the buttons as the rules name them", () => {
    applyLanguageSetting("ru");
    renderProgress(stopped, refused);
    expect(screen.getByRole("heading", { name: "Не удалось подключиться к backup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Повторить/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Изменить хост…" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Закрыть вкладку" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Скопировать журнал" })).toBeInTheDocument();
  });
});

describe("opening files", () => {
  it("hands the core a channel the steps come back on", async () => {
    const seen: { hostId: unknown; progress: unknown }[] = [];
    mockIPC((cmd, args) => {
      if (cmd !== "sftp_open") return null;
      const { hostId, progress } = args as { hostId: string; progress: { id: number } };
      seen.push({ hostId, progress });
      return { id: "s1", home: "/srv" };
    });
    const progress = new Channel<ConnectEvent>();
    let state = NOT_STARTED;
    progress.onmessage = (event) => {
      state = applyConnectEvent(state, event);
    };
    await expect(api.sftpOpen("h1", progress)).resolves.toEqual({ id: "s1", home: "/srv" });
    expect(seen).toHaveLength(1);
    expect(seen[0].hostId).toBe("h1");
    expect(seen[0].progress).toBeTruthy();

    // Without a channel of its own a throwaway one goes along, so the command always gets one.
    await api.sftpOpen("h2");
    expect(seen[1].progress).toBeTruthy();
  });
});

describe("cancelling a connection", () => {
  it("names the attempt when opening, and gives up on it by that name", async () => {
    const calls: { cmd: string; args: Record<string, unknown> }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args: args as Record<string, unknown> });
      if (cmd === "terminal_open_ssh") return "t1";
      if (cmd === "sftp_open") return { id: "s1", home: "/" };
      return null;
    });
    await api.terminalOpenSsh("h1", 80, 24, new Channel(), "a-1");
    await api.sftpOpen("h1", new Channel(), "a-2");
    await api.connectCancel("a-1");
    // An older caller that names no attempt still opens; it just cannot be cancelled.
    await api.terminalOpenSsh("h1", 80, 24, new Channel());
    expect(calls.map((c) => [c.cmd, c.args.attempt])).toEqual([
      ["terminal_open_ssh", "a-1"],
      ["sftp_open", "a-2"],
      ["connect_cancel", "a-1"],
      ["terminal_open_ssh", null],
    ]);
  });

  it("closes the sheet of a question the core withdrew", () => {
    const question = {
      kind: "hostKey" as const,
      id: "q1",
      request: { host: "192.0.2.61", port: 2222, algorithm: "ssh-ed25519", fingerprint: "SHA256:x", knownWithOtherKey: false },
    };
    useStore.getState().ask(question);
    expect(useStore.getState().questions).toHaveLength(1);
    // What App does with a `prompt-closed` event.
    useStore.getState().answered("q1");
    expect(useStore.getState().questions).toHaveLength(0);
  });
});
