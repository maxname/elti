// Russian and Simplified Chinese for the words of the `elti` command and its
// MCP server, which are written in English in the Rust sources (the command
// speaks English, and the tool descriptions are what an agent reads). Keyed by
// the English itself: when the English changes, its translation stops
// matching, the Russian or Chinese page shows the English until this file
// catches up, and the Docs check of the pull request names what is missing.

export const RU: Record<string, string> = {
  // elti, its options and commands (crates/elti-cli/src/main.rs)
  "Work on the SSH hosts you shared with agents in Elti": "Работа с хостами SSH, открытыми агентам в Elti",
  "Use the vault in this directory, with the `master.key` beside it, instead of the vault of the Elti app":
    "Взять хранилище из этой папки, с `master.key` рядом, вместо хранилища приложения Elti",
  "List the hosts shared with agents": "Показать хосты, открытые агентам",
  "Print JSON instead of a table": "Вывести JSON вместо таблицы",
  "Run a command on a shared host": "Выполнить команду на открытом хосте",
  "The command gets no terminal and no input. Its output and its exit code are passed through; a failure to reach the host exits with 255.":
    "Команда выполняется без терминала и без ввода. Её вывод и код выхода передаются как есть; если до хоста не достучаться, код выхода — 255.",
  "Label or id of the host": "Название или id хоста",
  "Cut the command off after this many seconds (exit code 124)": "Прервать команду через столько секунд (код выхода 124)",
  "The command line, as you would type it on the host": "Команда — так, как вы набрали бы её на хосте",
  "Show what was done on hosts through elti": "Показать, что было сделано на хостах через elti",
  "How many of the latest entries to show": "Сколько последних записей показать",
  "Serve the Model Context Protocol on standard input and output": "Сервер Model Context Protocol на стандартных вводе и выводе",

  // The MCP tools (crates/elti-cli/src/mcp.rs)
  "List the SSH hosts the user has shared with agents in Elti. Only these hosts can be used by the other tools.":
    "Хосты SSH, которые пользователь открыл агентам в Elti. Остальные инструменты работают только с ними.",
  "Run a shell command on a shared host and return its output and exit code. The command has no terminal and no input, so anything that asks a question (a password for sudo, a confirmation) fails or ends at once. Long output is cut in the middle.":
    "Выполняет команду на открытом хосте и возвращает её вывод и код выхода. Без терминала и без ввода, поэтому всё, что задаёт вопрос (пароль для sudo, подтверждение), падает или сразу завершается. Длинный вывод обрезается посередине.",
  "List a directory on a shared host: kind, permissions, size in bytes, time of last change and name of each entry.":
    "Содержимое папки на открытом хосте: тип, права, размер в байтах, время изменения и имя каждой записи.",
  "Read a text file on a shared host. Large files are cut off after max_bytes. For binary files use run_command instead.":
    "Читает текстовый файл на открытом хосте. Большой файл обрезается после max_bytes. Для двоичных файлов — run_command.",
  "Write a text file on a shared host, replacing the file if it exists. The directory must exist already.":
    "Записывает текстовый файл на открытом хосте, заменяя существующий. Папка должна уже быть.",
  "List the port forwarding rules the user has set up in Elti for shared hosts, and whether each is running in this server. Rules are created and edited in Elti, not here.":
    "Правила проброса портов, которые пользователь завёл в Elti для открытых хостов, и работает ли каждое в этом сервере. Правила создаются и меняются в Elti, а не здесь.",
  "Start one of the user's port forwarding rules. It runs inside this server and stops when the server does.":
    "Запускает одно из правил проброса портов пользователя. Оно работает внутри этого сервера и останавливается вместе с ним.",
  "Stop a port forwarding rule that was started with start_port_forward.": "Останавливает правило проброса портов, запущенное через start_port_forward.",

  // Their parameters
  "Label or id of a shared host, as `list_hosts` gives it.": "Название или id открытого хоста — как его называет `list_hosts`.",
  "The command line. The shell of the host's user runs it, with no terminal and no input.":
    "Команда. Её выполняет оболочка пользователя хоста, без терминала и без ввода.",
  "How long to let it run, in seconds. 60 if left out, at most 600.": "Сколько секунд ей дать. 60, если не указано, не больше 600.",
  "Label or id of a shared host.": "Название или id открытого хоста.",
  "The directory. `~` is the home directory of the host's user.": "Папка. `~` — домашняя папка пользователя хоста.",
  "The file. `~` is the home directory of the host's user.": "Файл. `~` — домашняя папка пользователя хоста.",
  "Read at most this many bytes from the start of the file. 262144 if left out, at most 1048576.":
    "Прочитать не больше стольких байт с начала файла. 262144, если не указано, не больше 1048576.",
  "The file. `~` is the home directory of the host's user. Its directory must exist.":
    "Файл. `~` — домашняя папка пользователя хоста. Его папка должна уже быть.",
  "The whole new content of the file, as text.": "Всё новое содержимое файла, текстом.",
  "Label or id of a port forwarding rule, as `list_port_forwards` gives it.": "Название или id правила проброса портов — как его называет `list_port_forwards`.",
};

