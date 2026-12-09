// Containers in Environments: their table, each engine's group with what to
// do when it does not answer, the inspector of a container, and the sheet of
// a profile that opens a shell in one.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Sidebar, WindowChrome } from "../components/chrome";
import { type AppInfo, type EnvironmentList, type ProfileInput, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { type EnvironmentFilter, useStore } from "../lib/store";
import { SAVED_HOSTS, dockerList, engine, hostsList } from "../test/environments";
import { clickHeader, pressHeader, sortState } from "../test/sorting";
import { EnvironmentsView } from "./EnvironmentsView";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const info: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true, environments: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const initial = useStore.getState();
const settle = () => act(async () => {});
let list: EnvironmentList;

function show(filter: EnvironmentFilter = "container", withSidebar = false) {
  useStore.setState({ section: "environments", environmentFilter: filter });
  return render(
    <WindowChrome mac>
      {withSidebar && <Sidebar />}
      <EnvironmentsView />
    </WindowChrome>,
  );
}

function rows(table = "All Containers"): string[] {
  return within(screen.getByRole("table", { name: table }))
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.textContent?.startsWith(name) && r.getAttribute("aria-selected") !== null)!;
const inspector = () => screen.getByRole("complementary");

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useStore.setState(initial, true);
  useStore.setState({ info, inspectorOpen: true, sidebarOpen: true });
  list = dockerList();
  vi.spyOn(api, "environments").mockImplementation(async () => list);
  vi.spyOn(api, "profileSave").mockResolvedValue("p-new");
  vi.spyOn(api, "profileHide").mockResolvedValue(undefined);
  vi.spyOn(api, "dockerDesktopOpen").mockResolvedValue(undefined);
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  vi.restoreAllMocks();
  applyLanguageSetting("system");
});

