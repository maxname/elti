// The words of the landing page. Facts come from the README and the code on
// main; Russian follows the terms of src/locales/ru.json in the app.

export type Lang = "en" | "ru";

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
  nav: { features: string; docs: string; github: string; skip: string; menu: string };
  hero: {
    eyebrow: string;
    title: string;
    lead: string;
    github: string;
    download: string;
    note: string;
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
  footer: { licence: string; docs: string; source: string; releases: string; language: string };
  readMore: string;
  openFull: string;
  docsHome: string;
}

const en: Copy = {
  meta: {
    title: "Elti: an SSH client for macOS",
    description:
      "Saved hosts, terminal tabs and split panes, files over SFTP with resume, port forwarding in the menu bar, snippets on several hosts, and every secret in an encrypted vault that unlocks with Touch ID.",
  },
  nav: { features: "Features", docs: "Docs", github: "GitHub", skip: "Skip to content", menu: "Main" },
  hero: {
    eyebrow: "Version 0.1 · macOS · MIT",
    title: "SSH for the Mac, with every secret in a vault.",
    lead:
      "Saved hosts, terminal tabs and split panes, files over SFTP and port forwarding in one window. Passwords and private keys stay in an encrypted vault that unlocks with Touch ID.",
    github: "View on GitHub",
    download: "Download",
    note: "No release yet: Download opens GitHub Releases. For now Elti is built from source.",
    alt: "Elti with one tab split into three panes: web-01 and web-02 receive the same typing, db-primary follows a Postgres log.",
  },
  facts: ["Vault sealed with XChaCha20-Poly1305", "Its key kept in the Keychain", "Unlocks with Touch ID", "Rust core, Tauri 2 window"],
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
        "Two panes: this Mac and the server. A file is copied into name.part and renamed only when it is whole, so a transfer cut off by a lost connection carries on from where it ended.",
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
      title: "Tunnels you can see, from the menu bar too.",
      text:
        "Local, remote and dynamic (SOCKS5) rules, saved with their host and started by hand or when Elti opens. The menu bar shows how many are running and turns each on or off; closing the window leaves them running.",
      points: [
        "Each rule shows its route: this Mac, the host, the destination",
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
        "Hosts, passwords and private keys live in one vault file sealed with XChaCha20-Poly1305, and the key to it is kept in the macOS Keychain. The vault locks by hand, when the Mac sleeps, or after a time without use, and unlocks with Touch ID.",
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
    title: "A command line and an MCP server, on the hosts you share.",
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
      { icon: "search", title: "Command palette", text: "⌘K, a few letters, Return: connect, open files, run a snippet or go anywhere in the app.", href: "terminal", shot: "palette", alt: "The command palette searching for “web”, with web-01 and web-02 offered to connect or to open their files." },
    ],
  },
  build: {
    title: "Open source. Built from source, for now.",
    text: "Elti is at version 0.1 and there are no downloads yet. Windows and iOS are planned and the core is written with them in mind, but today it is built and tested on macOS.",
    needs: "You need Rust 1.94 or newer, Node.js with pnpm, and the Xcode command line tools.",
    docs: "Installation guide",
  },
  footer: { licence: "MIT licence", docs: "Documentation", source: "Source", releases: "Releases", language: "Language" },
  readMore: "Read more",
  openFull: "Open the full-size screenshot",
  docsHome: "/docs/",
};

const ru: Copy = {
  meta: {
    title: "Elti — SSH-клиент для macOS",
    description:
      "Сохранённые хосты, вкладки и панели терминала, файлы по SFTP с докачкой, проброс портов в строке меню, сниппеты на нескольких хостах и всё секретное — в зашифрованном хранилище, которое разблокируется по Touch ID.",
  },
  nav: { features: "Возможности", docs: "Документация", github: "GitHub", skip: "К содержимому", menu: "Главное" },
  hero: {
    eyebrow: "Версия 0.1 · macOS · MIT",
    title: "SSH на Mac, и все секреты — в хранилище.",
    lead:
      "Сохранённые хосты, вкладки и панели терминала, файлы по SFTP и проброс портов — в одном окне. Пароли и закрытые ключи лежат в зашифрованном хранилище, которое разблокируется по Touch ID.",
    github: "Открыть на GitHub",
    download: "Скачать",
    note: "Релизов пока нет: «Скачать» ведёт на GitHub Releases. Сейчас Elti собирается из исходников.",
    alt: "Elti: вкладка разделена на три панели; web-01 и web-02 получают один и тот же ввод, в db-primary идёт журнал Postgres.",
  },
  facts: ["Хранилище под XChaCha20-Poly1305", "Его ключ — в Связке ключей", "Разблокируется по Touch ID", "Ядро на Rust, окно на Tauri 2"],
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
        "Две панели: этот Mac и сервер. Файл копируется в имя.part и переименовывается, только когда он целый, поэтому передача, прерванная потерей связи, продолжается с того места, где остановилась.",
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
      title: "Туннели на виду, в том числе в строке меню.",
      text:
        "Локальные, удалённые и динамические (SOCKS5) правила хранятся вместе с хостом и запускаются вручную или при открытии Elti. Строка меню показывает, сколько туннелей работает, и включает или выключает каждый; после закрытия окна они продолжают работать.",
      points: [
        "У каждого правила виден маршрут: этот Mac, хост, адрес назначения",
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
        "Хосты, пароли и закрытые ключи лежат в одном файле хранилища под XChaCha20-Poly1305, а ключ к нему — в Связке ключей macOS. Хранилище блокируется вручную, когда Mac засыпает, или после простоя и разблокируется по Touch ID.",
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
    title: "Командная строка и сервер MCP — на хостах, которые вы открыли.",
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
      { icon: "search", title: "Палитра команд", text: "⌘K, пара букв, Return: подключиться, открыть файлы, запустить сниппет или перейти куда угодно.", href: "terminal", shot: "palette", alt: "Палитра команд ищет «web» и предлагает подключиться к web-01 и web-02 или открыть их файлы." },
    ],
  },
  build: {
    title: "Открытый код. Пока — сборка из исходников.",
    text: "Elti в версии 0.1, готовых сборок для скачивания пока нет. Windows и iOS в планах, и ядро написано с расчётом на них, но собирается и проверяется Elti сейчас на macOS.",
    needs: "Нужны Rust 1.94 или новее, Node.js с pnpm и Xcode Command Line Tools.",
    docs: "Как установить",
  },
  footer: { licence: "Лицензия MIT", docs: "Документация", source: "Исходный код", releases: "Релизы", language: "Язык" },
  readMore: "Подробнее",
  openFull: "Открыть скриншот целиком",
  docsHome: "/ru/docs/",
};

export const copy: Record<Lang, Copy> = { en, ru };

/** The address of a docs page in a language. */
export function docHref(lang: Lang, slug = ""): string {
  return `${lang === "ru" ? "/ru" : ""}/docs/${slug ? `${slug}/` : ""}`;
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
