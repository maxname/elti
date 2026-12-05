import { describe, expect, it } from "vitest";

import { fitName, folderOfTitle, nameParts, programKind, programOf, shorterPaths, shownFolder } from "./tabName";

describe("the program a command line runs", () => {
  it("is the first word's file name, past variables and what runs it", () => {
    expect(programOf("vim notes.md")).toBe("vim");
    expect(programOf("/usr/bin/htop -d 10")).toBe("htop");
    expect(programOf("sudo -u postgres psql -d app")).toBe("psql");
    expect(programOf("RAILS_ENV=test bundle exec rspec")).toBe("bundle");
    expect(programOf("env FOO=1 nohup python3 worker.py")).toBe("python3");
    expect(programOf("time make -j8")).toBe("make");
  });

  it("is none for what runs in the shell itself, or cannot be told", () => {
    expect(programOf("cd /srv")).toBeNull();
    expect(programOf("export PATH=$PATH:/opt")).toBeNull();
    expect(programOf("(cd x && make)")).toBeNull();
    expect(programOf("")).toBeNull();
    expect(programOf(null)).toBeNull();
  });

  it("has an icon of its own when it is a known one", () => {
    expect(programKind("nvim")).toBe("editor");
    expect(programKind("htop")).toBe("monitor");
    expect(programKind("docker")).toBe("container");
    expect(programKind("python3.12")).toBe("python");
    expect(programKind("node.exe")).toBe("node");
    expect(programKind("sleep")).toBeNull();
  });
});

describe("a folder in a window title", () => {
  it("is read from the titles Debian, Ubuntu and Fedora shells set at the prompt", () => {
    expect(folderOfTitle("deploy@web-01: ~/app")).toBe("~/app");
    expect(folderOfTitle("deploy@web-01:/var/log")).toBe("/var/log");
    expect(folderOfTitle("root@db: ~")).toBe("~");
    expect(folderOfTitle("notes.md (~/docs) - VIM")).toBeNull();
    expect(folderOfTitle("htop")).toBeNull();
  });
});

describe("a folder as the bars show it", () => {
  it("has the home folder as ~, guessed on a host from the user", () => {
    expect(shownFolder("/Users/dev/code/api", "/Users/dev")).toBe("~/code/api");
    expect(shownFolder("/home/deploy/app", undefined, "deploy")).toBe("~/app");
    expect(shownFolder("/root/x", undefined, "root")).toBe("~/x");
    expect(shownFolder("/srv/app", undefined, "deploy")).toBe("/srv/app");
  });

  it("gets ever shorter: folders on the way to a letter, then the middle left out, then the last alone", () => {
    expect(shorterPaths("~/projects/acme/services/api")).toEqual([
      "~/projects/acme/services/api",
      "~/p/acme/services/api",
      "~/p/a/services/api",
      "~/p/a/s/api",
      "~/p/…/api",
      "…/api",
      "api",
    ]);
    expect(shorterPaths("/var/log")).toEqual(["/var/log", "/v/log", "…/log", "log"]);
    // A form no shorter than the one before is left out.
    expect(shorterPaths("~/.config/nvim/lua")).toEqual(["~/.config/nvim/lua", "~/.c/nvim/lua", "~/.c/n/lua", "…/lua", "lua"]);
    expect(shorterPaths("C:\\Users\\dev\\source\\repos")).toEqual(["C:\\Users\\dev\\source\\repos", "C:\\U\\dev\\source\\repos", "C:\\U\\d\\source\\repos", "C:\\U\\d\\s\\repos", "C:\\U\\…\\repos", "…\\repos", "repos"]);
    expect(shorterPaths("~")).toEqual(["~"]);
  });
});

describe("a pane's name", () => {
  const remote = { environment: "web-01", remote: true, user: "deploy" };

  it("is the program while one runs, else the folder, then the branch and the environment", () => {
    expect(nameParts({ cwd: "/home/deploy/app", branch: "main" }, remote)).toMatchObject({ main: "~/app", mainIs: "folder", secondary: ["main", "web-01"] });
    expect(nameParts({ cwd: "/home/deploy/app", branch: "main", program: "vim" }, remote)).toMatchObject({
      main: "vim",
      mainIs: "program",
      kind: "editor",
      secondary: ["main", "web-01"],
      folder: "~/app",
    });
    expect(nameParts({}, remote)).toMatchObject({ main: "web-01", mainIs: "environment", secondary: [] });
  });

  it("takes the folder from the terminal here first, then OSC 7, then the title", () => {
    const local = { environment: "zsh", home: "/Users/dev" };
    expect(nameParts({ seenCwd: "/Users/dev/a", cwd: "/elsewhere" }, local).main).toBe("~/a");
    expect(nameParts({ cwd: "/Users/dev/b" }, local).main).toBe("~/b");
    expect(nameParts({ shellTitle: "dev@studio: ~/c" }, local).main).toBe("~/c");
  });

  it("names a host's tab after a program's title where the shell has no hooks, never after a title here", () => {
    expect(nameParts({ shellTitle: "notes.md (~/docs) - VIM" }, remote)).toMatchObject({ main: "notes.md (~/docs) - VIM", mainIs: "title" });
    expect(nameParts({ shellTitle: "notes.md (~/docs) - VIM", hooked: true }, remote).mainIs).toBe("environment");
    expect(nameParts({ shellTitle: "Windows PowerShell" }, { environment: "PowerShell" }).mainIs).toBe("environment");
  });

  it("shows only what the settings ask for", () => {
    const pane = { cwd: "/home/deploy/app", branch: "main", program: "htop" };
    const shows = { folder: true, program: false, branch: false, environment: true };
    expect(nameParts(pane, { ...remote, shows })).toMatchObject({ main: "~/app", secondary: ["web-01"] });
    expect(nameParts(pane, { ...remote, shows: { folder: false, program: false, branch: true, environment: false } })).toMatchObject({
      main: "web-01",
      secondary: ["main"],
    });
  });
});

describe("a name in the room a tab has", () => {
  // A character is 7 pixels wide here.
  const measure = (main: string, secondary: string[]) => (main + secondary.map((part) => ` · ${part}`).join("")).length * 7;
  const parts = nameParts({ cwd: "/home/deploy/projects/acme/api", branch: "main" }, { environment: "web-01", remote: true, user: "deploy" });

  it("keeps all of it where it fits", () => {
    expect(fitName(parts, 400, measure)).toEqual({ main: "~/projects/acme/api", secondary: ["main", "web-01"] });
  });

  it("lets the environment go first, then the branch, then shortens the folder in the middle", () => {
    expect(fitName(parts, 27 * 7, measure)).toEqual({ main: "~/projects/acme/api", secondary: ["main"] });
    expect(fitName(parts, 19 * 7, measure)).toEqual({ main: "~/projects/acme/api", secondary: [] });
    expect(fitName(parts, 12 * 7, measure)).toEqual({ main: "~/p/acme/api", secondary: [] });
    expect(fitName(parts, 9 * 7, measure)).toEqual({ main: "~/p/a/api", secondary: [] });
    expect(fitName(parts, 8 * 7, measure)).toEqual({ main: "…/api", secondary: [] });
    expect(fitName(parts, 2 * 7, measure)).toEqual({ main: "api", secondary: [] });
  });

  it("does not shorten a program's name: the tab cuts it off", () => {
    const vim = nameParts({ program: "lazydocker" }, { environment: "web-01" });
    expect(fitName(vim, 20, measure)).toEqual({ main: "lazydocker", secondary: [] });
  });
});
