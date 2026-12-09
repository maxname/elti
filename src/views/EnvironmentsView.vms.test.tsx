// Proxmox virtual machines in Environments: listed in a group of their own
// under the host, entered by the serial console, over SSH through the node,
// or not at all with the reason said; what can be done to one, and the
// question before a stop by force.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import { type AppInfo, type EnvironmentList, type Host, api } from "../lib/api";
import { containerShell, engineProduct, hostOfEngine, isVm, mibText, offered, vmEntry } from "../lib/environments";
import { errorText } from "../lib/errors";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { PVE_VM, vmList } from "../test/environments";
import { EnvironmentsView } from "./EnvironmentsView";
import { serialCommand, serialGuideUrl } from "./vmEntry";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
const opened = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: opened, openPath: vi.fn(), revealItemInDir: vi.fn() }));

const info: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true, environments: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const node = { id: "h-pve", label: "pve", color: null, address: "pve.lan", port: 22, username: "root", groupId: null, jumpHostId: null } as unknown as Host;
const initial = useStore.getState();
const settle = () => act(async () => {});
let list: EnvironmentList;
const openEnvironment = vi.fn();
const openTerminal = vi.fn();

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
const profile = (id: string) => list.profiles.find((p) => p.id === id)!;

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useStore.setState(initial, true);
  openEnvironment.mockReset();
  openTerminal.mockReset();
  opened.mockReset();
  opened.mockResolvedValue(undefined);
  useStore.setState({ info, inspectorOpen: true, sidebarOpen: true, openEnvironment, openTerminal });
  useStore.setState({ vault: { ...useStore.getState().vault, hosts: [node] } });
  list = vmList();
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

