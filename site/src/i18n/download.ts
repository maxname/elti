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
  verify: { title: string; text: string };
  updates: { title: string; text: string };
}

const en: Words = {
  meta: {
    title: "Download Elti for macOS, Windows and Linux",
    description: "Download the latest Elti: a universal app for Macs with Apple silicon and Intel, installers for Windows and AppImage, .deb and .rpm for Linux. With checksums and system requirements.",
  },
  title: "Download Elti",
  lead: "For macOS, Windows and Linux. Free and open source, under the MIT licence.",
  eyebrow: (version, date) => `Version ${version} · ${date}`,
  soonEyebrow: "No release yet",
  pickFor: (os) => `Download for ${os}`,
  pickNote: (file, size) => `${file} · ${size}. For another system, see below.`,
  others: "Other systems",
  systemsLabel: "Downloads by system",
  os: { macos: "macOS", windows: "Windows", linux: "Linux" },
  requires: {
    macos: "macOS 11 Big Sur or later. One app for Macs with Apple silicon and with Intel.",
    windows: "Windows 10 or 11, x64 or Arm. Microsoft Edge WebView2, which Windows 11 has; the installer adds it on Windows 10 if it is missing.",
    linux: "x64 with glibc 2.35 or later: Ubuntu 22.04, Debian 12, Fedora 36 and later. WebKitGTK 4.1, and a Secret Service (GNOME Keyring or KWallet) for the vault's key.",
  },
  arch: { universal: "Apple silicon and Intel", x64: "x64", arm64: "Arm" },
  kind: { dmg: "Disk image", exe: "Installer", msi: "MSI package", appimage: "AppImage", deb: "Debian, Ubuntu", rpm: "Fedora, openSUSE" },
  get: (kind, size) => `Download ${kind} · ${size}`,
  file: "File",
  forArch: "For",
  size: "Size",
  sha: "SHA-256",
  noSha: "see SHA256SUMS",
  allFiles: "All files and earlier versions",
  notes: "Release notes",
  sums: "SHA256SUMS",
  soon: {
    title: "The first release is on its way.",
    text: "Downloads for macOS, Windows and Linux will appear here and on GitHub Releases. Until then, Elti is built from source.",
    releases: "GitHub Releases",
    build: "Build from source",
  },
  unsigned: {
    title: "Opening an unsigned build",
    intro: "This version is not signed by a verified developer yet, so the system asks before it first opens. It is the same app as the source on GitHub, and its checksums are below.",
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
      { label: "AppImage: make it executable and run it. It updates itself.", code: "chmod +x Elti_*.AppImage && ./Elti_*.AppImage" },
      { label: "Debian and Ubuntu:", code: "sudo apt install ./Elti_*_amd64.deb" },
      { label: "Fedora and openSUSE:", code: "sudo dnf install ./Elti-*.x86_64.rpm" },
    ],
    keyring: "The .deb and .rpm also put the elti command on your PATH. Elti keeps the vault's key in the Secret Service: GNOME and KDE have one; on other desktops install gnome-keyring.",
  },
  verify: {
    title: "Checking a download",
    text: "Each file's SHA-256 is listed above and in SHA256SUMS. Compare it with what your system computes:",
  },
  updates: {
    title: "Updates",
    text: "Once installed, Elti looks for a newer version when it starts and once a day, and installs it when you say so: Settings › General › Updates.",
  },
};

const ru: Words = {
  meta: {
    title: "Скачать Elti для macOS, Windows и Linux",
    description: "Последняя версия Elti: одно приложение для Mac на Apple silicon и Intel, установщики для Windows, AppImage, .deb и .rpm для Linux. С контрольными суммами и системными требованиями.",
  },
  title: "Скачать Elti",
  lead: "Для macOS, Windows и Linux. Бесплатно, с открытым кодом под лицензией MIT.",
  eyebrow: (version, date) => `Версия ${version} · ${date}`,
  soonEyebrow: "Релиза пока нет",
  pickFor: (os) => `Скачать для ${os}`,
  pickNote: (file, size) => `${file} · ${size}. Для других систем — ниже.`,
  others: "Другие системы",
  systemsLabel: "Загрузки по системам",
  os: { macos: "macOS", windows: "Windows", linux: "Linux" },
  requires: {
    macos: "macOS 11 Big Sur или новее. Одно приложение для Mac на Apple silicon и на Intel.",
    windows: "Windows 10 или 11, x64 или Arm. Нужен Microsoft Edge WebView2: в Windows 11 он есть, на Windows 10 установщик добавит его, если нет.",
    linux: "x64 с glibc 2.35 или новее: Ubuntu 22.04, Debian 12, Fedora 36 и новее. WebKitGTK 4.1 и Secret Service (GNOME Keyring или KWallet) для ключа хранилища.",
  },
  arch: { universal: "Apple silicon и Intel", x64: "x64", arm64: "Arm" },
  kind: { dmg: "Образ диска", exe: "Установщик", msi: "Пакет MSI", appimage: "AppImage", deb: "Debian, Ubuntu", rpm: "Fedora, openSUSE" },
  get: (kind, size) => `Скачать ${kind} · ${size}`,
  file: "Файл",
  forArch: "Для",
  size: "Размер",
  sha: "SHA-256",
  noSha: "см. SHA256SUMS",
  allFiles: "Все файлы и прошлые версии",
  notes: "Что нового",
  sums: "SHA256SUMS",
  soon: {
    title: "Первый релиз уже в пути.",
    text: "Сборки для macOS, Windows и Linux появятся здесь и на GitHub Releases. А пока Elti собирается из исходников.",
    releases: "GitHub Releases",
    build: "Собрать из исходников",
  },
  unsigned: {
    title: "Как открыть неподписанную сборку",
    intro: "Эта версия пока не подписана проверенным разработчиком, поэтому система спросит разрешения при первом запуске. Это то же приложение, что и исходники на GitHub; контрольные суммы — ниже.",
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
      { label: "AppImage: сделайте файл исполняемым и запустите. Обновляется сам.", code: "chmod +x Elti_*.AppImage && ./Elti_*.AppImage" },
      { label: "Debian и Ubuntu:", code: "sudo apt install ./Elti_*_amd64.deb" },
      { label: "Fedora и openSUSE:", code: "sudo dnf install ./Elti-*.x86_64.rpm" },
    ],
    keyring: "Пакеты .deb и .rpm заодно кладут команду elti в PATH. Ключ хранилища Elti держит в Secret Service: в GNOME и KDE он есть, на других рабочих столах установите gnome-keyring.",
  },
  verify: {
    title: "Проверка загрузки",
    text: "SHA-256 каждого файла — в таблицах выше и в SHA256SUMS. Сравните её с тем, что посчитает система:",
  },
  updates: {
    title: "Обновления",
    text: "Установленная Elti ищет новую версию при запуске и раз в день и ставит её, когда вы скажете: Настройки › Основные › Обновления.",
  },
};