describe("All Containers", () => {
  it("lists each engine's containers with image, shell, ports and status", async () => {
    show();
    await settle();
    const text = rows();
    expect(text[0]).toMatch(/^Docker Desktop3context desktop-linux/);
    expect(text[1]).toMatch(/^api-devghcr\.io\/acme\/api:devbash3000→3000Running, 3 h/);
    expect(text[2]).toMatch(/^postgres-16postgres:16-alpinesh · no bash5432→5432Running/);
    expect(text[3]).toMatch(/^migrateghcr\.io\/acme\/api:dev.*Exited \(0\) 2 h ago/);
    // colima did not answer: its group has no count, and says what helps.
    expect(text[4]).toMatch(/^colimacontext colima/);
    expect(text[5]).toMatch(/colima is not running\.Start it with colima start/);
    expect(screen.getByText("2 running, 1 stopped")).toBeInTheDocument();
    expect(screen.getByText("colima is not running")).toBeInTheDocument();
    expect(screen.getByText("Updates by itself")).toBeInTheDocument();
  });

  it("looks again on Try Again, and opens Docker Desktop when that is what helps", async () => {
    list.engines[0] = engine({
      id: "docker:desktop-linux",
      name: "Docker Desktop",
      desktop: true,
      problem: {
        reason: { code: "dockerDesktopNotRunning", args: { name: "Docker Desktop" }, message: "not running" },
        actions: [{ kind: "openDockerDesktop" }],
      },
    });
    show();
    await settle();
    expect(screen.getAllByText("Docker Desktop is not running.").length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Open Docker Desktop" }));
    expect(api.dockerDesktopOpen).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await settle();
    expect(api.environments).toHaveBeenLastCalledWith(true);
  });

  it("gives the command that adds the user to the docker group", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    list.engines = [
      engine({
        id: "docker:default",
        name: "Docker",
        context: "default",
        socket: "/var/run/docker.sock",
        problem: {
          reason: { code: "engineNoAccessGroup", args: { name: "Docker", path: "/var/run/docker.sock", command: "sudo usermod -aG docker $USER" }, message: "no access" },
          actions: [{ kind: "copyCommand", command: "sudo usermod -aG docker $USER" }, { kind: "tryAgain" }],
        },
      }),
    ];
    list.profiles = list.profiles.filter((p) => p.group !== "container");
    show();
    await settle();
    expect(screen.getByText("No access to /var/run/docker.sock.")).toBeInTheDocument();
    expect(screen.getByText("sudo usermod -aG docker $USER")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy Command" }));
    await settle();
    expect(writeText).toHaveBeenCalledWith("sudo usermod -aG docker $USER");
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("hides the stopped ones on asking", async () => {
    show();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Hide Stopped" }));
    expect(rows().some((r) => r.startsWith("migrate"))).toBe(false);
    expect(screen.getByRole("button", { name: "Show Stopped" })).toBeInTheDocument();
  });

  it("shows one engine's alone, from the sidebar", async () => {
    show("container", true);
    await settle();
    const sidebar = screen.getByRole("navigation", { name: "Vault" });
    expect(within(sidebar).getByText("Containers")).toBeInTheDocument();
    expect(within(sidebar).getByRole("button", { name: /All Containers/ })).toHaveAttribute("aria-current", "page");
    expect(within(sidebar).getByRole("img", { name: "colima is not running" })).toBeInTheDocument();
    // The containers are not among the sources of shells.
    expect(within(sidebar).queryByRole("button", { name: /^Docker Desktop.*Sources/ })).toBeNull();
    fireEvent.click(within(sidebar).getByRole("button", { name: /^colima/ }));
    await settle();
    expect(rows("colima")[1]).toMatch(/colima is not running\./);
    expect(rows("colima").some((r) => r.startsWith("api-dev"))).toBe(false);
  });

  it("puts the containers after the shells in the whole list", async () => {
    show("all");
    await settle();
    const text = within(screen.getByRole("table", { name: "Environments" }))
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent ?? "");
    const custom = text.findIndex((r) => r.startsWith("Custom"));
    const docker = text.findIndex((r) => r.startsWith("Docker Desktop3"));
    expect(custom).toBeGreaterThan(-1);
    expect(docker).toBeGreaterThan(custom);
    expect(text[docker + 1]).toMatch(/^api-devbash\/appRunning, 3 h/);
  });
});

describe("containers on saved hosts", () => {
  beforeEach(() => {
    list = hostsList();
    useStore.setState({ vault: { ...useStore.getState().vault, hosts: SAVED_HOSTS.map((h) => ({ ...h, address: `${h.label}.lan`, port: 22, username: "deploy" })) as never } });
    vi.spyOn(api, "containerLookHost").mockResolvedValue(undefined);
    vi.spyOn(api, "containerLookHosts").mockResolvedValue(undefined);
    vi.spyOn(api, "containerLookCancel").mockResolvedValue(undefined);
  });

  it("groups each host's containers under the host, with its engine over SSH", async () => {
    show();
    await settle();
    const text = rows();
    const staging = text.findIndex((r) => r.startsWith("staging-api"));
    expect(text[staging]).toMatch(/^staging-api2Docker 27\.3, over SSH/);
    expect(text[staging + 1]).toMatch(/^apighcr\.io\/acme\/api:1\.42bash8080Running/);
    expect(text[staging + 2]).toMatch(/^nginxnginx:1\.27/);
  });

  it("says why a host's engine could not be asked, and asks that host again", async () => {
    show();
    await settle();
    expect(screen.getByText("sudo -n on db-primary asks deploy for a password.")).toBeInTheDocument();
    const note = screen.getByText("sudo -n on db-primary asks deploy for a password.").closest("[role=row]") as HTMLElement;
    fireEvent.click(within(note).getByRole("button", { name: "Try Again" }));
    expect(api.containerLookHost).toHaveBeenCalledWith("h-db");
  });

  it("offers to look on a host not looked at yet, and again on one with nothing installed", async () => {
    show();
    await settle();
    expect(screen.getByText("Not looked yet.")).toBeInTheDocument();
    expect(screen.getByText("Elti looks for containers on a host while a session to it is open, or when you ask.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Look on nas" }));
    expect(api.containerLookHost).toHaveBeenCalledWith("h-nas");
    expect(screen.getByText("No Docker, Podman or Proxmox LXC is installed on pi-hole.")).toBeInTheDocument();
    expect(screen.getByText("Elti will not look there again until you ask.")).toBeInTheDocument();
    const nothing = screen.getByText("No Docker, Podman or Proxmox LXC is installed on pi-hole.").closest("[role=row]") as HTMLElement;
    fireEvent.click(within(nothing).getByRole("button", { name: "Look Again" }));
    expect(api.containerLookHost).toHaveBeenCalledWith("h-pi");
  });

  it("gives the usermod line for the host's own user", async () => {
    list.engines[2] = {
      ...list.engines[2],
      running: 0,
      problem: {
        reason: {
          code: "hostNoAccessGroup",
          args: { name: "Docker", host: "staging-api", user: "deploy", command: "sudo usermod -aG docker deploy" },
          message: "deploy may not use Docker on staging-api",
        },
        actions: [{ kind: "copyCommand", command: "sudo usermod -aG docker deploy" }, { kind: "tryAgain" }],
      },
    };
    list.profiles = list.profiles.filter((p) => !p.engine?.startsWith("ssh:h-staging"));
    show();
    await settle();
    expect(screen.getByText("deploy may not use Docker on staging-api.")).toBeInTheDocument();
    expect(screen.getByText("sudo usermod -aG docker deploy")).toBeInTheDocument();
  });

  it("looks on every host on asking, shows how far it got, and stops on Cancel", async () => {
    show();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Look on Hosts…" }));
    expect(api.containerLookHosts).toHaveBeenCalled();
    list = { ...list, sweep: { done: 1, total: 4 } };
    await act(() => useStore.getState().refreshEnvironments());
    expect(screen.getByRole("status")).toHaveTextContent("Looking on hosts: 1 of 4");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.containerLookCancel).toHaveBeenCalled();
  });

  it("lists each host in the sidebar with its mark, and shows one host alone", async () => {
    show("container", true);
    await settle();
    const sidebar = screen.getByRole("navigation");
    for (const label of ["staging-api", "db-primary", "nas", "pi-hole"]) expect(within(sidebar).getByText(label)).toBeInTheDocument();
    fireEvent.click(within(sidebar).getByText("staging-api"));
    await settle();
    expect(useStore.getState().environmentFilter).toBe("host:h-staging");
    const text = rows("staging-api");
    expect(text.some((r) => r.startsWith("api"))).toBe(true);
    expect(text.some((r) => r.startsWith("pi-hole"))).toBe(false);
  });

  it("says on an iPhone that the containers on the hosts are what there is", async () => {
    useStore.setState({ info: { ...info, capabilities: { ...info.capabilities, os: "ios", localTerminal: false } } });
    show("all");
    await settle();
    expect(screen.getByText(/iOS lets no app start a shell on the iPhone itself/)).toBeInTheDocument();
  });
});

