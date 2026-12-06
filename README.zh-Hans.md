# Elti

[English](README.md) · [Русский](README.ru.md)

适用于 macOS、Windows、Linux、iOS 和 Android 的开源 SSH 客户端，支持主机管理、标签页与分屏、SFTP、端口转发、本地 Shell 和 Docker，所有机密均保存在加密保管库中。

[下载 Elti](https://elti.sh/zh/download/) · [文档](https://elti.sh/zh/docs/) · [GitHub Releases](https://github.com/maxname/elti/releases)

- **macOS 11 及更高版本**：Apple 芯片和 Intel Mac 共用一个磁盘映像。
- **Windows**：支持 Windows 10 或 11（x64）以及 Windows 11 on Arm（Arm64）。
- **Linux x64**：提供 AppImage、`.deb` 和 `.rpm`，需要 glibc 2.35 或更高版本以及 Secret Service。
- **Android 8.0 及更高版本**：提供已签名的 APK，可直接覆盖安装以更新。
- **iOS / iPadOS 16 及更高版本**：[在装有 Xcode 的 Mac 上从源代码构建](https://elti.sh/zh/docs/mobile/)。

![macOS 版 Elti 的一个 SSH 标签页分成了三个窗格](site/src/assets/screens/zh/split.webp)

Elti 支持多级跳板主机、SFTP 断点续传、SOCKS5 规则、代码片段以及本地和远程 Docker 或 Podman 容器。移动端的主机会话可在标签页中打开多个 Shell，并可通过 SFTP 浏览其文件。iOS 可打开远程容器的 Shell，Android 还提供设备自带的 Shell。

主机、密码和私钥采用 XChaCha20-Poly1305 加密。[安全文档](https://elti.sh/zh/docs/security/)介绍密钥的保管方式和锁定机制。桌面版的 [`elti` 命令和 MCP](https://elti.sh/zh/docs/cli/)可访问你明确共享的主机。

[构建、测试和发布](README.md#building) · [MIT 许可证](LICENSE)
