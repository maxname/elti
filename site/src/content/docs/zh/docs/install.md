---
title: "安装与首次启动"
description: "在 Mac 上从源代码构建 Elti，首次打开它，并导入 ~/.ssh/config 中的主机。"
---

Elti 目前为 0.1 版，尚无正式发布版本，因此目前需要从源代码构建。之后可在 GitHub 的 [Releases 页面](https://github.com/maxname/elti/releases)下载。

## 准备工作

- 一台 Mac。Elti 运行在 macOS 上。Windows 版即将推出：CI 会在 Windows 上构建并测试 Elti，但还没有人在那里亲手试用过。iOS 版已在计划中，但目前还没有构建和测试。
- Rust 1.94 或更高版本。
- 带 pnpm 的 Node.js。
- Xcode 命令行工具（`xcode-select --install`）。

## 构建

```bash
git clone https://github.com/maxname/elti.git
cd elti
pnpm install
pnpm tauri build    # Elti.app 和磁盘映像
```

Tauri 会把 `Elti.app` 和磁盘映像放在 `target/release/bundle/` 下。构建过程会先生成 `elti` 命令，并将其放入应用中。

如果要开发 Elti 本身，请改用实时重载运行：

```bash
pnpm tauri dev
```

:::note
开发版本（`pnpm tauri dev`）使用单独的保管库，其密钥保存在旁边的文件中，从不触碰钥匙串或已安装 Elti 的保管库。
:::

## 首次启动

首次启动时，Elti 会创建保管库——一个存放主机、密钥和机密的加密文件，并将其密钥保存在 macOS 钥匙串中。参见[保管库](/zh/docs/vault/)。

主机列表一开始是空的。如果 Elti 在 `~/.ssh/config` 中找到了主机，会告诉你数量并提供导入；否则请用 **新建主机** 添加主机。

## 从 ~/.ssh/config 导入

**从 ~/.ssh/config 导入**（位于空的主机列表、主机工具栏或命令面板中）会读取该文件并列出找到的所有条目。勾选的条目会被拷贝到保管库中，文件本身不会更改。

- Elti 能识别 `Host`、`HostName`、`User`、`Port`、`IdentityFile` 和 `ProxyJump`，包括 `Host *` 等通配段中的默认值。`Match` 块和 `Include` 会被跳过。
- 有些条目会被标注且不勾选：**看起来是 Git 远程仓库**（例如 `github.com`）、**已在保管库中**，以及 **这是匹配模式，不是单台主机**。
- **将这些主机使用的密钥拷贝到保管库** 会把 `IdentityFile` 指定的文件与主机一起导入。
- **添加到分组** 会把导入的主机放入一个分组，默认是一个名为“已导入”的新分组。
- 指向保管库中另一台主机的 `ProxyJump` 会成为该主机的跳板机。如果它在保管库中不是单台主机，则会被标注且不设置。

你已经信任的主机密钥也可以从 `~/.ssh/known_hosts` 导入：参见[密钥与已知主机](/zh/docs/keys/#从-sshknown_hosts-导入)。

## 下一步

- [主机与分组](/zh/docs/hosts/)：主机包含哪些内容，以及 Elti 如何登录。
- [终端](/zh/docs/terminal/)：标签页和窗格。
- [elti 命令与 MCP](/zh/docs/cli/)：面向脚本和 AI 智能体。
