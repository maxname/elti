import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AccountStatus, accountApi } from "../lib/account";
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

beforeEach(() => {
  applyLanguageSetting("en");
  vi.spyOn(accountApi, "status").mockResolvedValue(signedOut);
  vi.spyOn(accountApi, "email").mockResolvedValue({ challenge_id: "challenge-for-code", expires_in: 600, resend_after: 60 });
  vi.spyOn(accountApi, "verify").mockResolvedValue(signedIn);
  vi.spyOn(accountApi, "oauth").mockResolvedValue(undefined);
  vi.spyOn(accountApi, "cancel").mockResolvedValue(undefined);
  vi.spyOn(accountApi, "exchange").mockResolvedValue(null);
});

afterEach(() => {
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
    expect(accountApi.email).toHaveBeenCalledWith("ops@example.test", "en", null);
    const input = screen.getByLabelText("Eight-digit code");
    fireEvent.change(input, { target: { value: "123" } });
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "12345678" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await settle();
    expect(accountApi.verify).toHaveBeenCalledWith("challenge-for-code", "12345678");
    expect(screen.getByText("ops@example.test")).toBeInTheDocument();
    expect(within(screen.getByText("Encrypted sync").closest("li")!).getByText("Included in your subscription")).toBeInTheDocument();
  });

  it("shows a verified offline entitlement and retries without opening Checkout", async () => {
    vi.mocked(accountApi.status).mockResolvedValueOnce({ ...signedIn, connection: "offline", refresh_due: true });
    vi.mocked(accountApi.status).mockResolvedValueOnce({ ...signedIn, grants: [], profile: { ...signedIn.profile!, billing_status: "suspended" } });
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
    vi.mocked(accountApi.exchange).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<AccountPane />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));
    await settle();
    expect(accountApi.oauth).toHaveBeenCalledWith("github", false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => { finish(signedIn); });
    expect(accountApi.cancel).toHaveBeenCalled();
    expect(screen.queryByText("ops@example.test")).toBeNull();
  });
});
