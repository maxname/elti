// A build made with ELTI_ACCOUNT=1 (src/lib/features.ts): Settings has the
// Account page. Release builds do not; PhonePages.test.tsx and
// SettingsWindow.test.tsx check that side.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyLanguageSetting } from "../../lib/i18n";
import { PhoneSettings } from "./PhoneSettings";

vi.mock("../../lib/features", () => ({ ACCOUNT: true }));

const sent: string[] = [];

beforeEach(() => {
  applyLanguageSetting("en");
  sent.length = 0;
  mockIPC((cmd) => {
    sent.push(cmd);
    if (cmd === "account_status") return { profile: null, signed_in: false, connection: "online", grants: [], refresh_due: false };
    return null;
  });
});

afterEach(() => {
  clearMocks();
  applyLanguageSetting("system");
});

describe("Settings on a phone, in a build with the account", () => {
  it("lists Account, and its page asks the core about the account", async () => {
    render(<PhoneSettings />);
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Back to Settings" })).toBeInTheDocument();
    expect(sent).toContain("account_status");
  });
});