export const ZH: Record<string, string> = {
  // elti, its options and commands (crates/elti-cli/src/main.rs)
  "Work on the SSH hosts you shared with agents in Elti": "操作你在 Elti 中共享给智能体的 SSH 主机",
  "Use the vault in this directory, with the `master.key` beside it, instead of the vault of the Elti app":
    "使用此目录中的保管库（旁边须有 `master.key`），而不是 Elti 应用的保管库",
  "List the hosts shared with agents": "列出共享给智能体的主机",
  "Print JSON instead of a table": "输出 JSON 而不是表格",
  "Run a command on a shared host": "在共享的主机上运行命令",
  "The command gets no terminal and no input. Its output and its exit code are passed through; a failure to reach the host exits with 255.":
    "命令没有终端，也没有输入。其输出和退出代码会原样传回；无法连接到主机时，退出代码为 255。",
  "Label or id of the host": "主机的名称或 id",
  "Cut the command off after this many seconds (exit code 124)": "经过这么多秒后中断命令（退出代码 124）",
  "The command line, as you would type it on the host": "命令行，与你在主机上输入的一样",
  "Show what was done on hosts through elti": "显示通过 elti 在主机上做过的操作",
  "How many of the latest entries to show": "显示最近多少条记录",
  "Serve the Model Context Protocol on standard input and output": "在标准输入和输出上提供 Model Context Protocol 服务",

  // The MCP tools (crates/elti-cli/src/mcp.rs)
  "List the SSH hosts the user has shared with agents in Elti. Only these hosts can be used by the other tools.":
    "列出用户在 Elti 中共享给智能体的 SSH 主机。其他工具只能使用这些主机。",
  "Run a shell command on a shared host and return its output and exit code. The command has no terminal and no input, so anything that asks a question (a password for sudo, a confirmation) fails or ends at once. Long output is cut in the middle.":
    "在共享的主机上运行 shell 命令，并返回其输出和退出代码。命令没有终端，也没有输入，因此任何会提问的操作（sudo 的密码、确认）都会失败或立即结束。过长的输出会从中间截断。",
  "List a directory on a shared host: kind, permissions, size in bytes, time of last change and name of each entry.":
    "列出共享主机上的目录：每一项的类型、权限、字节大小、上次更改时间和名称。",
  "Read a text file on a shared host. Large files are cut off after max_bytes. For binary files use run_command instead.":
    "读取共享主机上的文本文件。大文件会在 max_bytes 之后截断。二进制文件请改用 run_command。",
  "Write a text file on a shared host, replacing the file if it exists. The directory must exist already.":
    "在共享主机上写入文本文件，若文件已存在则替换。所在目录必须已经存在。",
  "List the port forwarding rules the user has set up in Elti for shared hosts, and whether each is running in this server. Rules are created and edited in Elti, not here.":
    "列出用户在 Elti 中为共享主机设置的端口转发规则，以及每条规则是否正在此服务器中运行。规则在 Elti 中创建和编辑，而不是在这里。",
  "Start one of the user's port forwarding rules. It runs inside this server and stops when the server does.":
    "启动用户的一条端口转发规则。它在此服务器内运行，并随服务器一起停止。",
  "Stop a port forwarding rule that was started with start_port_forward.": "停止用 start_port_forward 启动的端口转发规则。",

  // Their parameters
  "Label or id of a shared host, as `list_hosts` gives it.": "共享主机的名称或 id，与 `list_hosts` 给出的一致。",
  "The command line. The shell of the host's user runs it, with no terminal and no input.":
    "命令行。由主机用户的 shell 运行，没有终端，也没有输入。",
  "How long to let it run, in seconds. 60 if left out, at most 600.": "允许运行的时长，以秒计。省略时为 60，最多 600。",
  "Label or id of a shared host.": "共享主机的名称或 id。",
  "The directory. `~` is the home directory of the host's user.": "目录。`~` 是主机用户的个人目录。",
  "The file. `~` is the home directory of the host's user.": "文件。`~` 是主机用户的个人目录。",
  "Read at most this many bytes from the start of the file. 262144 if left out, at most 1048576.":
    "从文件开头最多读取这么多字节。省略时为 262144，最多 1048576。",
  "The file. `~` is the home directory of the host's user. Its directory must exist.":
    "文件。`~` 是主机用户的个人目录。文件所在目录必须已经存在。",
  "The whole new content of the file, as text.": "文件的全部新内容，以文本形式提供。",
  "Label or id of a port forwarding rule, as `list_port_forwards` gives it.": "端口转发规则的名称或 id，与 `list_port_forwards` 给出的一致。",
};

const TABLES = { ru: RU, zh: ZH } as const;

/** The words in the language of the page: a translation of exactly this English, or the English. */
export function translate(english: string, lang: "en" | "ru" | "zh"): string {
  return lang === "en" ? english : (TABLES[lang][english] ?? english);
}

/** English words that have no translation yet into `lang`. */
export function untranslated(english: Iterable<string>, lang: "ru" | "zh" = "ru"): string[] {
  return [...new Set(english)].filter((words) => words && !(words in TABLES[lang]));
}
