// Install Command-Line Tool… from the app menu: what the sheet says for each
// answer of the core, Replace only when asked, a failure tried again, and
// text that cannot be copied.

import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliInstall as Result } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { CliInstall } from "./CliInstall";

const INSTALLED: Result = {
  state: "installed",
  path: "/Users/me/.local/bin/elti",
  target: "/Applications/Elti.app/Contents/MacOS/elti",
  change: "created",
  pathHint: null,
};

/** The answers to `cli_install`, in turn; an Error is thrown. */
let answers: (Result | Error | Promise<Result>)[];
/** What each `cli_install` was asked: replace or not. */
let asked: boolean[];

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  answers = [];
  asked = [];
  mockIPC(
    (cmd, args) => {
      if (cmd !== "cli_install") return null;
      asked.push((args as { replace: boolean }).replace);
      const answer = answers.shift() ?? INSTALLED;
      // The message of an Error is the path the core could not create.
      if (answer instanceof Error)
        throw { code: "cli.cannotCreateDir", args: { path: answer.message, reason: "permission denied" }, message: "cannot create" };
      return answer;
    },
    { shouldMockEvents: true },
  );
});

afterEach(() => {
  // Unmounting stops listening to the menu: the mock has to be there for it.
  cleanup();
  clearMocks();
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
});

async function choose() {
  render(<CliInstall />);
  // The listener is set up after the first render.
  await act(async () => {});
  await act(() => emit("menu", "install-cli"));
  await act(async () => {});
}