describe("Proxmox virtual machines on a saved host", () => {
  it("lists the machines in a group of their own under the host, with system, address, console and state", async () => {
    show();
    await settle();
    const text = rows();
    const at = text.findIndex((line) => /Proxmox VM/.test(line));
    expect(text[at]).toMatch(/^pve6Proxmox VM 9\.3, over SSH/);
    // The containers of the same host stay in theirs, above.
    expect(text.findIndex((line) => /Proxmox LXC/.test(line))).toBeLessThan(at);
    expect(text[at + 1]).toMatch(/^ubuntuLinuxserial console10\.0\.0\.20Running$/);
    expect(text[at + 2]).toMatch(/^win11Windows 11no console10\.0\.0\.21 \+1Running$/);
    expect(text[at + 3]).toMatch(/^legacyLinux.*no console.*Running$/);
    expect(text[at + 4]).toMatch(/^frozen.*Paused$/);
    expect(text[at + 5]).toMatch(/^cold.*Stopped$/);
    // Never the program's name.
    expect(text.join(" ")).not.toMatch(/\bqm\b/);
    expect(engineProduct(list.engines[1])).toBe("Proxmox VM");
    expect(hostOfEngine(PVE_VM)).toBe("h-pve");
  });

  it("says in the inspector the VMID, memory, disk, the agent and the console, and that Ctrl+O leaves it", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("ubuntu"));
    const details = inspector();
    expect(details.getByText("Virtual Machine")).toBeInTheDocument();
    expect(details.getByText("200")).toBeInTheDocument();
    expect(details.getByText("4 GiB")).toBeInTheDocument();
    expect(details.getByText("32 GiB")).toBeInTheDocument();
    expect(details.getByText("On, answers")).toBeInTheDocument();
    expect(details.getByText("A socket (qm terminal)")).toBeInTheDocument();
    expect(details.getByText("Ctrl+O")).toBeInTheDocument();
    expect(details.getByText(/One console can be open to a machine at a time/)).toBeInTheDocument();
    expect(details.getByText("virtual machine 200, by its VMID")).toBeInTheDocument();
    fireEvent.click(details.getByRole("button", { name: /^Open Console/ }));
    expect(openEnvironment).toHaveBeenCalledWith("vm-ubuntu");
    expect(mibText(512)).toBe("512 MiB");
    expect(mibText(1536)).toBe("1.5 GiB");
  });

  it("opens a machine with a serial port by its console, and offers it wherever profiles are offered", async () => {
    show();
    await settle();
    fireEvent.doubleClick(row("ubuntu"));
    expect(openEnvironment).toHaveBeenCalledWith("vm-ubuntu");
    expect(vmEntry(profile("vm-ubuntu"))).toBe("console");
    expect(containerShell(profile("vm-ubuntu")).shell).toBe("serial console");
    // One whose config could not be read is tried by its console: qm says what is wrong.
    const unread = profile("vm-legacy");
    unread.container!.current!.vm!.configKnown = false;
    expect(vmEntry(unread)).toBe("console");
    // Stopped, paused: nothing to enter.
    expect(vmEntry(profile("vm-cold"))).toBeNull();
    expect(vmEntry(profile("vm-frozen"))).toBeNull();
    const menu = offered({ ...list, profiles: list.profiles.map((p) => ({ ...p, inMenu: true })) }).map((p) => p.id);
    expect(menu).toContain("vm-ubuntu");
    expect(menu).not.toContain("vm-win");
    expect(menu).not.toContain("vm-cold");
  });

  it("says why a machine with neither a serial port nor an address cannot be entered, with the command and the guide", async () => {
    show();
    await settle();
    expect(vmEntry(profile("vm-legacy"))).toBe("none");
    fireEvent.mouseDown(row("legacy"));
    const details = inspector();
    expect(details.getByText("None")).toBeInTheDocument();
    expect(details.getByText(/has no serial port, so there is no console to open/)).toBeInTheDocument();
    expect(details.getByText("qm set 202 -serial0 socket")).toBeInTheDocument();
    expect(details.getByText(/Its address is not known either/)).toBeInTheDocument();
    expect(details.getByText("Off")).toBeInTheDocument();
    // Opening it explains instead of failing in a tab.
    fireEvent.doubleClick(row("legacy"));
    expect(openEnvironment).not.toHaveBeenCalled();
    const sheet = within(screen.getByRole("dialog", { name: "legacy has no console to open" }));
    expect(sheet.getByText("qm set 202 -serial0 socket")).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "How to Turn On the Serial Console" }));
    expect(opened).toHaveBeenCalledWith("https://elti.sh/docs/environments/#serial-console");
    expect(serialCommand("202")).toBe("qm set 202 -serial0 socket");
    // Connect over SSH… is there, and cannot be chosen without an address.
    fireEvent.contextMenu(row("legacy"), { clientX: 200, clientY: 150 });
    expect(screen.getByRole("menuitem", { name: "Connect over SSH…" })).toHaveAttribute("aria-disabled", "true");
  });

  it("links the guide in the language of the interface", () => {
    expect(serialGuideUrl()).toBe("https://elti.sh/docs/environments/#serial-console");
    applyLanguageSetting("ru");
    expect(serialGuideUrl()).toBe("https://elti.sh/ru/docs/environments/#serial-console");
    applyLanguageSetting("zh-Hans");
    expect(serialGuideUrl()).toBe("https://elti.sh/zh/docs/environments/#serial-console");
  });

  it("connects over SSH through the node to a machine whose agent told an address, as the user chosen", async () => {
    const saved = { ...node, id: "h-new", label: "win11", address: "10.0.0.121", username: "admin", jumpHostId: "h-pve" } as Host;
    const save = vi.spyOn(api, "hostSave").mockResolvedValue(saved);
    show();
    await settle();
    expect(vmEntry(profile("vm-win"))).toBe("ssh");
    fireEvent.mouseDown(row("win11"));
    expect(inspector().getByText(/you can connect over SSH through pve instead/)).toBeInTheDocument();
    fireEvent.doubleClick(row("win11"));
    expect(openEnvironment).not.toHaveBeenCalled();
    const sheet = within(screen.getByRole("dialog", { name: "Connect to win11 over SSH" }));
    expect(sheet.getByText(/with pve as its jump host/)).toBeInTheDocument();
    // The user must be said; then the address chosen among those told.
    fireEvent.change(sheet.getByLabelText("User"), { target: { value: " " } });
    fireEvent.click(sheet.getByRole("button", { name: /Connect/ }));
    expect(sheet.getByText("Enter the user to sign in as.")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(sheet.getByLabelText("User"), { target: { value: "admin" } });
    fireEvent.change(sheet.getByLabelText("Address"), { target: { value: "10.0.0.121" } });
    fireEvent.click(sheet.getByRole("button", { name: /Connect/ }));
    await settle();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ label: "win11", address: "10.0.0.121", username: "admin", port: 22, jumpHostId: "h-pve" }));
    expect(openTerminal).toHaveBeenCalledWith(saved);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the sheet and says why when the host could not be saved, and does nothing on Cancel", async () => {
    const save = vi.spyOn(api, "hostSave").mockRejectedValue({ code: "vaultLocked", args: {}, message: "locked" });
    show();
    await settle();
    fireEvent.contextMenu(row("win11"), { clientX: 200, clientY: 150 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Connect over SSH…" }));
    const sheet = within(screen.getByRole("dialog", { name: "Connect to win11 over SSH" }));
    fireEvent.click(sheet.getByRole("button", { name: /Connect/ }));
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(openTerminal).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Connect to win11 over SSH" })).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it("connects to the host saved before as it is, without saving another", async () => {
    const before = { ...node, id: "h-win", label: "win11", address: "10.0.0.21", username: "admin", jumpHostId: "h-pve" } as Host;
    useStore.setState({ vault: { ...useStore.getState().vault, hosts: [node, before] } });
    const save = vi.spyOn(api, "hostSave");
    show();
    await settle();
    fireEvent.doubleClick(row("win11"));
    const sheet = within(screen.getByRole("dialog", { name: "Connect to win11 over SSH" }));
    expect(sheet.getByText(/win11 is in Hosts already: admin@10\.0\.0\.21, through pve/)).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: /Connect/ }));
    expect(save).not.toHaveBeenCalled();
    expect(openTerminal).toHaveBeenCalledWith(before);
  });

  it("offers in the menu what fits how the machine is: suspend one that runs, resume one that is paused", async () => {
    show();
    await settle();
    fireEvent.contextMenu(row("ubuntu"), { clientX: 200, clientY: 150 });
    expect(items()).toEqual(expect.arrayContaining(["Start", "Shut Down", "Restart", "Suspend", "Resume", "Force Stop…", "Connect over SSH…"]));
    for (const name of ["Start", "Resume"]) expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Suspend" }));
    await settle();
    expect(api.containerAction).toHaveBeenCalledWith("vm-ubuntu", "suspend");
    expect(status()).toBe("ubuntu suspended");

    fireEvent.contextMenu(row("frozen"), { clientX: 200, clientY: 150 });
    for (const name of ["Start", "Shut Down", "Restart", "Suspend"]) expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Force Stop…" })).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Resume" }));
    await settle();
    expect(api.containerAction).toHaveBeenCalledWith("vm-frozen", "resume");
    expect(status()).toBe("frozen resumed");

    fireEvent.contextMenu(row("cold"), { clientX: 200, clientY: 150 });
    expect(screen.getByRole("menuitem", { name: "Start" })).not.toHaveAttribute("aria-disabled", "true");
    for (const name of ["Shut Down", "Restart", "Suspend", "Resume", "Force Stop…"]) expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
  });

  it("does not start a template, and says what it is", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("golden"));
    expect(inspector().getByText(/A template: Proxmox makes machines of it/)).toBeInTheDocument();
    expect(inspector().getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("asks before stopping a machine by force, in a machine's words, and does nothing on Cancel", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("ubuntu"));
    fireEvent.click(inspector().getByRole("button", { name: "Force Stop…" }));
    const sheet = screen.getByRole("dialog", { name: "Stop ubuntu without shutting it down?" });
    expect(within(sheet).getByText(/what the guest had not written to disk is lost/)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));
    expect(api.containerAction).not.toHaveBeenCalled();
    fireEvent.click(inspector().getByRole("button", { name: "Force Stop…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Force Stop" }));
    await settle();
    expect(api.containerAction).toHaveBeenCalledWith("vm-ubuntu", "forceStop");
  });

  it("says that the guest did not react to a shutdown without offering to stop it by force", async () => {
    vi.mocked(api.containerAction).mockRejectedValue({ code: "vmStillRunning", args: { name: "ubuntu", seconds: 120 }, message: "" });
    show();
    await settle();
    fireEvent.mouseDown(row("ubuntu"));
    fireEvent.click(inspector().getByRole("button", { name: "Shut Down" }));
    await settle();
    expect(status()).toBe("Ubuntu did not shut down within 120 seconds and still runs: the guest did not react to the request.");
    expect(status()).not.toMatch(/Force Stop/);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says a console that is open already, a machine without a port, and a locked one, each in its own words", async () => {
    expect(errorText({ code: "vmConsoleBusy", args: { name: "ubuntu" }, message: "" })).toMatch(/^The serial console of ubuntu is open already.*Only one can be open at a time/);
    expect(errorText({ code: "vmNoSerial", args: { name: "legacy", id: "202", command: "qm set 202 -serial0 socket" }, message: "" })).toMatch(
      /^Legacy has no serial port.*run qm set 202 -serial0 socket, restart the machine/,
    );
    expect(errorText({ code: "containerSuspendFailed", args: { name: "ubuntu", reason: "VM 200 qmp command failed" }, message: "" })).toBe("Ubuntu could not be suspended: VM 200 qmp command failed.");
    const locked = profile("vm-ubuntu");
    locked.container!.current!.lock = "backup";
    vi.mocked(api.containerAction).mockRejectedValue({ code: "containerLocked", args: { name: "ubuntu", lock: "backup" }, message: "VM is locked (backup)" });
    show();
    await settle();
    expect(within(row("ubuntu")).getByRole("img", { name: "Locked (backup)" })).toBeInTheDocument();
    fireEvent.mouseDown(row("ubuntu"));
    fireEvent.click(inspector().getByRole("button", { name: "Restart" }));
    await settle();
    expect(status()).toMatch(/^Ubuntu is locked by Proxmox \(backup\)/);
  });

  it("says that Proxmox has no virtual machines where it has none", async () => {
    list.profiles = list.profiles.filter((p) => !isVm(p));
    list.engines[1] = { ...list.engines[1], running: 0, stopped: 0 };
    show();
    await settle();
    expect(screen.getByText("Proxmox on pve has no virtual machines.")).toBeInTheDocument();
  });

  it("holds a great many machines with very long names and addresses", async () => {
    const one = profile("vm-ubuntu");
    const long = `${"very-long-machine-name.".repeat(8)}example.internal`;
    list.profiles = [
      ...list.profiles.filter((p) => !isVm(p)),
      ...Array.from({ length: 300 }, (_, i) => ({
        ...one,
        id: `vm-${i}`,
        name: `${long}-${i}`,
        container: { ...one.container!, target: `id:${1000 + i}`, current: { ...one.container!.current!, id: String(1000 + i), name: `${long}-${i}`, addresses: Array.from({ length: 12 }, (_, n) => `fd00:${n}::${i}`) } },
      })),
    ];
    show();
    await settle();
    expect(rows().filter((line) => line.startsWith("very-long")).length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("+11");
  });

  it("says it all in Russian", async () => {
    applyLanguageSetting("ru");
    show();
    await settle();
    fireEvent.mouseDown(row("legacy"));
    expect(inspector().getByText("Виртуальная машина")).toBeInTheDocument();
    expect(inspector().getByText(/У этой машины нет последовательного порта/)).toBeInTheDocument();
    expect(inspector().getByRole("button", { name: "Как включить последовательную консоль" })).toBeInTheDocument();
    expect(mibText(1536)).toBe("1,5 ГиБ");
  });
});
