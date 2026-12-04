// Import from ~/.ssh/config: what is ticked to begin with and what cannot be,
// the keys and the group that go with the hosts, a file that cannot be read
// (tried again only where that may help), and a refused import.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Group, type ImportCandidate, type ImportChoice, type ImportReport, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { ImportConfigSheet } from "./ImportConfigSheet";

function candidate(alias: string, patch: Partial<ImportCandidate> = {}): ImportCandidate {
  return { alias, target: `deploy@${alias}.example.net`, jump: null, keyFile: null, state: "ready", ...patch };
}

const FOUND = [
  candidate("bastion", { keyFile: "~/.ssh/id_ed25519" }),
  candidate("db-primary", { jump: "bastion", keyFile: "~/.ssh/id_ed25519" }),
  candidate("web-01", { keyFile: "~/.ssh/web" }),
  candidate("github.com", { target: "git@github.com", state: "gitRemote" }),
  candidate("old-box", { state: "exists" }),
  candidate("*.internal", { target: "", state: "pattern" }),
];

const REPORT: ImportReport = { imported: 3, skipped: 0, keys: 2, notes: [] };

let onImported: ReturnType<typeof vi.fn<(report: ImportReport) => void>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;
let imports: ImportChoice[];

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  const vault = useStore.getState().vault;
  useStore.setState({ vault: { ...vault, groups: [{ id: "g1", name: "Production" } as Group] } });
  onImported = vi.fn<(report: ImportReport) => void>();
  onClose = vi.fn<() => void>();
  imports = [];
  vi.spyOn(api, "sshConfigPreview").mockResolvedValue(FOUND);
  vi.spyOn(api, "sshConfigImport").mockImplementation(async (choice) => {
    imports.push(choice!);
    return REPORT;
  });
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
});

async function open() {
  render(<ImportConfigSheet onImported={onImported} onClose={onClose} />);
  await act(async () => {});
  return screen.getByRole("dialog");
}

const box = (alias: string) => screen.getByRole<HTMLInputElement>("checkbox", { name: `Import ${alias}` });
const importButton = () => screen.getByRole("button", { name: /^Import( \d+ Hosts?)?/ });
const group = () => screen.getByRole<HTMLSelectElement>("combobox");

describe("the hosts found", () => {
  it("says it is reading, then how many entries there are and that the file stays as it is", async () => {
    let answer: (found: ImportCandidate[]) => void = () => {};
    vi.mocked(api.sshConfigPreview).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<ImportConfigSheet onImported={onImported} onClose={onClose} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("Reading the file");
    expect(importButton()).toBeDisabled();
    await act(async () => answer(FOUND));
    expect(screen.getByRole("dialog")).toHaveTextContent("6 entries found. The ones you tick are copied into the vault. The file itself is not changed.");
  });

  it("ticks the hosts that are ready, leaves a Git remote unticked, and lets neither a pattern nor one already there be ticked", async () => {
    const sheet = await open();
    expect(["bastion", "db-primary", "web-01"].every((alias) => box(alias).checked)).toBe(true);
    expect(box("github.com")).not.toBeChecked();
    expect(box("github.com")).toBeEnabled();
    expect(box("old-box")).toBeDisabled();
    expect(box("*.internal")).toBeDisabled();
    expect(sheet).toHaveTextContent("Looks like a Git remote");
    expect(sheet).toHaveTextContent("In the vault already");
    expect(sheet).toHaveTextContent("A pattern, not a single host");
    expect(sheet).toHaveTextContent("3 of 4 selected");
    expect(importButton()).toHaveTextContent("Import 3 Hosts");
  });

  it("ticks a row clicked anywhere, but not one that cannot be ticked", async () => {
    await open();
    const table = screen.getByRole("table", { name: "Hosts found in the config file" });
    const row = (alias: string) => within(table).getAllByText(alias)[0].closest("[role=row]")!;
    fireEvent.mouseDown(row("github.com"));
    expect(box("github.com")).toBeChecked();
    fireEvent.mouseDown(row("bastion"));
    expect(box("bastion")).not.toBeChecked();
    fireEvent.mouseDown(row("old-box"));
    expect(box("old-box")).not.toBeChecked();
  });

  it("counts the key files of what is ticked, once each, and offers none when no host has one", async () => {
    await open();
    expect(screen.getByRole("checkbox", { name: "Copy the 2 keys these hosts use into the vault" })).toBeChecked();
    fireEvent.click(box("web-01"));
    expect(screen.getByRole("checkbox", { name: "Copy the key these hosts use into the vault" })).toBeInTheDocument();
    fireEvent.click(box("bastion"));
    fireEvent.click(box("db-primary"));
    fireEvent.click(box("github.com"));
    expect(screen.queryByRole("checkbox", { name: /Copy the/ })).toBeNull();
  });

  it("imports nothing with nothing ticked", async () => {
    const sheet = await open();
    for (const alias of ["bastion", "db-primary", "web-01"]) fireEvent.click(box(alias));
    expect(importButton()).toHaveTextContent(/^Import/);
    expect(importButton()).toBeDisabled();
    await act(async () => fireEvent.submit(sheet));
    expect(imports).toEqual([]);
  });

  it("says when the file holds nothing", async () => {
    vi.mocked(api.sshConfigPreview).mockResolvedValue([]);
    const sheet = await open();
    expect(sheet).toHaveTextContent("0 entries found");
    expect(importButton()).toBeDisabled();
  });
});

