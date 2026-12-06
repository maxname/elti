// The words of the download page (/download/, /ru/download/). What it says of
// systems and signing follows release.yml and tauri.conf.json.

import type { Arch, Kind, Os } from "../lib/releases";
import { type Lang, prefix } from "./landing";

interface Words {
  meta: { title: string; description: string };
  title: string;
  lead: string;
  eyebrow: (version: string, date: string) => string;
  soonEyebrow: string;
  pickFor: (os: string) => string;
  pickNote: (file: string, size: string) => string;
  others: string;
  systemsLabel: string;
  os: Record<Os, string>;
  requires: Record<Os, string>;
  arch: Record<Arch, string>;
  /** What the one APK runs on. */
  androidArch: string;
  ios: { requirements: string; build: string };
  kind: Record<Kind, string>;
  get: (kind: string, size: string) => string;
  file: string;
  forArch: string;
  size: string;
  sha: string;
  noSha: string;
  allFiles: string;
  notes: string;
  sums: string;
  soon: { title: string; text: string; releases: string; build: string };
  unsigned: { title: string; intro: string; macos: string[]; windows: string[] };
  linux: { title: string; steps: { label: string; code: string }[]; keyring: string };
  android: { title: string; steps: string[]; updates: string };
  verify: { title: string; text: string };
  updates: { title: string; text: string };
}

const en: Words = {
  meta: {
    title: "Download Elti",
    description: "Get the latest Elti for macOS, Windows, Linux or Android, with checksums and requirements. Build instructions for iPhone and iPad.",
  },
  title: "Download Elti",
  lead: "Elti is free and open source under the MIT licence.",
  eyebrow: (version, date) => `Version ${version}${date ? ` · ${date}` : ""}`,
  soonEyebrow: "Release downloads",
  pickFor: (os) => `Download for ${os}`,
  pickNote: (file, size) => `${file}${size ? ` · ${size}` : ""}. For another system, see below.`,
  others: "Other systems",
  systemsLabel: "Downloads by system",
  os: { macos: "macOS", windows: "Windows", linux: "Linux", android: "Android" },
  requires: {
    macos: "macOS 11 Big Sur or later. One app for Macs with Apple silicon and with Intel.",
    windows: "Windows 10 or 11 (x64), or Windows 11 on Arm (Arm64). Requires Microsoft Edge WebView2, which the installer adds if needed.",
    linux: "x64 with glibc 2.35 or later: Ubuntu 22.04, Debian 12, Fedora 36 and later. Requires a Secret Service (GNOME Keyring or KWallet) for the vault's key.",
    android: "Android 8.0 or later. The signed APK includes arm64-v8a, armeabi-v7a and x86_64.",
  },
  arch: { universal: "Apple silicon and Intel", x64: "x64", arm64: "Arm" },
  androidArch: "arm64-v8a, armeabi-v7a, x86_64",
  ios: { requirements: "iOS 16 or iPadOS 16 or later. Build from source on a Mac with Xcode.", build: "Build for iPhone or iPad" },
  kind: { dmg: "Disk image", exe: "Installer", msi: "MSI package", appimage: "AppImage", deb: "Debian, Ubuntu", rpm: "Fedora", apk: "APK" },
  get: (kind, size) => `Download ${kind}${size ? ` · ${size}` : ""}`,
  file: "File",
  forArch: "For",
  size: "Size",
  sha: "SHA-256",
  noSha: "see SHA256SUMS",
  allFiles: "All files and earlier versions",
  notes: "Release notes",
  sums: "SHA256SUMS",
  soon: {
    title: "Get the latest release on GitHub",
    text: "If the files aren’t listed here, check GitHub Releases. You can also build Elti from source.",
    releases: "GitHub Releases",
    build: "Build from source",
  },
  unsigned: {
    title: "Opening an unsigned build",
    intro: "This version is not signed by a verified developer yet, so the system asks before it first opens. The release checksums are listed above.",
    macos: [
      "Open the disk image and drag Elti to Applications.",
      "Open Elti. macOS says it cannot check it: click Done.",
      "Open System Settings › Privacy & Security, find “Elti was blocked” near the bottom and click Open Anyway, then confirm.",
    ],
    windows: ["Run the installer. If SmartScreen says it protected your PC, click More info, then Run anyway."],
  },
  linux: {
    title: "Installing on Linux",
    steps: [
      { label: "AppImage: requires FUSE and includes WebKitGTK. Make it executable and run it.", code: "chmod +x Elti_*.AppImage && ./Elti_*.AppImage" },
      { label: "Debian and Ubuntu:", code: "sudo apt install ./Elti_*_amd64.deb" },
      { label: "Fedora:", code: "sudo dnf install ./Elti-*.x86_64.rpm" },
    ],
    keyring: "The .deb and .rpm also put the elti command on your PATH. Elti keeps the vault's key in the Secret Service: GNOME and KDE have one; on other desktops install gnome-keyring.",
  },
  android: {
    title: "Installing on Android",
    steps: [
      "Open the APK on the phone, from the browser's downloads or a file manager.",
      "If Android asks, allow the browser or the file manager to install unknown apps, then go back and tap Install.",
    ],
    updates: "Elti on Android does not update itself yet: install the next version's APK over this one. Android takes it only when it is signed with the same key, so your hosts and keys stay.",
  },
  verify: {
    title: "Checking a download",
    text: "Compare the SHA-256 of your download with the value listed above or in SHA256SUMS.",
  },
  updates: {
    title: "Updates",
    text: "Once installed on a computer, Elti looks for a newer version when it starts and once a day, and installs it when you say so: Settings › General › Updates.",
  },
};

