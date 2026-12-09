// What a change to the app means for its docs: the Docs check of a pull
// request (site/scripts/docs-check.ts) compares the app before and after the
// change, and names what users would see differently and the pages that
// probably describe it.
//
// Everything here works on two snapshots of the sources (a function from a
// path to its text at one revision), so that it can be tested on fixtures.

import { type Cli, type McpTool, parseCli, parseMcp } from "./cli.ts";
import { parseRemedies } from "./errors.ts";
import { SOURCES, type Tree, flatten } from "./repo.ts";
import { type Defaults, type Range, parseDefaults, parseRanges, settingGaps } from "./settings.ts";
import { type ShortcutsModule, shortcutSummary } from "./shortcuts.ts";
import { untranslated } from "./translations.ts";

/** A file's text at one revision, or null where it does not exist. */
export type Read = (path: string) => string | null;

/** src/lib/shortcuts.ts of a revision, loaded as a module. */
export type LoadShortcuts = (source: string) => Promise<ShortcutsModule>;

/** Where the Tauri commands are registered. */
export const TAURI_HANDLERS = "src-tauri/src/lib.rs";

/** The files whose change can change what the docs should say: the sources of the generated parts and the commands. */
export const WATCHED = [...Object.values(SOURCES), "src/lib/terminalLook.ts", TAURI_HANDLERS];

/** The pages of the docs, by slug under docs/ (the same in each language). */
export type Page = "hosts" | "terminal" | "files" | "port-forwarding" | "snippets" | "keys" | "vault" | "settings" | "cli" | "security" | "shortcuts" | "errors" | "install" | "environments" | "mobile";

/** Which page describes what a namespace of the catalogue words. */
export const NAMESPACE_PAGES: Record<string, Page[]> = {
  // Words used all over, of no page in particular.
  common: [],
  units: [],
  when: [],
  chrome: [],
  status: [],
  prompts: [],
  window: [],
  native: ["install"],
  errors: ["errors"],
  errorActions: ["errors"],
  // How the last action went: the status bar's line, and the phone's strip.
  notice: ["errors", "mobile"],
  messageHistory: ["errors"],
  tabs: ["terminal"],
  keys: ["keys"],
  sidebar: ["hosts"],
  forwards: ["port-forwarding"],
  palette: ["shortcuts", "terminal"],
  cli: ["cli"],
  app: ["install"],
  hosts: ["hosts"],
  colors: ["hosts"],
  hostEditor: ["hosts", "cli"],
  modernKeys: ["keys"],
  importConfig: ["hosts", "install"],
  clientImport: ["hosts", "import-termius", "import-putty", "import-mobaxterm", "import-securecrt", "import-royal-tsx", "import-iterm2"],
  hostSources: ["hosts"],
  importKnownHosts: ["keys"],
  settings: ["settings"],
  account: ["settings"],
  team: ["settings", "hosts"],
  assistant: ["terminal", "settings"],
  timedAccess: ["hosts", "cli", "security"],
  knownHosts: ["keys", "security"],
  snippets: ["snippets"],
  snippetRecipe: ["snippets"],
  permissions: ["files"],
  files: ["files"],
  fileEditor: ["files"],
  kubernetes: ["environments", "port-forwarding"],
  terminal: ["terminal"],
  connect: ["hosts", "security"],
  lock: ["vault"],
  snippetRun: ["snippets"],
  shortcuts: ["shortcuts"],
  // The View and Help menus and the Keyboard Shortcuts window, which the Keyboard shortcuts page describes.
  commands: ["shortcuts"],
  shortcutsWindow: ["shortcuts"],
  // The menus of rows, tabs and the terminal: each page says what its own offers.
  contextMenu: ["hosts", "files", "terminal", "mobile"],
  tableColumns: ["hosts", "files", "keys", "snippets", "port-forwarding", "environments"],
  closing: ["terminal", "settings"],
  environments: ["environments"],
  phone: ["mobile"],
  containers: ["environments"],
  vms: ["environments"],
  menuBar: ["port-forwarding"],
};

