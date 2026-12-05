import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AccountStatus } from "../lib/account";
import { applyLanguageSetting } from "../lib/i18n";
import { AccountPane } from "./AccountPane";

const signedOut: AccountStatus = {
  profile: null, signed_in: false, connection: "online", grants: [], refresh_due: false,
};
const signedIn: AccountStatus = {
  profile: { id: "sandbox-account-id", email: "ops@example.test", billing_status: "active" },
  signed_in: true, connection: "online", grants: ["sync"], refresh_due: false,
};
const settle = () => act(async () => {});

const native = vi.fn<(command: string, args?: unknown) => unknown>();
const status = vi.fn<() => Promise<AccountStatus>>();
const exchange = vi.fn<() => Promise<AccountStatus | null>>();

beforeEach(() => {
  applyLanguageSetting("en");
  status.mockReset().mockResolvedValue(signedOut);
  exchange.mockReset().mockResolvedValue(null);
  native.mockReset().mockImplementation((command) => {
    switch (command) {
      case "account_status": return status();
      case "account_email": return { challenge_id: "challenge-for-code", expires_in: 600, resend_after: 60 };
      case "account_verify": return signedIn;
      case "account_exchange": return exchange();
      case "account_oauth":
      case "account_cancel":
      case "account_logout":
      case "account_portal":
        return undefined;
      default:
        throw new Error(`Unexpected account command: ${command}`);
    }
  });
  mockIPC((command, args) => native(command, args));
});

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
  applyLanguageSetting("system");
});

describe("Settings → Account", () => {
  it("sends an email code, rejects a short value and reflects native grants", async () => {
    render(<AccountPane />);
    await settle();
    expect(screen.getAllByText("Requires Pro")).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ops@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    await settle();
    expect(native).toHaveBeenCalledWith("account_email", { email: "ops@example.test", language: "en", replaces: null });
    const input = screen.getByLabelText("Eight-digit code");
    fireEvent.change(input, { target: { value: "123" } });
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "12345678" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await settle();
    expect(native).toHaveBeenCalledWith("account_verify", { challenge: "challenge-for-code", code: "12345678" });
    expect(screen.getByText("ops@example.test")).toBeInTheDocument();
    expect(within(screen.getByText("Encrypted sync").closest("li")!).getByText("Included in your subscription")).toBeInTheDocument();
  });

  it("shows a verified offline entitlement and retries without opening Checkout", async () => {
    status.mockResolvedValueOnce({ ...signedIn, connection: "offline", refresh_due: true });
    status.mockResolvedValueOnce({ ...signedIn, grants: [], profile: { ...signedIn.profile!, billing_status: "suspended" } });
    render(<AccountPane />);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("Can’t reach the account service");
    expect(screen.getByText("You can use the current license offline until it expires.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh account" }));
    await settle();
    expect(screen.getByText("Subscription inactive")).toBeInTheDocument();
    expect(screen.getAllByText("Requires Pro")).toHaveLength(2);
  });

  it("polls browser sign-in and cancels without applying a delayed reply", async () => {
    vi.useFakeTimers();
    let finish!: (value: AccountStatus) => void;
    exchange.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<AccountPane />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));
    await settle();
    expect(native).toHaveBeenCalledWith("account_oauth", { provider: "github", link: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => { finish(signedIn); });
    expect(native).toHaveBeenCalledWith("account_cancel", {});
    expect(screen.queryByText("ops@example.test")).toBeNull();
  });

  it("uses the native portal for billing and clears the account after sign-out", async () => {
    status.mockResolvedValueOnce(signedIn);
    render(<AccountPane />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Manage subscription" }));
    await settle();
    expect(native).toHaveBeenCalledWith("account_portal", {});
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await settle();
    expect(native).toHaveBeenCalledWith("account_logout", {});
    expect(screen.queryByText("ops@example.test")).toBeNull();
    expect(screen.getAllByText("Requires Pro")).toHaveLength(2);
  });

  it("shows a code rejection alongside the input and allows sending a replacement", async () => {
    vi.useFakeTimers();
    render(<AccountPane />);
    await settle();
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ops@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    await settle();
    expect(screen.getByRole("button", { name: "Send again in 60 seconds" })).toBeDisabled();
    native.mockImplementationOnce(() => { throw { code: "accountInvalidCode", message: "Invalid code", args: {} }; });
    fireEvent.change(screen.getByLabelText("Eight-digit code"), { target: { value: "87654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await settle();
    expect(screen.getByText("That code is incorrect. Check your email and try again.")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    await settle();
    expect(native).toHaveBeenCalledWith("account_email", { email: "ops@example.test", language: "en", replaces: "challenge-for-code" });
  });
});
