// What a terminal tab is called: the program running in it, or else the
// folder its shell is in, then the Git branch and the environment (the host,
// or the shell, container or profile on this computer). Where these come
// from: OSC 7 and the window title (OSC 0/2) from any shell, OSC 133 and
// OSC 1337 SetUserVar from the hooks Elti starts a shell on a host with
// (sshterm_core::terminal::integration), and for a shell on this computer the
// program in the terminal's foreground and the repository's HEAD, which the
// core reads (terminal/foreground.rs, git.rs).

import { ALL_OF_IT, type TabShows } from "./api";
import { homeShort } from "./environments";

/** What is known of what runs in a pane, besides where it runs. */
export interface PaneWhere {
  /** The folder the shell says it is in (OSC 7, OSC 9;9, iTerm2's CurrentDir). */
  cwd?: string | null;
  /** On this computer: the folder of the process in the terminal's foreground. */
  seenCwd?: string | null;
  /** The program running, `null` while the shell waits at its prompt. */
  program?: string | null;
  /** The command line it was started with, where the shell said (OSC 133). */
  command?: string | null;
  /** The Git branch of the folder, or the short commit of a detached HEAD. */
  branch?: string | null;
  detached?: boolean;
  /** The window title the shell or a program set (OSC 0/2). */
  shellTitle?: string | null;
  /** Whether the shell marks its prompts (OSC 133): then the title is a program's, not the folder's. */
  hooked?: boolean;
}

/** Programs with an icon of their own in the tab. */
export type ProgramKind = "editor" | "monitor" | "container" | "python" | "node" | "remote" | "pager" | "git" | "database" | "build" | "multiplexer";

const KINDS: Record<string, ProgramKind> = {};
for (const [kind, names] of Object.entries({
  editor: "vim vi nvim view vimdiff nano pico micro emacs hx helix kak joe ne mcedit",
  monitor: "htop top btop atop glances iotop nvtop bpytop gotop",
  container: "docker podman kubectl k9s nerdctl lazydocker docker-compose helm",
  python: "python python2 python3 ipython bpython pip pip3 uv poetry pytest jupyter",
  node: "node nodejs npm npx pnpm yarn deno bun tsx ts-node",
  remote: "ssh mosh telnet sftp scp rsync et",
  pager: "less more most man bat tail journalctl",
  git: "git tig lazygit gitui",
  database: "psql mysql mariadb sqlite3 redis-cli mongosh mongo pgcli mycli clickhouse-client usql",
  build: "make cargo go gcc g++ clang cmake ninja gradle mvn dotnet rustc",
  multiplexer: "tmux screen zellij",
}) as [ProgramKind, string][]) {
  for (const name of names.split(" ")) KINDS[name] = kind;
}

/** The kind of a program with an icon of its own; `null` for any other. */
export function programKind(program: string | null | undefined): ProgramKind | null {
  if (!program) return null;
  const name = program.toLowerCase().replace(/\.exe$/, "");
  return KINDS[name] ?? (/^python\d/.test(name) ? "python" : null);
}

/** Words that run in the shell itself, at once: not worth naming the tab after. */
const BUILTINS = new Set(
  "cd pushd popd dirs export unset set setopt unsetopt source . alias unalias history clear reset true false echo printf exit logout type hash jobs fg bg wait disown read let declare typeset local eval shift umask ulimit test [ [[ : z zoxide fnm __fnmcd".split(
    " ",
  ),
);

/** Words that run the next one: the program is the word after them. */
const RUNNERS = new Set(["sudo", "doas", "env", "nohup", "time", "command", "builtin", "exec", "nice", "noglob", "caffeinate", "ionice", "stdbuf", "chrt"]);

/** Options of sudo and doas that take a value of their own (`sudo -u postgres psql`). */
const RUNNER_VALUES = new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U", "-T"]);

/**
 * The program a command line runs (`sudo -u postgres psql -d app` → psql),
 * named as a file without its folder; `null` for one that runs in the shell
 * itself (`cd`, `export`) or that cannot be told.
 */
