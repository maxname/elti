import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { open } from "@tauri-apps/plugin-dialog";

import { type AppInfo, type CoreError, type Host, type SshKey, type Vault, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { clickHeader, columnText, pressHeader, sortState } from "../test/sorting";
import { KeysView, NewKeySheet, keyType } from "./KeysView";
import { installOnHosts, installSummary } from "./newKey";

// The Tauri side is never reached: every call into it goes through `api`,
// which these tests replace method by method.
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

function host(label: string, address = "10.0.4.12", port = 22): Host {
  return {
    id: `id-${label}`,
    label,
    address,
    port,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  };
}

function key(patch: Partial<SshKey> = {}): SshKey {
  return {
    id: "key-1",
    name: "deploy-2026",
    publicKey: "ssh-rsa AAAAB3NzaC1yc2E deploy-2026",
    algorithm: "ssh-rsa",
    fingerprint: "SHA256:mK2vPq8sLx4TzW9bYr1cNe5JdGa7Fu3HiC6oEtV0yXk",
    hasPassphrase: true,
    updatedAt: 0,
    addedAt: Date.UTC(2026, 8, 14, 10, 12),
    encrypted: true,
    bits: 4096,
    file: null,
    ...patch,
  };
}

const coreError = (code: string, args: Record<string, string>, message: string): CoreError => ({ code, args, message });

const HOSTS = [host("web-01", "10.0.4.21"), host("db-primary", "10.0.4.12", 5022), host("web-02", "10.0.4.22")];

function vaultWith(keys: SshKey[] = []): Vault {
  return { groups: [], hosts: HOSTS, keys, snippets: [], forwards: [], knownHosts: [] };
}

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  useStore.setState({ notice: null, vault: vaultWith([]) });
});

describe("installing a new key on several hosts", () => {
  it("goes host by host and carries on past a host that fails", async () => {
    const order: string[] = [];
    let running = 0;
    const install = vi.fn(async (_key: string, hostId: string) => {
      running += 1;
      expect(running).toBe(1);
      order.push(hostId);
      await Promise.resolve();
      running -= 1;
      if (hostId === "id-db-primary") throw coreError("cancelled", {}, "cancelled");
      return "added" as const;
    });
    const started: number[] = [];
    const outcomes = await installOnHosts("key-1", HOSTS, install, (_host, index) => started.push(index));

    expect(order).toEqual(["id-web-01", "id-db-primary", "id-web-02"]);
    expect(started).toEqual([0, 1, 2]);
    expect(outcomes.map((outcome) => outcome.result.ok)).toEqual([true, false, true]);
  });

  it("names the host that failed and why", () => {
    const ok = { ok: true as const, installed: "added" as const };
    const refused = { ok: false as const, error: coreError("authFailed", { user: "deploy", host: "10.0.4.12" }, "authentication failed") };
    const [web1, db, web2] = HOSTS;

    expect(installSummary("deploy-2026", [])).toEqual({ text: "“deploy-2026” is created.", tone: "info" });
    expect(installSummary("deploy-2026", [{ host: web1, result: ok }]).text).toBe("“deploy-2026” is created and installed on web-01.");
    expect(installSummary("deploy-2026", HOSTS.map((h) => ({ host: h, result: ok }))).text).toBe(
      "“deploy-2026” is created and installed on 3 hosts.",
    );

    const one = installSummary("deploy-2026", [
      { host: web1, result: ok },
      { host: db, result: refused },
      { host: web2, result: ok },
    ]);
    expect(one).toEqual({
      text: "“deploy-2026” is installed on 2 of 3 hosts. Not on db-primary: authentication failed for deploy@10.0.4.12",
      tone: "error",
    });

    const several = installSummary("deploy-2026", [
      { host: web1, result: refused },
      { host: db, result: { ok: false, error: coreError("cancelled", {}, "cancelled") } },
      { host: web2, result: ok },
    ]);
    expect(several.text).toBe(
      "“deploy-2026” is installed on 1 of 3 hosts. Not on web-01 and db-primary. web-01: authentication failed for deploy@10.0.4.12",
    );

    expect(installSummary("deploy-2026", [{ host: db, result: refused }]).text).toBe(
      "“deploy-2026” is created, but not installed on db-primary: authentication failed for deploy@10.0.4.12",
    );
  });

  it("says it in Russian with the right forms of the numbers", () => {
    applyLanguageSetting("ru");
    const ok = { ok: true as const, installed: "added" as const };
    const failed = { ok: false as const, error: coreError("cancelled", {}, "cancelled") };
    const many = Array.from({ length: 21 }, (_, i) => host(`h${i + 1}`));
    expect(installSummary("ci", many.map((h) => ({ host: h, result: ok }))).text).toBe("Ключ «ci» создан и установлен на 21 хост.");
    expect(installSummary("ci", many.map((h, i) => ({ host: h, result: i === 0 ? failed : ok }))).text).toBe(
      "Ключ «ci» установлен на 20 из 21 хоста. Не установлен на h1: отменено",
    );
    const three = HOSTS.map((h, i) => ({ host: h, result: i < 2 ? failed : ok }));
    expect(installSummary("ci", three).text).toBe("Ключ «ci» установлен на 1 из 3 хостов. Не установлен на web-01 и db-primary. web-01: отменено");
  });
});

