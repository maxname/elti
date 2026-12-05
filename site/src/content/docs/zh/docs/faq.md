---
title: "常见问题"
description: "关于下载、平台、数据存放位置、~/.ssh/config、智能体等问题的简短解答。"
---

## 在哪里下载 Elti？

在[下载页面](/zh/download/)：这里有适用于 macOS、Windows 和 Linux 的最新版本，附校验和与系统要求；所有版本也都在 [Releases 页面](https://github.com/maxname/elti/releases)上。在第一个正式版本发布之前，Elti 需要从源代码构建：参见[安装](/zh/docs/install/)。

## 它能在 Windows、Linux 或 iOS 上运行吗？

Elti 用同一份代码为 macOS、Windows（x64 和 Arm）、Linux（x64）和 Android 8.0 及更高版本构建，在 Mac 上使用和测试得最多。这些页面描述的是 Mac；在 Windows 上，窗口会绘制自己的标题栏，带有最小化、最大化和关闭按钮，按键用文字书写（Mac 上的 <kbd>⌘</kbd> <kbd>T</kbd> 在那里是 <kbd>Ctrl</kbd>+<kbd>T</kbd>），而这些页面中说“这台 Mac”的地方，Elti 会说“这台电脑”。Linux 上暂时没有托盘图标，因此关闭主窗口会退出 Elti，保管库的密钥保存在 Secret Service 中。在 Android 上，需要手动安装[下载页面](/zh/download/)上的 APK，它暂时不会自行更新。iOS 版已在计划中，内核在编写时就考虑了它，但目前还没有发布。

## Elti 会更改我的 ~/.ssh/config 或 ~/.ssh/known_hosts 吗？

不会。导入只会读取这些文件，并将你勾选的内容拷贝到保管库中；文件本身不会更改。此后 Elti 使用的是它的保管库，而不是这些文件。

## 它会使用我的 SSH 代理吗？

会，在为主机保存的密钥和密码之后使用。可以在“设置 › 连接 › SSH 代理”中关闭。

## 能经由堡垒机访问主机吗？

能。设置主机的 **跳板机**（ProxyJump）即可；跳板机可以多级串联。参见[主机与分组](/zh/docs/hosts/#跳板机)。

## 我的主机和密钥保存在哪里？

保存在一个加密文件 `~/Library/Application Support/dev.sshterm.app/vault.bin` 中，其密钥位于 macOS 钥匙串中。参见[安全](/zh/docs/security/)。

## 如何把主机迁移到另一台 Mac？

“设置 › 保管库”中的 **导出…** 会把所有内容写入一个以你选择的密码加密的文件；在另一台 Mac 上用 **导入…** 将其添加到那里的保管库。参见[保管库](/zh/docs/vault/#导出与导入)。

## 为什么有些地方写着“sshterm”？

`sshterm` 是开发代号。各个 crate 和应用标识符 `dev.sshterm.app` 保留了它，以便现有的保管库仍在 Elti 查找的位置。

## AI 智能体能看到我的密码吗？

不能。`elti` 命令及其 MCP 服务器只使用你共享给智能体的主机，从不输出密码或密钥，并会记录它们所做的一切。参见 [elti 命令与 MCP](/zh/docs/cli/)。

## 保管库锁定时，我的会话会怎样？

默认情况下，会话保持连接，隧道继续运行；在你解锁之前，主机、密钥和代码片段处于隐藏状态。在“设置 › 保管库”中关闭 **保持已打开的会话和隧道运行**，即可在锁定时关闭它们。

## 连接恢复后有个程序停止了，为什么？

重新连接的会话是一个新的 shell，服务器会停止在旧 shell 中运行的程序。请在 `tmux` 或 `screen` 中运行长时间任务，以保住它们。

## 它是开源的吗？

是的，采用 MIT 许可证：[github.com/maxname/elti](https://github.com/maxname/elti)。
