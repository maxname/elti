// Profiles as the core lists them, for tests of the screens that show them.

import type { EnvironmentList, EnvironmentProfile } from "../lib/api";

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
    ...patch,
  };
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
  };
}
