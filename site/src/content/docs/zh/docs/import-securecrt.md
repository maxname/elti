---
title: "从 SecureCRT 迁移"
description: "从 XML、INI 文件或 Sessions 文件夹导入 SSH2 会话。"
---

在 SecureCRT 中，使用 [Tools → Export Settings](https://www.vandyke.com/products/securecrt/faq/) 将会话导出为 XML。在 Elti 中选择**主机 → 导入主机… → SecureCRT**，打开该文件。也可以直接选择单个会话的 `.ini` 文件或整个 **Sessions 文件夹**。

Elti 会读取 SSH2 连接信息、文件夹路径、密钥路径和用作跳板的依赖会话。如果目标主机和跳板都还没存入保管库，请同时勾选它们。独立存储的个人数据、加密凭据、按钮栏宏和防火墙设置仍保留在 SecureCRT 中。

[预览和导入主机](/zh/docs/hosts/#导入主机)
