---
title: "安装与首次启动"
description: "在 macOS、Windows、Linux、iOS 或 Android 上安装 Elti，并在桌面版导入已有的主机。"
---

## 下载

[下载页面](/zh/download/)提供最新的公开安装包，附校验和与系统要求；每个版本也都在 [GitHub](https://github.com/maxname/elti/releases) 上。

| 系统 | 文件 | 要求 |
| --- | --- | --- |
| macOS | `Elti_<version>_universal.dmg`：打开后将 Elti 拖到“应用程序” | macOS 11 或更高版本，Apple 芯片或 Intel |
| Windows | `Elti_<version>_x64-setup.exe`（或 `_arm64-setup.exe`，或 `.msi`） | Windows 10 或 11（x64），或 Windows 11 on Arm（Arm64），需要 WebView2 |
| Linux | `.AppImage`、`.deb` 或 `.rpm`，x64 | glibc 2.35 或更高版本（Ubuntu 22.04、Debian 12、Fedora 36）、Secret Service |
| Android | `Elti_<version>_android.apk`：在手机上打开并允许安装 | Android 8.0 或更高版本 |
| iOS / iPadOS | [从源代码构建](/zh/docs/mobile/) | iOS 16 或 iPadOS 16 及更高版本，需要装有 Xcode 的 Mac |

从 0.2.0 起，macOS 应用已使用 Apple Developer ID 签名并经过公证，可像其他应用一样直接打开。在 Windows 版本签名之前，Windows 可能会在首次启动前询问：在 SmartScreen 窗口中点击 **更多信息 › 仍要运行**。下载页面会说明当前版本是否需要这样做。

桌面版可检查更新，在你确认后安装。Android 版直接安装新版 APK 即可更新。

### 在 macOS 上使用 Homebrew

在 Intel 或 Apple 芯片的 Mac 上，可从 [Elti 的 Homebrew 仓库](https://github.com/maxname/homebrew-elti)安装：

```sh
brew install --cask maxname/elti/elti
```

### Linux

- AppImage 可在兼容的 Linux 系统上运行：`chmod +x Elti_*.AppImage`，然后启动。它会就地自行更新。 AppImage 自带 WebKitGTK 4.1，挂载时需要 FUSE。请参阅 [FUSE 设置](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)。`.deb` 和 `.rpm` 依赖系统的 WebKitGTK 4.1。
- `.deb`（`sudo apt install ./Elti_*_amd64.deb`）和 `.rpm`（`sudo dnf install ./Elti-*.x86_64.rpm`）还会把 `elti` 命令放到 `/usr/bin`。
- Elti 将保管库的密钥保存在 Secret Service 中，GNOME（GNOME Keyring）和 KDE（KWallet）都提供它。在没有它的桌面环境中，请安装 `gnome-keyring`；没有它时，Elti 会提示没有 Secret Service 响应，并且不会打开保管库。
- 在支持 AppIndicator 或 StatusNotifierItem 的桌面上，Elti 会显示托盘菜单，关闭主窗口后隧道可以继续运行（请参阅[设置](/zh/docs/settings/#通用)）。没有托盘宿主时，关闭主窗口会退出 Elti，其会话和隧道也随之停止。

## 从源代码构建

需要：

- Rust 1.94 或更高版本。
- 带 pnpm 的 Node.js。
- 在 Mac 上需要 Xcode 命令行工具（`xcode-select --install`）。在 Linux 上需要 WebKitGTK 以及 Tauri 构建所依赖的其他库；在 Debian 和 Ubuntu 上：`sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev libdbus-1-dev`。在 Windows 上需要 Visual Studio C++ 生成工具。

```bash
git clone https://github.com/maxname/elti.git
cd elti
pnpm install
pnpm tauri build    # Elti.app 和磁盘映像
```

Tauri 会把 `Elti.app` 和磁盘映像（在 Linux 上是 AppImage、`.deb` 和 `.rpm`；在 Windows 上是安装程序）放在 `target/release/bundle/` 下。构建过程会先生成 `elti` 命令，并将其放入应用中。

如果要开发 Elti 本身，请改用实时重载运行：

```bash
pnpm tauri dev
```

:::note
开发版本（`pnpm tauri dev`）使用单独的保管库，其密钥保存在旁边的文件中，从不触碰钥匙串或已安装 Elti 的保管库。
:::

## 首次启动

首次启动时，Elti 会创建保管库——一个存放主机、密钥和机密的加密文件，并将其密钥保存在 macOS 钥匙串中（在 Windows 上是凭据管理器，在 Linux 上是 Secret Service）。参见[保管库](/zh/docs/vault/)。

主机列表一开始是空的。如果 Elti 在 `~/.ssh/config` 中找到了主机，会告诉你数量并提供导入；否则请用 **新建主机** 添加主机。

## 在桌面版从 ~/.ssh/config 导入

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
