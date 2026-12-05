---
title: "从 Royal TSX 迁移"
description: "从 Royal JSON 或 RoyalDocument XML 迁移 SSH 连接、文件夹和任务。"
---

选择**主机 → 导入主机… → Royal TSX**，打开未加密的 [Royal JSON 文档](https://docs.royalapps.com/r2021/scripting/rjson/the-data-format.html)（`.rjson` 或 `.json`）或包含此类文档的 `.rtsz` 归档。也支持普通 RoyalDocument XML（`.rtsx`）以及包含该 XML 的 ZIP 归档。受密码保护或采用其他结构的归档，需要先导出为 Royal JSON。

Elti 会读取 SSH 连接、文件夹、用户名、密钥路径和用作跳板的 SSH 连接引用。以文本存储的命令任务和按键序列会转成片段。加密凭据、其他协议的连接和 Royal Secure Gateway 设置仍保留在 Royal TSX 中。

[预览和导入主机](/zh/docs/hosts/#导入主机)
