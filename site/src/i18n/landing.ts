// The words of the landing page. Facts come from the README and the code on
// main; Russian and Chinese follow the terms of the app's catalogues
// (src/locales/ru.json, zh-Hans.json) and docs/i18n-glossary.md.

export type Lang = "en" | "ru" | "zh";

/** The languages of the site, in the order the switch shows them. */
export const LANGS: readonly Lang[] = ["en", "ru", "zh"];

/** Each language's BCP 47 tag, for `lang` and `hreflang`. Chinese is Simplified. */
export const TAG: Record<Lang, string> = { en: "en", ru: "ru", zh: "zh-Hans" };

/** The share picture of each language's pages (public/, made by screens/og.mjs). */
export const OG: Record<Lang, string> = { en: "/og.png", ru: "/og-ru.png", zh: "/og-zh.png" };

/** Where each language's pages are: English at the root, the others under /ru/ and /zh/. */
export function prefix(lang: Lang): string {
  return lang === "en" ? "" : `/${lang}`;
}

/** The language of a path: "/zh/docs/" is Chinese. */
export function langOf(path: string): Lang {
  return LANGS.find((lang) => lang !== "en" && (path === `/${lang}` || path.startsWith(`/${lang}/`))) ?? "en";
}

/** A page in every language, from its path in any one of them. */
export function pathsOf(path: string): Record<Lang, string> {
  const lang = langOf(path);
  const bare = path.slice(prefix(lang).length) || "/";
  return Object.fromEntries(LANGS.map((other) => [other, `${prefix(other)}${bare}`])) as Record<Lang, string>;
}

export const REPO = "https://github.com/maxname/elti";
export const RELEASES = `${REPO}/releases`;

export interface Feature {
  id: string;
  icon: string;
  shot: string;
  label: string;
  title: string;
  text: string;
  points: string[];
  alt: string;
  doc: string;
}

interface Copy {
  meta: { title: string; description: string };
  nav: { features: string; download: string; docs: string; github: string; skip: string; menu: string };
  hero: {
    platforms: string;
    title: string;
    lead: string;
    github: string;
    download: string;
    note: string;
    /** Under the buttons once there is a release. */
    released: (version: string) => string;
    alt: string;
  };
  facts: string[];
  features: Feature[];
  agents: {
    label: string;
    title: string;
    text: string;
    points: string[];
    tools: string;
    doc: string;
  };
  more: { title: string; items: { icon: string; title: string; text: string; href: string; shot: string; alt: string }[] };
  build: { title: string; text: string; needs: string; docs: string };
  footer: { licence: string; docs: string; source: string; releases: string; privacy: string; language: string; links: string };
  /** Labels of parts of the page that have no heading of their own. */
  labels: { inShort: string; terminal: string; buildCommands: string };
  readMore: string;
  openFull: string;
  docsHome: string;
}

