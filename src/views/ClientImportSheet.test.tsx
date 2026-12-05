import { act, fireEvent, render, screen } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, type ClientImportPreview } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { ClientImportSheet } from "./ClientImportSheet";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const preview: ClientImportPreview = {
  revision: "revision",
  skipped: 0,
  hosts: [
    { name: "work", user: "deploy", address: "new.example.test", port: 2200, group: "Lab", jump: "", jumpIndex: null, key: "work.ppk", forwards: 1, duplicate: false },
    { name: "old", user: "deploy", address: "old.example.test", port: 22, group: "Lab", jump: "", jumpIndex: null, key: null, forwards: 0, duplicate: true },
  ],
  snippets: [{ name: "Disk", duplicate: false }],
};

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  vi.mocked(open).mockResolvedValue("/test/putty.reg");
  vi.spyOn(api, "clientImportPreview").mockResolvedValue(preview);
  vi.spyOn(api, "clientImportApply").mockResolvedValue({ imported: 1, snippets: 0, keys: 0, forwards: 1, skipped: 0 });
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  vi.restoreAllMocks();
  vi.mocked(open).mockReset();
  applyLanguageSetting("system");
});

function start() {
  const props = { onClose: vi.fn(), onConfig: vi.fn(), onImported: vi.fn() };
  render(<ClientImportSheet {...props} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "putty" } });
  return props;
}

const choose = () => fireEvent.click(screen.getByRole("button", { name: /^Choose File or Folder…/ }));
const save = () => fireEvent.click(screen.getByRole("button", { name: /^Import↵$/ }));

describe("SSH client migration", () => {
  it("previews only before saving and disables an existing host", async () => {
    const { onImported } = start();
    choose();
    expect(await screen.findByRole("checkbox", { name: "Import old" })).toBeDisabled();
    expect(api.clientImportApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Import Disk" }));
    save();
    await act(async () => {});
    expect(api.clientImportApply).toHaveBeenCalledWith(
      { source: "putty", path: "/test/putty.reg" },
      { revision: "revision", hosts: [0], snippets: [], passphrases: {}, copyKeys: false },
    );
    expect(onImported).toHaveBeenCalledOnce();
  });

  it("keeps the picker after cancelling a file selection", async () => {
    vi.mocked(open).mockResolvedValueOnce(null);
    start();
    choose();
    await act(async () => {});
    expect(api.clientImportPreview).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox")).toHaveValue("putty");
  });

  it("asks for the protected key's passphrase on retry", async () => {
    vi.mocked(api.clientImportApply).mockRejectedValueOnce({ code: "clientImportPhrase", args: { key: "work.ppk", keyIndex: "0" }, message: "" });
    start();
    choose();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Copy private keys into the vault" }));
    save();
    fireEvent.change(await screen.findByLabelText("Passphrase for work.ppk"), { target: { value: "phrase" } });
    save();
    await act(async () => {});
    expect(api.clientImportApply).toHaveBeenLastCalledWith(
      { source: "putty", path: "/test/putty.reg" },
      expect.objectContaining({ copyKeys: true, passphrases: { "0": "phrase" } }),
    );
  });

  it("requires a selected jump host when it is missing from the vault", async () => {
    vi.mocked(api.clientImportPreview).mockResolvedValueOnce({
      ...preview,
      hosts: [
        { ...preview.hosts[0], jump: "gateway", jumpIndex: 1 },
        { ...preview.hosts[1], name: "gateway", duplicate: false },
      ],
    });
    start();
    choose();
    const jump = await screen.findByRole("checkbox", { name: "Import gateway" });
    fireEvent.click(jump);
    expect(screen.getByRole("button", { name: /^Import↵$/ })).toBeDisabled();
    expect(screen.getByText(/Select the jump host for work/)).toBeInTheDocument();
    fireEvent.click(jump);
    expect(screen.getByRole("button", { name: /^Import↵$/ })).toBeEnabled();
  });

  it("refreshes the preview if the source changed", async () => {
    vi.mocked(api.clientImportApply).mockRejectedValueOnce({ code: "clientImportChanged", args: {}, message: "" });
    start();
    choose();
    await screen.findByRole("checkbox", { name: "Import work" });
    save();
    fireEvent.click(await screen.findByRole("button", { name: /Try Again/ }));
    await act(async () => {});
    expect(api.clientImportPreview).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
