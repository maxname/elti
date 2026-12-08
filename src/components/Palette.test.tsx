// The command palette: which letters match, the order of its groups, and
// what Return and Cmd+Return do. Running a snippet from it is tested with the
// run path, in src/lib/snippetRun.test.tsx.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, type ForwardStatus, type Host, type PortForward, type Snippet, type Vault, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { dockerList, macList } from "../test/environments";
import { HOME, useStore } from "../lib/store";
import { WindowChrome } from "./chrome";
import { Palette, fuzzy } from "./Palette";

const MAC: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};
const LINUX: AppInfo = { ...MAC, capabilities: { ...MAC.capabilities, os: "linux" } };

function host(label: string, address: string, lastConnectedAt: number | null = null, patch: Partial<Host> = {}): Host {
  return {
    id: `h-${label}`,
    label,
    address,
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color: null,
    agentAccess: false,
    lastConnectedAt,
    updatedAt: 0,
    ...patch,
  };
}

function forward(label: string, hostId: string, patch: Partial<PortForward> = {}): PortForward {
  return {
    id: `f-${label}`,
    label,
    hostId,
    kind: "local",
    bindAddress: "127.0.0.1",
    bindPort: 5432,
    destHost: "localhost",
    destPort: 5432,
    startOnLaunch: false,
    updatedAt: 0,
    ...patch,
  };
}

const SNIPPET: Snippet = {
  id: "s-disk",
  name: "Disk usage",
  script: "df -h /\ndu -sh *",
  runsOn: "currentTerminal",
  hostIds: [],
  askBeforeRunning: false,
  lastRunAt: null,
  lastRunHostIds: [],
  updatedAt: 0,
};

const BASTION = host("bastion", "bastion.example.net", 100);
const DB = host("db-primary", "10.0.4.12", 300, { jumpHostId: "h-bastion" });
const WEB = host("web-01", "10.0.4.21", 200);
const PG = forward("Postgres on db-primary", "h-db-primary");
const GRAFANA = forward("Grafana", "h-web-01", { bindPort: 3000, destPort: 3000 });
const SOCKS = forward("SOCKS through bastion", "h-bastion", { kind: "dynamic", bindPort: 1080 });

const vault = (patch: Partial<Vault> = {}): Vault => ({
  groups: [],
  hosts: [BASTION, DB, WEB],
  keys: [],
  snippets: [SNIPPET],
  forwards: [PG, GRAFANA, SOCKS],
  knownHosts: [],
  ...patch,
});

const initial = useStore.getState();

beforeEach(() => {
  // jsdom lays nothing out, so it has no scrolling; the palette keeps its selected row in sight.
  Element.prototype.scrollIntoView ??= () => {};
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  useStore.setState({
    info: MAC,
    vault: vault(),
    tabs: [],
    activeTab: HOME,
    section: "hosts",
    forwardStatus: { [GRAFANA.id]: { state: "active" } as ForwardStatus },
    paletteOpen: false,
    notice: null,
  });
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  useStore.setState({ tabs: [], activeTab: initial.activeTab, paletteOpen: false, forwardStatus: {}, notice: null, info: null, environments: null });
});

function renderPalette(query = "") {
  render(
    <WindowChrome mac>
      <Palette />
    </WindowChrome>,
  );
  act(() => useStore.getState().setPaletteOpen(true));
  const field = screen.getByRole("combobox");
  if (query) fireEvent.change(field, { target: { value: query } });
  return field;
}

/** The rows as listed, by title. */
const rows = () => screen.queryAllByRole("option").map((row) => row.children[1].textContent);
/** The group headings, in order. */
const groups = () =>
  [...screen.getByRole("listbox").querySelectorAll("div.font-semibold")].map((heading) => heading.textContent);
const selected = () => screen.getAllByRole("option").find((row) => row.getAttribute("aria-selected") === "true")!;

/** An open session on `on`, in front. */
function openSession(on: Host) {
  const store = useStore.getState();
  store.openTerminal(on);
  const id = useStore.getState().tabs.at(-1)!.id;
  store.updateTerminal(id, { status: "open" });
  return id;
}

