import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type Group, type Host, type ImportCandidate, type Vault, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { useStore } from "../lib/store";
import { HostsView, configOffer } from "./HostsView";

const candidate = (alias: string, state: ImportCandidate["state"] = "ready"): ImportCandidate => ({
  alias,
  target: state === "pattern" ? "" : `deploy@${alias}`,
  jump: null,
  keyFile: null,
  state,
});

/** The seven entries of the mockup (Import.dc.html): five hosts, a Git remote and a pattern. */
const SEVEN = [
  candidate("bastion"),
  candidate("db-primary"),
  candidate("web-01"),
  candidate("web-02"),
  candidate("staging-api"),
  candidate("git.example.net", "gitRemote"),
  candidate("*.internal", "pattern"),
];

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const group = (name: string, at: number): Group => ({ id: `g-${name}`, name, updatedAt: at });

function host(label: string, groupId: string | null, tags: string[] = []): Host {
  return {
    id: `h-${label}`,
    label,
    address: `${label}.example.net`,
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId,
    jumpHostId: null,
    tags,
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
  } as Host;
}

function setVault(patch: Partial<Vault>) {
  const vault = useStore.getState().vault;
  useStore.setState({ vault: { ...vault, groups: [], hosts: [], ...patch } });
}

function renderHosts() {
  return render(
    <WindowChrome mac>
      <HostsView />
    </WindowChrome>,
  );
}

/** Lets the pending preview promise settle. */
const settle = () => act(async () => {});

describe("configOffer", () => {
  it("counts every entry the import sheet lists, as the mockup does", () => {
    expect(configOffer(SEVEN)).toBe(7);
  });

  it("offers nothing for an empty file", () => {
    expect(configOffer([])).toBe(0);
  });

  it("offers nothing when no entry could be ticked", () => {
    expect(configOffer([candidate("*", "pattern"), candidate("old", "exists")])).toBe(0);
  });

  it("counts a file of Git remotes only, as they can be ticked", () => {
    expect(configOffer([candidate("github.com", "gitRemote")])).toBe(1);
  });
});

describe("HostsView on first launch", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ info: INFO, inspectorOpen: true, hostFilter: { kind: "all" }, query: "" });
    setVault({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers the hosts of ~/.ssh/config first", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    renderHosts();
    await settle();

    expect(screen.getByRole("heading", { name: "No hosts yet" })).toBeInTheDocument();
    expect(screen.getByText("Elti found 7 hosts in ~/.ssh/config. Import them, or add a host by hand.")).toBeInTheDocument();
    const [first, second] = within(screen.getByText("Import 7 Hosts…").closest("div")!).getAllByRole("button");
    expect(first).toHaveTextContent("Import 7 Hosts…");
    expect(second).toHaveTextContent("New Host");
    expect(screen.getByText("7 found in ~/.ssh/config")).toBeInTheDocument();
  });

  it("says one host in the singular", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue([candidate("bastion")]);
    renderHosts();
    await settle();
    expect(screen.getByText("Elti found 1 host in ~/.ssh/config. Import it, or add a host by hand.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import 1 Host…" })).toBeInTheDocument();
  });

  it("speaks Russian with the right plural forms", async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    renderHosts();
    await settle();
    expect(screen.getByText("В ~/.ssh/config найдено 7 хостов. Импортируйте их или добавьте хост вручную.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Импортировать 7 хостов…" })).toBeInTheDocument();
    expect(screen.getByText("Найдено в ~/.ssh/config: 7")).toBeInTheDocument();
  });

  it("falls back to the plain first launch when the file is missing", async () => {
    vi.spyOn(api, "sshConfigPreview").mockRejectedValue({ code: "sshConfigMissing", args: {}, message: "missing" });
    renderHosts();
    await settle();
    expect(screen.getByText(/Add a server to connect to/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import ~/.ssh/config" })).toBeInTheDocument();
    expect(screen.queryByText(/found in ~\/\.ssh\/config/)).not.toBeInTheDocument();
  });

  it("falls back to the plain first launch when the file has nothing to import", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue([candidate("*", "pattern")]);
    renderHosts();
    await settle();
    expect(screen.getByText(/Add a server to connect to/)).toBeInTheDocument();
    expect(screen.queryByText(/found in ~\/\.ssh\/config/)).not.toBeInTheDocument();
  });

  it("does not read the file where importing is not offered", async () => {
    const preview = vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, sshConfigImport: false } } });
    renderHosts();
    await settle();
    expect(preview).not.toHaveBeenCalled();
    expect(screen.getByText(/Add a server to connect to/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import ~/.ssh/config" })).not.toBeInTheDocument();
  });

  it("keeps the inspector closed while the vault is empty, even if it was left open", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    renderHosts();
    await settle();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    const details = screen.getByRole("button", { name: "Show details" });
    expect(details).toBeDisabled();
    expect(details).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the hosts, the inspector and no offer once there are hosts", async () => {
    const preview = vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    setVault({ hosts: [host("web-01", null)] });
    renderHosts();
    await settle();
    expect(preview).not.toHaveBeenCalled();
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(screen.queryByText("No hosts yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/found in ~\/\.ssh\/config/)).not.toBeInTheDocument();
  });

  it("opens the import sheet from the default button", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    // Sheets are put in the window's overlay layer.
    const overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
    onTestFinished(() => overlay.remove());
    renderHosts();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Import 7 Hosts…" }));
    await settle();
    expect(screen.getByRole("dialog", { name: "Import from the SSH config file" })).toBeInTheDocument();
  });
});