describe("the inspector of a container", () => {
  it("says what the container is, how its shell starts, what the profile follows and where", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("api-dev"));
    const details = within(inspector());
    expect(details.getByText("3f2a9c1be7d4")).toBeInTheDocument();
    expect(details.getByText("acme-api › api")).toBeInTheDocument();
    expect(details.getByText("bash, found in the container")).toBeInTheDocument();
    expect(details.getByText("node, from the image")).toBeInTheDocument();
    expect(details.getByText("/app, from the image")).toBeInTheDocument();
    expect(details.getByText("compose service api")).toBeInTheDocument();
    expect(details.getByText(/A rebuilt container keeps its profile/)).toBeInTheDocument();
    expect(details.getByText("Docker Desktop 4.37.1")).toBeInTheDocument();
    expect(details.getByRole("button", { name: /^Open(?! in)/ })).toBeEnabled();
  });

  it("cannot open a stopped one", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("migrate"));
    expect(within(inspector()).getByRole("button", { name: /^Open(?! in)/ })).toBeDisabled();
    expect(within(inspector()).getByText("container name migrate")).toBeInTheDocument();
  });
});

describe("the sheet of a container profile", () => {
  it("offers Runs when editing a profile of one's own, which can move into a container", async () => {
    show("all");
    await settle();
    fireEvent.mouseDown(row("api dev"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Edit…" }));
    const sheet = screen.getByRole("dialog", { name: "Edit api dev" });
    const runs = within(sheet).getByRole("radiogroup", { name: "Runs" });
    fireEvent.click(within(runs).getByRole("radio", { name: "In a container" }));
    expect(within(sheet).getByLabelText("Container")).toBeEnabled();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Save/ }));
    await settle();
    const input = vi.mocked(api.profileSave).mock.calls.at(-1)?.[0] as ProfileInput;
    expect(input.source).toMatchObject({ kind: "container", engine: "docker:desktop-linux" });
  });

  it("changes how a found container's shell starts, which keeps following its service", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("api-dev"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Edit…" }));
    const sheet = screen.getByRole("dialog", { name: "Edit api-dev" });
    expect(within(sheet).queryByRole("radiogroup", { name: "Runs" })).toBeNull();
    expect(within(sheet).getByLabelText("Container")).toBeDisabled();
    expect(sheet).toHaveTextContent("Follows the service, so a rebuilt container opens the same way. Now it is api-dev.");
    expect(within(sheet).getByLabelText("User")).toHaveAttribute("placeholder", "From the image (node)");
    fireEvent.click(within(sheet).getByRole("radio", { name: "sh" }));
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "As root" }));
    fireEvent.change(within(sheet).getByLabelText("Starts in"), { target: { value: "/srv" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /Save/ }));
    await settle();
    expect(api.profileSave).toHaveBeenCalledWith({
      id: "c-api",
      name: "",
      source: { kind: "container", engine: "docker:desktop-linux", target: "compose:acme-api/api", shell: { kind: "sh" }, user: "", root: true, cwd: "/srv" },
      hidden: false,
      inMenu: true,
      makeDefault: false,
    } satisfies ProfileInput);
  });

  it("hides a found container's profile from its sheet", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("postgres-16"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Edit…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Hide Profile" }));
    await settle();
    expect(api.profileHide).toHaveBeenCalledWith("c-db", "container:docker:desktop-linux/name:postgres-16", true);
  });

  it("makes a new profile in a container with a shell of one's own", async () => {
    show("all");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New Profile" }));
    const sheet = screen.getByRole("dialog", { name: "New Profile" });
    fireEvent.click(within(sheet).getByRole("radio", { name: "In a container" }));
    expect(within(sheet).getByLabelText("Where")).toHaveValue("docker:desktop-linux");
    fireEvent.change(within(sheet).getByLabelText("Container"), { target: { value: "name:postgres-16" } });
    expect(sheet).toHaveTextContent("Follows the name");
    fireEvent.click(within(sheet).getByRole("radio", { name: "Other…" }));
    const save = within(sheet).getByRole("button", { name: /Save/ });
    expect(save).toBeDisabled();
    fireEvent.change(within(sheet).getByPlaceholderText("zsh -l"), { target: { value: "psql -U postgres" } });
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "psql" } });
    expect(within(sheet).queryByRole("checkbox", { name: /Open with ⌘T/ })).toBeNull();
    fireEvent.click(save);
    await settle();
    expect(api.profileSave).toHaveBeenCalledWith({
      name: "psql",
      source: {
        kind: "container",
        engine: "docker:desktop-linux",
        target: "name:postgres-16",
        shell: { kind: "other", command: "psql -U postgres" },
        user: "",
        root: false,
        cwd: "",
      },
      hidden: null,
      inMenu: true,
      makeDefault: false,
    } satisfies ProfileInput);
  });

  it("speaks Russian", async () => {
    applyLanguageSetting("ru");
    show();
    await settle();
    expect(screen.getByRole("table", { name: "Все контейнеры" })).toBeInTheDocument();
    expect(screen.getByText(/2 работают/)).toBeInTheDocument();
  });
});

