import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCli, parseMcp } from "../src/reference/cli.ts";
import { fixture } from "./helpers.ts";

describe("the command line", () => {
  const cli = parseCli(fixture("change/head/crates/elti-cli/src/main.rs"));

  it("has its name, what it is about and its global options", () => {
    assert.equal(cli.name, "elti");
    assert.equal(cli.about, "Work on the SSH hosts you shared with agents in Elti");
    assert.deepEqual(cli.global, [{ usage: "--data-dir <DIR>", positional: false, required: false, help: "Use the vault in this directory", default: null, env: "ELTI_DATA_DIR" }]);
  });

  it("has each command with its doc comment and a usage line", () => {
    assert.deepEqual(
      cli.commands.map((c) => [c.name, c.usage, c.about, c.details]),
      [
        ["hosts", "elti hosts [--json]", "List the hosts shared with agents", ""],
        ["exec", "elti exec [--timeout <SECONDS>] <host> <command>…", "Run a command on a shared host", "The command gets no terminal and no input."],
        ["mcp", "elti mcp", "Serve the Model Context Protocol on standard input and output", ""],
      ],
    );
  });

  it("reads short names and defaults", () => {
    const log = parseCli(`
#[derive(Parser)]
#[command(name = "elti", about = "x")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    /// Show what was done
    Log {
        /// How many to show
        #[arg(short = 'n', long, default_value_t = 20, value_name = "COUNT")]
        lines: usize,
    },
}`);
    assert.deepEqual(log.commands[0].args, [{ usage: "-n, --lines <COUNT>", positional: false, required: false, help: "How many to show", default: "20", env: null }]);
    assert.equal(log.commands[0].usage, "elti log [-n <COUNT>]");
  });

  it("fails loudly when the definitions are not where it looks", () => {
    assert.throws(() => parseCli("fn main() {}"), /Parser struct was not found/);
  });
});

describe("the MCP tools", () => {
  const tools = parseMcp(fixture("change/base/crates/elti-cli/src/mcp.rs"));

  it("have their names, descriptions with lines joined, hints and parameters", () => {
    assert.deepEqual(tools, [
      { name: "list_hosts", title: "List shared hosts", description: "List the SSH hosts the user has shared with agents in Elti. Only these hosts can be used by the other tools.", readOnly: true, destructive: false, params: [] },
      {
        name: "read_file",
        title: "Read a file on a host",
        description: "Read a text file on a shared host.",
        readOnly: true,
        destructive: false,
        params: [
          { name: "host", type: "string", required: true, help: "Label or id of a shared host." },
          { name: "path", type: "string", required: true, help: "The file." },
        ],
      },
    ]);
  });

  it("read optional and numeric parameters", () => {
    const [tool] = parseMcp(`
#[derive(Debug, Deserialize, JsonSchema)]
struct Run {
    /// How long.
    timeout_seconds: Option<u64>,
}
    #[tool(description = "Run it.")]
    async fn run_command(&self, Parameters(args): Parameters<Run>) -> CallToolResult {}
`);
    assert.deepEqual(tool.params, [{ name: "timeout_seconds", type: "integer", required: false, help: "How long." }]);
  });
});
