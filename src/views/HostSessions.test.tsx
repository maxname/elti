// The tmux or screen sessions of a host in its inspector: listed at once over
// an open shell, on request otherwise; one clicked opens a terminal attached
// to it; a failure says why and offers to look again.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Host, type RemoteSession, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { HostSessions } from "./HostSessions";

const HOST: Host = {
  id: "h1",
  label: "db-primary",
  address: "10.0.4.12",
  port: 22,
  username: "deploy",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: null,
  agentAccess: false,
  persistentSession: "tmux",
  lastConnectedAt: null,
  updatedAt: 0,
};

const LISTED: RemoteSession[] = [
  { name: "elti", windows: 2, attached: true, createdAt: 1 },
  { name: "a very long session name that the inspector has to cut short", windows: 1, attached: false, createdAt: 2 },
];

const flush = () => act(async () => {});

beforeEach(() => {
  applyLanguageSetting("en");
  useStore.setState({ tabs: [] });
});

afterEach(() => {
  applyLanguageSetting("system");
  useStore.setState({ tabs: [] });
});

describe("the sessions on a host", () => {
  it("are listed at once over an open shell, and one clicked opens a terminal attached to it", async () => {
    vi.spyOn(api, "persistentSessions").mockResolvedValue(LISTED);
    render(<HostSessions host={HOST} connected />);
    expect(screen.getByRole("status")).toHaveTextContent("Looking…");
    await flush();
    expect(screen.getByRole("heading", { name: "tmux sessions" })).toBeInTheDocument();
    const row = screen.getByRole("button", { name: "Open the session elti" });
    expect(row).toHaveTextContent("2 windows, attached");
    expect(screen.getByRole("button", { name: /Open the session a very long/ })).toHaveTextContent("1 window, detached");
    fireEvent.click(row);
    const [tab] = useStore.getState().tabs;
    expect(tab.kind === "terminal" && tab.panes[0]).toMatchObject({ hostId: "h1", session: "elti" });
  });

  it("are looked at only when asked without a shell open: that may connect and ask for a password", async () => {
    const list = vi.spyOn(api, "persistentSessions").mockResolvedValue([]);
    render(<HostSessions host={HOST} connected={false} />);
    expect(list).not.toHaveBeenCalled();
    expect(screen.getByText("Elti connects to the host to look.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "List Sessions" }));
    await flush();
    expect(list).toHaveBeenCalledWith("h1");
    expect(screen.getByText("No tmux sessions on this host.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Look Again" }));
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("say why they could not be listed, and offer to look again", async () => {
    vi.spyOn(api, "persistentSessions")
      .mockRejectedValueOnce({ code: "persistentMissingOnHost", args: { tool: "tmux", target: "deploy@10.0.4.12:22" }, message: "x" })
      .mockResolvedValueOnce(LISTED);
    render(<HostSessions host={HOST} connected />);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(/tmux is not installed on deploy@10\.0\.4\.12:22/i);
    fireEvent.click(screen.getByRole("button", { name: "Look Again" }));
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Open the session elti" })).toBeInTheDocument();
  });

  it("are not shown for a host without tmux or screen", () => {
    const list = vi.spyOn(api, "persistentSessions");
    const { container } = render(<HostSessions host={{ ...HOST, persistentSession: "mosh" }} connected />);
    expect(container).toBeEmptyDOMElement();
    expect(list).not.toHaveBeenCalled();
  });

  it("are said in Russian, with the plural the number needs", async () => {
    applyLanguageSetting("ru");
    vi.spyOn(api, "persistentSessions").mockResolvedValue([{ name: "elti", windows: 5, attached: false, createdAt: null }]);
    render(<HostSessions host={{ ...HOST, persistentSession: "screen" }} connected />);
    await flush();
    expect(screen.getByRole("heading", { name: "Сессии screen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Открыть сессию elti" })).toHaveTextContent("5 окон, отключена");
  });
});