const ru: Words = {
  meta: {
    title: "Скачать Elti",
    description: "Последний релиз Elti для macOS, Windows, Linux и Android с контрольными суммами и требованиями. Инструкция по сборке для iPhone и iPad.",
  },
  title: "Скачать Elti",
  lead: "Elti бесплатен и распространяется с открытым кодом под лицензией MIT.",
  eyebrow: (version, date) => `Версия ${version}${date ? ` · ${date}` : ""}`,
  soonEyebrow: "Файлы релиза",
  pickFor: (os) => `Скачать для ${os}`,
  pickNote: (file, size) => `${file}${size ? ` · ${size}` : ""}. Для других систем — ниже.`,
  others: "Другие системы",
  systemsLabel: "Загрузки по системам",
  os: { macos: "macOS", windows: "Windows", linux: "Linux", android: "Android" },
  requires: {
    macos: "macOS 11 Big Sur или новее. Одно приложение для Mac на Apple silicon и на Intel.",
    windows: "Windows 10 или 11 (x64) либо Windows 11 на Arm (Arm64). Нужен Microsoft Edge WebView2. При необходимости его добавит установщик.",
    linux: "x64 с glibc 2.35 или новее: Ubuntu 22.04, Debian 12, Fedora 36 и новее. Для ключа хранилища нужен Secret Service (GNOME Keyring или KWallet).",
    android: "Android 8.0 или новее. Подписанный APK включает arm64-v8a, armeabi-v7a и x86_64.",
  },
  arch: { universal: "Apple silicon и Intel", x64: "x64", arm64: "Arm" },
  androidArch: "arm64-v8a, armeabi-v7a, x86_64",
  ios: { requirements: "iOS 16 или iPadOS 16 и новее. Сборка из исходников на Mac с Xcode.", build: "Собрать для iPhone или iPad" },
  kind: { dmg: "Образ диска", exe: "Установщик", msi: "Пакет MSI", appimage: "AppImage", deb: "Debian, Ubuntu", rpm: "Fedora", apk: "APK" },
  get: (kind, size) => `Скачать ${kind}${size ? ` · ${size}` : ""}`,
  file: "Файл",
  forArch: "Для",
  size: "Размер",
  sha: "SHA-256",
  noSha: "см. SHA256SUMS",
  allFiles: "Все файлы и прошлые версии",
  notes: "Что нового",
  sums: "SHA256SUMS",
  soon: {
    title: "Скачайте последнюю версию на GitHub",
    text: "Если файлов здесь нет, проверьте GitHub Releases. Elti также можно собрать из исходников.",
    releases: "GitHub Releases",
    build: "Собрать из исходников",
  },
  unsigned: {
    title: "Как открыть неподписанную сборку",
    intro: "Эта версия пока не подписана проверенным разработчиком, поэтому система спросит разрешения при первом запуске. Контрольные суммы файлов релиза указаны выше.",
    macos: [
      "Откройте образ диска и перетащите Elti в «Программы».",
      "Откройте Elti. macOS скажет, что не может его проверить: нажмите «Готово».",
      "Откройте Системные настройки › Конфиденциальность и безопасность, найдите внизу сообщение о том, что Elti заблокировано, и нажмите «Всё равно открыть» (Open Anyway), затем подтвердите.",
    ],
    windows: ["Запустите установщик. Если SmartScreen скажет, что защитил компьютер, нажмите «Подробнее», затем «Выполнить в любом случае»."],
  },
  linux: {
    title: "Установка в Linux",
    steps: [
      { label: "AppImage: требуется FUSE, WebKitGTK уже в комплекте. Сделайте файл исполняемым и запустите его.", code: "chmod +x Elti_*.AppImage && ./Elti_*.AppImage" },
      { label: "Debian и Ubuntu:", code: "sudo apt install ./Elti_*_amd64.deb" },
      { label: "Fedora:", code: "sudo dnf install ./Elti-*.x86_64.rpm" },
    ],
    keyring: "Пакеты .deb и .rpm заодно кладут команду elti в PATH. Ключ хранилища Elti держит в Secret Service: в GNOME и KDE он есть, на других рабочих столах установите gnome-keyring.",
  },
  android: {
    title: "Установка на Android",
    steps: [
      "Откройте APK на телефоне — из загрузок браузера или файлового менеджера.",
      "Если Android спросит, разрешите браузеру или файловому менеджеру устанавливать неизвестные приложения, вернитесь и нажмите «Установить».",
    ],
    updates: "Сама себя Elti на Android пока не обновляет: установите APK следующей версии поверх этой. Android примет его, только если он подписан тем же ключом, поэтому хосты и ключи останутся на месте.",
  },
  verify: {
    title: "Проверка загрузки",
    text: "Сравните SHA-256 загруженного файла со значением из таблицы или SHA256SUMS.",
  },
  updates: {
    title: "Обновления",
    text: "Установленная на компьютер Elti ищет новую версию при запуске и раз в день и ставит её, когда вы скажете: Настройки › Основные › Обновления.",
  },
};

