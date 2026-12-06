---
title: "隐私政策"
description: "Elti 不收集任何关于你的数据。哪些内容留在你的设备上，哪些只在你开启同步或终端助手时才会离开设备。"
---

_更新于 2026 年 12 月 6 日。本政策适用于 iPhone、iPad、Android、macOS、Windows 和 Linux 版 Elti 应用，以及本网站。_

## 简而言之

Elti 不收集、不出售、也不分享关于你的数据。它没有分析统计、崩溃报告、广告或跟踪，也不包含做这些事情的第三方 SDK。iPhone 和 iPad 版没有账号，也无需登录。我们（Elti 的开发者）不会从应用收到任何内容：既收不到你的主机、密码、密钥和命令，也收不到你如何使用它。

Elti 是开源软件（MIT 许可证）。以下所有内容都可以在代码中核实：[github.com/maxname/elti](https://github.com/maxname/elti)。

## 留在设备上的内容

你添加的内容，Elti 保存在你添加它的那台设备上：

- **保管库**：主机和分组、密码、私钥及其密码短语、代码片段、端口转发规则和已知主机密钥。它是一个用 XChaCha20-Poly1305 加密的文件，其密钥保存在系统的密钥存储中：iOS 钥匙串（仅限本设备）、Android Keystore、macOS 钥匙串、Windows 凭据管理器或 Linux 上的 Secret Service。在 iPhone、iPad 和 Android 上，保管库不会进入 iCloud、Google 或电脑备份。
- **设置**，例如语言和终端外观。不含任何机密。
- **命令日志和会话录制**（在你为某台主机开启时）：作为文件保存在设备上，从不发送到任何地方。

删除应用即删除以上所有内容。导出（**设置 › 保管库 › 导出**）是一个用你设定的密码加密的文件，保存在你选择的位置。

## 什么会离开设备，以及何时

Elti 只连接你让它连接的地方：

- **你的服务器。** Elti 使用你提供的用户名、密码或密钥，连接你添加的 SSH、SFTP、Telnet 或串口主机。密码只在加密连接内发送给该服务器，不会发往别处；密码短语从不离开设备。
- **同步：仅在你开启时。** 在你于 **设置 › 同步** 中开启之前，同步一直处于关闭状态。它写入你选择的存储：iCloud 云盘、Dropbox、OneDrive 或 Google 云端硬盘中的一个文件夹，WebDAV 服务器上的一个文件夹，S3 存储桶，或你某台主机上 Git 仓库的一个分支。该存储的地址和登录信息保存在保管库中。写入的所有内容都在你的设备上用存储永远拿不到的密钥加密，因此存储服务商只持有密文：它能看到文件的数量、大小和修改时间。你在该服务商的账号适用其自身的隐私政策。请参阅[同步 › 威胁模型](/zh/docs/sync/#威胁模型)。
- **终端助手：仅在你使用时。** 在你于 **设置 › 终端 › 助手设置** 中配置服务商之前，助手一直处于关闭状态；在你确认请求之前，不会发送任何内容。Elti 会先向你显示请求的完整文本（不含保管库字段和终端历史，已知机密会被遮盖），你可以编辑它。确认后的请求会使用你自己的 API 密钥发送给你选择的服务商：Anthropic（`api.anthropic.com`）、OpenAI（`api.openai.com`）或你设备上的本地模型服务器。该服务商保留哪些内容取决于其条款。请参阅[终端助手](/zh/docs/terminal/#终端助手)。
- **你打开的链接。** 终端中的链接只有在你点按时才会在浏览器中打开。

在电脑上，Elti 还会向 GitHub 查询是否有新版本（`github.com/maxname/elti/releases`），并且只有在你从云服务商导入主机时，才会用你的令牌调用该服务商的 API。iPhone 和 iPad 版两者都不做：它们由 App Store 更新。

## 儿童

Elti 是用于管理服务器的工具，并非面向儿童。它不收集任何人的数据，包括儿童。

## 本网站

elti.sh 是由 Cloudflare Pages 提供的静态页面。它不设置 Cookie，也没有分析统计。Cloudflare 为传送页面而处理请求，详见 [Cloudflare 隐私政策](https://www.cloudflare.com/privacypolicy/)。

## 变更

如果本政策发生变化，新版本会连同新日期发布在本页面上，每一处修改都可以在 [GitHub 上的网站历史](https://github.com/maxname/elti/commits/main/site/src/content/docs/zh/privacy.md)中看到。

## 联系方式

有关隐私的问题：请在 [github.com/maxname/elti/issues](https://github.com/maxname/elti/issues) 提交议题。
