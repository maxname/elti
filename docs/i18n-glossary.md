# Glossary: English, Russian, Simplified Chinese

The words Elti uses for its own things, in each language it speaks. The app (`src/locales/*.json`, the native menus through `src-tauri/src/i18n.rs`) and the site (`site/`) both keep to them. When a term is added or changed, change it here first, then in every catalogue and page.

What is not translated, anywhere: **Elti**, **SSH**, **SFTP**, **SOCKS5**, **MCP**, **Touch ID** in English and Russian (Chinese: 触控 ID, as Apple writes it), **Ed25519**, **RSA**, **ECDSA**, file names and paths (`~/.ssh/config`, `known_hosts`, `authorized_keys`), commands and their options, and the names of settings in other programs (`ProxyJump`, `AllowTcpForwarding`).

## The things in the sidebar

| English | Russian | Chinese (zh-Hans) | Notes |
| --- | --- | --- | --- |
| host | хост | 主机 | Counted with 台: 3 台主机 |
| All Hosts | Все хосты | 所有主机 | |
| group | группа | 分组 | |
| tag | тег | 标签 | Not 标签页, which is a tab |
| jump host | промежуточный хост (column: «Через хост») | 跳板机 | |
| port forwarding | проброс портов | 端口转发 | |
| rule (forwarding) | правило | 规则 | Counted with 条: 3 条规则 |
| tunnel | туннель | 隧道 | Counted with 个 |
| local / remote / dynamic | локальный / удалённый / динамический | 本地 / 远程 / 动态 | Kinds of forwarding |
| listens on | слушает | 监听于 | |
| forwards to | куда | 转发到 | |
| snippet | сниппет | 代码片段 | As VS Code says it; never shortened to 片段 |
| key (SSH key) | ключ | 密钥 | Not 钥匙 |
| public key / private key | открытый / закрытый ключ | 公钥 / 私钥 | |
| passphrase | парольная фраза | 密码短语 | Kept apart from password, 密码 |
| password | пароль | 密码 | |
| fingerprint | отпечаток | 指纹 | |
| known hosts | известные хосты | 已知主机 | |
| host key | ключ хоста | 主机密钥 | |
| trust (a key) | доверять | 信任 | |
| vault | хранилище | 保管库 | It holds hosts, snippets and rules too, not only passwords: not 密码库 |
| lock / unlock | заблокировать / разблокировать | 锁定 / 解锁 | |
| erase (the vault) | стереть | 抹掉 | As macOS says it for disks |
| export / import | экспорт / импорт | 导出 / 导入 | |

## Sessions and the terminal

| English | Russian | Chinese (zh-Hans) | Notes |
| --- | --- | --- | --- |
| terminal | терминал | 终端 | |
| shell | оболочка | shell (Shell in the menu bar) | As Terminal.app's menu says it |
| session | сеанс | 会话 | |
| tab | вкладка | 标签页 | |
| pane / split | панель / разделить | 窗格 / 分屏 | |
| connect / disconnect | подключиться / отключиться | 连接 / 断开连接 | |
| reconnect | переподключиться | 重新连接 | |
| sign in | войти | 登录 | |
| keep-alive | поддержание связи | 保持连接 (a keep-alive: 保活) | |
| scrollback | прокрутка | 回滚 | |
| command palette | палитра команд | 命令面板 | |
| SSH agent | агент SSH | SSH 代理 | |
| agent forwarding | пересылка агента | 代理转发 | |
| agents (AI, through the elti CLI and MCP) | агенты | 智能体 | Never 代理, which is the SSH agent |
| command-line tool | инструмент командной строки | 命令行工具 | |
| Environments (the shells of this computer) | окружения | 环境 | The variables of a profile are 环境变量 |
| profile (an environment) | профиль | 配置文件 | As Windows Terminal says it |
| Starts in (a profile's folder) | папка | 起始位置 | |

## Files

| English | Russian | Chinese (zh-Hans) | Notes |
| --- | --- | --- | --- |
| files | файлы | 文件 | |
| folder | папка | 文件夹 | 目录 only where the system says "directory" |
| upload / download | отправить / скачать | 上传 / 下载 | |
| transfer | передача | 传输 | |
| permissions | права доступа | 权限 | Owner, group, others: 所有者, 群组, 其他人 |
| home folder | домашняя папка | 个人文件夹 | As Finder says it |

## Buttons and menus

Short, as macOS itself labels them. In Chinese, macOS's own words where it has them.

| English | Russian | Chinese (zh-Hans) |
| --- | --- | --- |
| Settings… | Настройки… | 设置… |
| General / Terminal / Connections / Vault | Основные / Терминал / Подключения / Хранилище | 通用 / 终端 / 连接 / 保管库 |
| Appearance: Match System, Dark, Light | Оформление: Как в системе, Тёмное, Светлое | 外观：跟随系统、深色、浅色 |
| Cancel | Отменить | 取消 |
| Save | Сохранить | 保存 |
| Done | Готово | 完成 |
| Copy (to the clipboard) | Скопировать | 拷贝 |
| Duplicate | Дублировать | 复制 |
| Delete / Remove | Удалить / Убрать | 删除 / 移除 |
| Rename… | Переименовать… | 重命名… |
| Replace | Заменить | 替换 |
| Try Again | Повторить | 重试 |
| Quit Elti | Завершить Elti | 退出 Elti |
| Show in Finder | Показать в Finder | 在访达中显示 |
| Keychain | Связка ключей | 钥匙串 |
| Credential Manager (Windows) / Secret Service (Linux) | Диспетчер учётных данных / Secret Service | 凭据管理器 / Secret Service (GNOME Keyring, KWallet: not translated) |
| Updates: Check Now, Install and Restart | Обновления: Проверить, Установить и перезапустить | 更新：立即检查、安装并重新启动 |
| This PC (Windows) | Этот компьютер | 此电脑 (in a sentence: 这台电脑) |
| Minimize / Maximize / Restore Down / Close (Windows) | Свернуть / Развернуть / Свернуть в окно / Закрыть | 最小化 / 最大化 / 向下还原 / 关闭 |
| system tray (Windows) | область уведомлений | 系统托盘 | Where the menu bar item of a Mac is, on Windows |

## How Chinese is written

- Full-width punctuation after Chinese: ，。：；？！（）and “” for quotes. A test (`src/locales/locales.test.ts`) refuses a half-width comma or question mark after a Chinese character, and straight quotes.
- A space between Chinese and Latin letters or digits: 3 台主机, 在 web-01 上运行, SSH 连接. None between Chinese and Chinese punctuation.
- The ellipsis of a menu item that asks for more is the one character …, as in English.
- Numbers take no plural: every counted text has only the `_other` form (i18next and `plural_form` in `src-tauri/src/i18n.rs` both say so for Chinese).
- Measure words: 台 for hosts and computers, 条 for rules, 个 for keys, snippets, sessions, tunnels, results, 项 for files and items.
- Dates are the mainland's: 2026年9月14日, 11月20日, 今天 09:15; the clock is 24-hour.
- "This Mac" is 这台 Mac, "this computer" 这台电脑.
