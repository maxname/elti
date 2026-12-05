// What a shell says of itself beside its output, kept on its pane for the
// tab's name: the folder, the command it runs, the Git branch on a host, and
// the window title. See src/lib/osc.ts for the sequences, src/lib/tabName.ts
// for the name made of them.

import type { Terminal } from "@xterm/xterm";

import { cwdOfOsc7, cwdOfOsc9, itermReport, shellMark } from "../../lib/osc";
import { type TerminalPane, allPanes, useStore } from "../../lib/store";
import { programOf } from "../../lib/tabName";

type Where = Partial<Pick<TerminalPane, "cwd" | "seenCwd" | "program" | "command" | "branch" | "detached" | "shellTitle" | "hooked">>;

/** Changes the pane where `patch` says something new: a shell repeats itself at every prompt. */
export function patchPane(paneId: string, patch: Where): void {
  const state = useStore.getState();
  const pane = allPanes(state.tabs).find((p) => p.id === paneId);
  if (!pane) return;
  const changed = (Object.keys(patch) as (keyof Where)[]).some((key) => (pane[key] ?? null) !== (patch[key] ?? null));
  if (changed) state.updateTerminal(paneId, patch);
}

/**
 * A command shows in the tab once it has run this long: one that is over
 * at once (`ls`, `git status`) does not flicker through it.
 */
export const PROGRAM_AFTER = 300;

/**
 * Listens to what the shell of pane `paneId` says of itself. On this
 * computer the core tells which program runs and the repository's branch is
 * read from its folder; on a host (`remote`) the shell's hooks say both.
 * Returns what stops listening.
 */
export function listenToShell(term: Terminal, paneId: string, remote: boolean): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const folder = (cwd: string | null) => {
    if (cwd !== null) patchPane(paneId, { cwd });
  };
  const handlers = [
    term.parser.registerOscHandler(7, (data) => {
      folder(cwdOfOsc7(data));
      return true;
    }),
    // OSC 9 is a notification as well: only 9;9 is a folder, the rest is left to whoever else listens.
    term.parser.registerOscHandler(9, (data) => {
      const cwd = cwdOfOsc9(data);
      folder(cwd);
      return cwd !== null;
    }),
    term.parser.registerOscHandler(133, (data) => {
      const mark = shellMark(data);
      if (!mark) return true;
      if (mark.mark === "A") {
        clearTimeout(timer);
        patchPane(paneId, remote ? { hooked: true, program: null, command: null } : { hooked: true });
      } else if (mark.mark === "C" && remote) {
        clearTimeout(timer);
        const command = mark.commandLine;
        const program = programOf(command);
        if (program) timer = setTimeout(() => patchPane(paneId, { program, command }), PROGRAM_AFTER);
      } else if (mark.mark === "D" && remote) {
        clearTimeout(timer);
        patchPane(paneId, { program: null, command: null });
      }
      return true;
    }),
    term.parser.registerOscHandler(1337, (data) => {
      const report = itermReport(data);
      if (report?.kind === "currentDir") folder(report.path);
      // Here the branch is read from the folder; a host's shell says it.
      if (report?.kind === "userVar" && report.name === "gitBranch" && remote) {
        patchPane(paneId, { branch: report.value.trim() || null, detached: false });
      }
      // Other things iTerm2 knows (images, marks) are not Elti's: xterm.js ignores them.
      return report !== null;
    }),
  ];
  const onTitle = term.onTitleChange((title) => patchPane(paneId, { shellTitle: title || null }));
  return () => {
    clearTimeout(timer);
    for (const handler of handlers) handler.dispose();
    onTitle.dispose();
  };
}