describe("importing", () => {
  it("sends what is ticked, the keys and a new group named Imported, then closes and reports", async () => {
    const sheet = await open();
    expect(group().value).toBe("Imported");
    await act(async () => fireEvent.submit(sheet));
    expect(imports).toEqual([{ aliases: ["bastion", "db-primary", "web-01"], copyKeys: true, group: "Imported" }]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(REPORT);
  });

  it("copies no keys when asked not to, or when there are none, and puts the hosts in no group or one there is", async () => {
    const sheet = await open();
    fireEvent.click(screen.getByRole("checkbox", { name: /Copy the 2 keys/ }));
    fireEvent.change(group(), { target: { value: "" } });
    await act(async () => fireEvent.submit(sheet));
    expect(imports[0]).toMatchObject({ copyKeys: false, group: null });
  });

  it("offers no new Imported group when there is one already, whatever its case", async () => {
    useStore.setState({ vault: { ...useStore.getState().vault, groups: [{ id: "g2", name: "imported" } as Group] } });
    await open();
    expect([...group().options].map((o) => o.textContent)).toEqual(["None", "imported"]);
  });

  it("says why the core refused, keeps the choice, and imports on the next try", async () => {
    vi.mocked(api.sshConfigImport).mockRejectedValueOnce({ code: "vault", args: {}, message: "the vault could not be written" });
    const sheet = await open();
    fireEvent.click(box("web-01"));
    await act(async () => fireEvent.submit(sheet));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(box("web-01")).not.toBeChecked();
    await act(async () => fireEvent.submit(sheet));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.sshConfigImport).mock.calls.at(-1)![0]!.aliases).toEqual(["bastion", "db-primary"]);
  });

  it("imports once while the core is still answering", async () => {
    let answer: (report: ImportReport) => void = () => {};
    vi.mocked(api.sshConfigImport).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const sheet = await open();
    fireEvent.submit(sheet);
    fireEvent.submit(sheet);
    expect(api.sshConfigImport).toHaveBeenCalledTimes(1);
    expect(importButton()).toBeDisabled();
    await act(async () => answer(REPORT));
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it("imports nothing on Cancel or Escape", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(imports).toEqual([]);
  });
});

describe("a file that cannot be read", () => {
  it("says why, and offers Try Again when trying again may help", async () => {
    vi.mocked(api.sshConfigPreview)
      .mockRejectedValueOnce({ code: "cannotReadFile", args: { path: "~/.ssh/config", reason: "permission denied" }, message: "x" })
      .mockResolvedValueOnce(FOUND);
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("~/.ssh/config");
    expect(importButton()).toBeDisabled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try Again" })));
    expect(api.sshConfigPreview).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box("bastion")).toBeChecked();
  });

  it("offers no Try Again when the file is not there", async () => {
    vi.mocked(api.sshConfigPreview).mockRejectedValue({ code: "sshConfigMissing", args: { path: "~/.ssh/config" }, message: "x" });
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("~/.ssh/config does not exist");
    expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
  });
});

describe("the import in Russian", () => {
  it("counts entries and hosts in Russian, and names the new group in it", async () => {
    applyLanguageSetting("ru");
    const sheet = await open();
    expect(sheet).toHaveTextContent("Найдено 6 записей.");
    expect(within(sheet).getByRole("button", { name: /Импортировать 3 хоста/ })).toBeInTheDocument();
    await waitFor(() => expect(group().value).not.toBe("Imported"));
  });
});
