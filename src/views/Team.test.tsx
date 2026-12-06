import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Host, Vault, Snippet } from "../lib/api";
import { useStore } from "../lib/store";
import { mayRemove, type Member, type Workspace } from "../lib/team";
import { TeamHosts } from "./TeamHosts";
import { TeamPane } from "./TeamPane";

const workspace: Workspace = {
  id: "c836eae3-db21-442d-a608-b970bc93aaa7", name: "Production", role: "owner", active: true, seats: 5, key_epoch: 2,
};
const owner: Member = { account_id: "owner-id", role: "owner", email: "owner@example.test", seated: 1 };
const member: Member = { account_id: "member-id", role: "member", email: "member@example.test", seated: 1 };
const host = { id: "team-host", label: "Production SSH", address: "prod.example.test", username: "test", port: 22, tags: [] } as unknown as Host;
const snapshot = {
  summary: { hosts: [host], entries: [{ id: host.id, kind: "host", name: host.label, modified_by: member.account_id, script: null }] },
  rotation_required: false,
};

type Action = { operation: string; [field: string]: unknown };
const actions: Action[] = [];
const browserCommands: string[] = [];
const signedIn = { profile: null, signed_in: true, connection: "online", grants: [], refresh_due: false };

function teamStub(override: (action: Action) => unknown = () => undefined, exchange = () => signedIn) {
  mockIPC(async (command, args) => {
    if (command !== "team_request") {
      browserCommands.push(command);
      return command === "account_exchange" ? exchange() : undefined;
    }
    const action = (args as { action: Action }).action;
    actions.push(action);
    const result = override(action);
    if (result !== undefined) return result as never;
    switch (action.operation) {
      case "list": return { items: [workspace], next_cursor: null } as never;
      case "members": return { items: [owner, member] } as never;
      case "devices": return { items: [], own: "device", fingerprint: "o".repeat(43) } as never;
      case "pull": return snapshot as never;
      case "invitations":
      case "audit": return { items: [], next_cursor: null } as never;
      default: return undefined as never;
    }
  });
}