const en: Copy = {
  meta: {
    title: "Elti — Open-source SSH client",
    description: "Open-source SSH client for macOS, Windows, Linux, iOS and Android: hosts, tabs and split panes, SFTP, port forwarding, local shells and Docker, with every secret in an encrypted vault.",
  },
  nav: { features: "Features", download: "Download", docs: "Docs", github: "GitHub", skip: "Skip to content", menu: "Main" },
  hero: {
    platforms: "macOS, Windows, Linux, iOS and Android",
    title: "SSH with an encrypted vault",
    lead: "hosts, tabs and split panes, SFTP, port forwarding, local shells and Docker, with every secret in an encrypted vault.",
    github: "View on GitHub",
    download: "Download",
    note: "See GitHub Releases for installers and checksums.",
    released: (version) => `Download version ${version} for macOS, Windows, Linux or Android.`,
    alt: "Elti with one tab split into three panes: web-01 and web-02 receive the same typing, db-primary follows a Postgres log.",
  },
  facts: ["Vault sealed with XChaCha20-Poly1305", "SSH jump hosts", "Local and remote containers", "Rust core, Tauri 2 interface"],
  features: [
    {
      id: "hosts",
      icon: "server",
      shot: "hosts",
      label: "Hosts",
      title: "Every server you reach, in one list.",
      text:
        "Label, address, user, port, group, tags and a colour. A host can be reached through another host (ProxyJump, chains included), and the hosts already in ~/.ssh/config come over in one import.",
      points: [
        "Groups in the order you make them, tags to narrow the list",
        "Jump hosts, chained",
        "On first launch Elti offers the hosts it finds in ~/.ssh/config",
        "Connecting shows each step, and where it stopped",
      ],
      alt: "The Hosts list in groups Production, Staging and Home, with web-01 selected and its details on the right.",
      doc: "hosts",
    },
    {
      id: "terminal",
      icon: "square-terminal",
      shot: "terminal",
      label: "Terminal",
      title: "Tabs and split panes, typing sent to several.",
      text:
        "SSH sessions and local shells in tabs, each split right or down. Send what you type to several panes at once, find in the output, and get asked before a paste of several lines runs.",
      points: [
        "A lost connection is shown as lost and reconnects in place",
        "Find with match case and regular expressions",
        "⌘K opens the palette: any host, snippet or command",
        "Copy on select, Option as Meta, a scrollback you choose",
      ],
      alt: "A terminal tab on staging-api showing uptime, disk usage and the status of a service.",
      doc: "terminal",
    },
    {
      id: "files",
      icon: "folder-open",
      shot: "files",
      label: "Files",
      title: "Files over SFTP that pick up where they stopped.",
      text:
        "On desktop, two panes show your computer and the server. A file is copied into name.part and renamed only when it is whole, so a transfer cut off by a lost connection carries on from where it ended.",
      points: [
        "One question for each name that is taken: Replace, Keep Both or Skip",
        "The queue, the speed and the free space on the server",
        "Drag files in from Finder to upload them",
        "Permissions as checkboxes or as a number",
      ],
      alt: "The Files tab of web-01: this Mac on the left, the server on the right, and a list of transfers with one stopped and kept as .part.",
      doc: "files",
    },
    {
      id: "forwards",
      icon: "arrow-left-right",
      shot: "forwards",
      label: "Port forwarding",
      title: "Manage SSH tunnels",
      text:
        "Local, remote and dynamic (SOCKS5) rules, saved with their host and started by hand or when Elti opens. On macOS and Windows, manage running tunnels from the menu bar or system tray.",
      points: [
        "Each rule shows its route: the local device, the host, the destination",
        "A port already in use is said plainly",
        "Duplicate a rule to make the next one",
      ],
      alt: "Port Forwarding with four rules; Postgres runs through bastion from 127.0.0.1:15432 to 10.0.4.12:5432.",
      doc: "port-forwarding",
    },
    {
      id: "snippets",
      icon: "braces",
      shot: "snippetRun",
      label: "Snippets",
      title: "The commands you keep retyping, on several hosts at once.",
      text:
        "Type a saved command into the session in front, or send it to every chosen host at once and get a row for each: the result, the exit code, the time and the last line of output.",
      points: [
        "Select a host to read its whole output, or open a terminal there",
        "Run Again, leaving out the hosts you untick",
        "“Ask before running” shows exactly what will run first",
      ],
      alt: "A run of “Check disk space” on six hosts at once: four done, one failed with exit code 1, one not reached; the output of web-01 below.",
      doc: "snippets",
    },
    {
      id: "vault",
      icon: "lock-keyhole",
      shot: "settings-vault",
      label: "Vault",
      title: "Secrets in one sealed file, not scattered on disk.",
      text:
        "Elti encrypts hosts, passwords and private keys with XChaCha20-Poly1305 and stores the key separately in the operating system’s credential store. You can lock the vault by hand or after inactivity. Unlocking uses your device credentials, biometrics where available, or a vault password on Windows and Linux.",
      points: [
        "Export the whole vault to one file under a password you choose (Argon2id)",
        "Import adds what the file holds and removes nothing",
        "While it is locked, elti and the MCP server refuse to work",
      ],
      alt: "Vault settings: unlocked with Touch ID, locks when the Mac sleeps and after 15 minutes without use, export and import.",
      doc: "vault",
    },
  ],
  agents: {
    label: "For scripts and AI agents",
    title: "A desktop CLI and MCP server for the hosts you share.",
    text:
      "Sharing is off for every host until you turn on “Share this host with agents”. elti opens the vault read-only, never prints a password or a key, declines anything that would need a person to decide, and keeps a journal of what was run.",
    points: ["elti hosts", "elti exec", "elti log", "elti mcp"],
    tools: "MCP tools",
    doc: "cli",
  },
  more: {
    title: "And the rest of what an SSH client needs",
    items: [
      { icon: "key-round", title: "Keys", text: "Ed25519 or RSA 4096 made in the app, or keys you already have imported. Install a public key on a host in one step.", href: "keys", shot: "keys", alt: "The Keys list with three keys; work-2026 is selected, with its public key and the hosts that sign in with it." },
      { icon: "shield-check", title: "Known hosts", text: "A new server’s key is shown for you to accept before signing in; a changed key stops the connection until you decide.", href: "keys", shot: "knownHosts", alt: "Known Hosts with the saved key of each server, its fingerprint and when it was last checked." },
      { icon: "search", title: "Command palette", text: "On desktop, open the palette, type a few letters and press Enter: connect, open files, run a snippet or go anywhere in the app.", href: "terminal", shot: "palette", alt: "The command palette searching for “web”, with web-01 and web-02 offered to connect or to open their files." },
    ],
  },
  build: {
    title: "Open source. Build it yourself.",
    text: "Elti shares its code across all five platforms. You can build the iOS app from source on a Mac with Xcode.",
    needs: "You need Rust 1.94 or newer, Node.js with pnpm, and the system’s build tools: the Xcode command line tools on a Mac, WebKitGTK on Linux.",
    docs: "Installation guide",
  },
  footer: { licence: "MIT licence", docs: "Documentation", source: "Source", releases: "Releases", privacy: "Privacy", language: "Language", links: "Footer links" },
  labels: { inShort: "In short", terminal: "Example: elti in a terminal", buildCommands: "Build commands" },
  readMore: "Read more",
  openFull: "Open the full-size screenshot",
  docsHome: "/docs/",
};

