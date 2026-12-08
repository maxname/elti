// Several hosts selected at once, what can be done with them, dragging them
// onto a group, and a copy of a host (MAK-160).

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Sidebar, WindowChrome } from "../components/chrome";
import { type AppInfo, type Group, type Host, type HostInput, type Vault, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { cancelRowDrag } from "../lib/rowDrag";
import { useStore } from "../lib/store";
import { HostsView } from "./HostsView";

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const group = (name: string): Group => ({ id: `g-${name}`, name, updatedAt: 0 });

function host(label: string, groupId: string | null = null, tags: string[] = []): Host {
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
  };
}

const FIVE = ["a", "b", "c", "d", "e"].map((name) => host(name));

function setVault(patch: Partial<Vault>) {
  const vault = useStore.getState().vault;
  useStore.setState({ vault: { ...vault, groups: [], hosts: [], ...patch } });
}

function renderHosts() {
  return render(
    <WindowChrome mac>
      <Sidebar />
      <HostsView />
    </WindowChrome>,
  );
}

const settle = () => act(async () => {});
const rowOf = (label: string) => screen.getAllByRole("row").find((row) => row.getAttribute("data-row") === `h-${label}`) as HTMLElement;
const picked = () =>
  screen
    .getAllByRole("row")
    .filter((row) => row.getAttribute("aria-selected") === "true")
    .map((row) => row.getAttribute("data-row")?.slice(2));
const list = () => screen.getByRole("table", { name: "Hosts" });
const inspector = () => within(screen.getByRole("complementary"));
const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const opened = () => useStore.getState().tabs.flatMap((tab) => (tab.kind === "terminal" ? [tab.panes[0].hostId] : []));

