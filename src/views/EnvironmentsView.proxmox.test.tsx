// Proxmox LXC in Environments: its containers under their host, what can be
// done to one from the menu and the inspector, the question before a stop by
// force, what is said while and after, and the asking again by the clock.

import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type EnvironmentList, api } from "../lib/api";
import { containerStatus, engineProduct, hostOfEngine, hostsAskedAgain } from "../lib/environments";
import { errorText } from "../lib/errors";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { PVE, hostsList, pveList } from "../test/environments";
import { EnvironmentsView } from "./EnvironmentsView";
import { ASK_AGAIN_MS, lifecycleActions, useAskedAgain } from "./containerLifecycle";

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

function show() {
  useStore.setState({ section: "environments", environmentFilter: "container" });
  return render(
    <WindowChrome mac>
      <EnvironmentsView />
    </WindowChrome>,
  );
}

const rows = () =>
  within(screen.getByRole("table", { name: "All Containers" }))
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");
const row = (name: string) => screen.getAllByRole("row").find((r) => r.textContent?.startsWith(name) && r.getAttribute("aria-selected") !== null)!;
const inspector = () => within(screen.getByRole("complementary"));
const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const status = () => useStore.getState().notice?.text;

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useStore.setState(initial, true);
  useStore.setState({ info, inspectorOpen: true, sidebarOpen: true });
  useStore.setState({ vault: { ...useStore.getState().vault, hosts: [{ id: "h-pve", label: "pve", color: null, address: "pve.lan", port: 22, username: "root" }] as never } });
  list = pveList();
  vi.spyOn(api, "environments").mockImplementation(async () => list);
  vi.spyOn(api, "containerAction").mockResolvedValue(undefined);
  vi.spyOn(api, "containerLookAgain").mockResolvedValue(undefined);
  vi.spyOn(api, "containerLookHost").mockResolvedValue(undefined);
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  applyLanguageSetting("system");
});

