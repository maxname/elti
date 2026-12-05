---
title: "常见问题"
description: "关于下载、平台、数据存放位置、~/.ssh/config、智能体等问题的简短解答。"
---

## 在哪里下载 Elti？

[下载页面](/zh/download/)和 [GitHub Releases](https://github.com/maxname/elti/releases)提供 macOS、Windows、Linux 和 Android 的最新安装包。iPhone 或 iPad 版请参阅[移动端构建指南](/zh/docs/mobile/)。

## Elti 支持哪些平台？

Elti 支持 macOS、Windows、Linux、iOS 和 Android。系统要求见[安装](/zh/docs/install/)，桌面按键见[快捷键](/zh/docs/shortcuts/)。移动端的界面和功能差异见[移动端指南](/zh/docs/mobile/)。

## Elti 会更改我的 ~/.ssh/config 或 ~/.ssh/known_hosts 吗？

不会。导入只会读取这些文件，并将你勾选的内容拷贝到保管库中；文件本身不会更改。此后 Elti 使用的是它的保管库，而不是这些文件。

## 它会使用我的 SSH 代理吗？

会，在为主机保存的密钥和密码之后使用。可以在“设置 › 连接 › SSH 代理”中关闭。

## 能经由堡垒机访问主机吗？

能。设置主机的 **跳板机**（ProxyJump）即可；跳板机可以多级串联。参见[主机与分组](/zh/docs/hosts/#跳板机)。

## 我的主机和密钥保存在哪里？

主机和密钥保存在加密的 `vault.bin` 文件中，文件位置和密钥保管方式取决于设备。请参阅[安全](/zh/docs/security/)。

## 如何把主机迁移到另一台设备？

“设置 › 保管库”中的 **导出…** 会把所有内容写入一个以你选择的密码加密的文件；在另一台设备上用 **导入…** 将其添加到那里的保管库。参见[保管库](/zh/docs/vault/#导出与导入)。

## 为什么有些地方写着“sshterm”？

`sshterm` 是开发代号。各个 crate 和应用标识符 `dev.sshterm.app` 保留了它，以便现有的保管库仍在 Elti 查找的位置。

## AI 智能体能看到我的密码吗？

不能。`elti` 命令及其 MCP 服务器只使用你共享给智能体的主机，从不输出密码或密钥，并会记录它们所做的一切。参见 [elti 命令与 MCP](/zh/docs/cli/)。

## 保管库锁定时，我的会话会怎样？

默认情况下，会话保持连接，隧道继续运行；在你解锁之前，主机、密钥和代码片段处于隐藏状态。在“设置 › 保管库”中关闭 **保持已打开的会话和隧道运行**，即可在锁定时关闭它们。

## 连接恢复后有个程序停止了，为什么？

重新连接的会话是一个新的 shell，服务器会停止在旧 shell 中运行的程序。请在主机编辑器中把 **会话** 设为 tmux 或 screen：断开后 Elti 会重新连接到同一会话，程序仍在运行。参见[持久会话](/zh/docs/terminal/#持久会话)。

## 它是开源的吗？

是的，采用 MIT 许可证：[github.com/maxname/elti](https://github.com/maxname/elti)。

## 订阅费用是多少？

Pro 每月 5 美元，或每年 48 美元。Team 每人每月 9 美元。请在[定价](/zh/pricing/)页面查看方案详情及结账是否开放。如果通过 lava.top 购买 Pro，付款前可以查看当前价格和币种。付款后，可在 lava.top 的「我的购买」中查看收据。

![Elti 定价页面中已选中 Pro 年付，并显示 lava.top 付款按钮和登录验证码输入框。](../../../../assets/screens/zh/lava-checkout.webp)