const ru: Copy = {
  meta: {
    title: "Elti — SSH-клиент с открытым кодом",
    description: "SSH-клиент с открытым кодом для macOS, Windows, Linux, iOS и Android: хосты, вкладки и панели, SFTP, проброс портов, локальные оболочки и Docker. Все секреты — в зашифрованном хранилище.",
  },
  nav: { features: "Возможности", download: "Скачать", docs: "Документация", github: "GitHub", skip: "К содержимому", menu: "Главное" },
  hero: {
    platforms: "macOS, Windows, Linux, iOS и Android",
    title: "SSH с зашифрованным хранилищем",
    lead: "Хосты, вкладки и панели, SFTP, проброс портов, локальные оболочки и Docker. Все секреты — в зашифрованном хранилище.",
    github: "Открыть на GitHub",
    download: "Скачать",
    note: "Установщики и контрольные суммы доступны в GitHub Releases.",
    released: (version) => `Скачайте версию ${version} для macOS, Windows, Linux или Android.`,
    alt: "Elti: вкладка разделена на три панели; web-01 и web-02 получают один и тот же ввод, в db-primary идёт журнал Postgres.",
  },
  facts: ["Хранилище под XChaCha20-Poly1305", "Промежуточные SSH-хосты", "Локальные и удалённые контейнеры", "Ядро на Rust, интерфейс на Tauri 2"],
  features: [
    {
      id: "hosts",
      icon: "server",
      shot: "hosts",
      label: "Хосты",
      title: "Все ваши серверы — в одном списке.",
      text:
        "Название, адрес, пользователь, порт, группа, теги и цвет. К хосту можно подключаться через другой хост (ProxyJump, в том числе цепочкой), а хосты из ~/.ssh/config переносятся одним импортом.",
      points: [
        "Группы в том порядке, в каком вы их создали, и теги для отбора",
        "Подключение через хосты, цепочкой",
        "При первом запуске Elti предлагает хосты, найденные в ~/.ssh/config",
        "Подключение показывает каждый шаг и где оно остановилось",
      ],
      alt: "Список хостов в группах Production, Staging и Home; выбран web-01, справа — его свойства.",
      doc: "hosts",
    },
    {
      id: "terminal",
      icon: "square-terminal",
      shot: "terminal",
      label: "Терминал",
      title: "Вкладки и панели, ввод сразу в несколько.",
      text:
        "Сессии SSH и локальные оболочки во вкладках, каждую можно разделить вправо или вниз. Отправляйте ввод в несколько панелей сразу, ищите в выводе, а вставка нескольких строк сначала спросит.",
      points: [
        "Потерянное соединение видно сразу и переподключается на месте",
        "Поиск с учётом регистра и регулярными выражениями",
        "⌘K открывает палитру: любой хост, сниппет или команда",
        "Копирование выделенного, Option как Meta, своя длина прокрутки",
      ],
      alt: "Вкладка терминала staging-api: uptime, занятое место на дисках и состояние службы.",
      doc: "terminal",
    },
    {
      id: "files",
      icon: "folder-open",
      shot: "files",
      label: "Файлы",
      title: "Файлы по SFTP, которые докачиваются с места обрыва.",
      text:
        "На компьютере две панели показывают локальные файлы и сервер. Файл копируется в имя.part и переименовывается, только когда он целый, поэтому передача, прерванная потерей связи, продолжается с того места, где остановилась.",
      points: [
        "Один вопрос на каждое занятое имя: «Заменить», «Оставить оба» или «Пропустить»",
        "Очередь, скорость и свободное место на сервере",
        "Перетащите файлы из Finder, чтобы отправить их на сервер",
        "Права доступа флажками или числом",
      ],
      alt: "Вкладка «Файлы» для web-01: слева этот Mac, справа сервер, внизу передачи, одна остановлена и сохранена как .part.",
      doc: "files",
    },
    {
      id: "forwards",
      icon: "arrow-left-right",
      shot: "forwards",
      label: "Проброс портов",
      title: "Управляйте SSH-туннелями",
      text:
        "Локальные, удалённые и динамические (SOCKS5) правила хранятся вместе с хостом и запускаются вручную или при открытии Elti. В macOS и Windows работающими туннелями можно управлять из строки меню или области уведомлений.",
      points: [
        "У каждого правила виден маршрут: это устройство, хост, адрес назначения",
        "Занятый порт так и называется занятым",
        "Дублируйте правило, чтобы сделать следующее",
      ],
      alt: "Проброс портов с четырьмя правилами; Postgres идёт через bastion с 127.0.0.1:15432 на 10.0.4.12:5432.",
      doc: "port-forwarding",
    },
    {
      id: "snippets",
      icon: "braces",
      shot: "snippetRun",
      label: "Сниппеты",
      title: "Команды, которые вы набираете снова и снова, — сразу на нескольких хостах.",
      text:
        "Введите сохранённую команду в текущую сессию или отправьте её сразу на все выбранные хосты и получите строку по каждому: итог, код выхода, время и последнюю строку вывода.",
      points: [
        "Выберите хост, чтобы прочитать весь его вывод или открыть там терминал",
        "«Запустить снова» без хостов, с которых сняли флажок",
        "«Спрашивать перед запуском» сначала покажет, что именно выполнится",
      ],
      alt: "Запуск «Check disk space» сразу на шести хостах: четыре готовы, один завершился с кодом 1, с одним нет связи; ниже — вывод web-01.",
      doc: "snippets",
    },
    {
      id: "vault",
      icon: "lock-keyhole",
      shot: "settings-vault",
      label: "Хранилище",
      title: "Секреты в одном зашифрованном файле, а не по всему диску.",
      text:
        "Elti шифрует хосты, пароли и закрытые ключи с помощью XChaCha20-Poly1305. Ключ хранится отдельно, в системном хранилище учётных данных. Хранилище можно заблокировать вручную или после простоя. Для разблокировки используются данные устройства, биометрия при её наличии или пароль хранилища в Windows и Linux.",
      points: [
        "Экспорт всего хранилища в один файл под выбранным паролем (Argon2id)",
        "Импорт добавляет содержимое файла и ничего не удаляет",
        "Пока хранилище заблокировано, elti и сервер MCP отказываются работать",
      ],
      alt: "Настройки хранилища: открыто по Touch ID, блокируется во сне Mac и после 15 минут без дела, экспорт и импорт.",
      doc: "vault",
    },
  ],
  agents: {
    label: "Для скриптов и ИИ-агентов",
    title: "Командная строка и сервер MCP на компьютере для выбранных хостов.",
    text:
      "Каждый хост закрыт для агентов, пока вы не включите «Открыть этот хост агентам». elti открывает хранилище только для чтения, никогда не выводит пароли и ключи, отказывается от всего, что должен решать человек, и ведёт журнал выполненного.",
    points: ["elti hosts", "elti exec", "elti log", "elti mcp"],
    tools: "Инструменты MCP",
    doc: "cli",
  },
  more: {
    title: "И всё остальное, что нужно SSH-клиенту",
    items: [
      { icon: "key-round", title: "Ключи", text: "Ed25519 или RSA 4096, созданные в приложении, или ваши существующие ключи. Открытый ключ ставится на хост в один шаг.", href: "keys", shot: "keys", alt: "Список из трёх ключей; выбран work-2026, видны его открытый ключ и хосты, которые с ним входят." },
      { icon: "shield-check", title: "Известные хосты", text: "Ключ нового сервера показывается до входа; изменившийся ключ останавливает подключение, пока вы не решите.", href: "keys", shot: "knownHosts", alt: "Известные хосты: сохранённый ключ каждого сервера, его отпечаток и когда он проверялся." },
      { icon: "search", title: "Палитра команд", text: "Откройте палитру на компьютере, наберите пару букв и нажмите Enter: подключиться, открыть файлы, запустить сниппет или перейти куда угодно.", href: "terminal", shot: "palette", alt: "Палитра команд ищет «web» и предлагает подключиться к web-01 и web-02 или открыть их файлы." },
    ],
  },
  build: {
    title: "Открытый код. Можно собрать самому.",
    text: "У Elti общий код для всех пяти платформ. Версию для iOS можно собрать из исходников на Mac с Xcode.",
    needs: "Нужны Rust 1.94 или новее, Node.js с pnpm и средства сборки системы: Xcode Command Line Tools на Mac, WebKitGTK в Linux.",
    docs: "Как установить",
  },
  footer: { licence: "Лицензия MIT", docs: "Документация", source: "Исходный код", releases: "Релизы", privacy: "Конфиденциальность", language: "Язык", links: "Ссылки внизу страницы" },
  labels: { inShort: "Коротко", terminal: "Пример: elti в терминале", buildCommands: "Команды сборки" },
  readMore: "Подробнее",
  openFull: "Открыть скриншот целиком",
  docsHome: "/ru/docs/",
};