const zh: Words = {
  meta: {
    title: "下载 Elti",
    description: "下载适用于 macOS、Windows、Linux 或 Android 的最新版 Elti，查看校验和、系统要求以及 iPhone 和 iPad 版的构建说明。",
  },
  title: "下载 Elti",
  lead: "Elti 免费开源，采用 MIT 许可证。",
  eyebrow: (version, date) => `版本 ${version}${date ? ` · ${date}` : ""}`,
  soonEyebrow: "版本下载",
  pickFor: (os) => `下载 ${os} 版`,
  pickNote: (file, size) => `${file}${size ? ` · ${size}` : ""}。其他系统见下方。`,
  others: "其他系统",
  systemsLabel: "按系统下载",
  os: { macos: "macOS", windows: "Windows", linux: "Linux", android: "Android" },
  requires: {
    macos: "macOS 11 Big Sur 或更高版本。同一个应用适用于 Apple 芯片和 Intel 芯片的 Mac。",
    windows: "Windows 10 或 11（x64），或 Windows 11 on Arm（Arm64）。需要 Microsoft Edge WebView2，安装程序会在需要时安装。",
    linux: "x64，glibc 2.35 或更高版本：Ubuntu 22.04、Debian 12、Fedora 36 及更高版本。需要 Secret Service（GNOME Keyring 或 KWallet）保存保管库密钥。",
    android: "Android 8.0 或更高版本。已签名的 APK 包含 arm64-v8a、armeabi-v7a 和 x86_64。",
  },
  arch: { universal: "Apple 芯片和 Intel", x64: "x64", arm64: "Arm" },
  androidArch: "arm64-v8a, armeabi-v7a, x86_64",
  ios: { requirements: "iOS 16 或 iPadOS 16 及更高版本。可在装有 Xcode 的 Mac 上从源代码构建。", build: "构建 iPhone 或 iPad 版" },
  kind: { dmg: "磁盘映像", exe: "安装程序", msi: "MSI 安装包", appimage: "AppImage", deb: "Debian、Ubuntu", rpm: "Fedora", apk: "APK" },
  get: (kind, size) => `下载 ${kind}${size ? ` · ${size}` : ""}`,
  file: "文件",
  forArch: "适用于",
  size: "大小",
  sha: "SHA-256",
  noSha: "见 SHA256SUMS",
  allFiles: "所有文件和早期版本",
  notes: "发布说明",
  sums: "SHA256SUMS",
  soon: {
    title: "在 GitHub 上下载最新版",
    text: "如果此处未列出文件，请查看 GitHub Releases。你也可以从源代码构建 Elti。",
    releases: "GitHub Releases",
    build: "从源代码构建",
  },
  unsigned: {
    title: "打开未签名的版本",
    intro: "此版本尚未由经过验证的开发者签名，因此系统会在首次打开前询问。发布文件的校验和见上方。",
    macos: [
      "打开磁盘映像，将 Elti 拖到“应用程序”文件夹。",
      "打开 Elti。macOS 提示无法验证它：点按“完成”。",
      "打开“系统设置”›“隐私与安全性”，在底部找到“已阻止 Elti”的提示，点按“仍要打开”，然后确认。",
    ],
    windows: ["运行安装程序。如果 SmartScreen 提示已保护你的电脑，请点击“更多信息”，然后点击“仍要运行”。"],
  },
  linux: {
    title: "在 Linux 上安装",
    steps: [
      { label: "AppImage 需要 FUSE，自带 WebKitGTK。添加可执行权限后运行。", code: "chmod +x Elti_*.AppImage && ./Elti_*.AppImage" },
      { label: "Debian 和 Ubuntu：", code: "sudo apt install ./Elti_*_amd64.deb" },
      { label: "Fedora：", code: "sudo dnf install ./Elti-*.x86_64.rpm" },
    ],
    keyring: ".deb 和 .rpm 还会把 elti 命令放进 PATH。Elti 将保管库的密钥保存在 Secret Service 中：GNOME 和 KDE 自带；在其他桌面环境中请安装 gnome-keyring。",
  },
  android: {
    title: "在 Android 上安装",
    steps: [
      "在手机上从浏览器的下载内容或文件管理器中打开 APK。",
      "如果 Android 询问，请允许浏览器或文件管理器安装未知应用，然后返回并点按“安装”。",
    ],
    updates: "Android 上的 Elti 暂时不会自行更新：请将下一个版本的 APK 直接安装在当前版本之上。只有使用同一密钥签名时 Android 才会接受，因此你的主机和密钥都会保留。",
  },
  verify: {
    title: "校验下载",
    text: "请将下载文件的 SHA-256 与上方表格或 SHA256SUMS 中的值比较。",
  },
  updates: {
    title: "更新",
    text: "在电脑上安装后，Elti 会在启动时和每天一次查找新版本，并在你同意后安装：设置 › 通用 › 更新。",
  },
};

export const words: Record<Lang, Words> = { en, ru, zh };

/** The page's address in a language. */
export function downloadHref(lang: Lang): string {
  return `${prefix(lang)}/download/`;
}
