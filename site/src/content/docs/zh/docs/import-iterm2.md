---
title: "从 iTerm2 迁移"
description: "将运行 SSH 的 iTerm2 描述文件导入 Elti，并保留密钥路径、跳板和端口转发规则。"
---

将 [iTerm2 描述文件](https://iterm2.com/documentation-dynamic-profiles.html)导出为 JSON，或使用 iTerm2 设置的 plist 文件。选择**主机 → 导入主机… → iTerm2**，打开文件。

Elti 会读取描述文件的命令或初始文本中的直接 `ssh` 命令，识别目标主机、用户名以及 `-p`、`-l`、`-i`、`-J`、`-L`、`-R` 和 `-D`。也支持等价的 `-o` 选项和显式的 `HostName`。第一个描述文件标签会成为分组，远程命令会成为片段。通过外层 shell 命令、变量、脚本或其他 SSH 选项运行的描述文件会跳过。依赖 OpenSSH 配置的主机别名可以通过 **~/.ssh/config** 单独导入。

[预览和导入主机](/zh/docs/hosts/#导入主机)