describe("fuzzy", () => {
  it("finds the letters in order, anywhere in the text, whatever their case", () => {
    expect(fuzzy("dbp", "db-primary")?.marks).toEqual([0, 1, 3]);
    expect(fuzzy("DBP", "db-primary")?.marks).toEqual([0, 1, 3]);
    expect(fuzzy("pd", "db-primary")).toBeNull();
    expect(fuzzy("dbx", "db-primary")).toBeNull();
  });

  it("leaves out spaces in the query, and matches everything with an empty one", () => {
    expect(fuzzy("db p", "db-primary")?.marks).toEqual([0, 1, 3]);
    expect(fuzzy("   ", "db-primary")).toEqual({ score: 0, marks: [] });
  });

  it("prefers letters that run together, and those at the start of a word", () => {
    const run = fuzzy("web", "web-01")!.score;
    const strewn = fuzzy("web", "wide-east-box")!.score;
    expect(run).toBeGreaterThan(strewn);
    const wordStart = fuzzy("p", "db-primary")!.score;
    const inside = fuzzy("p", "dbxprimary")!.score;
    expect(wordStart).toBeGreaterThan(inside);
  });

  it("prefers the shorter of two texts that match alike", () => {
    expect(fuzzy("web", "web")!.score).toBeGreaterThan(fuzzy("web", "web-01-frankfurt-production")!.score);
  });

  it("copes with a very long text, and a query longer than it", () => {
    const long = `${"x".repeat(5000)}db`;
    expect(fuzzy("db", long)?.marks).toEqual([5000, 5001]);
    expect(fuzzy("db-primary-and-more", "db-primary")).toBeNull();
  });
});

describe("the palette before anything is typed", () => {
  it("lists hosts, port forwarding and commands, in that order, without snippets when no session is in front", () => {
    renderPalette();
    expect(groups()).toEqual(["Hosts", "Port Forwarding", "Commands"]);
  });

  it("offers snippets after hosts when a session is in front", () => {
    openSession(WEB);
    renderPalette();
    expect(groups()).toEqual(["Hosts", "Snippets", "Port Forwarding", "Commands"]);
    expect(rows()).toContain("Disk usage");
  });

  it("puts the host connected to last first, the running tunnels first, and only a few commands", () => {
    renderPalette();
    const all = rows();
    expect(all.slice(0, 3)).toEqual(["db-primary", "web-01", "bastion"]);
    expect(all.slice(3, 6)).toEqual(["Grafana", "Postgres on db-primary", "SOCKS through bastion"]);
    expect(all.slice(6)).toHaveLength(4);
    expect(screen.getByText("10 results")).toBeInTheDocument();
  });

  it("selects the first row, and says what Return and Cmd+Return do with it", () => {
    renderPalette();
    expect(selected()).toHaveTextContent("db-primary");
    // A host behind a jump host says so.
    expect(selected()).toHaveTextContent("deploy@10.0.4.12 via bastion");
    const foot = screen.getByRole("dialog").lastElementChild!;
    expect(foot).toHaveTextContent("Connect");
    expect(foot).toHaveTextContent("⌘↵Files");
  });

  it("shows at most eight hosts, so that one long list does not bury the rest", () => {
    const many = Array.from({ length: 30 }, (_, i) => host(`node-${String(i).padStart(2, "0")}`, `10.1.0.${i}`, i));
    useStore.setState({ vault: vault({ hosts: many }) });
    renderPalette();
    expect(rows().filter((title) => title?.startsWith("node-"))).toHaveLength(8);
    expect(groups()).toEqual(["Hosts", "Port Forwarding", "Commands"]);
  });

  it("lists only commands for an empty vault", () => {
    useStore.setState({ vault: vault({ hosts: [], snippets: [], forwards: [] }) });
    renderPalette();
    expect(groups()).toEqual(["Commands"]);
  });

  it("has Host Sources among its commands, and Return opens it", async () => {
    const field = renderPalette("host sources");
    expect(rows()[0]).toBe("Host Sources…");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(useStore.getState().hostSources).toEqual({}));
    expect(useStore.getState().paletteOpen).toBe(false);
    act(() => useStore.getState().closeHostSources());
  });

  it("leaves out what this computer cannot do", () => {
    useStore.setState({ info: { ...MAC, capabilities: { ...MAC.capabilities, localTerminal: false, sshConfigImport: false } } });
    renderPalette("new local");
    expect(rows()).not.toContain("New Local Terminal");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "import" } });
    expect(rows()).not.toContain("Import from ~/.ssh/config…");
  });

  it("offers Clear the Terminal only with a session in front", () => {
    renderPalette("clear");
    expect(rows()).not.toContain("Clear the Terminal");
    act(() => useStore.getState().setPaletteOpen(false));
    openSession(WEB);
    act(() => useStore.getState().setPaletteOpen(true));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "clear" } });
    expect(rows()).toContain("Clear the Terminal");
  });
});

