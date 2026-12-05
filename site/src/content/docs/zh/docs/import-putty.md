---
title: "从 PuTTY 迁移"
description: "从 Windows 注册表或 .reg 文件迁移 SSH 会话，并把受保护的 .ppk 密钥转换为 OpenSSH 格式。"
---

在 Windows 上选择**主机 → 导入主机… → PuTTY**，选择 **Windows 注册表**，再点**继续**。Elti 会读取 `HKCU\Software\SimonTatham\PuTTY\Sessions` 下的会话。跨电脑迁移时，可以先在注册表编辑器中导出此分支，再打开生成的 `.reg` 文件。

Elti 会导入地址、端口、用户名、密钥路径、SSH TCP 代理主机以及本地、远程和动态端口转发规则。远程命令会转成片段。终端设置和其他类型的代理仍保留在 PuTTY 中。

勾选**将私钥复制到保管库**即可将会话引用的 `.ppk` 转换为 OpenSSH 格式。受保护的密钥在转换时需要输入口令。副本仍然加密，首次登录时 Elti 会再次询问口令。原始文件保持不变。

[预览和导入主机](/zh/docs/hosts/#导入主机)
