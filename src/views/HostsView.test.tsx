import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type Group, type Host, type ImportCandidate, type Vault, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { useStore } from "../lib/store";
import { clickHeader, columnText, hasArrow, pressHeader, sortState } from "../test/sorting";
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
    const overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
    onTestFinished(() => overlay.remove());
    renderHosts();
    await settle();
    expect(screen.getByText(/Add a server to connect to/)).toBeInTheDocument();
    const state = screen.getByRole("heading", { name: "No hosts yet" }).parentElement!;
    fireEvent.click(within(state).getByRole("button", { name: "Import Hosts…" }));
    expect(screen.getByRole("dialog", { name: "Import Hosts…" })).toBeInTheDocument();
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
    expect(screen.queryByRole("button", { name: "Import Hosts…" })).not.toBeInTheDocument();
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

describe("HostsView sorted by a header", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ info: INFO, inspectorOpen: false, hostFilter: { kind: "all" }, query: "", tabs: [] });
  });

  /** The rows top to bottom: a host by its name, a group as "[name]". */
  const listed = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => (row.querySelector('[role="cell"]') ? row.querySelector('[role="cell"]')!.textContent : `[${row.querySelector("button")?.textContent?.replace(/\d+$/, "")}]`));

  const at = (day: number) => new Date(2026, 10, day, 12, 0).getTime();
  const made = (label: string, patch: Partial<Host> = {}) => ({ ...host(label, null), ...patch }) as Host;

  it("is in the order the hosts were made, with no arrow, until a header is clicked (PR #7)", () => {
    setVault({ hosts: [made("web-10"), made("web-2"), made("db")] });
    renderHosts();
    expect(columnText(0)).toEqual(["web-10", "web-2", "db"]);
    expect(sortState()).toEqual({});
    expect(hasArrow("Name")).toBe(false);
  });

  it("goes by name up, then down, then back to the order they were made", () => {
    setVault({ hosts: [made("web-10"), made("web-2"), made("db"), made("Web-1")] });
    renderHosts();

    clickHeader("Name");
    expect(columnText(0)).toEqual(["db", "Web-1", "web-2", "web-10"]);
    expect(sortState()).toEqual({ Name: "ascending" });
    expect(hasArrow("Name")).toBe(true);

    clickHeader("Name");
    expect(columnText(0)).toEqual(["web-10", "web-2", "Web-1", "db"]);
    expect(sortState()).toEqual({ Name: "descending" });

    clickHeader("Name");
    expect(columnText(0)).toEqual(["web-10", "web-2", "db", "Web-1"]);
    expect(sortState()).toEqual({});
    expect(hasArrow("Name")).toBe(false);
  });

  it("is sorted from the keyboard: Enter and Space on the header", () => {
    setVault({ hosts: [made("b"), made("c"), made("a")] });
    renderHosts();
    pressHeader("Name", "Enter");
    expect(columnText(0)).toEqual(["a", "b", "c"]);
    pressHeader("Name", " ");
    expect(columnText(0)).toEqual(["c", "b", "a"]);
    expect(sortState()).toEqual({ Name: "descending" });
    pressHeader("Name", "Enter");
    expect(columnText(0)).toEqual(["b", "c", "a"]);
  });

  it("sorts inside each group, and leaves the groups in the order they were made", () => {
    setVault({
      groups: [group("Production", 1), group("Home lab", 2)],
      hosts: [host("web-02", "g-Production"), host("nas", "g-Home lab"), host("web-01", "g-Production"), host("backup", "g-Home lab"), host("laptop", null)],
    });
    renderHosts();
    expect(listed()).toEqual(["[Production]", "web-02", "web-01", "[Home lab]", "nas", "backup", "[Ungrouped]", "laptop"]);
    clickHeader("Name");
    expect(listed()).toEqual(["[Production]", "web-01", "web-02", "[Home lab]", "backup", "nas", "[Ungrouped]", "laptop"]);
    clickHeader("Name");
    expect(listed()).toEqual(["[Production]", "web-02", "web-01", "[Home lab]", "nas", "backup", "[Ungrouped]", "laptop"]);
  });

  it("sorts Last connected by the time, the hosts never connected last both ways", () => {
    setVault({
      hosts: [made("never"), made("november-9", { lastConnectedAt: at(9) }), made("november-20", { lastConnectedAt: at(20) }), made("november-3", { lastConnectedAt: at(3) })],
    });
    renderHosts();
    clickHeader("Last connected");
    expect(columnText(0)).toEqual(["november-3", "november-9", "november-20", "never"]);
    clickHeader("Last connected");
    expect(columnText(0)).toEqual(["november-20", "november-9", "november-3", "never"]);
  });

  it("remembers the order for the table", () => {
    setVault({ hosts: [made("b"), made("a")] });
    const { unmount } = renderHosts();
    clickHeader("Address");
    unmount();
    renderHosts();
    expect(sortState()).toEqual({ Address: "ascending" });
    expect(columnText(0)).toEqual(["a", "b"]);
  });

  it("does not move the selection when a header is pressed", () => {
    setVault({ hosts: [made("b"), made("a")] });
    renderHosts();
    const list = screen.getByRole("table");
    fireEvent.mouseDown(screen.getAllByRole("row")[1]);
    pressHeader("Name", "Enter");
    // The list's arrows and Enter are the list's own: a key on the header is not one of them.
    expect(screen.getAllByRole("row").find((row) => row.getAttribute("aria-selected") === "true")).toHaveTextContent("b");
    expect(list).toBeInTheDocument();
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

describe("the source of an imported host, in the inspector", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ info: INFO, inspectorOpen: true, hostFilter: { kind: "all" }, query: "", hostSources: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useStore.setState({ hostSources: null });
  });

  it("is a link that opens that source in Host Sources", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue([]);
    const imported = host("web-01", null);
    setVault({ hosts: [imported, host("manual", null)], discoveryLabels: { [imported.id]: "Lab cluster" }, discoveryOrigins: { [imported.id]: "s-pve" } });
    renderHosts();
    await act(async () => {});
    fireEvent.mouseDown(screen.getByRole("row", { name: /web-01/ }));
    const link = within(screen.getByRole("complementary")).getByRole("button", { name: "Lab cluster" });
    expect(link).toHaveAttribute("title", "Show source Lab cluster in Host Sources");
    fireEvent.click(link);
    expect(useStore.getState().hostSources).toEqual({ source: "s-pve" });

    // A host added by hand names no source.
    fireEvent.mouseDown(screen.getByRole("row", { name: /manual/ }));
    expect(within(screen.getByRole("complementary")).queryByRole("button", { name: "Lab cluster" })).toBeNull();
  });

  it("is plain text from a core that does not say which source it was", async () => {
    vi.spyOn(api, "sshConfigPreview").mockResolvedValue([]);
    const imported = host("web-01", null);
    setVault({ hosts: [imported], discoveryLabels: { [imported.id]: "Lab cluster" }, discoveryOrigins: undefined });
    renderHosts();
    await act(async () => {});
    fireEvent.mouseDown(screen.getByRole("row", { name: /web-01/ }));
    const inspector = within(screen.getByRole("complementary"));
    expect(inspector.getByText("Lab cluster")).toBeInTheDocument();
    expect(inspector.queryByRole("button", { name: "Lab cluster" })).toBeNull();
  });
});

