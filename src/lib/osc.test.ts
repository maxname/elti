import { describe, expect, it } from "vitest";

import { cwdOfOsc7, cwdOfOsc9, fromBase64, itermReport, shellMark } from "./osc";

describe("OSC 7", () => {
  it("reads the folder of a file URL, decoded, with a Windows drive as Windows writes it", () => {
    expect(cwdOfOsc7("file://web-01/srv/acme%20api")).toBe("/srv/acme api");
    expect(cwdOfOsc7("file:///home/dev/проект")).toBe("/home/dev/проект");
    expect(cwdOfOsc7("file://PC/C:/Users/dev")).toBe("C:\\Users\\dev");
    expect(cwdOfOsc7("file://host")).toBeNull();
  });
});

describe("OSC 9;9", () => {
  it("is a folder, quoted or not; any other OSC 9 is a notification", () => {
    expect(cwdOfOsc9('9;"C:\\Users\\dev\\source"')).toBe("C:\\Users\\dev\\source");
    expect(cwdOfOsc9("9;C:\\Work")).toBe("C:\\Work");
    expect(cwdOfOsc9("Build finished")).toBeNull();
    expect(cwdOfOsc9("4;1;50")).toBeNull();
  });
});

describe("OSC 133", () => {
  it("marks prompts and commands, with the command line and how it ended", () => {
    expect(shellMark("A")).toEqual({ mark: "A" });
    expect(shellMark("B")).toEqual({ mark: "B" });
    expect(shellMark("C")).toEqual({ mark: "C", commandLine: null });
    expect(shellMark("C;cmdline_url=vim%20notes.md")).toEqual({ mark: "C", commandLine: "vim notes.md" });
    // What Elti's bash and zsh hooks escape: % and ; and line breaks, nothing else.
    expect(shellMark("C;cmdline_url=echo 50%25%3B ls")).toEqual({ mark: "C", commandLine: "echo 50%; ls" });
    expect(shellMark("C;cmdline=make test")).toEqual({ mark: "C", commandLine: "make test" });
    expect(shellMark("D;0")).toEqual({ mark: "D", exitCode: 0 });
    expect(shellMark("D;130")).toEqual({ mark: "D", exitCode: 130 });
    expect(shellMark("D")).toEqual({ mark: "D", exitCode: null });
    expect(shellMark("P;k=i")).toBeNull();
  });

  it("takes a command line whose % was never escaped as it is", () => {
    expect(shellMark("C;cmdline_url=printf %d 5")).toEqual({ mark: "C", commandLine: "printf %d 5" });
  });
});

describe("OSC 1337", () => {
  it("reads user variables in base64, as iTerm2 and WezTerm send them", () => {
    expect(itermReport("SetUserVar=gitBranch=ZmVhdHVyZS90YWJz")).toEqual({ kind: "userVar", name: "gitBranch", value: "feature/tabs" });
    expect(itermReport("SetUserVar=gitBranch=")).toEqual({ kind: "userVar", name: "gitBranch", value: "" });
    expect(itermReport("SetUserVar=gitBranch=0LLQtdGC0LrQsA==")).toEqual({ kind: "userVar", name: "gitBranch", value: "ветка" });
    expect(itermReport("SetUserVar=gitBranch=not base64!")).toBeNull();
    expect(itermReport("CurrentDir=/srv/app")).toEqual({ kind: "currentDir", path: "/srv/app" });
    expect(itermReport("File=inline=1:AAAA")).toBeNull();
  });

  it("decodes UTF-8, and refuses what is not", () => {
    expect(fromBase64("bWFpbg==")).toBe("main");
    expect(fromBase64("/w==")).toBeNull();
  });
});
