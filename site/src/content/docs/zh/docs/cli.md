---
title: "elti 命令与 MCP"
description: "在脚本中，以及通过 Model Context Protocol 在 AI 智能体中，对你共享的主机运行命令、读写文件和启动隧道。"
---

Elti 附带一个命令行工具 `elti`，用于你选择共享的主机。它与正在运行的应用并行工作，而不是取代应用：保管库归应用所有，`elti` 只以只读方式打开它。

## 智能体可以做什么

- **只限共享的主机。** 每台主机默认都不共享，直到你在其编辑器中开启 **将此主机共享给智能体**。访问共享主机途经的跳板机不需要单独开启。
- **机密不会外泄。** `elti` 从不输出密码或密钥。
- **不会询问任何人。** `elti` 会拒绝任何需要由人来决定的操作：尚未信任的主机密钥（请先在 Elti 中连接该主机一次），或保管库中没有保存的密码、验证码或密码短语。
- **一切都有记录。** 每条命令、每次文件读写、每条隧道，以及每次被拒绝的尝试都会写入日志；`elti log` 可以查看。
- **保管库锁定时停止工作。** 在 Elti 中锁定保管库期间，每条命令和每个 MCP 工具都会说明这一点，且不执行任何操作。
- 每次操作前都会重新读取保管库，因此共享或取消共享主机会立即生效。`elti` 使用应用中的保持连接、超时和 SSH 代理设置进行连接。

## 安装命令

**Elti › 安装命令行工具…** 会在 `~/.local/bin` 中放置一个指向应用内 `elti` 的链接，因此它会随 Elti 一起保持最新；如果你移动了应用，请重新安装该命令。如果 `~/.local/bin` 不在你的 `PATH` 中，表单会给出需要添加到 shell 启动文件中的那一行，以及用于 Claude Code 和 Claude Desktop 的命令。

## 命令

```text
elti hosts [--json]                         列出共享的主机
elti exec <host> [--timeout <s>] <command>  运行命令，原样传回其输出和退出码
elti log [-n <count>]                       显示通过 elti 执行过的操作
elti mcp                                    在标准输入和输出上提供 Model Context Protocol 服务
```

- `<host>` 是主机的名称或 id。
- `elti exec` 在没有终端、没有输入的情况下运行命令，并原样传回其输出和退出码。如果无法访问主机，`elti` 以 255 退出；被 `--timeout` 中断的命令以 124 退出，且可能仍在主机上运行。
- `elti log` 默认显示最近 20 条记录。
- `--data-dir <dir>`（或 `ELTI_DATA_DIR`）会使用该目录中的保管库及旁边的 `master.key`，而不是应用的保管库。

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

`elti` 的输出目前只有英文。

## MCP 服务器

`elti mcp` 在标准输入和输出上提供 Model Context Protocol 服务，包含以下工具：

| 工具 | 作用 |
| --- | --- |
| `list_hosts` | 共享给智能体的主机。 |
| `run_command` | 在共享主机上运行命令，返回其输出和退出码。没有终端、没有输入，因此任何会提问的程序都会失败或立即结束。默认限时 60 秒，可另行指定，最长 600 秒；过长的输出会从中间截断。 |
| `list_directory` | 列出目录：每个条目的类型、权限、大小、最后修改时间和名称。 |
| `read_file` | 读取文本文件，默认最多 256 KiB，可请求更多，最多 1 MiB。 |
| `write_file` | 写入最大 1 MiB 的文本文件，如已存在则替换。其所在目录必须已存在。 |
| `list_port_forwards` | 共享主机的端口转发规则，以及每条规则是否正在此服务器中运行。 |
| `start_port_forward` | 启动其中一条规则。它在 MCP 服务器内运行，并随服务器停止。 |
| `stop_port_forward` | 停止由 `start_port_forward` 启动的规则。 |

规则只能在 Elti 中创建和编辑，不能通过 MCP。5 分钟内无人使用的主机连接会被关闭。

### 让客户端使用它

对于 Claude Code：

```bash
claude mcp add elti -- ~/.local/bin/elti mcp
```

对于 Claude Desktop 及其他读取 `mcpServers` 列表的客户端：

```json
{
  "mcpServers": {
    "elti": { "command": "elti", "args": ["mcp"] }
  }
}
```

不是从 shell 启动的客户端可能需要写明完整路径 `~/.local/bin/elti`；安装表单中会显示该路径。

## 日志

日志是保管库旁的 `agent-log.jsonl`，每行一个 JSON 对象，只有你本人可以读取。每条记录包含时间、来自命令行还是 MCP、工具、主机、命令、路径或规则、结果以及耗时。文件内容永远不会被记录。
