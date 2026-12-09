// Profiles as the core lists them, for tests of the screens that show them.

import type { Container, ContainerEngine, EnvironmentList, EnvironmentProfile, Machine } from "../lib/api";

export function profile(patch: Partial<EnvironmentProfile> & Pick<EnvironmentProfile, "id" | "name">): EnvironmentProfile {
  return {
    foundName: null,
    foundKey: `shell:/bin/${patch.name}`,
    group: "local",
    groupLabel: null,
    program: `/bin/${patch.name}`,
    args: "-l",
    cwd: "",
    env: [],
    version: null,
    foundBy: "/etc/shells",
    hidden: false,
    hiddenWhy: null,
    inMenu: true,
    missing: false,
    firstChoice: false,
    wsl: null,
    lastOpenedAt: null,
    engine: null,
    container: null,
    ...patch,
  };
}

export function container(patch: Partial<Container> & Pick<Container, "id" | "name">): Container {
  return {
    image: "postgres:16-alpine",
    state: "running",
    exitCode: null,
    oomKilled: false,
    restarts: 0,
    startedAt: Date.now() - 3 * 3_600_000,
    finishedAt: null,
    ports: [],
    compose: null,
    user: "",
    workdir: "",
    hasBash: true,
    ...patch,
  };
}

export function engine(patch: Partial<ContainerEngine> & Pick<ContainerEngine, "id" | "name">): ContainerEngine {
  return {
    kind: "docker",
    context: patch.id.replace(/^docker:/, ""),
    connection: null,
    socket: null,
    rootless: false,
    machine: false,
    startWith: null,
    desktop: false,
    host: null,
    sudo: false,
    version: "27.4.0",
    problem: null,
    running: 0,
    stopped: 0,
    ...patch,
  };
}

/** The profile of a found container of Docker Desktop. */
export function boxProfile(id: string, current: Container, engineId = "docker:desktop-linux"): EnvironmentProfile {
  const target = current.compose ? `compose:${current.compose.project}/${current.compose.service}` : `name:${current.name}`;
  return profile({
    id,
    name: current.name,
    foundKey: `container:${engineId}/${target}`,
    foundBy: "Docker Desktop",
    group: "container",
    groupLabel: "Docker Desktop",
    program: current.hasBash === false ? "sh" : "bash",
    args: "",
    engine: engineId,
    container: {
      target,
      project: current.compose?.project ?? null,
      service: current.compose?.service ?? null,
      current,
      shell: { kind: "bashThenSh" },
      user: "",
      root: false,
    },
  });
}

/** A Mac with Docker Desktop running three containers, and colima stopped. */
export function dockerList(): EnvironmentList {
  const list = macList();
  const api = container({
    id: "3f2a9c1be7d4aa",
    name: "api-dev",
    image: "ghcr.io/acme/api:dev",
    ports: ["3000→3000"],
    compose: { project: "acme-api", service: "api", number: 1 },
    user: "node",
    workdir: "/app",
  });
  const db = container({ id: "5b1c", name: "postgres-16", ports: ["5432→5432"], hasBash: false });
  const migrate = container({
    id: "9d0e",
    name: "migrate",
    image: "ghcr.io/acme/api:dev",
    state: "exited",
    exitCode: 0,
    startedAt: null,
    finishedAt: Date.now() - 2 * 3_600_000,
    hasBash: null,
  });
  list.profiles.push(boxProfile("c-api", api), boxProfile("c-db", db), boxProfile("c-migrate", migrate));
  list.engines = [
    engine({ id: "docker:desktop-linux", name: "Docker Desktop", desktop: true, version: "Docker Desktop 4.37.1", running: 2, stopped: 1 }),
    engine({
      id: "docker:colima",
      name: "colima",
      startWith: "colima start",
      version: null,
      problem: {
        reason: { code: "engineNotRunningStart", args: { name: "colima", start: "colima start" }, message: "colima is not running" },
        actions: [{ kind: "tryAgain" }],
      },
    }),
  ];
  list.containersCheckedAt = Date.now();
  return list;
}

