import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type CoreError, type KnownHostCandidate, api } from "../lib/api";
import { applyLanguageSetting, i18n } from "../lib/i18n";
import { useStore } from "../lib/store";
import { ImportKnownHostsSheet, importedText } from "./ImportKnownHostsSheet";
import { KnownHostsView } from "./KnownHostsView";

// The Tauri side is never reached: every call into it goes through `api`,
// which these tests replace method by method.

const FP = "SHA256:mK2vPq8sLx4TzW9bYr1cNe5JdGa7Fu3HiC6oEtV0yXk";
const FP2 = "SHA256:Qb7Hn2LwT9xRk4cVz1mPe8sYa5JdGu3NiC6oEtV0fWq";

function candidate(patch: Partial<KnownHostCandidate>): KnownHostCandidate {
  return { line: 1, host: "web-01.example.net", port: 22, hashed: false, algorithm: "ssh-ed25519", fingerprint: FP, state: "ready", ...patch };
}

/** What a typical file gives: two new keys, one hashed but matched, and one of each refusal. */
const FOUND: KnownHostCandidate[] = [
  candidate({ line: 1 }),
  candidate({ line: 2, host: "db.internal", port: 2222, fingerprint: FP2 }),
  candidate({ line: 3, host: "10.0.4.12", hashed: true }),
  candidate({ line: 4, host: "", hashed: true, state: "hashed" }),
  candidate({ line: 5, host: "nas.local", state: "known" }),
  candidate({ line: 6, host: "api.example.net", state: "differs" }),
  candidate({ line: 7, host: "*.corp", state: "pattern" }),
  candidate({ line: 8, host: "*.example.com", state: "marker" }),
  candidate({ line: 9, host: "broken", algorithm: "", fingerprint: "", state: "unreadable" }),
  candidate({ line: 10, host: "ci.example.net", state: "conflict" }),
  candidate({ line: 11, host: "old.example.net", state: "revoked" }),
];

const coreError = (code: string, args: Record<string, string>, message: string): CoreError => ({ code, args, message });

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

/** Lets pending promises settle. */
const settle = () => act(async () => {});

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  vi.restoreAllMocks();
});

function rowOf(text: string): HTMLElement {
  return screen.getAllByRole("row").find((row) => row.textContent?.includes(text))!;
}