describe("the palette as letters are typed", () => {
  it("matches the letters of a title in order, and marks them", () => {
    renderPalette("dbp");
    expect(rows()[0]).toBe("db-primary");
    const marked = [...selected().querySelectorAll(".underline")].map((letter) => letter.textContent);
    expect(marked).toEqual(["d", "b", "p"]);
  });

  it("puts the group with the best match first, so that Return runs it", () => {
    renderPalette("go keys");
    expect(groups()[0]).toBe("Commands");
    expect(selected()).toHaveTextContent("Go to Keys");
  });

  it("finds a host by its address as typed, but not by letters strewn over it", () => {
    renderPalette("10.0.4.21");
    expect(rows()).toEqual(["web-01"]);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1042" } });
    expect(rows()).not.toContain("web-01");
  });

  it("finds a snippet by the first line of its script", () => {
    openSession(WEB);
    renderPalette("df -h");
    expect(rows()).toEqual(["Disk usage"]);
    expect(selected()).toHaveTextContent("df -h /");
    expect(selected()).not.toHaveTextContent("du -sh");
  });

  it("says when nothing matches, and Return then does nothing", () => {
    const field = renderPalette("zzzz");
    expect(screen.getByText("Nothing matches “zzzz”.")).toBeInTheDocument();
    expect(screen.getByText("0 results")).toBeInTheDocument();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(useStore.getState().paletteOpen).toBe(true);
    expect(useStore.getState().tabs).toEqual([]);
  });

  it("starts from the top again with each new query", () => {
    const field = renderPalette();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(selected()).toHaveTextContent("bastion");
    fireEvent.change(field, { target: { value: "web" } });
    expect(selected()).toHaveTextContent("web-01");
  });

  it("copes with a very long query", () => {
    renderPalette("x".repeat(2000));
    expect(rows()).toEqual([]);
  });
});