const zh: Copy = {
  meta: {
    title: "Elti — 开源 SSH 客户端",
    description: "适用于 macOS、Windows、Linux、iOS 和 Android 的开源 SSH 客户端，支持主机管理、标签页与分屏、SFTP、端口转发、本地 Shell 和 Docker，所有机密均保存在加密保管库中。",
  },
  nav: { features: "功能", download: "下载", docs: "文档", github: "GitHub", skip: "跳到内容", menu: "主导航" },
  hero: {
    platforms: "macOS、Windows、Linux、iOS 和 Android",
    title: "带加密保管库的 SSH 客户端",
    lead: "主机管理、标签页与分屏、SFTP、端口转发、本地 Shell 和 Docker，所有机密均保存在加密保管库中。",
    github: "在 GitHub 上查看",
    download: "下载",
    note: "安装包和校验和见 GitHub Releases。",
    released: (version) => `下载适用于 macOS、Windows、Linux 或 Android 的 ${version} 版。`,
    alt: "Elti 的一个标签页分为三个窗格：web-01 和 web-02 接收相同的输入，db-primary 正在跟踪 Postgres 日志。",
  },
  facts: ["保管库采用 XChaCha20-Poly1305 加密", "SSH 跳板主机", "本地和远程容器", "Rust 核心，Tauri 2 界面"],
  features: [
    {
      id: "hosts",
      icon: "server",
      shot: "hosts",
      label: "主机",
      title: "每台服务器，都在一个列表里。",
      text:
        "名称、地址、用户、端口、分组、标签和颜色。主机可以经由另一台主机访问（ProxyJump，支持多级跳板），~/.ssh/config 中已有的主机一次即可导入。",
      points: [
        "分组按你创建的顺序排列，用标签缩小列表范围",
        "跳板机，可多级串联",
        "首次启动时，Elti 会提供在 ~/.ssh/config 中找到的主机",
        "连接时显示每个步骤，以及停在了哪一步",
      ],
      alt: "按 Production、Staging 和 Home 分组的主机列表，选中了 web-01，右侧是它的详细信息。",
      doc: "hosts",
    },
    {
      id: "terminal",
      icon: "square-terminal",
      shot: "terminal",
      label: "终端",
      title: "标签页与分屏，输入可同时发往多处。",
      text:
        "SSH 会话和本地 shell 都在标签页中，每个都可向右或向下分屏。可将输入同时发送到多个窗格、在输出中查找，粘贴多行内容前会先询问你。",
      points: [
        "连接断开时会明确显示，并在原处重新连接",
        "查找支持区分大小写和正则表达式",
        "⌘K 打开命令面板：任意主机、代码片段或命令",
        "选中即拷贝、Option 用作 Meta 键、可自定回滚行数",
      ],
      alt: "staging-api 上的终端标签页，显示运行时间、磁盘用量和一个服务的状态。",
      doc: "terminal",
    },
    {
      id: "files",
      icon: "folder-open",
      shot: "files",
      label: "文件",
      title: "SFTP 文件传输，中断后从断点继续。",
      text:
        "桌面版通过两个窗格显示本地和服务器文件。文件先拷贝为 name.part，完整后才重命名，因此因断线而中断的传输会从中断处继续。",
      points: [
        "每个重名文件只问一次：替换、保留两者或跳过",
        "传输队列、速度和服务器上的可用空间",
        "从访达拖入文件即可上传",
        "权限可用复选框或数字设置",
      ],
      alt: "web-01 的文件标签页：左侧是这台 Mac，右侧是服务器，下方的传输列表中有一项已停止并保留为 .part。",
      doc: "files",
    },
    {
      id: "forwards",
      icon: "arrow-left-right",
      shot: "forwards",
      label: "端口转发",
      title: "管理 SSH 隧道",
      text:
        "本地、远程和动态（SOCKS5）规则，与主机一起保存，手动启动或在 Elti 打开时启动。在 macOS 和 Windows 上，可以通过菜单栏或系统托盘管理隧道。",
      points: [
        "每条规则都显示其路由：本机、主机、目标",
        "端口已被占用时会直接说明",
        "复制一条规则即可创建下一条",
      ],
      alt: "端口转发中有四条规则；Postgres 经由 bastion，从 127.0.0.1:15432 转发到 10.0.4.12:5432。",
      doc: "port-forwarding",
    },
    {
      id: "snippets",
      icon: "braces",
      shot: "snippetRun",
      label: "代码片段",
      title: "反复输入的命令，一次在多台主机上运行。",
      text:
        "把保存的命令输入到最前面的会话中，或同时发送到所有选定的主机，每台主机一行结果：成败、退出码、用时和最后一行输出。",
      points: [
        "选中一台主机即可查看其完整输出，或在那里打开终端",
        "“再次运行”，跳过你取消勾选的主机",
        "“运行前询问”会先显示将要运行的确切内容",
      ],
      alt: "在六台主机上同时运行“Check disk space”：四台完成，一台以退出码 1 失败，一台无法访问；下方是 web-01 的输出。",
      doc: "snippets",
    },
    {
      id: "vault",
      icon: "lock-keyhole",
      shot: "settings-vault",
      label: "保管库",
      title: "机密都在一个加密文件里，而不是散落在磁盘上。",
      text:
        "Elti 使用 XChaCha20-Poly1305 加密主机、密码和私钥，密钥单独保存在系统凭据存储中。可以手动锁定保管库，也可以在闲置后自动锁定。解锁时可使用设备凭据或可用的生物识别，Windows 和 Linux 使用保管库密码。",
      points: [
        "将整个保管库导出为一个文件，以你选择的密码保护（Argon2id）",
        "导入只添加文件中的内容，不会移除任何内容",
        "保管库锁定时，elti 和 MCP 服务器拒绝工作",
      ],
      alt: "保管库设置：已用触控 ID 解锁，Mac 睡眠时和闲置 15 分钟后锁定，以及导出和导入。",
      doc: "vault",
    },
  ],
  agents: {
    label: "面向脚本和 AI 智能体",
    title: "桌面版的命令行和 MCP 服务器可访问你共享的主机。",
    text:
      "每台主机默认都不共享，直到你开启“将此主机共享给智能体”。elti 以只读方式打开保管库，从不输出密码或密钥，拒绝任何需要由人来决定的操作，并记录运行过的内容。",
    points: ["elti hosts", "elti exec", "elti log", "elti mcp"],
    tools: "MCP 工具",
    doc: "cli",
  },
  more: {
    title: "SSH 客户端该有的，也都有",
    items: [
      { icon: "key-round", title: "密钥", text: "在应用中生成 Ed25519 或 RSA 4096 密钥，或导入已有的密钥。一步即可将公钥安装到主机上。", href: "keys", shot: "keys", alt: "包含三个密钥的密钥列表；选中了 work-2026，显示其公钥以及使用它登录的主机。" },
      { icon: "shield-check", title: "已知主机", text: "登录前会显示新服务器的密钥供你确认；密钥一旦更改，连接会中止，直到你做出决定。", href: "keys", shot: "knownHosts", alt: "已知主机列表，显示每台服务器保存的密钥、指纹以及上次核对的时间。" },
      { icon: "search", title: "命令面板", text: "在桌面版打开命令面板，输入几个字母后按回车：连接、打开文件、运行代码片段，或前往应用中的任何位置。", href: "terminal", shot: "palette", alt: "命令面板正在搜索“web”，列出 web-01 和 web-02，可连接或打开它们的文件。" },
    ],
  },
  build: {
    title: "开源。也可以自己构建。",
    text: "Elti 的五个平台共用同一套代码。可以在装有 Xcode 的 Mac 上从源代码构建 iOS 版。",
    needs: "需要 Rust 1.94 或更高版本、带 pnpm 的 Node.js，以及系统的构建工具：Mac 上的 Xcode 命令行工具，Linux 上的 WebKitGTK。",
    docs: "安装指南",
  },
  footer: { licence: "MIT 许可证", docs: "文档", source: "源代码", releases: "发布版本", privacy: "隐私", language: "语言", links: "页脚链接" },
  labels: { inShort: "简介", terminal: "示例：终端中的 elti", buildCommands: "构建命令" },
  readMore: "了解更多",
  openFull: "打开全尺寸截图",
  docsHome: "/zh/docs/",
};

export const copy: Record<Lang, Copy> = { en, ru, zh };

/** The address of a docs page in a language. */
export function docHref(lang: Lang, slug = ""): string {
  return `${prefix(lang)}/docs/${slug ? `${slug}/` : ""}`;
}

/** The privacy policy (src/content/docs/privacy.md), which the App Store listing links to. */
export function privacyHref(lang: Lang): string {
  return `${prefix(lang)}/privacy/`;
}

export const MCP_TOOLS = [
  "list_hosts",
  "run_command",
  "list_directory",
  "read_file",
  "write_file",
  "list_port_forwards",
  "start_port_forward",
  "stop_port_forward",
];
