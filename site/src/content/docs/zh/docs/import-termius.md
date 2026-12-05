---
title: "从 Termius 迁移"
description: "从本地 CSV 或 JSON 导出文件迁移 SSH 主机、分组、标签和密钥路径。"
---

选择**主机 → 导入主机… → Termius**，打开按 Termius 主机模板填写的 CSV 文件，或打开 [termius-export](https://github.com/y01and3/termius-export) 生成的 `export.json`。准备好导出文件后，Elti 可以离线读取，无需登录 Termius。

Termius 桌面版使用加密的 IndexedDB 保存数据。仅复制数据库目录无法迁移，能否离线导出取决于是否有该安装的加密密钥。Elti 读取导出的文件。

CSV 可导入主机、用户名、端口、分组和标签。JSON 还可以包含密钥路径和各主机的端口转发规则。请将私钥文件放在导出文件旁或导出中记录的位置。已保存的密码、HTTP 和 SOCKS 代理以及导出中缺失的密钥需要另行配置。

[预览和导入主机](/zh/docs/hosts/#导入主机)
