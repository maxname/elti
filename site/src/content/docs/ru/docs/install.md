---
title: "Установка и первый запуск"
description: "Установка Elti на macOS, Windows, Linux, iOS или Android и импорт хостов на компьютере."
---

## Скачать

На [странице загрузки](/ru/download/) — актуальные установщики, с контрольными суммами и системными требованиями; все релизы есть и на [GitHub](https://github.com/maxname/elti/releases).

| Система | Файл | Требования |
| --- | --- | --- |
| macOS | `Elti_<версия>_universal.dmg`: откройте и перетащите Elti в «Программы» | macOS 11 или новее, Apple silicon или Intel |
| Windows | `Elti_<версия>_x64-setup.exe` (или `_arm64-setup.exe`, или `.msi`) | Windows 10 или 11 (x64) либо Windows 11 на Arm (Arm64), с WebView2 |
| Linux | `.AppImage`, `.deb` или `.rpm`, x64 | glibc 2.35 или новее (Ubuntu 22.04, Debian 12, Fedora 36), Secret Service |
| Android | `Elti_<version>_android.apk`: откройте его на телефоне и разрешите установку | Android 8.0 или новее |
| iOS / iPadOS | [Сборка из исходников](/ru/docs/mobile/) | iOS 16 или iPadOS 16 и новее, Mac с Xcode |

Пока сборки не подписаны, macOS и Windows спрашивают разрешения при первом запуске: на Mac откройте Elti один раз, затем **Системные настройки › Конфиденциальность и безопасность › Всё равно открыть**; в Windows — **Подробнее › Выполнить в любом случае** в окне SmartScreen. Нужно ли это для текущего релиза, сказано на странице загрузки.

Версии для компьютера проверяют обновления и устанавливают их с вашего согласия. На Android установите новый APK поверх текущей версии.

### Homebrew на macOS

Для Mac с процессором Intel или Apple silicon доступна установка из [репозитория Elti для Homebrew](https://github.com/maxname/homebrew-elti):

```sh
brew install --cask maxname/elti/elti
```

### Linux

- AppImage работает в совместимых системах Linux: `chmod +x Elti_*.AppImage`, затем откройте его. Обновляется на месте. В AppImage уже включён WebKitGTK 4.1, а для монтирования нужен FUSE. См. [настройку FUSE](https://docs.appimage.org/user-guide/troubleshooting/fuse.html). Пакетам `.deb` и `.rpm` нужен системный WebKitGTK 4.1.
- Пакеты `.deb` (`sudo apt install ./Elti_*_amd64.deb`) и `.rpm` (`sudo dnf install ./Elti-*.x86_64.rpm`) заодно кладут команду `elti` в `/usr/bin`.
- Ключ хранилища Elti держит в Secret Service — его дают GNOME (GNOME Keyring) и KDE (KWallet). На рабочем столе без него установите `gnome-keyring`; иначе Elti скажет, что Secret Service не ответил, и не откроет хранилище.
- На рабочем столе с поддержкой AppIndicator или StatusNotifierItem у Elti есть меню в трее, и после закрытия главного окна туннели могут работать дальше (см. [Настройки](/ru/docs/settings/#основные)). Без трея закрытие главного окна завершает Elti, а его сеансы и туннели останавливаются.

## Сборка из исходников

Нужны:

- Rust 1.94 или новее.
- Node.js с pnpm.
- На Mac — Xcode Command Line Tools (`xcode-select --install`). В Linux — WebKitGTK и другие библиотеки, с которыми собирается Tauri; в Debian и Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev libdbus-1-dev`. В Windows — Visual Studio C++ Build Tools.

```bash
git clone https://github.com/maxname/elti.git
cd elti
pnpm install
pnpm tauri build    # Elti.app и образ диска
```

Tauri кладёт `Elti.app` и образ диска (в Linux — AppImage, `.deb` и `.rpm`, в Windows — установщики) в `target/release/bundle/`. Сборка сначала собирает команду `elti` и кладёт её внутрь приложения.

Чтобы работать над самим Elti, запустите его с живой перезагрузкой:

```bash
pnpm tauri dev
```

:::note
Сборка для разработки (`pnpm tauri dev`) ведёт отдельное хранилище с ключом в файле рядом и никогда не трогает Связку ключей и хранилище установленного Elti.
:::

## Первый запуск

При первом запуске Elti создаёт хранилище — зашифрованный файл для ваших хостов, ключей и секретов — и кладёт ключ к нему в Связку ключей macOS (в Windows — в Диспетчер учётных данных, в Linux — в Secret Service). См. [Хранилище](/ru/docs/vault/).

Список хостов сначала пуст. Если Elti найдёт хосты в `~/.ssh/config`, он скажет, сколько их, и предложит импортировать; иначе добавьте хост кнопкой **Новый хост**.

## Импорт на компьютере из ~/.ssh/config

**Импорт из ~/.ssh/config** (в пустом списке хостов, на панели инструментов хостов или в палитре команд) читает файл и показывает все найденные записи. Отмеченные копируются в хранилище; сам файл не меняется.

- Elti понимает `Host`, `HostName`, `User`, `Port`, `IdentityFile` и `ProxyJump`, в том числе значения по умолчанию из разделов-шаблонов вроде `Host *`. Блоки `Match` и `Include` пропускаются.
- Некоторые записи помечены и не отмечены: **Похоже на удалённый репозиторий Git** (например, `github.com`), **Уже в хранилище** и **Шаблон, а не отдельный хост**.
- **Скопировать в хранилище ключи, которые используют эти хосты** импортирует вместе с хостами файлы из `IdentityFile`.
- **Добавить в группу** кладёт импортированные хосты в группу — по умолчанию в новую, «Импортированные».
- `ProxyJump`, указывающий на другой хост из хранилища, становится его промежуточным хостом. Если там это не один хост, Elti отметит это и не станет его задавать.

Ключи хостов, которым вы уже доверяете, тоже можно перенести — из `~/.ssh/known_hosts`: см. [Ключи и известные хосты](/ru/docs/keys/#импорт-из-sshknown_hosts).

## Дальше

- [Хосты и группы](/ru/docs/hosts/): что хранится в хосте и как Elti входит на сервер.
- [Терминал](/ru/docs/terminal/): вкладки и панели.
- [Команда elti и MCP](/ru/docs/cli/): для скриптов и ИИ-агентов.