describe("HostsView group order", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ info: INFO, inspectorOpen: false, hostFilter: { kind: "all" }, query: "" });
  });

  it("lists groups in the order they were made, not by name, with the ungrouped last", () => {
    setVault({
      groups: [group("Production", 3), group("Staging", 1), group("Home lab", 2)],
      hosts: [host("nas", "g-Home lab"), host("api", "g-Staging"), host("web-01", "g-Production"), host("laptop", null)],
    });
    renderHosts();
    const names = screen.getAllByRole("row").map((row) => row.textContent ?? "");
    const order = ["Production", "Staging", "Home lab", "Ungrouped"].map((name) => names.findIndex((text) => text.startsWith(name)));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("lists the hosts of a group in the order they were made, not by name", () => {
    // Main.dc.html: Home lab holds nas, pi-hole, backup in that order.
    setVault({
      groups: [group("Home lab", 1)],
      hosts: [host("nas", "g-Home lab"), host("pi-hole", "g-Home lab"), host("backup", "g-Home lab")],
    });
    renderHosts();
    const labels = screen.getAllByRole("row").map((row) => row.textContent ?? "");
    const order = ["nas", "pi-hole", "backup"].map((label) => labels.findIndex((text) => text.startsWith(label)));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("keeps that order while the list is narrowed by a search", () => {
    useStore.setState({ query: "a" });
    setVault({ hosts: [host("nas", null), host("pi-hole", null), host("backup", null)] });
    renderHosts();
    const labels = screen.getAllByRole("row").map((row) => row.textContent ?? "");
    const order = ["nas", "backup"].map((label) => labels.findIndex((text) => text.startsWith(label)));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order[0]).toBeLessThan(order[1]);
  });
});

describe("HostsView empty pane", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ info: INFO, inspectorOpen: false, hostFilter: { kind: "all" }, query: "" });
  });

  const filler = (container: HTMLElement) => container.querySelector(".filler");
  const nameArrow = () => screen.getByRole("columnheader", { name: "Name" }).querySelector("svg");

  it("has no stripes under the first-launch invitation", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    setVault({});
    const { container } = renderHosts();
    await settle();
    expect(filler(container)).toHaveClass("filler-plain");
  });

  it("keeps the stripes once there are hosts", () => {
    setVault({ hosts: [host("nas", null)] });
    const { container } = renderHosts();
    expect(filler(container)).not.toHaveClass("filler-plain");
  });

  it("puts no sort arrow on Name, empty or not: the hosts are in made order, not by name", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue(SEVEN);
    setVault({});
    const { unmount } = renderHosts();
    await settle();
    expect(nameArrow()).toBeNull();
    unmount();
    setVault({ hosts: [host("nas", null)] });
    renderHosts();
    expect(nameArrow()).toBeNull();
  });
});
