---
title: "The elti command and MCP"
description: "Run commands, read and write files and start tunnels on the hosts you share, from scripts and from AI agents over the Model Context Protocol."
---

Elti ships with a command-line tool, `elti`, for the hosts you choose to share. It works beside the running app, never instead of it: the app owns the vault, and `elti` opens it read-only.

## What an agent may do

- **Only shared hosts.** Sharing is off for every host until you turn on **Share this host with agents** in its editor. The jump hosts a shared host is reached through need no flag of their own.
- **Nothing secret leaves.** `elti` never prints a password or a key.
- **Nobody is asked.** `elti` declines anything that would need a person to decide: a host key that is not trusted yet (connect to the host in Elti once first), or a password, code or passphrase that the vault does not keep.
- **Everything is noted.** Every command, every file read or written, every tunnel, and every attempt that was turned down goes into a journal; `elti log` shows it.
- **A locked vault stops it.** While the vault is locked in Elti, every command and MCP tool says so and does nothing.
- The vault is read afresh before every operation, so sharing a host or taking it back takes effect at once. `elti` connects with the keep-alive, timeout and SSH agent settings of the app.

## Installing the command

**Elti › Install Command-Line Tool…** puts a link to the `elti` inside the app in `~/.local/bin`, so it stays up to date with Elti; if you move the app, install the command again. If `~/.local/bin` is not on your `PATH`, the sheet gives the line to add to your shell's start-up file, and the commands for Claude Code and Claude Desktop.

## Commands

```text
elti hosts [--json]                         list the shared hosts
elti exec <host> [--timeout <s>] <command>  run a command, pass its output and exit code through
elti log [-n <count>]                       show what was done through elti
elti mcp                                    serve the Model Context Protocol on stdin and stdout
```

- `<host>` is a host's label or id.
- `elti exec` runs the command with no terminal and no input. Its output and exit code are passed through. If the host cannot be reached, `elti` exits with 255; a command cut off by `--timeout` exits with 124 and may still be running on the host.
- `elti log` shows the latest 20 entries by default.
- `--data-dir <dir>` (or `ELTI_DATA_DIR`) uses the vault in that directory, with the `master.key` beside it, instead of the app's.

```console
$ elti hosts
LABEL        ADDRESS                       GROUP       TAGS
web-01       deploy@10.0.4.21              Production  nginx
web-02       deploy@10.0.4.22              Production  nginx
staging-api  deploy@staging.northwind.dev  Staging     api

5 more in Elti are not shared.
To share a host, open it in Elti's host editor and turn on agent access.
$ elti exec web-01 systemctl is-active nginx
active
```

## MCP server

`elti mcp` serves the Model Context Protocol on standard input and output, with these tools:

| Tool | What it does |
| --- | --- |
| `list_hosts` | The hosts shared with agents. |
| `run_command` | Runs a command on a shared host and returns its output and exit code. No terminal and no input, so anything that asks a question fails or ends at once. 60 seconds unless given another limit, at most 600; long output is cut in the middle. |
| `list_directory` | Lists a directory: kind, permissions, size, time of last change and name of each entry. |
| `read_file` | Reads a text file, up to 256 KiB unless asked for more, at most 1 MiB. |
| `write_file` | Writes a text file of up to 1 MiB, replacing it if it exists. Its directory must exist. |
| `list_port_forwards` | The port forwarding rules of shared hosts, and whether each is running in this server. |
| `start_port_forward` | Starts one of those rules. It runs inside the MCP server and stops when the server does. |
| `stop_port_forward` | Stops a rule started with `start_port_forward`. |

Rules are made and edited in Elti, not through MCP. A connection to a host that nobody has used for 5 minutes is closed.

### Pointing a client at it

For Claude Code:

```bash
claude mcp add elti -- ~/.local/bin/elti mcp
```

For Claude Desktop and other clients that read an `mcpServers` list:

```json
{
  "mcpServers": {
    "elti": { "command": "elti", "args": ["mcp"] }
  }
}
```

Clients that are not started from a shell may need the full path, `~/.local/bin/elti`, spelled out; the Install sheet shows it.

## The journal

The journal is `agent-log.jsonl` beside the vault, one JSON object per line, readable by you alone. Each entry has the time, whether it came through the command line or MCP, the tool, the host, the command, path or rule, the outcome and how long it took. The contents of files are never recorded.