describe("a key's type", () => {
  it("carries the size of an RSA key", () => {
    expect(keyType(key())).toBe("RSA 4096");
    expect(keyType(key({ algorithm: "ssh-rsa", bits: null }))).toBe("RSA");
    expect(keyType(key({ algorithm: "ssh-ed25519", bits: null }))).toBe("ED25519");
  });
});

describe("the New Key sheet", () => {
  it("counts the hosts on its button and sends what was filled in", async () => {
    const made = key();
    const generate = vi.spyOn(api, "keyGenerate").mockResolvedValue(made);
    vi.spyOn(api, "vault").mockResolvedValue(vaultWith([made]));
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<NewKeySheet hosts={HOSTS} onCreated={onCreated} onClose={onClose} />);

    const create = screen.getByRole("button", { name: /Create Key/ });
    expect(create).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  deploy-2026 " } });
    fireEvent.click(screen.getByRole("radio", { name: "RSA 4096" }));
    expect(screen.getByText(/It takes a few seconds to make/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: "correct horse" } });

    const list = screen.getByRole("group", { name: "Hosts to install the key on" });
    // Sorted by name, each with its address.
    expect(within(list).getAllByRole("checkbox").map((box) => box.parentElement?.textContent)).toEqual([
      "db-primarydeploy@10.0.4.12:5022",
      "web-01deploy@10.0.4.21",
      "web-02deploy@10.0.4.22",
    ]);
    for (const name of ["db-primary", "web-01", "web-02"]) fireEvent.click(within(list).getByText(name));
    expect(screen.getByRole("button", { name: /Create and Install on 3 Hosts/ })).toBeEnabled();
    fireEvent.click(within(list).getByText("web-02"));
    fireEvent.click(within(list).getByText("web-02"));

    fireEvent.click(screen.getByRole("button", { name: /Create and Install on 3 Hosts/ }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(generate).toHaveBeenCalledWith("deploy-2026", { kind: "rsa4096", passphrase: "correct horse", savePassphrase: true });
    expect(onClose).toHaveBeenCalled();
    expect(onCreated.mock.calls[0][0]).toBe(made);
    expect(onCreated.mock.calls[0][1].map((h: Host) => h.label)).toEqual(["db-primary", "web-01", "web-02"]);
  });

  it("warns when the passphrase is not saved, and sends no passphrase when there is none", async () => {
    const generate = vi.spyOn(api, "keyGenerate").mockResolvedValue(key({ algorithm: "ssh-ed25519", bits: null }));
    vi.spyOn(api, "vault").mockResolvedValue(vaultWith());
    render(<NewKeySheet hosts={[]} onCreated={vi.fn()} onClose={vi.fn()} />);

    // Without hosts there is nothing to install on.
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Save the passphrase in the vault" }));
    expect(screen.queryByText(/asks for the passphrase when it signs in/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: "x" } });
    expect(screen.getByText(/asks for the passphrase when it signs in/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: "" } });

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "ci" } });
    fireEvent.submit(screen.getByRole("dialog"));
    await waitFor(() => expect(generate).toHaveBeenCalledWith("ci", { kind: "ed25519", passphrase: null, savePassphrase: false }));
  });

  it("stays open with the reason when the key cannot be made, and cannot be closed while it is being made", async () => {
    let fail: (error: CoreError) => void = () => {};
    vi.spyOn(api, "keyGenerate").mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const onClose = vi.fn();
    const onCreated = vi.fn();
    render(<NewKeySheet hosts={HOSTS} onCreated={onCreated} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "deploy" } });
    fireEvent.submit(screen.getByRole("dialog"));
    expect(await screen.findByRole("button", { name: /Creating…/ })).toBeDisabled();
    fireEvent.keyDown(window, { key: "Escape" });
    // A name typed in: Escape asks, and nothing closes while the key is made.
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => fail(coreError("keyGenerateFailed", { reason: "no entropy" }, "cannot create the key: no entropy")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot create the key: no entropy.");
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Create Key/ })).toBeEnabled();

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the Keys view", () => {
  it("makes a key, installs it on three hosts and says in the status bar which one failed", async () => {
    const made = key();
    vi.spyOn(api, "keyGenerate").mockResolvedValue(made);
    vi.spyOn(api, "vault").mockResolvedValue(vaultWith([made]));
    const install = vi.spyOn(api, "keyInstall").mockImplementation(async (_key, hostId) => {
      if (hostId === "id-web-01") throw coreError("timeout", { target: "10.0.4.21:22" }, "connection to 10.0.4.21:22 timed out");
      return "added";
    });
    useStore.setState({ vault: vaultWith([]) });
    render(<KeysView />);

    fireEvent.click(screen.getAllByRole("button", { name: /New Key/ })[0]);
    const sheet = await screen.findByRole("dialog", { name: "New Key" });
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "deploy-2026" } });
    fireEvent.click(within(sheet).getByRole("radio", { name: "RSA 4096" }));
    for (const name of ["db-primary", "web-01", "web-02"]) fireEvent.click(within(sheet).getByText(name));
    fireEvent.click(within(sheet).getByRole("button", { name: /Create and Install on 3 Hosts/ }));

    await waitFor(() => expect(useStore.getState().notice?.tone).toBe("error"));
    expect(install.mock.calls.map(([, hostId]) => hostId)).toEqual(["id-db-primary", "id-web-01", "id-web-02"]);
    expect(useStore.getState().notice?.text).toMatch(/^“deploy-2026” is installed on 2 of 3 hosts\. Not on web-01: /);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The new key is selected, and the inspector says when it was added.
    expect(await screen.findByText("RSA 4096, added 14 Sep 2026")).toBeInTheDocument();
    expect(screen.getByText("Saved in the vault")).toBeInTheDocument();
  });
});

