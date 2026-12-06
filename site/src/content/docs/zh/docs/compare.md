---
title: Elti、Termius、Tabby 与 Royal TSX 对比
description: 根据个人 SSH 会话、团队共享或图形远程桌面的需要选择客户端。
---

本文于 **2026 年 12 月 5 日**根据各项目的官方文档核对。Elti 的功能以已发布的 [0.2.0 版](https://github.com/maxname/elti/tree/v0.2.0)为准，不包含开发分支的新功能。

| 使用场景 | 选择依据 |
| --- | --- |
| 无需账户即可使用 SSH 和传输文件 | **Elti** 将主机和凭据保存在设备上的加密保险库中，并可通过你自己的云文件夹、WebDAV、S3 或 Git 进行端到端加密同步。桌面版支持终端分屏、SFTP 和保存端口转发规则。**Termius Starter** 同样包含本地保险库、SSH、SFTP 和端口转发。 |
| 团队在多台设备间共享连接 | **Termius Pro** 提供个人云保险库，可在手机与桌面间同步。**Team** 另提供共享保险库和实时协作。个人同步本身不能替代团队保险库。 |
| 安装扩展，或通过浏览器打开终端 | **Tabby** 桌面版在 Windows、macOS 和 Linux 上支持 SSH、Telnet 和串口。可以在设置中安装插件和主题。它另有支持 SSH、SFTP 和 Telnet 的网页客户端，可自行托管。 |
| 在 Mac 上同时管理 SSH 和图形桌面 | **Royal TSX** 在同一连接管理器中提供 SSH、RDP、VNC 和文件传输。可与他人共享连接文档，同时将个人凭据保存在单独的文档中。Lite 版限 10 个连接、10 组凭据和 1 份文档。 |

### Elti 目前不提供什么

Elti 没有内置 RDP 或 VNC 查看器，也不提供浏览器 SSH 客户端或第三方插件运行环境。手机上可通过标签页切换多个 Shell，分屏仅适用于桌面版。如果这些功能是迁移的前提，请先核对上表中的替代方案。系统要求与安装包见[安装说明](/zh/docs/install/)。

### 来源

- [Elti 0.2.0：功能与许可](https://github.com/maxname/elti/tree/v0.2.0#what-it-does)
- [Termius：各套餐功能](https://termius.com/pricing)
- [Tabby：桌面版、网页客户端及插件](https://github.com/Eugeny/tabby#readme)
- [Royal TSX for macOS：连接类型、文档共享和 Lite 版限制](https://www.royalapps.com/ts/mac/features)
