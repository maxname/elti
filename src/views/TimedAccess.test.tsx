import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Host, type TimedAgentAccess } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { TimedAccess } from "./TimedAccess";

const host = { id: "host-one" } as Host;
const created = Date.now();
const granted: TimedAgentAccess = {
  grant: { id: "grant-one", issuedAt: created, expiresAt: created + 3_600_000, recordingFolder: "/recordings" },
  events: [{ at: created, hostId: host.id, grantId: "grant-one", action: "granted" }],
};
const native = vi.fn<(command: string, args?: unknown) => unknown>();

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  native.mockReset().mockImplementation((command) => {
    switch (command) {
      case "agent_access_get": return { grant: null, events: [] };
      case "agent_access_grant": return granted;
      case "agent_access_revoke": return { grant: null, events: [{ ...granted.events[0], action: "revoked" }] };
      case "plugin:dialog|open": return "/recordings";
      case "vault_snapshot": return { hosts: [], keys: [], groups: [], snippets: [], forwards: [], knownHosts: [] };
      default: throw new Error("Unexpected native command " + command);
    }
  });
  mockIPC((command, args) => native(command, args));
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  clearMocks();
  applyLanguageSetting("system");
});

const button = (name: string) => screen.getByRole("button", { name });

it("validates the duration and recording folder, grants one host, and shows revocation in the audit", async () => {
  const grant = vi.fn();
  render(<TimedAccess host={host} onGrant={grant} onClose={vi.fn()} />);
  const minutes = await screen.findByLabelText("Access in minutes (1–1,440)");
  await waitFor(() => expect(button("Grant Temporary Access")).toBeEnabled());
  fireEvent.change(minutes, { target: { value: "1441" } });
  expect(button("Grant Temporary Access")).toBeDisabled();
  fireEvent.change(minutes, { target: { value: "30" } });

  fireEvent.click(screen.getByLabelText("Require recording"));
  expect(button("Grant Temporary Access")).toBeDisabled();
  fireEvent.click(button("Choose Recording Folder…"));
  await screen.findByText("/recordings");
  fireEvent.click(button("Grant Temporary Access"));
  expect(await screen.findByText("Command output recording required")).toBeInTheDocument();
  expect(grant).toHaveBeenCalledOnce();
  expect(native).toHaveBeenCalledWith("agent_access_grant", { host: host.id, minutes: 30, recordingFolder: "/recordings" });

  fireEvent.click(button("Revoke Access"));
  await screen.findByText(/^Revoked · /);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(native).toHaveBeenCalledWith("agent_access_revoke", { host: host.id });
});

it("reloads after an expiry and closes with Back", async () => {
  native.mockImplementationOnce(() => ({ ...granted, grant: { ...granted.grant!, expiresAt: 1 } }));
  const close = vi.fn();
  render(<TimedAccess host={host} onGrant={vi.fn()} onClose={close} />);
  await screen.findByLabelText("Access in minutes (1–1,440)");
  expect(native.mock.calls.filter(([name]) => name === "agent_access_get")).toHaveLength(2);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  fireEvent.click(button("Back"));
  expect(close).toHaveBeenCalledOnce();
});

it("retries after a native error before allowing changes", async () => {
  native.mockImplementationOnce(() => Promise.reject({ code: "locked", message: "", args: {} }));
  render(<TimedAccess host={host} onGrant={vi.fn()} onClose={vi.fn()} />);
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Grant Temporary Access" })).not.toBeInTheDocument();
  fireEvent.click(button("Try Again"));
  await waitFor(() => expect(button("Grant Temporary Access")).toBeEnabled());
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