describe("where a key is kept", () => {
  const INFO: AppInfo = {
    version: "0.0.0",
    capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
    home: "/Users/pi",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
  const inVault = key({ id: "key-vault", name: "deploy-ed25519", algorithm: "ssh-ed25519", bits: null });
  const inFile = key({ id: "key-file", name: "homelab-rsa", file: "/Users/pi/.ssh/id_rsa", hasPassphrase: false });

  afterEach(() => {
    useStore.setState({ info: null });
    vi.restoreAllMocks();
  });

  it("shows in the table and in the inspector, and can be searched for", async () => {
    useStore.setState({ info: INFO, vault: vaultWith([inVault, inFile]), query: "" });
    render(<KeysView />);
    expect(screen.getByText("Kept in")).toBeInTheDocument();
    const rows = () => [...document.querySelectorAll<HTMLElement>("[data-row]")];
    expect(within(rows()[0]).getByText("Vault")).toBeInTheDocument();
    expect(within(rows()[1]).getByText("~/.ssh/id_rsa")).toHaveAttribute("title", "/Users/pi/.ssh/id_rsa");

    fireEvent.mouseDown(rows()[1]);
    const inspector = await screen.findByRole("complementary", { name: "The key homelab-rsa" });
    expect(within(inspector).getAllByText("~/.ssh/id_rsa")).toHaveLength(1);
    expect(within(inspector).getByText("Not saved")).toBeInTheDocument();

    act(() => useStore.setState({ query: "id_rsa" }));
    expect(rows()).toHaveLength(1);
    act(() => useStore.setState({ query: "" }));
  });

  it("is chosen when a key file is imported, and the passphrase can stay unsaved", async () => {
    vi.mocked(open).mockResolvedValue("/Users/pi/.ssh/id_rsa");
    const imported = vi.spyOn(api, "keyImportFile").mockResolvedValue(inFile);
    vi.spyOn(api, "vault").mockResolvedValue(vaultWith([inFile]));
    useStore.setState({ info: INFO, vault: vaultWith([]), query: "" });
    render(<KeysView />);
    fireEvent.click(screen.getByRole("button", { name: /Import a Key/ }));
    const sheet = await screen.findByRole("dialog", { name: "Import a Key" });
    expect(within(sheet).getByText("The key is copied into the vault; the file is left alone.")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Choose/ }));
    expect(await within(sheet).findByText("~/.ssh/id_rsa")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("radio", { name: "In Its File" }));
    expect(within(sheet).getByText(/Elti reads the file each time it signs in/)).toBeInTheDocument();
    fireEvent.change(within(sheet).getByLabelText("Passphrase"), { target: { value: "correct horse" } });
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Save the passphrase in the vault" }));
    expect(within(sheet).getByText(/asks for it when it signs in with the key/)).toBeInTheDocument();
    fireEvent.submit(sheet);
    await waitFor(() =>
      expect(imported).toHaveBeenCalledWith("/Users/pi/.ssh/id_rsa", "correct horse", { savePassphrase: false, keepInFile: true }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("pasted keys keep their passphrase only when asked to", async () => {
    const imported = vi.spyOn(api, "keyImport").mockResolvedValue(inVault);
    vi.spyOn(api, "vault").mockResolvedValue(vaultWith([inVault]));
    useStore.setState({ info: INFO, vault: vaultWith([]), query: "" });
    render(<KeysView />);
    fireEvent.click(screen.getByRole("button", { name: /Import a Key/ }));
    const sheet = await screen.findByRole("dialog", { name: "Import a Key" });
    fireEvent.click(within(sheet).getByRole("radio", { name: "Pasted Text" }));
    expect(within(sheet).queryByRole("radio", { name: "In Its File" })).toBeNull();
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "laptop" } });
    fireEvent.change(within(sheet).getByLabelText("Private key"), { target: { value: "-----BEGIN OPENSSH PRIVATE KEY-----" } });
    fireEvent.submit(sheet);
    await waitFor(() =>
      expect(imported).toHaveBeenCalledWith({
        name: "laptop",
        privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
        passphrase: null,
        savePassphrase: true,
      }),
    );
  });

  it("a key whose passphrase is not saved can still become the one a host signs in with", async () => {
    const install = vi.spyOn(api, "keyInstall").mockResolvedValue("added");
    const save = vi.spyOn(api, "hostSave").mockResolvedValue(HOSTS[0]);
    vi.spyOn(api, "vault").mockResolvedValue(vaultWith([inFile]));
    useStore.setState({ info: INFO, vault: vaultWith([inFile]), query: "" });
    render(<KeysView />);
    fireEvent.mouseDown(screen.getByText("homelab-rsa"));
    fireEvent.click(await screen.findByRole("button", { name: /Install on Host/ }));
    const sheet = await screen.findByRole("dialog");
    const signIn = within(sheet).getByRole("checkbox", { name: /Then sign in to/ });
    expect(signIn).toBeEnabled();
    expect(signIn).toBeChecked();
    expect(within(sheet).getByText(/asks for the passphrase when it signs in with this key/)).toBeInTheDocument();
    fireEvent.submit(sheet);
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ keyId: "key-file" })));
    expect(install).toHaveBeenCalledWith("key-file", expect.any(String));
  });
});