describe("the keys of the palette", () => {
  it("connects to the selected host on Return, and closes", () => {
    const field = renderPalette("web");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useStore.getState().paletteOpen).toBe(false);
    const [tab] = useStore.getState().tabs;
    expect(tab.kind).toBe("terminal");
    expect(tab.kind === "terminal" && tab.panes[0].hostId).toBe("h-web-01");
    expect(useStore.getState().activeTab).toBe(tab.id);
  });

  it("opens the host's files on Cmd+Return on a Mac", () => {
    const field = renderPalette("web");
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    const [tab] = useStore.getState().tabs;
    expect(tab).toMatchObject({ kind: "files", hostId: "h-web-01" });
  });

  it("takes Ctrl+Return for it elsewhere, and Cmd there is plain Return", () => {
    useStore.setState({ info: LINUX });
    let field = renderPalette("web");
    expect(screen.getByRole("dialog").lastElementChild).toHaveTextContent("Ctrl+↵Files");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(useStore.getState().tabs[0]).toMatchObject({ kind: "files" });

    useStore.setState({ tabs: [] });
    act(() => useStore.getState().setPaletteOpen(true));
    field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "web" } });
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(useStore.getState().tabs[0]).toMatchObject({ kind: "terminal" });
  });

  it("does nothing on Cmd+Return for a row without a second action", () => {
    const field = renderPalette("go keys");
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(useStore.getState().paletteOpen).toBe(true);
    expect(useStore.getState().section).toBe("hosts");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useStore.getState().section).toBe("keys");
  });

  it("moves with the arrows, round from the last row to the first and back", () => {
    const field = renderPalette("o");
    const count = rows().length;
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(selected()).toBe(screen.getAllByRole("option")[count - 1]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(selected()).toBe(screen.getAllByRole("option")[0]);
    expect(field).toHaveAttribute("aria-activedescendant", selected().id);
  });

  it("runs a row that is clicked, and the pointer selects as it moves", () => {
    renderPalette();
    const bastion = screen.getAllByRole("option").find((row) => row.textContent?.includes("bastion.example.net"))!;
    fireEvent.mouseMove(bastion);
    expect(selected()).toBe(bastion);
    fireEvent.click(bastion);
    expect(useStore.getState().tabs[0]).toMatchObject({ kind: "terminal" });
  });

  it("closes on Escape, and the keyboard goes back where it was", () => {
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const field = renderPalette("web");
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(useStore.getState().paletteOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(before).toHaveFocus();
    expect(useStore.getState().tabs).toEqual([]);
    before.remove();
  });

  it("closes when clicked outside, and not when clicked inside", () => {
    renderPalette();
    fireEvent.mouseDown(screen.getByRole("combobox"));
    expect(useStore.getState().paletteOpen).toBe(true);
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(useStore.getState().paletteOpen).toBe(false);
  });
});

describe("tunnels from the palette", () => {
  it("starts a stopped rule, stops a running one, and tries a failed one again", async () => {
    const start = vi.spyOn(api, "forwardStart").mockResolvedValue(undefined);
    const stop = vi.spyOn(api, "forwardStop").mockResolvedValue(undefined);
    useStore.setState({
      forwardStatus: {
        [GRAFANA.id]: { state: "active" } as ForwardStatus,
        [SOCKS.id]: { state: "failed" } as ForwardStatus,
      },
    });

    let field = renderPalette("postgres");
    expect(selected()).toHaveTextContent("127.0.0.1:5432 → db-primary → localhost:5432");
    expect(screen.getByRole("dialog").lastElementChild).toHaveTextContent("↵Start");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(start).toHaveBeenCalledWith(PG.id);

    act(() => useStore.getState().setPaletteOpen(true));
    field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "grafana" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(stop).toHaveBeenCalledWith(GRAFANA.id);

    act(() => useStore.getState().setPaletteOpen(true));
    field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "socks" } });
    // A dynamic rule has no far end.
    expect(selected()).toHaveTextContent("127.0.0.1:1080 → bastion");
    expect(screen.getByRole("dialog").lastElementChild).toHaveTextContent("↵Try Again");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(start).toHaveBeenCalledWith(SOCKS.id);
  });

  it("names a rule's host as deleted when it is gone", () => {
    useStore.setState({ vault: vault({ forwards: [forward("Orphan", "h-gone")] }) });
    renderPalette("orphan");
    expect(selected()).toHaveTextContent("127.0.0.1:5432 → deleted host → localhost:5432");
  });

  it("says so when a rule will not start, and Try Again starts it again", async () => {
    const start = vi
      .spyOn(api, "forwardStart")
      .mockRejectedValueOnce({ code: "portInUse", args: { port: "5432" }, message: "address in use" })
      .mockResolvedValue(undefined);
    const field = renderPalette("postgres");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(useStore.getState().notice).not.toBeNull());
    act(() => useStore.getState().notice?.action?.run());
    expect(start).toHaveBeenCalledTimes(2);
  });
});