export function programOf(commandLine: string | null | undefined): string | null {
  if (!commandLine) return null;
  const words = commandLine.trim().match(/(?:[^\s'"]+|'[^']*'|"(?:\\.|[^"\\])*")+/g) ?? [];
  let runner: string | null = null;
  for (let index = 0; index < words.length; index++) {
    const word = words[index].replace(/^['"]|['"]$/g, "");
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (runner && word.startsWith("-")) {
      if (RUNNER_VALUES.has(word) && (runner === "sudo" || runner === "doas")) index++;
      continue;
    }
    if (RUNNERS.has(word)) {
      runner = word;
      continue;
    }
    if (/^[({!]/.test(word) || word === "") return null;
    const name = word.split(/[\\/]/).pop() ?? word;
    if (!name || BUILTINS.has(name)) return null;
    return name;
  }
  return null;
}

/**
 * The folder in a window title that a shell sets at its prompt, as Debian's
 * and Ubuntu's bash (`dev@web-01: ~/app`) and Fedora's (`dev@web-01:~/app`)
 * do; `null` for any other title.
 */
export function folderOfTitle(title: string | null | undefined): string | null {
  if (!title) return null;
  const match = /^[^\s@:]+@[^\s:]+:\s?((?:~|\/)\S?.*)$/.exec(title.trim());
  return match ? match[1].trim() : null;
}

/**
 * The folder as the bars show it: the home folder as `~`. On a host whose
 * home folder is not known it is taken to be where the user's usually is.
 */
export function shownFolder(path: string, home: string | undefined, user?: string): string {
  if (home) return homeShort(path, home);
  if (!user || path.startsWith("~")) return path;
  for (const guess of user === "root" ? ["/root"] : [`/home/${user}`, `/Users/${user}`, `/var/home/${user}`]) {
    const short = homeShort(path, guess);
    if (short !== path) return short;
  }
  return path;
}

/**
 * Ever shorter forms of a folder, longest first, to pick the longest that
 * fits: the folders on the way abbreviated to their first letter from the
 * left (`~/p/acme/api`), then the middle left out (`~/p/…/api`), then the
 * last folder alone.
 */
export function shorterPaths(path: string): string[] {
  const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
  const parts = path.split(sep);
  const out = [path];
  const push = (candidate: string) => {
    if (candidate.length < out[out.length - 1].length) out.push(candidate);
  };
  if (parts.length < 3) return out;
  const head = parts[0] === "" ? 1 : 0;
  const last = parts.length - 1;
  // A leading "~" or drive stays as it is.
  const first = head === 0 && /^(~|[A-Za-z]:)$/.test(parts[0]) ? 1 : head;
  const short = [...parts];
  for (let index = first; index < last; index++) {
    const part = parts[index];
    // A dot folder keeps its dot: `.config` → `.c`.
    short[index] = part.startsWith(".") ? part.slice(0, 2) : [...part][0] ?? part;
    push(short.join(sep));
  }
  // Then what is between the first folder and the last is left out.
  if (last - first >= 2) push([...short.slice(0, first + 1), "…", parts[last]].join(sep));
  push(`…${sep}${parts[last]}`);
  if (parts[last]) push(parts[last]);
  return out;
}

/** What a pane's name is made of. */
export interface NameParts {
  /** What the tab is called after. */
  main: string;
  mainIs: "program" | "folder" | "title" | "environment";
  /** Shorter forms of `main`, longest first, the first being `main` itself. */
  mains: string[];
  /** Said after it, quieter, in this order; the last gives way first. */
  secondary: string[];
  /** The program's icon, when it has one. */
  kind: ProgramKind | null;
  /** All of it, for the tooltip and the bars. */
  folder: string | null;
  program: string | null;
  command: string | null;
  branch: string | null;
  detached: boolean;
  environment: string;
}

/**
 * The parts of a pane's name. `environment`: the host's label, or the
 * profile's name; `remote`: the shell is on a host; `home`: the home folder,
 * where known; `user`: the user on the host, to guess the home folder there.
 */
export function nameParts(
  pane: PaneWhere,
  { environment, remote = false, home, user, shows = ALL_OF_IT }: { environment: string; remote?: boolean; home?: string; user?: string; shows?: TabShows },
): NameParts {
  const rawFolder = pane.seenCwd || pane.cwd || folderOfTitle(pane.shellTitle);
  const folder = rawFolder ? shownFolder(rawFolder, home, user) : null;
  const program = pane.program || null;
  // On a host, a title a program set, where the shell does not mark its prompts and the title is not a prompt's.
  // Titles on this computer are left alone: the terminal knows what runs there.
  const title = remote && !pane.hooked && pane.shellTitle?.trim() && !folderOfTitle(pane.shellTitle) ? pane.shellTitle.trim() : null;
  const branch = pane.branch || null;

  let main = environment;
  let mainIs: NameParts["mainIs"] = "environment";
  if (shows.program && program) {
    main = program;
    mainIs = "program";
  } else if (shows.folder && folder) {
    main = folder;
    mainIs = "folder";
  } else if (shows.program && title) {
    main = title;
    mainIs = "title";
  }
  const secondary = [shows.branch && branch, shows.environment && mainIs !== "environment" && environment].filter((part): part is string => !!part);
  return {
    main,
    mainIs,
    mains: mainIs === "folder" ? shorterPaths(main) : [main],
    secondary,
    kind: mainIs === "program" ? programKind(program) : null,
    folder,
    program,
    command: program ? pane.command || null : null,
    branch,
    detached: !!pane.detached,
    environment,
  };
}

/** What fits: the main word, maybe shortened, and what of the rest there is room for. */
export interface Fitted {
  main: string;
  secondary: string[];
}

/** Between the main word and each part after it. */
export const SEPARATOR = " · ";

/**
 * The longest name that fits `width`, with `measure` saying how wide a main
 * word and its secondary parts are: the rest gives way first, from the end,
 * then the folder is shortened. Nothing fits: the shortest form, which the
 * tab cuts off with an ellipsis.
 */
export function fitName(parts: Pick<NameParts, "mains" | "secondary">, width: number, measure: (main: string, secondary: string[]) => number): Fitted {
  if (!(width > 0)) return { main: parts.mains[0], secondary: parts.secondary };
  for (let keep = parts.secondary.length; keep >= 0; keep--) {
    const secondary = parts.secondary.slice(0, keep);
    if (measure(parts.mains[0], secondary) <= width) return { main: parts.mains[0], secondary };
  }
  for (const main of parts.mains.slice(1)) {
    if (measure(main, []) <= width) return { main, secondary: [] };
  }
  return { main: parts.mains[parts.mains.length - 1], secondary: [] };
}