describe("the Keys table sorted by a header", () => {
  const named = (name: string, users: string[] = []) => ({ k: key({ id: `key-${name}`, name }), users });
  const show = (items: { k: SshKey; users: string[] }[]) => {
    const hosts = HOSTS.map((h) => ({ ...h, keyId: items.find((item) => item.users.includes(h.label))?.k.id ?? null }));
    useStore.setState({ vault: { ...vaultWith(items.map((item) => item.k)), hosts } });
    render(<KeysView />);
  };
  const names = () => columnText(0);

  it("puts Chinese names by pinyin", () => {
    applyLanguageSetting("zh-Hans");
    show([named("上海"), named("北京"), named("广州")]);
    expect(names()).toEqual(["北京", "广州", "上海"]);
    expect(sortState()).toEqual({ 名称: "ascending" });
    clickHeader("名称");
    expect(names()).toEqual(["上海", "广州", "北京"]);
  });

  it("sorts Used by by how many hosts, then back to by name", () => {
    show([named("deploy-10", ["web-01"]), named("deploy-2", ["web-02", "db-primary"]), named("backup")]);
    expect(names()).toEqual(["backup", "deploy-2", "deploy-10"]);
    clickHeader("Used by");
    expect(names()).toEqual(["backup", "deploy-10", "deploy-2"]);
    pressHeader("Used by", "Enter");
    expect(names()).toEqual(["deploy-2", "deploy-10", "backup"]);
    expect(sortState()).toEqual({ "Used by": "descending" });
    pressHeader("Used by", " ");
    expect(names()).toEqual(["backup", "deploy-2", "deploy-10"]);
    expect(sortState()).toEqual({ Name: "ascending" });
  });
});