/** Which page describes a Tauri command, by the start of its name. */
const COMMAND_PAGES: [prefix: string, pages: Page[]][] = [
  ["ai_", ["terminal", "settings"]],
  ["agent_access_", ["hosts", "cli", "security"]],
  ["settings_", ["settings"]],
  ["team_", ["settings", "hosts"]],
  ["cli_", ["cli"]],
  ["tray_", ["port-forwarding"]],
  ["vault_", ["vault"]],
  ["host_", ["hosts"]],
  ["group_", ["hosts"]],
  ["key_", ["keys"]],
  ["known_host", ["keys", "security"]],
  ["ssh_config_", ["hosts"]],
  ["snippet_", ["snippets"]],
  ["exec_", ["snippets"]],
  ["forward_", ["port-forwarding"]],
  ["terminal_", ["terminal", "environments"]],
  ["environments_", ["environments"]],
  ["profile_", ["environments"]],
  ["container_", ["environments"]],
  ["kube_", ["environments"]],
  ["docker_", ["environments"]],
  ["local_", ["files"]],
  ["sftp_", ["files"]],
  ["file_edit_", ["files"]],
  ["file_compare", ["files"]],
  ["file_tools_", ["files"]],
  ["connect_", ["hosts"]],
];

/** The pages whose tables are made from the sources: they follow by themselves; the words around them do not. */
export const GENERATED: Partial<Record<Page, string>> = {
  settings: "the tables of settings",
  shortcuts: "the tables of keys",
  cli: "the commands and the MCP tools",
  errors: "the messages",
};

export interface Model {
  texts: Map<string, string>;
  commands: string[];
  settings: { defaults: Defaults; ranges: Record<string, Range> } | null;
  cli: Cli | null;
  mcp: McpTool[] | null;
  shortcuts: Record<string, { mac: string; other: string; group: string }> | null;
  remedies: Record<string, string[]>;
}

const attempt = <T>(make: () => T): T | null => {
  try {
    return make();
  } catch {
    return null;
  }
};

/** What the docs care about in one revision. A source that is missing or cannot be read counts as empty. */
export async function readModel(read: Read, loadShortcuts: LoadShortcuts): Promise<Model> {
  const en = read(SOURCES.en);
  const handlers = read(TAURI_HANDLERS) ?? "";
  const list = /generate_handler!\[([\s\S]*?)\]/.exec(handlers)?.[1] ?? "";
  const api = read(SOURCES.api);
  const settingsRs = read(SOURCES.settings);
  const shortcuts = read(SOURCES.shortcuts);
  return {
    texts: en ? flatten(JSON.parse(en) as Tree) : new Map(),
    commands: [...list.matchAll(/(?:\w+::)*(\w+)\s*(?:,|$)/g)].map((m) => m[1]),
    settings: attempt(() => ({ defaults: parseDefaults(api ?? ""), ranges: settingsRs ? parseRanges(settingsRs) : {} })),
    cli: attempt(() => parseCli(read(SOURCES.cli) ?? "")),
    mcp: attempt(() => parseMcp(read(SOURCES.mcp) ?? "")),
    shortcuts: shortcuts ? await loadShortcuts(shortcuts).then(shortcutSummary, () => null) : null,
    remedies: attempt(() => parseRemedies(read(SOURCES.errors) ?? "")) ?? {},
  };
}

export type Area = "texts" | "commands" | "settings" | "cli" | "mcp" | "shortcuts" | "errors";

export interface Finding {
  area: Area;
  /** What changed, one line each, in Markdown. */
  lines: string[];
  pages: Page[];
}

export interface Report {
  findings: Finding[];
  /** Things the site itself is missing to describe the new version (words for a setting, a translation). */
  wanting: string[];
  /** The pull request changes something under site/. */
  touchesSite: boolean;
  /** The pages, each once, in the order of the sidebar. */
  pages: Page[];
}

const PAGE_ORDER: Page[] = ["install", "mobile", "hosts", "terminal", "environments", "files", "port-forwarding", "snippets", "keys", "vault", "settings", "cli", "security", "shortcuts", "errors"];

/** How many lines of one kind a report lists before it sums up the rest. */
const LIMIT = 12;

function capped(lines: string[]): string[] {
  return lines.length <= LIMIT ? lines : [...lines.slice(0, LIMIT), `… and ${lines.length - LIMIT} more`];
}