/** The saved hosts of {@link hostsList}, as the vault has them. */
export const SAVED_HOSTS = [
  { id: "h-staging", label: "staging-api", color: "teal" },
  { id: "h-db", label: "db-primary", color: "blue" },
  { id: "h-nas", label: "nas", color: null },
  { id: "h-pi", label: "pi-hole", color: null },
];

/**
 * {@link dockerList} with containers on saved hosts: Docker on staging-api
 * (two running), Podman on db-primary that refused sudo, nas not looked at
 * yet, and pi-hole with neither engine installed.
 */
export function hostsList(): EnvironmentList {
  const list = dockerList();
  const onHost = (id: string, current: Container, host: string, label: string, kind = "docker") => ({
    ...boxProfile(id, current, `ssh:${host}:${kind}`),
    foundBy: label,
    groupLabel: label,
  });
  list.profiles.push(
    onHost("s-api", container({ id: "a1", name: "api", image: "ghcr.io/acme/api:1.42", ports: ["8080"] }), "h-staging", "staging-api"),
    onHost("s-nginx", container({ id: "a2", name: "nginx", image: "nginx:1.27", ports: ["80", "443"], hasBash: null }), "h-staging", "staging-api"),
  );
  list.engines.push(
    engine({ id: "ssh:h-staging:docker", name: "staging-api", host: "h-staging", context: null, socket: "/var/run/docker.sock", version: "27.3.1", running: 2 }),
    engine({
      id: "ssh:h-db:podman",
      name: "db-primary",
      kind: "podman",
      host: "h-db",
      sudo: true,
      context: null,
      version: null,
      problem: {
        reason: { code: "hostSudoRefused", args: { name: "Podman", host: "db-primary", user: "deploy" }, message: "sudo -n on db-primary asks deploy for a password" },
        actions: [{ kind: "tryAgain" }],
      },
    }),
  );
  list.hosts = [
    { host: "h-staging", label: "staging-api", state: "looked", checkedAt: Date.now(), session: true },
    { host: "h-db", label: "db-primary", state: "looked", checkedAt: Date.now(), session: false },
    { host: "h-nas", label: "nas", state: "notLooked", session: false },
    { host: "h-pi", label: "pi-hole", state: "noEngine", checkedAt: Date.now(), session: false },
  ];
  return list;
}

/** What a Mac with zsh, bash and fish and one profile of the user's own lists. */
export function macList(): EnvironmentList {
  return {
    profiles: [
      profile({ id: "p-zsh", name: "zsh", version: "5.9", foundBy: "$SHELL", firstChoice: true }),
      profile({ id: "p-bash", name: "bash", version: "5.2.37", program: "/opt/homebrew/bin/bash", foundKey: "shell:/opt/homebrew/bin/bash" }),
      profile({ id: "p-fish", name: "fish", version: "3.7.1", program: "/opt/homebrew/bin/fish", foundKey: "shell:/opt/homebrew/bin/fish" }),
      profile({
        id: "p-api",
        name: "api dev",
        foundKey: null,
        foundBy: null,
        group: "custom",
        program: "/bin/zsh",
        args: "-l -c 'make dev'",
        cwd: "/Users/test/code/api",
        env: [{ name: "RUST_LOG", value: "debug" }],
        lastOpenedAt: Date.now() - 3_600_000,
      }),
    ],
    defaultProfile: "p-zsh",
    checkedAt: Date.now() - 60_000,
    loginMissing: null,
    engines: [],
    lookingForContainers: false,
    containersCheckedAt: Date.now() - 60_000,
    hosts: [],
    sweep: null,
  };
}

/** The id of the Proxmox LXC engine on the saved host pve of {@link pveList}. */
export const PVE = "ssh:h-pve:pct";

/** The profile of a found Proxmox container: it follows the VMID. */
export function ctProfile(id: string, current: Container): EnvironmentProfile {
  return {
    ...boxProfile(id, current, PVE),
    foundKey: `container:${PVE}/id:${current.id}`,
    foundBy: "pve",
    groupLabel: "pve",
    program: "bash",
    container: { target: `id:${current.id}`, project: null, service: null, current, shell: { kind: "bashThenSh" }, user: "", root: false },
  };
}