describe("the palette in Russian", () => {
  it("names its groups and counts its results in Russian", () => {
    applyLanguageSetting("ru");
    renderPalette();
    expect(groups()).toEqual(["Хосты", "Проброс портов", "Команды"]);
    expect(screen.getByText("10 результатов")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "web" } });
    expect(screen.getByText(/^\d+ результат/)).toBeInTheDocument();
    expect(within(screen.getByRole("dialog").lastElementChild as HTMLElement).getByText("Подключиться")).toBeInTheDocument();
  });
});

describe("environments in the palette", () => {
  beforeEach(() => {
    useStore.setState({ info: { ...MAC, capabilities: { ...MAC.capabilities, environments: true } }, environments: macList() });
  });

  it("lists the profiles after the hosts, the one opened last first, and names the default in New Local Terminal", () => {
    renderPalette();
    expect(groups()).toEqual(["Hosts", "Environments", "Port Forwarding", "Commands"]);
    expect(rows().slice(3, 7)).toEqual(["api dev", "zsh", "bash", "fish"]);
    const api = screen.getAllByRole("option")[3];
    expect(api).toHaveTextContent("/bin/zsh -l -c 'make dev' in ~/code/api");
    expect(screen.getByRole("option", { name: /New Local Terminal/ })).toHaveTextContent("zsh · ⌘T");
  });

  it("finds a profile by its name, opens it in a tab on Return, and in a split on Cmd+Return", () => {
    const field = renderPalette("fish");
    expect(selected()).toHaveTextContent("fish");
    expect(selected()).toHaveTextContent("Split Right");
    fireEvent.keyDown(field, { key: "Enter" });
    const tab = useStore.getState().tabs.at(-1)!;
    expect(tab.kind === "terminal" && tab.panes[0].profileId).toBe("p-fish");

    // Beside the terminal now in front.
    act(() => useStore.getState().setPaletteOpen(true));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "bash" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", metaKey: true });
    const split = useStore.getState().tabs.at(-1)!;
    expect(useStore.getState().tabs).toHaveLength(1);
    expect(split.kind === "terminal" && split.panes.map((pane) => pane.profileId)).toEqual(["p-fish", "p-bash"]);
  });

  it("leaves out the hidden ones and those not offered", () => {
    const list = macList();
    list.profiles[1].hidden = true;
    list.profiles[2].inMenu = false;
    useStore.setState({ environments: list });
    renderPalette();
    expect(rows()).not.toContain("bash");
    expect(rows()).not.toContain("fish");
    expect(rows()).toContain("zsh");
  });

  it("offers the running containers, with their shell, image and engine", () => {
    useStore.setState({ environments: dockerList() });
    renderPalette("postgres");
    expect(selected()).toHaveTextContent("postgres-16");
    expect(selected()).toHaveTextContent("sh in postgres:16-alpine · Docker Desktop");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "migrate" } });
    expect(rows()).not.toContain("migrate");
  });

  it("goes to Environments", () => {
    const field = renderPalette("go env");
    expect(selected()).toHaveTextContent("Go to Environments");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useStore.getState().section).toBe("environments");
  });
});


describe("quick SSH", () => {
  it("puts a quick connection above the matching saved host and opens it on Enter", () => {
    const field = renderPalette("deploy@10.0.4.12");
    expect(rows().slice(0, 2)).toEqual(["Connect to deploy@10.0.4.12", "db-primary"]);
    expect(selected()).toHaveTextContent("Connect to deploy@10.0.4.12");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useStore.getState().tabs).toEqual([
      expect.objectContaining({
        panes: [expect.objectContaining({
          hostId: null,
          quickTarget: { address: "10.0.4.12", port: 22, username: "deploy" },
        })],
      }),
    ]);
    expect(useStore.getState().vault.hosts).toContain(DB);
  });

  it("offers a pasted ssh command and closes on Escape without opening a session", () => {
    const field = renderPalette("ssh deploy@host -p 2222");
    expect(selected()).toHaveTextContent("Connect to deploy@host:2222");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(useStore.getState().paletteOpen).toBe(false);
    expect(useStore.getState().tabs).toHaveLength(0);
  });

  it("offers no quick connection for a malformed target", () => {
    renderPalette("deploy@host:65536");
    expect(rows()).toEqual([]);
  });
});
