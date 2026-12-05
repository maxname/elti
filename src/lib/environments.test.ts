import { describe, expect, it } from "vitest";

import { boxProfile, container, dockerList, engine, macList, profile } from "../test/environments";
import {
  commandLine,
  containerShell,
  containerStatus,
  engineGroups,
  engineWhere,
  groupProfiles,
  homeShort,
  isShowEnvironments,
  newTabKeys,
  offered,
  openCounts,
  paneProfile,
  shortVersion,
  showEnvironmentsKeys,
} from "./environments";
import { newPane } from "./store";

const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("profiles in groups", () => {
  it("go in the order of sources, a Visual Studio installation each in its own", () => {
    const groups = groupProfiles(
      [
        profile({ id: "c", name: "mine", group: "custom" }),
        profile({ id: "v1", name: "Developer PowerShell", group: "visualStudio", groupLabel: "Visual Studio 2022" }),
        profile({ id: "w", name: "Ubuntu", group: "wsl" }),
        profile({ id: "p", name: "pwsh" }),
        profile({ id: "v2", name: "Developer PowerShell", group: "visualStudio", groupLabel: "Visual Studio 2019" }),
        profile({ id: "g", name: "Git Bash", group: "unixTools" }),
      ],
      "windows",
    );
    expect(groups.map((g) => [g.label, g.profiles.map((p) => p.id)])).toEqual([
      ["Windows", ["p"]],
      ["WSL", ["w"]],
      ["Visual Studio 2022", ["v1"]],
      ["Visual Studio 2019", ["v2"]],
      ["Git, MSYS2, Cygwin", ["g"]],
      ["Custom", ["c"]],
    ]);
    expect(groupProfiles([profile({ id: "a", name: "sh" })], "android")[0].label).toBe("This phone");
    expect(groupProfiles([profile({ id: "a", name: "sh" })], "linux")[0].label).toBe("This computer");
  });
});