/**
 * {@link macList} with a saved host pve that has Proxmox LXC: web (101)
 * running at two addresses, db (102) stopped, and backup (107) running while
 * a backup holds it locked.
 */
export function pveList(): EnvironmentList {
  const list = macList();
  const ct = (id: string, name: string, patch: Partial<Container> = {}) =>
    container({ id, name, image: "debian", hasBash: null, startedAt: null, addresses: [], lock: null, ...patch });
  list.profiles.push(
    ctProfile("ct-web", ct("101", "web", { addresses: ["10.0.0.11", "fd00::11"] })),
    ctProfile("ct-db", ct("102", "db", { state: "exited", image: "ubuntu" })),
    ctProfile("ct-backup", ct("107", "backup", { lock: "backup", addresses: ["10.0.0.17"] })),
  );
  list.engines = [
    engine({
      id: PVE,
      name: "pve",
      kind: "proxmoxLxc",
      host: "h-pve",
      context: null,
      version: "9.3.1",
      running: 2,
      stopped: 1,
      actions: ["start", "shutdown", "restart", "forceStop"],
      askedAgain: true,
      ownUserOnly: true,
    }),
  ];
  list.hosts = [{ host: "h-pve", label: "pve", state: "looked", checkedAt: Date.now(), session: true }];
  list.containersCheckedAt = Date.now();
  return list;
}

/** The id of the Proxmox VM engine on the saved host pve of {@link vmList}. */
export const PVE_VM = "ssh:h-pve:qm";

/** What a machine's config and agent said: a serial port and an agent that answers, unless patched. */
export function machine(patch: Partial<Machine> = {}): Machine {
  return { configKnown: true, serial: true, agent: true, agentAnswers: true, template: false, memoryMb: 4096, diskMb: 32 * 1024, ...patch };
}

/** The profile of a found Proxmox virtual machine: it follows the VMID, and opens by its console. */
export function vmProfile(id: string, current: Container): EnvironmentProfile {
  return {
    ...boxProfile(id, current, PVE_VM),
    foundKey: `container:${PVE_VM}/id:${current.id}`,
    foundBy: "pve",
    groupLabel: "pve",
    program: "",
    container: { target: `id:${current.id}`, project: null, service: null, current, shell: { kind: "bashThenSh" }, user: "", root: false },
  };
}

/**
 * {@link pveList} with virtual machines on the same host: ubuntu (200) with a
 * serial port and an address, win11 (201) without a port but with an address
 * its agent told, legacy (202) with neither, frozen (203) paused, cold (204)
 * stopped, and golden (9000) a template.
 */
export function vmList(): EnvironmentList {
  const list = pveList();
  const vm = (id: string, name: string, facts: Partial<Machine> = {}, patch: Partial<Container> = {}) =>
    container({ id, name, image: "Linux", hasBash: null, startedAt: null, addresses: [], lock: null, vm: machine(facts), ...patch });
  list.profiles.push(
    vmProfile("vm-ubuntu", vm("200", "ubuntu", {}, { addresses: ["10.0.0.20"] })),
    vmProfile("vm-win", vm("201", "win11", { serial: false, memoryMb: 8192, diskMb: 64 * 1024 }, { image: "Windows 11", addresses: ["10.0.0.21", "10.0.0.121"] })),
    vmProfile("vm-legacy", vm("202", "legacy", { serial: false, agent: false, agentAnswers: null, memoryMb: 512 })),
    vmProfile("vm-frozen", vm("203", "frozen", { agentAnswers: null }, { state: "paused" })),
    vmProfile("vm-cold", vm("204", "cold", { agentAnswers: null }, { state: "exited" })),
    vmProfile("vm-golden", vm("9000", "golden", { template: true, agentAnswers: null }, { state: "exited" })),
  );
  list.engines.push(
    engine({
      id: PVE_VM,
      name: "pve",
      kind: "proxmoxVm",
      host: "h-pve",
      context: null,
      version: "9.3.1",
      running: 3,
      stopped: 3,
      actions: ["start", "shutdown", "restart", "forceStop", "suspend", "resume"],
      askedAgain: true,
      ownUserOnly: true,
      console: true,
    }),
  );
  return list;
}