const zh: Words = {
  meta: {
    title: "下载适用于 macOS、Windows 和 Linux 的 Elti",
    description: "下载最新版 Elti：适用于 Apple 芯片和 Intel Mac 的通用应用，Windows 安装程序，以及 Linux 的 AppImage、.deb 和 .rpm。附校验和与系统要求。",
  },
  title: "下载 Elti",
  lead: "适用于 macOS、Windows 和 Linux。免费开源，采用 MIT 许可证。",
  eyebrow: (version, date) => `版本 ${version} · ${date}`,
  soonEyebrow: "尚无正式版本",
  pickFor: (os) => `下载 ${os} 版`,
  pickNote: (file, size) => `${file} · ${size}。其他系统见下方。`,
  others: "其他系统",
  systemsLabel: "按系统下载",
  os: { macos: "macOS", windows: "Windows", linux: "Linux" },
  requires: {
    macos: "macOS 11 Big Sur 或更高版本。同一个应用适用于 Apple 芯片和 Intel 芯片的 Mac。",
    windows: "Windows 10 或 11，x64 或 Arm。需要 Microsoft Edge WebView2：Windows 11 已自带；在 Windows 10 上如果缺少，安装程序会自动添加。",
    linux: "x64，glibc 2.35 或更高版本：Ubuntu 22.04、Debian 12、Fedora 36 及更高版本。需要 WebKitGTK 4.1，以及用于保存保管库密钥的 Secret Service（GNOME Keyring 或 KWallet）。",
  },
  arch: { universal: "Apple 芯片和 Intel", x64: "x64", arm64: "Arm" },
  kind: { dmg: "磁盘映像", exe: "安装程序", msi: "MSI 安装包", appimage: "AppImage", deb: "Debian、Ubuntu", rpm: "Fedora、openSUSE" },
  get: (kind, size) => `下载 ${kind} · ${size}`,
  file: "文件",
  forArch: "适用于",
  size: "大小",
  sha: "SHA-256",
  noSha: "见 SHA256SUMS",
  allFiles: "所有文件和早期版本",
  notes: "发布说明",
  sums: "SHA256SUMS",
  soon: {
    title: "第一个正式版本即将发布。",
    text: "macOS、Windows 和 Linux 的下载会出现在这里和 GitHub Releases 上。在此之前，Elti 需要从源代码构建。",
    releases: "GitHub Releases",
    build: "从源代码构建",
  },
  unsigned: {
    title: "打开未签名的版本",
    intro: "此版本尚未由经过验证的开发者签名，因此系统会在首次打开前询问。它与 GitHub 上的源代码是同一个应用，校验和见下方。",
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
      { label: "AppImage：添加可执行权限后运行。它会自行更新。", code: "chmod +x Elti_*.AppImage && ./Elti_*.AppImage" },
      { label: "Debian 和 Ubuntu：", code: "sudo apt install ./Elti_*_amd64.deb" },
      { label: "Fedora 和 openSUSE：", code: "sudo dnf install ./Elti-*.x86_64.rpm" },
    ],
    keyring: ".deb 和 .rpm 还会把 elti 命令放进 PATH。Elti 将保管库的密钥保存在 Secret Service 中：GNOME 和 KDE 自带；在其他桌面环境中请安装 gnome-keyring。",
  },
  verify: {
    title: "校验下载",
    text: "每个文件的 SHA-256 都列在上方的表格和 SHA256SUMS 中。请与系统计算出的值比较：",
  },
  updates: {
    title: "更新",
    text: "安装后，Elti 会在启动时和每天一次查找新版本，并在你同意后安装：设置 › 通用 › 更新。",
  },
};

export const words: Record<Lang, Words> = { en, ru, zh };

/** The page's address in a language. */
export function downloadHref(lang: Lang): string {
  return `${prefix(lang)}/download/`;
}