const code = (text: string) => "`" + text.replace(/`/g, "ˋ") + "`";
const quote = (text: string) => (text.length > 80 ? `“${text.slice(0, 77)}…”` : `“${text}”`);
const pagesOf = (key: string): Page[] => NAMESPACE_PAGES[key.split(".")[0]] ?? [];

/** The difference of two key sets. */
function added<T>(before: Iterable<T>, after: Iterable<T>): T[] {
  const old = new Set(before);
  return [...after].filter((item) => !old.has(item));
}

function compareTexts(base: Model, head: Model): Finding[] {
  // Plural forms are one key.
  const keys = (texts: Map<string, string>) => new Set([...texts.keys()].map((key) => key.replace(/_(zero|one|two|few|many|other)$/, "")));
  const said = (texts: Map<string, string>, key: string) => texts.get(key) ?? texts.get(`${key}_other`) ?? "";
  const before = keys(base.texts);
  const after = keys(head.texts);
  const fresh = added(before, after);
  const gone = added(after, before);
  const reworded = [...head.texts].filter(([key, text]) => base.texts.has(key) && base.texts.get(key) !== text).map(([key]) => key);
  const lines = [
    ...capped(fresh.map((key) => `New text ${code(key)}: ${quote(said(head.texts, key))}`)),
    ...capped(gone.map((key) => `Removed text ${code(key)}: ${quote(said(base.texts, key))}`)),
    ...capped(reworded.map((key) => `Reworded ${code(key)}: ${quote(base.texts.get(key)!)} → ${quote(head.texts.get(key)!)}`)),
  ];
  return lines.length ? [{ area: "texts", lines, pages: [...new Set([...fresh, ...gone, ...reworded].flatMap(pagesOf))] }] : [];
}

function compareCommands(base: Model, head: Model): Finding[] {
  const pages = (name: string) => COMMAND_PAGES.find(([prefix]) => name.startsWith(prefix))?.[1] ?? [];
  const lines = [...added(base.commands, head.commands).map((c) => `New Tauri command ${code(c)}`), ...added(head.commands, base.commands).map((c) => `Removed Tauri command ${code(c)}`)];
  const names = [...added(base.commands, head.commands), ...added(head.commands, base.commands)];
  return lines.length ? [{ area: "commands", lines: capped(lines), pages: [...new Set(names.flatMap(pages))] }] : [];
}

function compareSettings(base: Model, head: Model): Finding[] {
  if (!head.settings) return [];
  const before = base.settings ?? { defaults: {}, ranges: {} };
  const after = head.settings;
  const lines: string[] = [];
  const show = (value: unknown) => code(JSON.stringify(value));
  for (const path of added(Object.keys(before.defaults), Object.keys(after.defaults))) lines.push(`New setting ${code(path)}, default ${show(after.defaults[path])}`);
  for (const path of added(Object.keys(after.defaults), Object.keys(before.defaults))) lines.push(`Removed setting ${code(path)}`);
  for (const [path, value] of Object.entries(after.defaults)) {
    if (path in before.defaults && before.defaults[path] !== value) lines.push(`Default of ${code(path)}: ${show(before.defaults[path])} → ${show(value)}`);
  }
  const range = (r: Range | undefined) => (r ? `${r.min}–${r.max ?? "∞"}` : "none");
  for (const path of new Set([...Object.keys(before.ranges), ...Object.keys(after.ranges)])) {
    if (range(before.ranges[path]) !== range(after.ranges[path])) lines.push(`Range of ${code(path)}: ${range(before.ranges[path])} → ${range(after.ranges[path])}`);
  }
  const vault = lines.some((line) => line.includes("`vault."));
  return lines.length ? [{ area: "settings", lines: capped(lines), pages: vault ? ["settings", "vault"] : ["settings"] }] : [];
}

function compareCli(base: Model, head: Model): Finding[] {
  const out: Finding[] = [];
  if (head.cli) {
    const describe = (cli: Cli | null) =>
      new Map((cli ? [...cli.commands.map((c) => [c.name, `${c.usage} — ${c.about}`] as const), ...cli.global.map((a) => [a.usage, `${a.usage} — ${a.help}`] as const)] : []) as [string, string][]);
    const args = (cli: Cli | null) => new Map((cli?.commands ?? []).flatMap((c) => c.args.map((a) => [`elti ${c.name} ${a.usage}`, a.help] as [string, string])));
    const lines: string[] = [];
    const [b, h] = [describe(base.cli), describe(head.cli)];
    for (const name of added(b.keys(), h.keys())) lines.push(`New: ${code(h.get(name)!)}`);
    for (const name of added(h.keys(), b.keys())) lines.push(`Removed: ${code(b.get(name)!)}`);
    for (const [name, line] of h) if (b.has(name) && b.get(name) !== line) lines.push(`Changed: ${code(b.get(name)!)} → ${code(line)}`);
    const [ba, ha] = [args(base.cli), args(head.cli)];
    for (const name of added(ba.keys(), ha.keys())) lines.push(`New argument ${code(name)}`);
    for (const name of added(ha.keys(), ba.keys())) lines.push(`Removed argument ${code(name)}`);
    for (const [name, help] of ha) if (ba.has(name) && ba.get(name) !== help) lines.push(`Argument ${code(name)} now says ${quote(help)}`);
    if (lines.length) out.push({ area: "cli", lines: capped(lines), pages: ["cli"] });
  }
  if (head.mcp) {
    const tools = (list: McpTool[] | null) => new Map((list ?? []).map((t) => [t.name, t]));
    const [b, h] = [tools(base.mcp), tools(head.mcp)];
    const lines: string[] = [];
    for (const name of added(b.keys(), h.keys())) lines.push(`New MCP tool ${code(name)}`);
    for (const name of added(h.keys(), b.keys())) lines.push(`Removed MCP tool ${code(name)}`);
    for (const [name, tool] of h) {
      const old = b.get(name);
      if (!old) continue;
      if (old.description !== tool.description) lines.push(`MCP tool ${code(name)} now says ${quote(tool.description)}`);
      const params = (t: McpTool) => t.params.map((p) => `${p.name}${p.required ? "" : "?"}: ${p.type}`).join(", ");
      if (params(old) !== params(tool)) lines.push(`Parameters of ${code(name)}: ${code(params(old) || "none")} → ${code(params(tool) || "none")}`);
    }
    if (lines.length) out.push({ area: "mcp", lines: capped(lines), pages: ["cli"] });
  }
  return out;
}

function compareShortcuts(base: Model, head: Model): Finding[] {
  if (!head.shortcuts) return [];
  const before = base.shortcuts ?? {};
  const lines: string[] = [];
  const word = (id: string) => head.texts.get(`shortcuts.${id}`) ?? base.texts.get(`shortcuts.${id}`) ?? id;
  for (const [id, keys] of Object.entries(head.shortcuts)) {
    const old = before[id];
    if (!old) lines.push(`New shortcut ${code(id)} (${word(id)}): ${code(keys.mac)} on a Mac, ${code(keys.other)} elsewhere`);
    else if (old.mac !== keys.mac || old.other !== keys.other) lines.push(`Shortcut ${code(id)} (${word(id)}): ${code(old.mac)} → ${code(keys.mac)} on a Mac, ${code(old.other)} → ${code(keys.other)} elsewhere`);
  }
  for (const id of added(Object.keys(head.shortcuts), Object.keys(before))) lines.push(`Removed shortcut ${code(id)} (${word(id)})`);
  // The terminal and files pages name some keys in their words too.
  const groups = new Set(lines.length ? Object.values({ ...before, ...head.shortcuts }).map((s) => s.group) : []);
  const pages: Page[] = ["shortcuts", ...(groups.has("terminal") ? (["terminal"] as Page[]) : []), ...(groups.has("files") ? (["files"] as Page[]) : [])];
  return lines.length ? [{ area: "shortcuts", lines: capped(lines), pages }] : [];
}

function compareRemedies(base: Model, head: Model): Finding[] {
  const lines: string[] = [];
  for (const [code_, actions] of Object.entries(head.remedies)) {
    const old = base.remedies[code_];
    if (old === undefined && Object.keys(base.remedies).length > 0) lines.push(`${code(code_)} now offers ${actions.map(code).join(", ") || "nothing"}`);
    else if (old !== undefined && old.join() !== actions.join()) lines.push(`${code(code_)} offers ${actions.map(code).join(", ") || "nothing"} instead of ${old.map(code).join(", ") || "nothing"}`);
  }
  return lines.length ? [{ area: "errors", lines: capped(lines), pages: ["errors"] }] : [];
}

/** What a change means for the docs. `changed` are the paths it touches. */
export function compare(base: Model, head: Model, changed: readonly string[]): Report {
  const findings = [...compareTexts(base, head), ...compareCommands(base, head), ...compareSettings(base, head), ...compareCli(base, head), ...compareShortcuts(base, head), ...compareRemedies(base, head)];
  const wanting: string[] = [];
  if (head.settings) {
    const has = (key: string) => [...head.texts.keys()].some((k) => k === key || k.startsWith(`${key}_`));
    const gaps = settingGaps(head.settings.defaults, undefined, head.texts.size ? has : undefined);
    for (const path of gaps.undescribed) wanting.push(`The setting ${code(path)} has no words in \`site/src/reference/settings.ts\` (SETTING_DOCS): the site lists it by its name.`);
    for (const key of gaps.missingWords) wanting.push(`\`site/src/reference/settings.ts\` names the words ${code(key)}, which the catalogue no longer has.`);
    for (const path of gaps.gone) wanting.push(`\`site/src/reference/settings.ts\` still describes ${code(path)}, which the app no longer has.`);
  }
  const english = [
    ...(head.cli ? [...head.cli.commands.flatMap((c) => [c.about, c.details, ...c.args.map((a) => a.help)]), ...head.cli.global.map((a) => a.help)] : []),
    ...(head.mcp ?? []).flatMap((t) => [t.description, ...t.params.map((p) => p.help)]),
  ];
  for (const words of untranslated(english)) wanting.push(`No Russian for ${quote(words)} in \`site/src/reference/translations.ts\`: the Russian page shows it in English.`);
  for (const words of untranslated(english, "zh")) wanting.push(`No Chinese for ${quote(words)} in \`site/src/reference/translations.ts\`: the Chinese page shows it in English.`);
  const pages = new Set(findings.flatMap((f) => f.pages));
  return {
    findings,
    wanting,
    touchesSite: changed.some((path) => path.startsWith("site/")),
    pages: PAGE_ORDER.filter((page) => pages.has(page)),
  };
}

const AREA_TITLES: Record<Area, string> = {
  texts: "Words of the interface (src/locales/en.json)",
  commands: "Tauri commands",
  settings: "Settings",
  cli: "The `elti` command",
  mcp: "MCP tools",
  shortcuts: "Keyboard shortcuts",
  errors: "Actions offered with errors",
};

/** Marks the comment the Docs check keeps on a pull request, to find it again. */
export const MARKER = "<!-- elti-docs-check -->";

/** Whether the report asks for a warning: user-facing changes, and neither the site nor the label. */
export function warns(report: Report, labels: readonly string[]): boolean {
  return (report.findings.length > 0 || report.wanting.length > 0) && !report.touchesSite && !labels.includes("docs-not-needed");
}

/** The report in Markdown, for the summary of the job and the comment on the pull request. */
export function markdown(report: Report, labels: readonly string[], site = "https://elti.sh"): string {
  const out = [MARKER, "### Docs check"];
  if (report.findings.length === 0 && report.wanting.length === 0) {
    out.push("Nothing users see seems to change here: no new or removed texts, settings, commands, keys or MCP tools.");
    return out.join("\n\n") + "\n";
  }
  if (labels.includes("docs-not-needed")) out.push("✅ Labelled `docs-not-needed`: no change to the site is expected.");
  else if (report.touchesSite) out.push("✅ This pull request changes the site as well. Check that the pages below say what the app now does.");
  else out.push("⚠️ This pull request changes what users see, but not the site (`site/`). Update the pages below, or label the pull request `docs-not-needed` if they need no change.");

  if (report.pages.length) {
    const lines = report.pages.map((page) => {
      const generated = GENERATED[page];
      const note = generated ? ` — ${generated} are made from the code and follow by themselves; check the words around them` : "";
      return `- [${page}](${site}/docs/${page}/): \`site/src/content/docs/{,ru/,zh/}docs/${page}.*\`${note}`;
    });
    out.push("**Pages that probably need a look**\n\n" + lines.join("\n"));
  }
  for (const finding of report.findings) {
    out.push(`<details><summary>${AREA_TITLES[finding.area]}</summary>\n\n${finding.lines.map((line) => `- ${line}`).join("\n")}\n\n</details>`);
  }
  if (report.wanting.length) out.push("**The site is missing**\n\n" + capped(report.wanting).map((line) => `- ${line}`).join("\n"));
  return out.join("\n\n") + "\n";
}