describe("the keys", () => {
  it("are ⌘T and ⇧⌘E on a Mac, Ctrl+Shift+T and Ctrl+Shift+M elsewhere", () => {
    expect([newTabKeys(true), showEnvironmentsKeys(true)]).toEqual(["⌘T", "⇧⌘E"]);
    expect([newTabKeys(false), showEnvironmentsKeys(false)]).toEqual(["Ctrl+Shift+T", "Ctrl+Shift+M"]);
    expect(isShowEnvironments(key("KeyE", { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isShowEnvironments(key("KeyE", { metaKey: true }), true)).toBe(false);
    expect(isShowEnvironments(key("KeyM", { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    // Ctrl+Shift+E splits a terminal to the right there.
    expect(isShowEnvironments(key("KeyE", { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isShowEnvironments(key("KeyM", { ctrlKey: true, shiftKey: true, altKey: true }), false)).toBe(false);
  });
});

describe("what is open with a profile", () => {
  it("counts the local panes with a shell open, those opened with the default as the default", () => {
    const list = macList();
    const open = (profileId: string | null) => ({ ...newPane(crypto.randomUUID(), null, null, profileId ? { id: profileId, name: "" } : null), status: "open" as const });
    const ended = { ...newPane("x", null, null, { id: "p-bash", name: "bash" }), status: "closed" as const };
    const counts = openCounts([open("p-bash"), open(null), open(null), ended], list);
    expect(Object.fromEntries(counts)).toEqual({ "p-bash": 1, "p-zsh": 2 });
    expect(paneProfile(open(null), null)).toBeNull();
  });
});

describe("words for a profile", () => {
  it("writes the home folder as ~, on a Mac and on Windows", () => {
    expect(homeShort("/Users/test/code", "/Users/test")).toBe("~/code");
    expect(homeShort("/Users/test", "/Users/test")).toBe("~");
    expect(homeShort("/Users/tester", "/Users/test")).toBe("/Users/tester");
    expect(homeShort("C:\\Users\\dev\\source", "C:\\Users\\dev")).toBe("~\\source");
    expect(homeShort("/x", undefined)).toBe("/x");
  });

  it("puts a command on one line, and a version short", () => {
    expect(commandLine(profile({ id: "a", name: "fish", program: "/Users/test/.local/bin/fish", args: "" }), "/Users/test")).toBe("~/.local/bin/fish");
    expect(commandLine(profile({ id: "a", name: "zsh" }))).toBe("/bin/zsh -l");
    const wsl = profile({ id: "w", name: "Ubuntu", program: "C:\\Windows\\System32\\wsl.exe", args: "-d Ubuntu --cd ~" });
    expect(commandLine(wsl)).toBe("wsl.exe -d Ubuntu --cd ~");
    expect(commandLine(wsl, undefined, true)).toBe("C:\\Windows\\System32\\wsl.exe -d Ubuntu --cd ~");
    expect(commandLine(profile({ id: "p", name: "pwsh", program: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", args: "-NoLogo" }))).toBe("pwsh.exe -NoLogo");
    // Git's bash is not on PATH: its whole path tells it from WSL's.
    expect(commandLine(profile({ id: "g", name: "Git Bash", program: "C:\\Program Files\\Git\\bin\\bash.exe", args: "" }))).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
    expect(shortVersion("5.2.37")).toBe("5.2");
    expect(shortVersion("3")).toBe("3");
  });

  it("offers only the shown ones, offered in the menu, and still there", () => {
    const list = macList();
    list.profiles[0].hidden = true;
    list.profiles[1].inMenu = false;
    list.profiles[2].missing = true;
    expect(offered(list).map((p) => p.id)).toEqual(["p-api"]);
    expect(offered(null)).toEqual([]);
  });
});

describe("containers", () => {
  const now = new Date(2026, 11, 4, 12, 0).getTime();

  it("say how a container is, with its lamp", () => {
    expect(containerStatus(container({ id: "a", name: "a", startedAt: now - 3 * 3_600_000 }), now)).toEqual({ text: "Running, 3 h", tone: "good" });
    expect(containerStatus(container({ id: "a", name: "a", startedAt: now - 45_000 }), now).text).toBe("Running, 45 s");
    expect(containerStatus(container({ id: "a", name: "a", state: "exited", exitCode: 0, finishedAt: now - 2 * 86_400_000 }), now)).toEqual({
      text: "Exited (0) 2 d ago",
      tone: "off",
    });
    expect(containerStatus(container({ id: "a", name: "a", state: "exited", exitCode: 137, finishedAt: now - 60_000 }), now)).toEqual({
      text: "Exited (137) 1 min ago",
      tone: "bad",
    });
    expect(containerStatus(container({ id: "a", name: "a", state: "restarting", restarts: 4 }), now)).toEqual({ text: "Restarting (4)", tone: "warn" });
    expect(containerStatus(null, now)).toEqual({ text: "Not there", tone: "off" });
  });

  it("say sh where a container has no bash", () => {
    expect(containerShell(boxProfile("c", container({ id: "a", name: "db", hasBash: false })))).toEqual({ shell: "sh", note: "no bash" });
    expect(containerShell(boxProfile("c", container({ id: "a", name: "api" })))).toEqual({ shell: "bash", note: null });
  });

  it("go in a group for each engine, one that did not answer with no containers", () => {
    const list = dockerList();
    const groups = engineGroups(list.profiles, list.engines);
    expect(groups.map((g) => [g.label, g.profiles.map((p) => p.name)])).toEqual([
      ["Docker Desktop", ["api-dev", "postgres-16", "migrate"]],
      ["colima", []],
    ]);
    // An engine that answered and has none says nothing.
    expect(engineGroups([], [engine({ id: "docker:default", name: "Docker" })])).toEqual([]);
    // A profile of an engine no longer found keeps a group of its own.
    const gone = { ...boxProfile("c-old", container({ id: "z", name: "old" }), "docker:orbstack"), groupLabel: "OrbStack" };
    expect(engineGroups([gone], []).map((g) => g.label)).toEqual(["OrbStack"]);
  });

  it("say where an engine is", () => {
    expect(engineWhere(engine({ id: "docker:colima", name: "colima" }))).toBe("context colima");
    expect(engineWhere(engine({ id: "docker:default", name: "Docker", context: "default", socket: "/var/run/docker.sock" }))).toBe("/var/run/docker.sock");
    expect(engineWhere(engine({ id: "podman:rootless", name: "Podman", kind: "podman", context: null, rootless: true, socket: "/run/user/1000/podman/podman.sock" }))).toBe(
      "rootless, /run/user/1000/podman/podman.sock",
    );
    expect(engineWhere(engine({ id: "podman:machine", name: "Podman", kind: "podman", context: null, machine: true }))).toBe("Podman machine");
  });
});
