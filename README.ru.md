# Elti

[English](README.md) · [简体中文](README.zh-Hans.md)

SSH-клиент с открытым кодом для macOS, Windows, Linux, iOS и Android: хосты, вкладки и панели, SFTP, проброс портов, локальные оболочки и Docker. Все секреты — в зашифрованном хранилище.

[Скачать Elti](https://elti.sh/ru/download/) · [Документация](https://elti.sh/ru/docs/) · [Релизы на GitHub](https://github.com/maxname/elti/releases)

- **macOS 11 и новее** — универсальный образ для Apple silicon и Intel.
- **Windows** — установщики для Windows 10 и 11 на x64, а также для Windows 11 на Arm (Arm64).
- **Linux x64** — AppImage, `.deb` и `.rpm`. Требуются glibc 2.35 или новее и Secret Service.
- **Android 8.0 и новее** — подписанный APK. Новую версию можно поставить поверх установленной.
- **iOS / iPadOS 16 и новее** — [сборка из исходников на Mac с Xcode](https://elti.sh/ru/docs/mobile/).

![Elti в macOS, вкладка SSH разделена на три панели](site/src/assets/screens/ru/split.webp)

Elti поддерживает цепочки промежуточных хостов, докачку файлов по SFTP, правила SOCKS5, сниппеты и локальные или удалённые контейнеры Docker и Podman. На телефоне у сеанса хоста может быть несколько оболочек на вкладках, а его файлы открываются по SFTP. На iOS оболочки доступны в контейнерах на удалённых хостах, а Android также предоставляет системную оболочку.

Хосты, пароли и закрытые ключи защищены XChaCha20-Poly1305. [Раздел «Безопасность»](https://elti.sh/ru/docs/security/) описывает, где система хранит ключ и как работает блокировка. На компьютере [команда `elti` и MCP](https://elti.sh/ru/docs/cli/) работают с теми хостами, которым вы явно разрешили доступ.

[Сборка, тесты и выпуск](README.md#building) · [Лицензия MIT](LICENSE)
