---
title: "安全"
description: "Elti 存储了什么、存在哪里、如何加密，锁定能做到什么、做不到什么，以及窗口的内容安全策略。"
---

## 什么保存在哪里

以下目录适用于已安装的桌面版。移动端使用应用的私有数据目录。

| 系统 | 保管库目录 | 密钥存储 |
| --- | --- | --- |
| macOS | `~/Library/Application Support/dev.sshterm.app/` | macOS Keychain |
| Windows | `%APPDATA%\dev.sshterm.app` | Windows Credential Manager |
| Linux | `$XDG_DATA_HOME/dev.sshterm.app/` (`~/.local/share/dev.sshterm.app/`) | Secret Service |
| iOS / iPadOS | `sh.elti.app` | iOS 钥匙串（仅本机） |
| Android | `sh.elti.app` | 由 Android Keystore 密钥加密 |

| 文件 | 内容 | 保护方式 |
| --- | --- | --- |
| `vault.bin` | 主机、分组、密码、私钥和保存的密码短语、代码片段、端口转发规则、已知主机密钥 | XChaCha20-Poly1305，使用随机的 24 字节 nonce |
| `settings.json` | 偏好设置：语言、终端外观、保持连接等。不含任何机密 | 只有你本人可以读取 |
| `agent-log.jsonl` | 通过 `elti` 执行过的操作的日志 | 只有你本人可以读取 |
| `vault.locked` | 仅在保管库锁定期间存在 | |
| `sync.json` | 仅在开启同步时存在：存储位置（不含密码，密码在 `vault.bin` 中）、此设备的名称和标识符。不含机密 | 只有你本人可以读取 |
| `sync-cache/` | 仅在通过 Git 同步时存在：同步分支的副本 | 与存储位置相同的加密 |
| `sync.bin` | 仅在开启同步时存在：同步密钥以及此设备所知的同步信息 | XChaCha20-Poly1305；密钥存放在钥匙串中，账户为 `sync-key` |

在 macOS 上，钥匙串项目属于服务 `dev.sshterm.app`，账户为 `vault-master-key`。由于平台只需要保护这一个小小的密钥，保管库文件可以原样拷贝或同步；没有密钥就无法读取它。

以 **原文件中** 方式导入的密钥仍保留在其文件中；保管库只记录它的路径。

桌面开发版本会在 `dev` 文件夹中使用单独的保管库，其密钥保存在旁边的 `master.key` 中，从不触碰钥匙串或已安装应用的保管库。

## 同步

写入同步存储的内容由每台设备用存储位置永远拿不到的密钥加密。存储位置能看到和看不到什么、如何添加设备以及恢复短语是什么：参见[同步 › 威胁模型](/zh/docs/sync/#威胁模型)。

## 导出

导出文件是以你选择的密码加密的单个文件：Argon2id（64 MiB，三轮）从密码生成密钥，XChaCha20-Poly1305 加密内容，并把带版本号的文件头作为关联数据，因此其中任何部分被改动都会使文件失效。密码不会保存在任何地方。

## 锁定

macOS 使用触控 ID 或账户密码解锁，移动端使用生物识别或设备屏幕锁，Windows 和 Linux 使用单独的保管库密码。桌面版锁定时也会阻止 CLI 和 MCP 访问。

锁定会隐藏应用中的数据。磁盘上的保护取决于系统对文件及其密钥的保护。

## 连接

- **主机密钥。** 在发送任何内容之前，服务器的密钥都会与已知主机进行核对。新密钥会显示出来供你确认；密钥一旦更改，连接会中止，直到你做出决定。也可以在“设置 › 连接”中改为不询问就保存新密钥，或拒绝所有密钥尚未在已知主机中的主机。`elti` 从不自行接受主机密钥。
- **代理转发** 默认关闭，除非你为某台主机开启。开启后只有该主机会获得代理，途经的跳板机永远不会，`elti` 也从不转发代理。
- **密码** 通过加密连接发送到服务器，不会发往其他任何地方。
- **密码短语** 只在本机上用于解锁密钥，绝不会发送给服务器。
- **服务器的问题。** 服务器所提问题中的文字来自服务器而非 Elti，表单中也会如此说明。

## 智能体

`elti` 命令及其 MCP 服务器只能使用你共享的主机，以只读方式打开保管库，从不输出密码或密钥，并在日志中记录一切。参见 [elti 命令与 MCP](/zh/docs/cli/)。

## 窗口

界面在严格的内容安全策略（CSP）下运行：

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost;
media-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none';
base-uri 'none'; form-action 'none'
```

不从网络加载任何内容：没有来自别处的脚本、字体或图片，窗口只与它自己的内核通信。终端中的链接只有在你按住 <kbd>⌘</kbd> 点按时才会在浏览器中打开。