describe("Proxmox LXC on a saved host", () => {
  it("lists the containers under the host by the product's name, with system, address and state", async () => {
    show();
    await settle();
    const text = rows();
    expect(text[0]).toMatch(/^pve3Proxmox LXC 9\.3, over SSH/);
    expect(text[1]).toMatch(/^webdebian.*10\.0\.0\.11 \+1Running/);
    expect(text[2]).toMatch(/^dbubuntu.*Stopped/);
    expect(text[3]).toMatch(/^backupdebian.*10\.0\.0\.17.*Running$/);
    // The lock is a mark after the state, named in its hint; more addresses than one are counted, and all are in the hint.
    expect(within(row("backup")).getByRole("img", { name: "Locked (backup)" })).toBeInTheDocument();
    expect(within(row("web")).getByTitle("10.0.0.11, fd00::11")).toHaveTextContent("10.0.0.11 +1");
    // Never the program's name.
    expect(text.join(" ")).not.toMatch(/\bpct\b/);
    // The columns say what they hold for either kind of container.
    // The columns say what they hold: a system and an address here, either where Docker is listed too.
    expect(screen.getByRole("columnheader", { name: /^System/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /^Address/ })).toBeInTheDocument();
    list = { ...list, engines: [...list.engines, ...hostsList().engines.filter((e) => e.id === "ssh:h-staging:docker")] };
    await act(() => useStore.getState().refreshEnvironments());
    expect(screen.getByRole("columnheader", { name: /Image \/ System/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Ports \/ Address/ })).toBeInTheDocument();
  });

  it("says in the inspector the VMID, the addresses, that the profile follows the VMID, and how the list is kept", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("web"));
    const details = inspector();
    expect(details.getByText("VMID")).toBeInTheDocument();
    expect(details.getByText("101")).toBeInTheDocument();
    expect(details.getByText("Addresses")).toBeInTheDocument();
    expect(details.getByText("10.0.0.11, fd00::11")).toBeInTheDocument();
    expect(details.getByText("container 101, by its VMID")).toBeInTheDocument();
    expect(details.getByText(/Elti asks it again every 15 seconds/)).toBeInTheDocument();
  });

  it("offers in the menu what fits how the container is: no Start for one that runs, only Start for one that does not", async () => {
    show();
    await settle();
    fireEvent.contextMenu(row("web"), { clientX: 200, clientY: 150 });
    expect(items().slice(2, 6)).toEqual(["Start", "Shut Down", "Restart", "Force Stop…"]);
    expect(screen.getByRole("menuitem", { name: "Start" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Shut Down" })).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart" }));
    await settle();
    expect(api.containerAction).toHaveBeenCalledWith("ct-web", "restart");
    expect(status()).toBe("web restarted");

    fireEvent.contextMenu(row("db"), { clientX: 200, clientY: 150 });
    expect(screen.getByRole("menuitem", { name: "Start" })).not.toHaveAttribute("aria-disabled", "true");
    for (const name of ["Shut Down", "Restart", "Force Stop…"]) expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
  });

  it("starts a stopped one from the inspector, says so while it does, and lists anew after", async () => {
    let done!: () => void;
    vi.mocked(api.containerAction).mockImplementation(() => new Promise<void>((resolve) => (done = resolve)));
    show();
    await settle();
    fireEvent.mouseDown(row("db"));
    const calls = vi.mocked(api.environments).mock.calls.length;
    fireEvent.click(inspector().getByRole("button", { name: "Start" }));
    await settle();
    expect(api.containerAction).toHaveBeenCalledWith("ct-db", "start");
    // Under way: the row and the button say so, and nothing else can be asked of it.
    expect(row("db").textContent).toMatch(/Starting…/);
    expect(inspector().getByRole("button", { name: "Starting…" })).toBeDisabled();
    await act(async () => done());
    expect(status()).toBe("db started");
    expect(vi.mocked(api.environments).mock.calls.length).toBeGreaterThan(calls);
    expect(row("db").textContent).not.toMatch(/Starting…/);
  });

  it("asks before stopping by force, and does nothing on Cancel", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("web"));
    fireEvent.click(inspector().getByRole("button", { name: "Force Stop…" }));
    const sheet = screen.getByRole("dialog", { name: "Stop web without shutting it down?" });
    expect(within(sheet).getByText(/as if the power were cut/)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));
    expect(api.containerAction).not.toHaveBeenCalled();
    fireEvent.click(inspector().getByRole("button", { name: "Force Stop…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Force Stop" }));
    await settle();
    expect(api.containerAction).toHaveBeenCalledWith("ct-web", "forceStop");
    expect(status()).toBe("web stopped");
  });

  it("says that a locked container is locked, in its row, its inspector and the error of an action", async () => {
    vi.mocked(api.containerAction).mockRejectedValue({ code: "containerLocked", args: { name: "backup", lock: "backup" }, message: "CT is locked (backup)" });
    show();
    await settle();
    fireEvent.mouseDown(row("backup"));
    expect(inspector().getByText(/Proxmox holds it locked \(backup\)/)).toBeInTheDocument();
    fireEvent.click(inspector().getByRole("button", { name: "Shut Down" }));
    await settle();
    expect(status()).toMatch(/^Backup is locked by Proxmox \(backup\)/);
  });

  it("says that a shutdown ran out of time and the container still runs", () => {
    expect(errorText({ code: "containerStillRunning", args: { name: "web", seconds: 60 }, message: "" })).toBe(
      "Web did not shut down within 60 seconds and still runs. Force Stop ends it at once.",
    );
    expect(errorText({ code: "containerRestartFailed", args: { name: "web", reason: "CT 101 not running" }, message: "" })).toBe("Web did not restart: CT 101 not running.");
  });

  it("says that Proxmox wants root where the host's user is not, with Try Again", async () => {
    list.engines[0] = {
      ...list.engines[0],
      running: 0,
      stopped: 0,
      problem: { reason: { code: "hostNeedsRoot", args: { name: "Proxmox LXC", host: "pve", user: "deploy" }, message: "not root" }, actions: [{ kind: "tryAgain" }] },
    };
    list.profiles = list.profiles.filter((p) => p.engine !== PVE);
    show();
    await settle();
    const note = screen.getByText("Proxmox on pve answers only to root.").closest("[role=row]") as HTMLElement;
    expect(within(note).getByText(/deploy is not root there/)).toBeInTheDocument();
    fireEvent.click(within(note).getByRole("button", { name: "Try Again" }));
    expect(api.containerLookHost).toHaveBeenCalledWith("h-pve");
  });

  it("holds a great many containers with very long names", async () => {
    const one = list.profiles.find((p) => p.id === "ct-web")!;
    const long = `${"very-long-service-name.".repeat(8)}example.internal`;
    list.profiles = [
      ...list.profiles.filter((p) => p.engine !== PVE),
      ...Array.from({ length: 300 }, (_, i) => ({
        ...one,
        id: `ct-${i}`,
        name: i === 0 ? long : `ct-${i}`,
        foundKey: `container:${PVE}/id:${1000 + i}`,
        container: { ...one.container!, target: `id:${1000 + i}`, current: { ...one.container!.current!, id: String(1000 + i), name: i === 0 ? long : `ct-${i}` } },
      })),
    ];
    show();
    await settle();
    expect(rows()).toHaveLength(301);
    expect(screen.getAllByText(long).length).toBeGreaterThan(0);
  });

  it("names things in Russian and Chinese too", async () => {
    applyLanguageSetting("ru");
    const view = show();
    await settle();
    fireEvent.contextMenu(row("web"), { clientX: 200, clientY: 150 });
    expect(items().slice(2, 6)).toEqual(["Запустить", "Завершить работу", "Перезапустить", "Остановить принудительно…"]);
    expect(row("db").textContent).toMatch(/Остановлен/);
    view.unmount();
    applyLanguageSetting("zh-Hans");
    show();
    await settle();
    fireEvent.contextMenu(row("web"), { clientX: 200, clientY: 150 });
    expect(items().slice(2, 6)).toEqual(["启动", "关机", "重启", "强制停止…"]);
  });
});

