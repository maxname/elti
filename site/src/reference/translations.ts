// Russian for the words of the `elti` command and its MCP server, which are
// written in English in the Rust sources (the command speaks English, and the
// tool descriptions are what an agent reads). Keyed by the English itself: when
// the English changes, its translation stops matching, the Russian page shows
// the English until this file catches up, and the Docs check of the pull
// request names what is missing.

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

/** The words in the language of the page: Russian where there is a translation of exactly this English. */
export function translate(english: string, lang: "en" | "ru"): string {
  return lang === "ru" ? (RU[english] ?? english) : english;
}

/** English words that have no Russian yet. */
export function untranslated(english: Iterable<string>): string[] {
  return [...new Set(english)].filter((words) => words && !(words in RU));
}
