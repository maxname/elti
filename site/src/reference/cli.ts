// The `elti` command and its MCP server as the docs list them, read from the
// Rust sources of crates/elti-cli: the clap definitions of main.rs and the
// `#[tool]` functions of mcp.rs. Reading the sources (rather than running
// `elti --help`) keeps the site buildable without Rust.

export interface CliArg {
  /** As written in a usage line: `<host>`, `--timeout <SECONDS>`, `-n, --lines <COUNT>`, `--json`. */
  usage: string;
  /** Positional, or a flag or option. */
  positional: boolean;
  required: boolean;
  help: string;
  /** The default, when clap has one. */
  default: string | null;
  /** The environment variable that sets it. */
  env: string | null;
}

export interface CliCommand {
  /** `hosts`, `exec`. */
  name: string;
  /** The first line of its doc comment: what `elti help` shows beside it. */
  about: string;
  /** The rest of its doc comment. */
  details: string;
  args: CliArg[];
  /** `elti exec [--timeout <SECONDS>] <host> <command>...` */
  usage: string;
}

export interface Cli {
  name: string;
  about: string;
  /** Options every command takes. */
  global: CliArg[];
  commands: CliCommand[];
}

/** A Rust string literal's contents, with `\` line continuations and escapes read. */
function rustString(literal: string): string {
  return literal
    .replace(/\\\n\s*/g, "")
    .replace(/\\n/g, "\n")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

/** The value of `key = "…"` in an attribute's text. */
function stringAttr(attrs: string, key: string): string | null {
  const m = new RegExp(`\\b${key}\\s*=\\s*"((?:[^"\\\\]|\\\\[\\s\\S])*)"`).exec(attrs);
  return m ? rustString(m[1]) : null;
}

/** The text of a block that opens at `open` (a `{`), without its braces. */
function block(source: string, open: number): string {
  let depth = 0;
  for (let at = open; at < source.length; at++) {
    const c = source[at];
    if (c === '"') {
      for (at++; at < source.length && source[at] !== '"'; at++) if (source[at] === "\\") at++;
    } else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return source.slice(open + 1, at);
  }
  throw new Error("A block does not end");
}

interface Item {
  docs: string[];
  attrs: string[];
  /** The line after the doc comments and attributes. */
  line: string;
  /** Where that line starts. */
  at: number;
}

/**
 * The items of a block at its own depth: each with its doc comment lines and
 * attributes, and the line that declares it (a field, a variant, a fn).
 */
function items(body: string): Item[] {
  const out: Item[] = [];
  let docs: string[] = [];
  let attrs: string[] = [];
  let depth = 0;
  let at = 0;
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    const start = at;
    at += raw.length + 1;
    if (depth === 0) {
      if (line.startsWith("///")) {
        docs.push(line.replace(/^\/\/\/ ?/, ""));
        continue;
      }
      if (line.startsWith("#[")) {
        // An attribute may run over several lines.
        let text = line;
        let open = count(text, "[") - count(text, "]") + count(text, "(") - count(text, ")");
        while (open > 0 && i + 1 < lines.length) {
          i++;
          at += lines[i].length + 1;
          text += "\n" + lines[i];
          open = count(text, "[") - count(text, "]") + count(text, "(") - count(text, ")");
        }
        attrs.push(text);
        continue;
      }
      if (line && !line.startsWith("//")) {
        out.push({ docs, attrs, line, at: start });
        docs = [];
        attrs = [];
      }
    }
    depth += count(raw.replace(/"(?:[^"\\]|\\.)*"/g, ""), "{") - count(raw.replace(/"(?:[^"\\]|\\.)*"/g, ""), "}");
  }
  return out;
}

const count = (text: string, c: string) => text.split(c).length - 1;

/** A doc comment as clap reads it: the first paragraph is the short help. */
function docText(lines: string[]): { about: string; details: string } {
  const text = lines.join("\n").trim();
  const [first, ...rest] = text.split(/\n\s*\n/);
  return { about: first.replace(/\s*\n\s*/g, " ").replace(/\.$/, ""), details: rest.join("\n\n").replace(/([^\n])\n(?!\n)/g, "$1 ").trim() };
}

const kebab = (snake: string) => snake.replace(/_/g, "-");

/** The `#[arg(…)]` fields of a struct or variant body. */
function args(body: string): CliArg[] {
  const out: CliArg[] = [];
  for (const item of items(body)) {
    const field = /^(\w+)\s*:\s*([^,]+),?$/.exec(item.line);
    if (!field) continue;
    const [, name, type] = field;
    const arg = item.attrs.find((a) => a.startsWith("#[arg"));
    const spec = arg ? arg.slice(arg.indexOf("(") + 1, arg.lastIndexOf(")")) : "";
    if (/\bsubcommand\b/.test(item.attrs.join(" ")) || type.startsWith("Command")) continue;
    const long = /\blong\b(?!\s*=)/.test(spec) ? kebab(name) : stringAttr(spec, "long");
    const shortM = /\bshort\s*=\s*'(\w)'/.exec(spec) ?? (/\bshort\b(?!\s*=)/.test(spec) ? [, name[0]] : null);
    const short = shortM ? shortM[1] : null;
    const valueName = stringAttr(spec, "value_name") ?? name.toUpperCase();
    const flag = type.trim() === "bool";
    const many = type.startsWith("Vec<");
    const optional = type.startsWith("Option<");
    const defaultM = /\bdefault_value_t\s*=\s*([^,)]+)/.exec(spec) ?? /\bdefault_value\s*=\s*"([^"]*)"/.exec(spec);
    const env = stringAttr(spec, "env");
    const help = docText(item.docs).about;
    if (long || short) {
      const names = [short && `-${short}`, long && `--${long}`].filter(Boolean).join(", ");
      out.push({
        usage: flag ? names : `${names} <${valueName}>`,
        positional: false,
        required: /\brequired\s*=\s*true\b/.test(spec),
        help,
        default: defaultM ? defaultM[1].trim() : null,
        env,
      });
    } else {
      out.push({
        usage: `<${name}>${many ? "…" : ""}`,
        positional: true,
        required: !optional && (many ? /\brequired\s*=\s*true\b/.test(spec) : true),
        help,
        default: defaultM ? defaultM[1].trim() : null,
        env,
      });
    }
  }
  return out;
}