describe("All Containers sorted by a header", () => {
  const table = () => screen.getByRole("table", { name: "All Containers" });
  const names = () =>
    within(table())
      .getAllByRole("row")
      .filter((row) => row.getAttribute("aria-selected") !== null)
      .map((row) => row.querySelector('[role="cell"] .truncate')!.textContent);

  it("sorts each engine's containers by name, up, down, and back", async () => {
    show();
    await settle();
    expect(names()).toEqual(["api-dev", "postgres-16", "migrate"]);
    clickHeader("Name", table());
    expect(names()).toEqual(["api-dev", "migrate", "postgres-16"]);
    expect(sortState(table())).toEqual({ Name: "ascending" });
    pressHeader("Name", "Enter", table());
    expect(names()).toEqual(["postgres-16", "migrate", "api-dev"]);
    pressHeader("Name", " ", table());
    expect(names()).toEqual(["api-dev", "postgres-16", "migrate"]);
    expect(sortState(table())).toEqual({});
  });

  it("puts the running ones first by Status, and keeps the order apart from the Environments table's", async () => {
    show();
    await settle();
    clickHeader("Status", table());
    clickHeader("Status", table());
    expect(names()).toEqual(["migrate", "api-dev", "postgres-16"]);
    expect(localStorage.getItem("elti.sort.environments")).toBeNull();
    expect(JSON.parse(localStorage.getItem("elti.sort.containers")!)).toEqual({ column: "status", direction: "descending" });
  });
});