describe("Team", () => {
  beforeEach(() => {
    actions.length = 0;
    browserCommands.length = 0;
    const overlay = document.createElement("div");
    overlay.id = "overlay";
    document.body.append(overlay);
    useStore.setState({ query: "", vault: { hosts: [], keys: [], groups: [], snippets: [], forwards: [], knownHosts: [] } });
  });

  afterEach(() => {
    clearMocks();
    vi.useRealTimers();
    document.getElementById("overlay")?.remove();
  });

  it("only lets the owner remove an admin and leaves an owner protected", () => {
    expect(mayRemove("owner", "admin")).toBe(true);
    expect(mayRemove("admin", "member")).toBe(true);
    expect(mayRemove("admin", "admin")).toBe(false);
    expect(mayRemove("owner", "owner")).toBe(false);
    expect(mayRemove("member", "member")).toBe(false);
  });

  it("shows a shared host and its editor to another member and uses the ordinary SSH path", async () => {
    teamStub();
    const openTerminal = vi.fn();
    const openFiles = vi.fn();
    const previous = useStore.getState();
    useStore.setState({ openTerminal, openFiles });
    try {
      render(<TeamHosts />);
      expect(await screen.findByText("Production SSH")).toBeVisible();
      expect(screen.getByText("Changed by member@example.test")).toHaveAttribute("title", "The publishing device reports this editor.");
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await waitFor(() => expect(openTerminal).toHaveBeenCalledWith(host));
      fireEvent.click(screen.getByRole("button", { name: "Files" }));
      await waitFor(() => expect(openFiles).toHaveBeenCalledWith(host));
      expect(useStore.getState().vault.hosts).toEqual([]);
    } finally {
      useStore.setState({ openTerminal: previous.openTerminal, openFiles: previous.openFiles });
    }
  });

  it("reuses an invitation request key after network failure and supports retry", async () => {
    let calls = 0;
    teamStub((action) => {
      if (action.operation === "invite" && calls++ === 0) throw { code: "accountOffline", args: {}, message: "" };
      return undefined;
    });
    render(<TeamPane />);
    const email = await screen.findByLabelText("Email address");
    fireEvent.change(email, { target: { value: "next@example.test" } });
    const invite = screen.getByRole("button", { name: "Send invitation" });
    fireEvent.click(invite);
    await waitFor(() => expect(invite).toBeEnabled());
    expect(email).toHaveValue("next@example.test");
    fireEvent.click(invite);
    await waitFor(() => expect(email).toHaveValue(""));
    const sent = actions.filter(({ operation }) => operation === "invite");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
  });

  it("lets a manager cancel or confirm removal", async () => {
    let removed = false;
    teamStub(({ operation }) => {
      if (operation === "remove_member") removed = true;
      if (operation === "members" && removed) return { items: [owner] };
      return undefined;
    });
    render(<TeamPane />);
    const email = await screen.findByText(/member@example.test · Member/);
    const remove = within(email.parentElement!).getByRole("button", { name: "Remove" });
    fireEvent.click(remove);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Cancel/ }));
    expect(actions).not.toContainEqual(expect.objectContaining({ operation: "remove_member" }));
    fireEvent.click(remove);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(email).not.toBeInTheDocument());
    expect(actions).toContainEqual({ operation: "remove_member", workspace: workspace.id, member: member.account_id });
  });

  it("creates a pending workspace, then selects the team joined by code", async () => {
    const pending = { ...workspace, id: "pending", name: "New team", active: false, seats: 0 };
    let created = false;
    let joined = false;
    teamStub(({ operation, cursor }) => {
      if (operation === "list") {
        if (cursor) return { items: joined ? [workspace] : [], next_cursor: null };
        return { items: created ? [pending] : [], next_cursor: pending.id };
      }
      if (operation === "create") { created = true; return pending; }
      if (operation === "accept") { joined = true; return workspace; }
      return undefined;
    });
    render(<TeamPane />);
    expect(await screen.findByRole("option", { name: "You have no team workspaces" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "New team" } });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByText(/Team checkout is unavailable/)).toBeVisible();
    expect(screen.queryByLabelText("Email address")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Invitation code"), { target: { value: "  " + "x".repeat(43) } });
    fireEvent.click(screen.getByRole("button", { name: "Join a team" }));
    expect(await screen.findByText(/owner@example.test · Owner/)).toBeVisible();
    expect(screen.getByLabelText("Workspace")).toHaveValue(workspace.id);
    expect(actions).toContainEqual({ operation: "accept", token: "x".repeat(43) });
    fireEvent.change(screen.getByLabelText("Workspace"), { target: { value: pending.id } });
    expect(await screen.findByText(/Team checkout is unavailable/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
  });

  it("cancels a pending invitation and reads older audit entries", async () => {
    let cancelled = false;
    teamStub(({ operation, cursor }) => {
      if (operation === "cancel_invite") cancelled = true;
      if (operation === "invitations" && !cancelled) return {
        items: [{ id: "invite-id", email: "pending@example.test", role: "admin", expires_at: 1893456000 }],
      };
      if (operation === "audit") return {
        items: [{ id: cursor ? "earlier" : "latest", actor_id: owner.account_id, action: cursor ? "invitation_sent" : "invitation_revoked", occurred_at: "2026-12-05T12:00:00Z" }],
        next_cursor: cursor ? null : "more",
      };
      return undefined;
    });
    render(<TeamPane />);
    const cancel = await screen.findByRole("button", { name: "Cancel invitation" });
    expect(screen.getByText(/pending@example\.test/)).toBeVisible();
    fireEvent.click(cancel);
    await waitFor(() => expect(cancel).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Load audit log" }));
    expect(await screen.findByText(/Invitation cancelled · owner@/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Load older entries" }));
    expect(await screen.findByText(/Invitation sent · owner@/)).toBeVisible();
    expect(actions).toContainEqual({ operation: "audit", workspace: workspace.id, cursor: "more" });
  });

  it("publishes and removes only the confirmed record and requires a full device fingerprint", async () => {
    useStore.setState(({ vault }) => ({ vault: {
      ...vault, hosts: [host], keys: [{ id: "private-key", name: "Vault key" } as Vault["keys"][number]],
      snippets: [{ id: "personal-snippet", name: "Local recipe" } as Snippet],
    } }));
    const fingerprint = "z".repeat(43);
    let rotated = false;
    let approved = false;
    let removed = false;
    teamStub(({ operation }) => {
      if (operation === "rotate") rotated = true;
      if (operation === "approve") approved = true;
      if (operation === "remove_record") removed = true;
      if (operation === "pull") return { ...snapshot, rotation_required: !rotated, summary: removed ? { entries: [], hosts: [] } : snapshot.summary };
      if (operation === "devices") return {
        own: "device", fingerprint: "o".repeat(43),
        items: [{ id: "other-device", email: member.email, fingerprint, approved }],
      };
      return undefined;
    });
    render(<TeamPane />);
    const rotate = await screen.findByRole("button", { name: "Rotate workspace key" });
    fireEvent.click(rotate);
    await waitFor(() => expect(rotate).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Recipient device"), { target: { value: "other-device" } });
    const field = screen.getByLabelText("Fingerprint confirmed with recipient");
    const approveButton = screen.getByRole("button", { name: "Approve device" });
    expect(approveButton).toBeDisabled();
    fireEvent.change(field, { target: { value: fingerprint } });
    fireEvent.click(approveButton);
    await waitFor(() => expect(field).toBeDisabled());
    expect(actions).toContainEqual({ operation: "approve", workspace: workspace.id, recipient: "other-device", fingerprint });

    const record = screen.getByLabelText("Item from your vault");
    expect(within(record).getByRole("option", { name: "Vault key" })).toBeInTheDocument();
    expect(within(record).getByRole("option", { name: "Local recipe" })).toBeInTheDocument();
    fireEvent.change(record, { target: { value: `host:${host.id}` } });
    fireEvent.click(screen.getByRole("button", { name: "Share with team" }));
    expect(actions).not.toContainEqual(expect.objectContaining({ operation: "share" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Share with team" }));
    await waitFor(() => expect(record).toHaveValue(""));
    expect(actions).toContainEqual({ operation: "share", workspace: workspace.id, kind: "host", id: host.id });

    const shared = screen.getByText(`Host · ${host.label}`);
    fireEvent.click(within(shared.parentElement!.parentElement!).getByRole("button", { name: "Remove" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("No items have been shared yet.")).toBeVisible();
  });

  it("polls an SSO link and completes it through the account exchange", async () => {
    teamStub();
    render(<TeamPane />);
    const link = await screen.findByRole("button", { name: "Link work sign-in" });
    vi.useFakeTimers();
    await act(async () => fireEvent.click(link));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(browserCommands).toEqual(expect.arrayContaining(["team_oauth", "account_exchange", "account_cancel"]));
    expect(screen.getByRole("button", { name: "Link work sign-in" })).toBeVisible();
  });
});