describe("SSH certificates", () => {
  it("shows expiry and principals, and replaces the certificate only on Save", async () => {
    const item = key({ certificate: { validAfter: 100, validBefore: 200, principals: ["deploy", "build"] } });
    const before = vaultWith([item]);
    useStore.setState({ vault: before, query: "" });
    vi.spyOn(api, "vault").mockResolvedValue(before);
    const attach = vi.spyOn(api, "keyCertificate").mockResolvedValue(item);
    render(<KeysView />);
    fireEvent.mouseDown(document.querySelector<HTMLElement>("[data-row]")!);
    expect(await screen.findByText("This certificate has expired.")).toBeInTheDocument();
    expect(screen.getByText("deploy, build")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "SSH certificate…" }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getByRole("button", { name: /Save/ })).toBeDisabled();
    fireEvent.change(sheet.getByRole("textbox"), { target: { value: "  ssh-ed25519-cert-v01@openssh.com fixture  " } });
    fireEvent.click(sheet.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(attach).toHaveBeenCalledWith(item.id, "ssh-ed25519-cert-v01@openssh.com fixture"));
    vi.restoreAllMocks();
  });
});

describe("the context menu of a key", () => {
  const INFO: AppInfo = {
    version: "0.0.0",
    capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
    home: "/Users/pi",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
  const deploy = key({ id: "key-vault", name: "deploy-ed25519", algorithm: "ssh-ed25519", bits: null });
  const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    useStore.setState({ info: INFO, vault: vaultWith([deploy]), query: "", inspectorOpen: true, sidebarOpen: false });
  });

  it("lists what the inspector offers and does the same", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<KeysView />);
    fireEvent.contextMenu(rowOf("key-vault"), { clientX: 100, clientY: 100 });
    expect(screen.getByRole("menu", { name: "deploy-ed25519" })).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Install on Host…",
      "Copy Public Key↵",
      "Rename…",
      "SSH certificate…",
      "Export…",
      "Delete…",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Public Key" }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledWith(deploy.publicKey);

    fireEvent.contextMenu(rowOf("key-vault"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    const rename = screen.getByRole("dialog", { name: "Rename Key" });
    fireEvent.click(within(rename).getByRole("button", { name: /Cancel/ }));

    fireEvent.contextMenu(rowOf("key-vault"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Install on Host…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("deploy-ed25519");
  });

  it("greys what cannot be done: installing with no hosts, exporting a key that never leaves the Secure Enclave", () => {
    const enclave = key({ id: "key-enclave", name: "touch-id", enclave: true });
    useStore.setState({ vault: { ...vaultWith([enclave]), hosts: [] } });
    render(<KeysView />);
    fireEvent.contextMenu(rowOf("key-enclave"));
    expect(screen.getByRole("menuitem", { name: "Install on Host…" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Export…" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Export…" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});