/** A press and a release on a row, as a mouse makes them. */
function click(row: HTMLElement, keys: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } = {}) {
  fireEvent.pointerDown(row, { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse", clientX: 300, clientY: 100, ...keys });
  fireEvent.mouseDown(row, keys);
  fireEvent.pointerUp(row, { pointerId: 1, isPrimary: true, clientX: 300, clientY: 100 });
  fireEvent.mouseUp(row, keys);
}

/** Drags from `row` to `place` and lets go there, unless `release` says otherwise. */
function drag(row: HTMLElement, place: Element, release: "drop" | "hold" = "drop") {
  fireEvent.pointerDown(row, { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse", clientX: 300, clientY: 100 });
  fireEvent.mouseDown(row);
  fireEvent.pointerMove(row, { pointerId: 1, clientX: 320, clientY: 110 });
  fireEvent.pointerMove(place, { pointerId: 1, clientX: 40, clientY: 200 });
  if (release === "drop") fireEvent.pointerUp(place, { pointerId: 1, clientX: 40, clientY: 200 });
}

let saved: HostInput[];
let overlay: HTMLElement;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  saved = [];
  useStore.setState({ info: INFO, section: "hosts", inspectorOpen: true, hostFilter: { kind: "all" }, query: "", tabs: [], activeTab: "home", notice: null });
  setVault({ hosts: FIVE });
  overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(api, "sshConfigPreview").mockResolvedValue([]);
  // The vault of the test: a save or a delete changes it, and the reload reads it back.
  vi.spyOn(api, "hostSave").mockImplementation(async (input) => {
    saved.push(input);
    const vault = useStore.getState().vault;
    const before = vault.hosts.find((each) => each.id === input.id);
    const next: Host = { ...(before ?? host(input.label)), id: input.id ?? `h-${input.label}`, label: input.label, groupId: input.groupId, tags: input.tags };
    useStore.setState({ vault: { ...vault, hosts: before ? vault.hosts.map((each) => (each.id === next.id ? next : each)) : [...vault.hosts, next] } });
    return next;
  });
  vi.spyOn(api, "hostDelete").mockImplementation(async (id) => {
    const vault = useStore.getState().vault;
    useStore.setState({ vault: { ...vault, hosts: vault.hosts.filter((each) => each.id !== id) } });
  });
  vi.spyOn(api, "groupSave").mockImplementation(async ({ name }) => {
    const vault = useStore.getState().vault;
    const made = group(name);
    useStore.setState({ vault: { ...vault, groups: [...vault.groups, made] } });
    return made;
  });
  vi.spyOn(useStore.getState(), "refreshVault").mockResolvedValue();
});

afterEach(() => {
  cancelRowDrag();
  overlay.remove();
  vi.restoreAllMocks();
});

describe("HostsView: several hosts selected", () => {
  it("takes a range with Shift, and one row more or less with Cmd", () => {
    renderHosts();
    click(rowOf("b"));
    click(rowOf("d"), { shiftKey: true });
    expect(picked()).toEqual(["b", "c", "d"]);
    // The range turns round where it started.
    click(rowOf("a"), { shiftKey: true });
    expect(picked()).toEqual(["a", "b"]);

    click(rowOf("e"), { metaKey: true });
    expect(picked()).toEqual(["a", "b", "e"]);
    click(rowOf("a"), { metaKey: true });
    expect(picked()).toEqual(["b", "e"]);
    // Ctrl is the right button on a Mac, not a way to add a row.
    click(rowOf("c"), { ctrlKey: true });
    expect(picked()).toEqual(["c"]);
  });

  it("adds a row with Ctrl on Windows and Linux", () => {
    useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, os: "windows" } } });
    renderHosts();
    click(rowOf("a"));
    click(rowOf("c"), { ctrlKey: true });
    expect(picked()).toEqual(["a", "c"]);
  });

  it("a plain click on one of several selected rows chooses it alone", () => {
    setVault({ hosts: FIVE, groups: [group("Production")] });
    renderHosts();
    click(rowOf("b"));
    click(rowOf("d"), { shiftKey: true });
    click(rowOf("c"));
    expect(picked()).toEqual(["c"]);
  });

  it("grows and shrinks from the keyboard with Shift and the arrows, takes all with Cmd+A, and Esc leaves one", () => {
    renderHosts();
    click(rowOf("b"));
    fireEvent.keyDown(list(), { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(list(), { key: "ArrowDown", shiftKey: true });
    expect(picked()).toEqual(["b", "c", "d"]);
    fireEvent.keyDown(list(), { key: "ArrowUp", shiftKey: true });
    expect(picked()).toEqual(["b", "c"]);
    fireEvent.keyDown(list(), { key: "End", shiftKey: true });
    expect(picked()).toEqual(["b", "c", "d", "e"]);

    fireEvent.keyDown(list(), { key: "a", metaKey: true });
    expect(picked()).toEqual(["a", "b", "c", "d", "e"]);
    expect(screen.getByText("5 of 5 selected")).toBeInTheDocument();

    fireEvent.keyDown(list(), { key: "Escape" });
    expect(picked()).toEqual(["e"]);
    // A plain arrow is one row again.
    fireEvent.keyDown(list(), { key: "ArrowUp" });
    expect(picked()).toEqual(["d"]);
  });

  it("forgets the rows a search filters away", () => {
    renderHosts();
    fireEvent.keyDown(list(), { key: "a", metaKey: true });
    act(() => useStore.setState({ query: "b" }));
    expect(picked()).toEqual(["b"]);
    act(() => useStore.setState({ query: "" }));
    expect(picked()).toEqual(["b"]);
  });

  it("shows in the inspector what can be done with them all, and which they are", () => {
    setVault({ hosts: Array.from({ length: 14 }, (_, index) => host(`n${String(index).padStart(2, "0")}`)) });
    renderHosts();
    fireEvent.keyDown(list(), { key: "a", metaKey: true });
    expect(inspector().getByRole("heading", { name: "14 hosts selected" })).toBeInTheDocument();
    expect(inspector().getAllByRole("button").map((button) => button.textContent)).toEqual(["Connect to All↵", "Move to Group…", "Tags…", "Delete…"]);
    expect(inspector().getByText("n09")).toBeInTheDocument();
    expect(inspector().queryByText("n10")).toBeNull();
    expect(inspector().getByText("and 4 more")).toBeInTheDocument();
  });

  it("opens the menu of them all on a right click on one of them, and of one row on a row outside", () => {
    renderHosts();
    click(rowOf("a"));
    click(rowOf("c"), { shiftKey: true });
    fireEvent.contextMenu(rowOf("b"), { clientX: 300, clientY: 100 });
    expect(picked()).toEqual(["a", "b", "c"]);
    expect(screen.getByRole("menu", { name: "3 hosts" })).toBeInTheDocument();
    expect(items()).toEqual(["Connect to All↵", "Move to Group…", "Tags…", "Delete…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    fireEvent.contextMenu(rowOf("e"), { clientX: 300, clientY: 100 });
    expect(picked()).toEqual(["e"]);
    expect(screen.getByRole("menu", { name: "e" })).toBeInTheDocument();
  });

  it("opens the same menu with the menu key", () => {
    renderHosts();
    click(rowOf("a"));
    click(rowOf("b"), { shiftKey: true });
    fireEvent.keyDown(list(), { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "2 hosts" })).toBeInTheDocument();
  });
});

describe("HostsView: what is done with several hosts", () => {
  const pickThree = () => {
    click(rowOf("a"));
    click(rowOf("c"), { shiftKey: true });
  };

  it("connects to a few at once, with Enter too", () => {
    renderHosts();
    pickThree();
    fireEvent.click(inspector().getByRole("button", { name: /^Connect to All/ }));
    expect(opened()).toEqual(["h-a", "h-b", "h-c"]);
    act(() => useStore.setState({ tabs: [], activeTab: "home" }));
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(opened()).toEqual(["h-a", "h-b", "h-c"]);
  });

  it("asks before opening more than five sessions, and Cancel opens none", () => {
    setVault({ hosts: Array.from({ length: 6 }, (_, index) => host(`n${index}`)) });
    renderHosts();
    fireEvent.keyDown(list(), { key: "a", metaKey: true });
    fireEvent.keyDown(list(), { key: "Enter" });
    let sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("Connect to 6 hosts?");
    expect(opened()).toEqual([]);
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opened()).toEqual([]);

    fireEvent.contextMenu(rowOf("n2"), { clientX: 300, clientY: 100 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Connect to All" }));
    sheet = screen.getByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: /^Connect/ }));
    expect(opened()).toHaveLength(6);
  });

  it("does not connect to more than twenty, and says why", () => {
    setVault({ hosts: Array.from({ length: 21 }, (_, index) => host(`n${index}`)) });
    renderHosts();
    fireEvent.keyDown(list(), { key: "a", metaKey: true });
    expect(inspector().getByRole("button", { name: /^Connect to All/ })).toBeDisabled();
    expect(inspector().getByText("Elti opens at most 20 sessions at once. Select fewer hosts.")).toBeInTheDocument();
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opened()).toEqual([]);
    fireEvent.contextMenu(rowOf("n2"), { clientX: 300, clientY: 100 });
    expect(screen.getByRole("menuitem", { name: "Connect to All (up to 20)" })).toHaveAttribute("aria-disabled", "true");
  });

  it("moves them to a group chosen in a sheet", async () => {
    setVault({ hosts: FIVE, groups: [group("Production"), group("Lab")] });
    renderHosts();
    pickThree();
    fireEvent.click(inspector().getByRole("button", { name: "Move to Group…" }));
    const sheet = screen.getByRole("dialog", { name: "Move 3 Hosts to a Group" });
    fireEvent.change(within(sheet).getByRole("combobox"), { target: { value: "g-Lab" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /^Move/ }));
    await settle();
    expect(saved.map((input) => [input.id, input.groupId])).toEqual([["h-a", "g-Lab"], ["h-b", "g-Lab"], ["h-c", "g-Lab"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useStore.getState().notice?.text).toBe("3 hosts moved to “Lab”.");
    // They are still the selection.
    expect(picked()).toEqual(["a", "b", "c"]);
  });

  it("moves them to a group made on the way, and keeps the sheet when the name is refused", async () => {
    renderHosts();
    pickThree();
    fireEvent.contextMenu(rowOf("b"), { clientX: 300, clientY: 100 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to Group…" }));
    const sheet = screen.getByRole("dialog");
    // With no groups yet, a new one is what the sheet offers.
    const name = within(sheet).getByRole("textbox", { name: "Name of the new group" });
    expect(within(sheet).getByRole("button", { name: /^Move/ })).toBeDisabled();
    fireEvent.change(name, { target: { value: "Edge" } });

    vi.mocked(api.groupSave).mockRejectedValueOnce({ code: "vaultLocked", message: "the vault is locked", params: {} });
    fireEvent.click(within(sheet).getByRole("button", { name: /^Move/ }));
    await settle();
    expect(within(sheet).getByRole("alert")).toBeInTheDocument();
    expect(saved).toEqual([]);

    fireEvent.click(within(sheet).getByRole("button", { name: /^Move/ }));
    await settle();
    expect(saved.map((input) => input.groupId)).toEqual(["g-Edge", "g-Edge", "g-Edge"]);
  });

  it("adds and removes tags on them", async () => {
    setVault({ hosts: [host("a", null, ["prod"]), host("b", null, ["prod", "eu"]), host("c")] });
    renderHosts();
    pickThree();
    fireEvent.click(inspector().getByRole("button", { name: "Tags…" }));
    const sheet = screen.getByRole("dialog", { name: "Tags of 3 Hosts" });
    expect(within(sheet).getByRole("button", { name: /^Apply/ })).toBeDisabled();
    // The tags they carry, the most used first, with how many carry each.
    expect(within(sheet).getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual(["prod on 2 of 3", "eu on 1 of 3"]);
    fireEvent.change(within(sheet).getByRole("textbox", { name: "Add" }), { target: { value: "web, edge" } });
    fireEvent.click(within(sheet).getByRole("checkbox", { name: /^eu/ }));
    fireEvent.click(within(sheet).getByRole("button", { name: /^Apply/ }));
    await settle();
    expect(saved.map((input) => [input.id, input.tags])).toEqual([
      ["h-a", ["prod", "web", "edge"]],
      ["h-b", ["prod", "web", "edge"]],
      ["h-c", ["web", "edge"]],
    ]);
    expect(useStore.getState().notice?.text).toBe("Tags changed on 3 hosts.");
  });

  it("deletes them after one question that says how many, with the Delete key too", async () => {
    renderHosts();
    pickThree();
    fireEvent.keyDown(list(), { key: "Delete" });
    let sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("Delete 3 hosts?");
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));
    expect(api.hostDelete).not.toHaveBeenCalled();

    fireEvent.click(inspector().getByRole("button", { name: "Delete…" }));
    sheet = screen.getByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Delete 3 Hosts" }));
    await settle();
    expect(vi.mocked(api.hostDelete).mock.calls.map(([id]) => id)).toEqual(["h-a", "h-b", "h-c"]);
    expect(useStore.getState().vault.hosts.map((each) => each.label)).toEqual(["d", "e"]);
    expect(picked()).toEqual([]);
    expect(useStore.getState().notice?.text).toBe("3 hosts deleted.");
  });

  it("speaks Russian with the right number", async () => {
    await i18n.changeLanguage("ru");
    renderHosts();
    pickThree();
    expect(inspector().getByRole("heading", { name: "Выбрано 3 хоста" })).toBeInTheDocument();
    fireEvent.click(inspector().getByRole("button", { name: "Удалить…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Удалить 3 хоста?");
    await i18n.changeLanguage("en");
  });
});

describe("HostsView: hosts dragged onto a group", () => {
  const sideItem = (name: string) => within(screen.getByRole("navigation")).getByRole("button", { name: new RegExp(`^${name}`) });

  beforeEach(() => setVault({ hosts: [host("a", "g-Production"), ...FIVE.slice(1)], groups: [group("Production"), group("Lab")] }));

  it("moves the one dragged to the group of the sidebar it is dropped on", async () => {
    renderHosts();
    drag(rowOf("b"), sideItem("Lab"), "hold");
    expect(document.querySelector(".drag-ghost")).toHaveTextContent("b");
    expect(sideItem("Lab")).toHaveAttribute("data-drop-over");
    fireEvent.pointerUp(sideItem("Lab"), { pointerId: 1 });
    await settle();
    expect(saved.map((input) => [input.id, input.groupId])).toEqual([["h-b", "g-Lab"]]);
    expect(useStore.getState().notice?.text).toBe("1 host moved to “Lab”.");
    // Dropping is not a click on the group: the list is not narrowed to it.
    expect(useStore.getState().hostFilter).toEqual({ kind: "all" });
  });

  it("moves all the selected when one of them is dragged, and they stay selected", async () => {
    renderHosts();
    click(rowOf("b"));
    click(rowOf("d"), { shiftKey: true });
    drag(rowOf("c"), sideItem("Production"), "hold");
    expect(document.querySelector(".drag-ghost")).toHaveTextContent("3 hosts");
    expect(picked()).toEqual(["b", "c", "d"]);
    fireEvent.pointerUp(sideItem("Production"), { pointerId: 1 });
    await settle();
    expect(saved.map((input) => [input.id, input.groupId])).toEqual([["h-b", "g-Production"], ["h-c", "g-Production"], ["h-d", "g-Production"]]);
    expect(picked()).toEqual(["b", "c", "d"]);
  });

  it("drags a row outside the selection alone", async () => {
    renderHosts();
    click(rowOf("b"));
    click(rowOf("c"), { shiftKey: true });
    drag(rowOf("e"), sideItem("Lab"));
    await settle();
    expect(saved.map((input) => input.id)).toEqual(["h-e"]);
  });

  it("drops on a group's row in the list, and on Ungrouped to take hosts out of their group", async () => {
    renderHosts();
    const groupRow = (name: string) => screen.getAllByRole("row").find((row) => row.classList.contains("gr") && row.textContent?.startsWith(name)) as HTMLElement;
    drag(rowOf("b"), groupRow("Lab"));
    await settle();
    expect(saved.map((input) => [input.id, input.groupId])).toEqual([["h-b", "g-Lab"]]);

    saved = [];
    drag(rowOf("a"), groupRow("Ungrouped"));
    await settle();
    expect(saved.map((input) => [input.id, input.groupId])).toEqual([["h-a", null]]);
    expect(useStore.getState().notice?.text).toBe("1 host taken out of its group.");
  });

  it("does not ring the group the hosts are in already, and a drop there changes nothing", async () => {
    renderHosts();
    drag(rowOf("a"), sideItem("Production"), "hold");
    expect(sideItem("Production")).not.toHaveAttribute("data-drop-over");
    fireEvent.pointerUp(sideItem("Production"), { pointerId: 1 });
    await settle();
    expect(saved).toEqual([]);
  });

  it("changes nothing when cancelled with Esc or dropped where nothing takes it", async () => {
    renderHosts();
    drag(rowOf("b"), sideItem("Lab"), "hold");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(document.querySelector(".drag-ghost")).toBeNull();
    fireEvent.pointerUp(sideItem("Lab"), { pointerId: 1 });

    drag(rowOf("b"), screen.getByRole("complementary"));
    drag(rowOf("b"), sideItem("All Hosts"));
    await settle();
    expect(saved).toEqual([]);
    expect(useStore.getState().notice).toBeNull();
  });

  it("says how far it got when the vault refuses one of them", async () => {
    renderHosts();
    click(rowOf("b"));
    click(rowOf("d"), { shiftKey: true });
    vi.mocked(api.hostSave)
      .mockImplementationOnce(async (input) => host(input.label))
      .mockRejectedValueOnce({ code: "vaultLocked", message: "the vault is locked", params: {} });
    drag(rowOf("c"), sideItem("Lab"));
    await settle();
    expect(useStore.getState().notice).toMatchObject({ tone: "error" });
    expect(useStore.getState().notice?.text).toMatch(/^Changed 1 of 3 hosts\. /);
  });

  it("has nothing to drag onto while there are no groups", () => {
    setVault({ hosts: FIVE });
    renderHosts();
    drag(rowOf("b"), screen.getByRole("complementary"), "hold");
    expect(document.querySelector(".drag-ghost")).toBeNull();
  });
});

describe("the sidebar: a new group", () => {
  it("is made with the + by Groups, there even before the first group", async () => {
    renderHosts();
    const nav = within(screen.getByRole("navigation"));
    fireEvent.click(nav.getByRole("button", { name: "New Group" }));
    const sheet = screen.getByRole("dialog", { name: "New Group" });
    fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "  Edge " } });
    fireEvent.click(within(sheet).getByRole("button", { name: /^Create/ }));
    await settle();
    expect(api.groupSave).toHaveBeenCalledWith({ name: "Edge" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(nav.getByRole("button", { name: /^Edge/ })).toBeInTheDocument();
  });

  it("is not offered with no hosts and no groups", () => {
    setVault({});
    renderHosts();
    expect(within(screen.getByRole("navigation")).queryByRole("button", { name: "New Group" })).toBeNull();
  });
});

describe("HostsView: a copy of a host", () => {
  it("is made from the menu, named after the host, and selected", async () => {
    setVault({ hosts: [{ ...host("db"), hasPassword: true }, host("web")] });
    renderHosts();
    fireEvent.contextMenu(rowOf("db"), { clientX: 300, clientY: 100 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await settle();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ label: "db copy", address: "db.example.net", password: { action: "clear" }, agentAccess: false });
    expect(saved[0].id).toBeUndefined();
    expect(picked()).toEqual(["db copy"]);
    expect(useStore.getState().notice?.text).toBe("“db copy” added. The password was not copied.");
  });
});