describe("the known_hosts import sheet", () => {
  it("ticks the new keys and says why the rest cannot be taken", async () => {
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue(FOUND);
    render(<ImportKnownHostsSheet onImported={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Reading the file")).toBeInTheDocument();
    await settle();

    expect(screen.getByText(/^11 keys found, 3 of them new\./)).toBeInTheDocument();
    expect(screen.getByText(/The file itself is not changed\./)).toBeInTheDocument();
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([true, true, true, false, false, false, false, false, false, false, false]);
    expect(boxes.map((box) => (box as HTMLInputElement).disabled)).toEqual([false, false, false, true, true, true, true, true, true, true, true]);

    // A port other than 22 is written after the address; a matched hashed name says so.
    expect(within(rowOf("db.internal")).getByText("db.internal:2222")).toBeInTheDocument();
    expect(within(rowOf("10.0.4.12")).getByText("hashed")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Import the key of hashed" })).toBeDisabled();
    expect(screen.getByText("Hashed, not in the vault")).toBeInTheDocument();
    expect(screen.getByText("Known already")).toBeInTheDocument();
    expect(screen.getByText("The vault has another key")).toBeInTheDocument();
    expect(screen.getByText("A pattern, not a single host")).toBeInTheDocument();
    expect(screen.getByText("Certificate authority or revoked key")).toBeInTheDocument();
    expect(screen.getByText("The key cannot be read")).toBeInTheDocument();
    expect(screen.getByText("The file has two keys for it")).toBeInTheDocument();
    expect(screen.getByText("Revoked in the file")).toBeInTheDocument();

    expect(screen.getByText("3 of 3 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Import 3 Keys/ })).toBeEnabled();
  });

  it("imports only the ticked keys, then closes and reports", async () => {
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue(FOUND);
    const run = vi.spyOn(api, "knownHostsImport").mockResolvedValue({ imported: 2, skipped: 0 });
    const onImported = vi.fn();
    const onClose = vi.fn();
    render(<ImportKnownHostsSheet onImported={onImported} onClose={onClose} />);
    await settle();

    fireEvent.click(screen.getByRole("checkbox", { name: "Import the key of 10.0.4.12" }));
    expect(screen.getByText("2 of 3 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Import 2 Keys/ }));
    await settle();

    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith([
      { host: "web-01.example.net", port: 22, fingerprint: FP },
      { host: "db.internal", port: 2222, fingerprint: FP2 },
    ]);
    expect(onClose).toHaveBeenCalled();
    expect(onImported).toHaveBeenCalledWith({ imported: 2, skipped: 0 });
  });

  it("cannot import with nothing ticked", async () => {
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue(FOUND.slice(0, 1));
    const run = vi.spyOn(api, "knownHostsImport");
    render(<ImportKnownHostsSheet onImported={vi.fn()} onClose={vi.fn()} />);
    await settle();
    expect(screen.getByText(/^1 key found\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox"));
    const button = screen.getByRole("button", { name: /^Import/ });
    expect(button).toHaveTextContent(/^Import$|^Import↵$/);
    expect(button).toBeDisabled();
    fireEvent.submit(button.closest("form")!);
    await settle();
    expect(run).not.toHaveBeenCalled();
  });

  it("says when the file has nothing to import", async () => {
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue([]);
    render(<ImportKnownHostsSheet onImported={vi.fn()} onClose={vi.fn()} />);
    await settle();
    expect(screen.getByText("The file has no host keys in it, so there is nothing to import.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Import/ })).toBeDisabled();
  });

  it("says a missing file plainly and reads it again on Try Again", async () => {
    const preview = vi
      .spyOn(api, "knownHostsPreview")
      .mockRejectedValueOnce(coreError("knownHostsMissing", { path: "/Users/test/.ssh/known_hosts" }, "missing"))
      .mockResolvedValueOnce(FOUND.slice(0, 2));
    render(<ImportKnownHostsSheet onImported={vi.fn()} onClose={vi.fn()} />);
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("/Users/test/.ssh/known_hosts does not exist");

    fireEvent.click(screen.getByRole("button", { name: /Try Again/ }));
    await settle();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Import 2 Keys/ })).toBeEnabled();
  });

  it("stays open with the reason when the import fails, and can be tried again", async () => {
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue(FOUND.slice(0, 1));
    const run = vi
      .spyOn(api, "knownHostsImport")
      .mockRejectedValueOnce(coreError("readOnly", {}, "the vault is open read-only here"))
      .mockResolvedValueOnce({ imported: 1, skipped: 0 });
    const onClose = vi.fn();
    const onImported = vi.fn();
    render(<ImportKnownHostsSheet onImported={onImported} onClose={onClose} />);
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /Import 1 Key/ }));
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
    const button = screen.getByRole("button", { name: /Import 1 Key/ });
    expect(button).toBeEnabled();

    fireEvent.click(button);
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(onImported).toHaveBeenCalledWith({ imported: 1, skipped: 0 });
  });

  it("closes on Cancel without importing", async () => {
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue(FOUND);
    const run = vi.spyOn(api, "knownHostsImport");
    const onClose = vi.fn();
    render(<ImportKnownHostsSheet onImported={vi.fn()} onClose={onClose} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(onClose).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps a very long address on one line, whole in its tooltip", async () => {
    const long = `${"very-long-subdomain.".repeat(12)}example.net`;
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue([candidate({ host: long })]);
    render(<ImportKnownHostsSheet onImported={vi.fn()} onClose={vi.fn()} />);
    await settle();
    const cell = screen.getByTitle(long);
    expect(within(cell).getByText(long)).toHaveClass("truncate");
  });
});

describe("importedText", () => {
  it("counts in English and Russian", async () => {
    expect(importedText(i18n.t, { imported: 1, skipped: 0 })).toBe("1 host key imported from ~/.ssh/known_hosts.");
    expect(importedText(i18n.t, { imported: 3, skipped: 2 })).toBe("3 host keys imported from ~/.ssh/known_hosts, 2 skipped.");
    applyLanguageSetting("ru");
    await settle();
    expect(importedText(i18n.t, { imported: 1, skipped: 0 })).toBe("Из ~/.ssh/known_hosts импортирован 1 ключ хоста.");
    expect(importedText(i18n.t, { imported: 3, skipped: 1 })).toBe("Из ~/.ssh/known_hosts импортировано 3 ключа хостов, 1 пропущен.");
    expect(importedText(i18n.t, { imported: 5, skipped: 0 })).toBe("Из ~/.ssh/known_hosts импортировано 5 ключей хостов.");
  });
});

describe("the import button in Known Hosts", () => {
  function renderView() {
    return render(
      <WindowChrome mac>
        <KnownHostsView />
      </WindowChrome>,
    );
  }

  afterEach(() => useStore.setState({ notice: null }));

  it("opens the sheet and reports what came in", async () => {
    useStore.setState({ info: INFO });
    vi.spyOn(api, "knownHostsPreview").mockResolvedValue(FOUND.slice(0, 2));
    vi.spyOn(api, "knownHostsImport").mockResolvedValue({ imported: 2, skipped: 0 });
    const refresh = vi.fn(async () => {});
    useStore.setState({ refreshVault: refresh });
    renderView();

    fireEvent.click(screen.getByRole("button", { name: "Import from ~/.ssh/known_hosts" }));
    await settle();
    expect(screen.getByRole("dialog", { name: "Import from the known hosts file" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Import 2 Keys/ }));
    await settle();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
    expect(useStore.getState().notice?.text).toBe("2 host keys imported from ~/.ssh/known_hosts.");
  });

  it("is not offered where there is no ~/.ssh to read", () => {
    useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, sshConfigImport: false } } });
    renderView();
    expect(screen.queryByRole("button", { name: "Import from ~/.ssh/known_hosts" })).not.toBeInTheDocument();
  });
});