describe("installing the command-line tool", () => {
  it("does nothing until the menu asks, nor for other menu items", async () => {
    render(<CliInstall />);
    await act(async () => {});
    await act(() => emit("menu", "close-tab"));
    expect(asked).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says where the link went and how to tell Claude about it, without a PATH note when there is no need", async () => {
    await choose();
    expect(asked).toEqual([false]);
    const sheet = screen.getByRole("dialog", { name: "The elti command is installed" });
    expect(sheet).toHaveTextContent("/Users/me/.local/bin/elti");
    expect(sheet).toHaveTextContent("/Applications/Elti.app/Contents/MacOS/elti");
    expect(sheet).toHaveTextContent("claude mcp add elti -- /Users/me/.local/bin/elti mcp");
    expect(sheet).toHaveTextContent('"command": "/Users/me/.local/bin/elti"');
    expect(sheet).not.toHaveTextContent("PATH");
    fireEvent.submit(sheet);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts a path with spaces or quotes in quotes for the shell, and escapes it for JSON", async () => {
    answers = [{ ...INSTALLED, path: "/Users/O'Neil/My Tools/elti" }];
    await choose();
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent(`claude mcp add elti -- '/Users/O'\\''Neil/My Tools/elti' mcp`);
    expect(sheet).toHaveTextContent('"command": "/Users/O\'Neil/My Tools/elti"');
  });

  it("says when it was there already", async () => {
    answers = [{ ...INSTALLED, change: "unchanged" }];
    await choose();
    expect(screen.getByRole("dialog", { name: "The elti command is already installed" })).toBeInTheDocument();
  });

  it("says what to add to the PATH, and where, when the shell does not find the link", async () => {
    answers = [
      {
        ...INSTALLED,
        pathHint: { checked: true, dir: "~/.local/bin", line: 'export PATH="$HOME/.local/bin:$PATH"', file: "~/.zshrc", once: false },
      },
    ];
    await choose();
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("~/.local/bin is not on your PATH");
    expect(sheet).toHaveTextContent("A terminal will not find elti by name yet. Add this line to ~/.zshrc");
    expect(sheet).toHaveTextContent('export PATH="$HOME/.local/bin:$PATH"');
  });

  it("words the PATH note as a precaution when the shell could not be asked, and as a command to run once", async () => {
    answers = [
      { ...INSTALLED, pathHint: { checked: false, dir: "~/.local/bin", line: "fish_add_path ~/.local/bin", file: null, once: true } },
    ];
    await choose();
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("Your PATH could not be checked");
    expect(sheet).toHaveTextContent("If a terminal does not find elti by name, ~/.local/bin is missing from your PATH. Run this once");
  });

  it("names no start-up file when it does not know the shell's", async () => {
    answers = [
      { ...INSTALLED, pathHint: { checked: true, dir: "~/.local/bin", line: "PATH=~/.local/bin:$PATH", file: null, once: false } },
    ];
    await choose();
    expect(screen.getByRole("dialog")).toHaveTextContent("Add this line to your shell's start-up file");
  });

  it("asks before replacing someone else's link, and replaces only on Replace", async () => {
    answers = [{ state: "occupied", path: "/Users/me/.local/bin/elti", linksTo: "/opt/other/elti" }, { ...INSTALLED, change: "replaced" }];
    await choose();
    let sheet = screen.getByRole("dialog", { name: "Another elti is in the way" });
    expect(sheet).toHaveTextContent("Replacing it removes the link; what it points to stays where it is.");
    expect(sheet).toHaveTextContent("/opt/other/elti");
    // The safe way out is the default.
    expect(within(sheet).getByRole("button", { name: /Cancel/ })).toHaveFocus();
    fireEvent.submit(sheet);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked).toEqual([false]);

    answers = [{ state: "occupied", path: "/Users/me/.local/bin/elti", linksTo: "/opt/other/elti" }, { ...INSTALLED, change: "replaced" }];
    await act(() => emit("menu", "install-cli"));
    await act(async () => {});
    sheet = screen.getByRole("dialog", { name: "Another elti is in the way" });
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: "Replace" })));
    expect(asked).toEqual([false, false, true]);
    expect(screen.getByRole("dialog", { name: "The elti command is installed" })).toBeInTheDocument();
  });

  it("warns that a file in the way is deleted, not a link", async () => {
    answers = [{ state: "occupied", path: "/Users/me/.local/bin/elti", linksTo: null }];
    await choose();
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("Replacing it deletes the file.");
    expect(sheet).not.toHaveTextContent("Links to");
  });

  it("says why it failed, and Try Again tries without replacing", async () => {
    answers = [new Error("/Users/me/.local/bin"), INSTALLED];
    await choose();
    const sheet = screen.getByRole("dialog", { name: "The elti command was not installed" });
    expect(sheet).toHaveTextContent("Cannot create /Users/me/.local/bin: permission denied.");
    await act(async () => fireEvent.submit(sheet));
    expect(asked).toEqual([false, false]);
    expect(screen.getByRole("dialog", { name: "The elti command is installed" })).toBeInTheDocument();
  });

  it("closes a failure on Cancel without trying again", async () => {
    answers = [new Error("no home folder")];
    await choose();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked).toEqual([false]);
  });

  it("asks the core once while it is still answering, however often the menu is chosen", async () => {
    let answer: (result: Result) => void = () => {};
    answers = [new Promise<Result>((resolve) => (answer = resolve))];
    render(<CliInstall />);
    await act(async () => {});
    await act(() => emit("menu", "install-cli"));
    await act(() => emit("menu", "install-cli"));
    expect(asked).toEqual([false]);
    await act(async () => answer(INSTALLED));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("copies each snippet, and says so when the clipboard refuses", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await choose();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy: Claude Code" })));
    expect(writeText).toHaveBeenCalledWith("claude mcp add elti -- /Users/me/.local/bin/elti mcp");
    expect(screen.getByRole("button", { name: "Copy: Claude Code" })).toHaveTextContent("Copied");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy: Claude Desktop" })));
    expect(screen.getByRole("alert")).toHaveTextContent("The text could not be copied.");
    expect(screen.getByRole("button", { name: "Copy: Claude Desktop" })).toHaveTextContent("Copy");
  });

  it("says it in Russian", async () => {
    applyLanguageSetting("ru");
    answers = [new Error("x"), { state: "occupied", path: "/p", linksTo: null }];
    await choose();
    const failed = screen.getByRole("dialog", { name: "Команда elti не установлена" });
    await act(async () => fireEvent.submit(failed));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Мешает другая программа elti" })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Заменить" })).toBeInTheDocument();
  });
});