function usage(cli: string, name: string, list: CliArg[]): string {
  // The short name where there is one, as in `elti log [-n <COUNT>]`.
  const options = list.filter((a) => !a.positional).map((a) => (a.required ? a.usage : `[${a.usage.replace(/^(-\w), --[\w-]+/, "$1")}]`));
  const positionals = list.filter((a) => a.positional).map((a) => (a.required ? a.usage : `[${a.usage}]`));
  return [cli, name, ...options, ...positionals].join(" ");
}

/** The command line, from the clap definitions of crates/elti-cli/src/main.rs. */
export function parseCli(mainRs: string): Cli {
  const parser = /#\[derive\([^)]*\bParser\b[^)]*\)\]\s*#\[command\(([\s\S]*?)\)\]\s*(?:pub\s+)?struct\s+(\w+)\s*\{/.exec(mainRs);
  if (!parser) throw new Error("The clap Parser struct was not found in main.rs");
  const name = stringAttr(parser[1], "name") ?? "elti";
  const about = stringAttr(parser[1], "about") ?? "";
  const global = args(block(mainRs, parser.index + parser[0].length - 1));

  const sub = /#\[derive\([^)]*\bSubcommand\b[^)]*\)\]\s*(?:pub\s+)?enum\s+(\w+)\s*\{/.exec(mainRs);
  if (!sub) throw new Error("The clap Subcommand enum was not found in main.rs");
  const body = block(mainRs, sub.index + sub[0].length - 1);
  const commands: CliCommand[] = [];
  for (const item of items(body)) {
    const variant = /^(\w+)\s*(\{|,|$)/.exec(item.line);
    if (!variant) continue;
    const command = item.attrs.map((a) => stringAttr(a, "name")).find(Boolean) ?? variant[1].replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
    const list = variant[2] === "{" ? args(block(body, body.indexOf("{", item.at))) : [];
    const { about: summary, details } = docText(item.docs);
    commands.push({ name: command, about: summary, details, args: list, usage: usage(name, command, list) });
  }
  if (commands.length === 0) throw new Error("No commands were found in main.rs");
  return { name, about, global, commands };
}

export interface McpParam {
  name: string;
  type: string;
  required: boolean;
  help: string;
}

export interface McpTool {
  name: string;
  title: string | null;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  params: McpParam[];
}

/** The fields of each `#[derive(… JsonSchema …)] struct` in mcp.rs, by struct name. */
function paramStructs(mcpRs: string): Map<string, McpParam[]> {
  const out = new Map<string, McpParam[]>();
  for (const m of mcpRs.matchAll(/#\[derive\([^)]*\bJsonSchema\b[^)]*\)\]\s*(?:pub\s+)?struct\s+(\w+)\s*\{/g)) {
    const body = block(mcpRs, m.index + m[0].length - 1);
    const params: McpParam[] = [];
    for (const item of items(body)) {
      const field = /^(?:pub\s+)?(\w+)\s*:\s*([^,]+),?$/.exec(item.line);
      if (!field) continue;
      const type = field[2].trim();
      const optional = /^Option</.test(type);
      const inner = optional ? type.slice(7, -1) : type;
      const json = /^(u|i)\d+|usize|isize$/.test(inner) ? "integer" : /^f\d+$/.test(inner) ? "number" : inner === "bool" ? "boolean" : /^Vec</.test(inner) ? "array" : "string";
      params.push({ name: field[1], type: json, required: !optional, help: item.docs.join(" ").trim() });
    }
    out.set(m[1], params);
  }
  return out;
}

/** The tools of the MCP server, from the `#[tool(…)]` functions of crates/elti-cli/src/mcp.rs. */
export function parseMcp(mcpRs: string): McpTool[] {
  const structs = paramStructs(mcpRs);
  const tools: McpTool[] = [];
  for (const m of mcpRs.matchAll(/#\[tool\(([\s\S]*?)\)\]\s*(?:pub\s+)?async\s+fn\s+(\w+)\s*\(([^)]*\)?[^)]*)\)/g)) {
    const [, spec, name, signature] = m;
    const struct = /Parameters<(\w+)>/.exec(signature)?.[1];
    tools.push({
      name: stringAttr(spec, "name") ?? name,
      title: stringAttr(spec, "title"),
      description: stringAttr(spec, "description") ?? "",
      readOnly: /\bread_only_hint\s*=\s*true\b/.test(spec),
      destructive: /\bdestructive_hint\s*=\s*true\b/.test(spec),
      params: struct ? (structs.get(struct) ?? []) : [],
    });
  }
  if (tools.length === 0) throw new Error("No #[tool] functions were found in mcp.rs");
  return tools;
}