describe("HostsView: the context menu of a host", () => {
  let overlay: HTMLElement;
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ info: INFO, inspectorOpen: true, sidebarOpen: false, hostFilter: { kind: "all" }, query: "", tabs: [], activeTab: "home", notice: null });
    setVault({ hosts: [host("web-01", null), host("db-primary", null)] });
    // Sheets are put in the window's overlay layer.
    overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  });
  afterEach(() => overlay.remove());

  const rowOf = (label: string) => screen.getAllByRole("row").find((row) => row.getAttribute("data-row") === `h-${label}`) as HTMLElement;
  const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
  const opened = () => useStore.getState().tabs.map((tab) => `${tab.kind}:${tab.kind === "terminal" ? tab.panes[0].hostId : tab.kind === "files" ? tab.hostId : ""}`);

  it("opens on a right click on a row, which it selects, with the inspector's actions", () => {
    renderHosts();
    expect(fireEvent.contextMenu(rowOf("db-primary"), { clientX: 300, clientY: 200 })).toBe(false);
    expect(rowOf("db-primary")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("menu", { name: "db-primary" })).toBeInTheDocument();
    expect(items()).toEqual(["Connect↵", "Open Files", "Edit…", "Duplicate", "Copy Address", "Delete…"]);
    // The inspector shows the same host.
    expect(within(screen.getByRole("complementary")).getByRole("heading", { name: "db-primary" })).toBeInTheDocument();
  });

  it("does what the inspector's buttons do: Connect, Open Files, Edit…", () => {
    renderHosts();
    const inspector = () => within(screen.getByRole("complementary"));

    fireEvent.contextMenu(rowOf("web-01"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    fireEvent.mouseDown(rowOf("web-01"));
    fireEvent.click(inspector().getByRole("button", { name: /^Connect/ }));
    expect(opened()).toEqual(["terminal:h-web-01", "terminal:h-web-01"]);

    act(() => useStore.setState({ tabs: [], activeTab: "home" }));
    fireEvent.contextMenu(rowOf("web-01"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open Files" }));
    expect(opened()).toEqual(["files:h-web-01"]);
    act(() => useStore.setState({ tabs: [], activeTab: "home" }));
    fireEvent.click(inspector().getByRole("button", { name: "Files" }));
    expect(opened()).toEqual(["files:h-web-01"]);

    act(() => useStore.setState({ tabs: [], activeTab: "home" }));
    fireEvent.contextMenu(rowOf("db-primary"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByDisplayValue("db-primary")).toBeInTheDocument();
  });

  it("asks before deleting, as the Delete key does", () => {
    renderHosts();
    fireEvent.contextMenu(rowOf("web-01"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("web-01");
    expect(useStore.getState().vault.hosts).toHaveLength(2);
  });

  it("copies user@address, and says so; says so too when the clipboard is refused", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderHosts();
    fireEvent.contextMenu(rowOf("web-01"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Address" }));
    await settle();
    expect(writeText).toHaveBeenCalledWith("deploy@web-01.example.net");
    expect(useStore.getState().notice?.text).toBe("Address copied.");

    writeText.mockRejectedValueOnce(new Error("no"));
    fireEvent.contextMenu(rowOf("web-01"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Address" }));
    await settle();
    expect(useStore.getState().notice).toMatchObject({ text: "Elti could not write to the clipboard.", tone: "error" });
  });

  it("opens at the selected row with the menu key and with Shift+F10, on the first action", () => {
    renderHosts();
    const list = screen.getByRole("table", { name: "Hosts" });
    // Nothing selected: nothing to open a menu of.
    fireEvent.keyDown(list, { key: "ContextMenu" });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.mouseDown(rowOf("db-primary"));
    list.focus();
    fireEvent.keyDown(list, { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "db-primary" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Connect" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    // The keyboard is back in the list, and nothing was done.
    expect(list).toHaveFocus();
    expect(opened()).toEqual([]);

    fireEvent.keyDown(list, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "db-primary" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(opened()).toEqual(["terminal:h-db-primary"]);
  });

  it("closes on a click elsewhere and opens the columns menu only in the header", () => {
    renderHosts();
    fireEvent.contextMenu(rowOf("web-01"));
    fireEvent.pointerDown(screen.getByRole("complementary"));
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(document.querySelector(".filler")!);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(screen.getAllByRole("columnheader")[0]);
    expect(screen.getByRole("menu", { name: "Columns" })).toBeInTheDocument();
  });

  it("leaves Open Files out for a host that is not reached over SSH", () => {
    setVault({ hosts: [{ ...host("switch", null), transport: { kind: "telnet" } } as Host] });
    renderHosts();
    fireEvent.contextMenu(rowOf("switch"));
    expect(items()).toEqual(["Connect↵", "Edit…", "Duplicate", "Copy Address", "Delete…"]);
  });

  it("shows a very long name whole to a screen reader, and speaks the language", async () => {
    const long = "a-very-long-host-name-".repeat(12);
    setVault({ hosts: [host(long, null)] });
    await i18n.changeLanguage("ru");
    renderHosts();
    fireEvent.contextMenu(rowOf(long));
    expect(screen.getByRole("menu", { name: long })).toBeInTheDocument();
    expect(items()).toEqual(["Подключиться↵", "Открыть файлы", "Изменить…", "Дублировать", "Скопировать адрес", "Удалить…"]);
    await i18n.changeLanguage("en");
  });
});