describe("what an engine offers", () => {
  it("is nothing where the engine did not answer or the container is gone, and one thing at a time", () => {
    const profile = list.profiles.find((p) => p.id === "ct-web")!;
    const engine = list.engines[0];
    const does = vi.fn();
    expect(lifecycleActions(profile, { ...engine, problem: { reason: { code: "hostUnreachable", args: {}, message: "" }, actions: [] } }, null, does)).toEqual([]);
    expect(lifecycleActions(profile, null, null, does)).toEqual([]);
    // Docker on a host starts a container and no more.
    const docker = lifecycleActions(profile, { ...engine, actions: ["start"] }, null, does);
    expect(docker.map((a) => a.id)).toEqual(["start"]);
    const busy = lifecycleActions(profile, engine, "shutdown", does);
    expect(busy.every((a) => a.disabled)).toBe(true);
    expect(busy.find((a) => a.id === "shutdown")?.label).toBe("Shutting down…");
    const gone = lifecycleActions({ ...profile, container: { ...profile.container!, current: null } }, engine, null, does);
    expect(gone.every((a) => a.disabled)).toBe(true);
    lifecycleActions(profile, engine, null, does)[1].run();
    expect(does).toHaveBeenCalledWith(profile, "shutdown");
  });

  it("knows the engine of a host from its id and calls it by its product", () => {
    expect(hostOfEngine(PVE)).toBe("h-pve");
    expect(engineProduct(list.engines[0])).toBe("Proxmox LXC");
  });

  it("says Stopped of a container that has no exit code, and adds the lock", () => {
    const current = (id: string) => list.profiles.find((p) => p.id === id)!.container!.current;
    expect(containerStatus(current("ct-db")).text).toBe("Stopped");
    expect(containerStatus(current("ct-backup"))).toEqual({ text: "Running, locked (backup)", tone: "warn" });
  });
});

describe("asking again", () => {
  it("asks the hosts whose engines tell of no changes, and not Docker's nor one that refused", () => {
    expect(hostsAskedAgain(list)).toEqual(["h-pve"]);
    expect(hostsAskedAgain(hostsList())).toEqual([]);
    expect(hostsAskedAgain({ ...list, engines: [{ ...list.engines[0], problem: { reason: { code: "hostSudoRefused", args: {}, message: "" }, actions: [] } }] })).toEqual([]);
    expect(hostsAskedAgain(null)).toEqual([]);
  });

  it("asks every 15 seconds while shown and the window is visible, and stops when gone", () => {
    vi.useFakeTimers();
    const hook = renderHook(({ of }) => useAskedAgain(of), { initialProps: { of: list as EnvironmentList | null } });
    expect(api.containerLookAgain).not.toHaveBeenCalled();
    vi.advanceTimersByTime(ASK_AGAIN_MS);
    expect(api.containerLookAgain).toHaveBeenCalledTimes(1);
    expect(api.containerLookAgain).toHaveBeenCalledWith("h-pve");
    // A window out of sight asks nothing.
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.advanceTimersByTime(ASK_AGAIN_MS * 3);
    expect(api.containerLookAgain).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    vi.advanceTimersByTime(ASK_AGAIN_MS);
    expect(api.containerLookAgain).toHaveBeenCalledTimes(2);
    // A refusal of the core is no one's business: the next turn asks again.
    vi.mocked(api.containerLookAgain).mockRejectedValueOnce(new Error("gone"));
    vi.advanceTimersByTime(ASK_AGAIN_MS);
    expect(api.containerLookAgain).toHaveBeenCalledTimes(3);
    // Nothing to ask where no engine wants it; and nothing once the screen is gone.
    hook.rerender({ of: hostsList() });
    vi.advanceTimersByTime(ASK_AGAIN_MS * 2);
    expect(api.containerLookAgain).toHaveBeenCalledTimes(3);
    hook.rerender({ of: list });
    hook.unmount();
    vi.advanceTimersByTime(ASK_AGAIN_MS * 2);
    expect(api.containerLookAgain).toHaveBeenCalledTimes(3);
  });
});
