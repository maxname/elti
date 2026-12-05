// Profiles as the core lists them, for tests of the screens that show them.

import type { Container, ContainerEngine, EnvironmentList, EnvironmentProfile } from "../lib/api";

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
  };
}
