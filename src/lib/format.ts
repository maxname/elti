import { language, locale, t } from "./i18n";

const UNITS = ["bytes", "kB", "MB", "GB", "TB"] as const;

/** Sizes in powers of 1024, with one decimal below 100: "18.2 MB", in Russian "18,2 МБ". */
export function formatBytes(bytes: number): string {
  return bytesIn(bytes, 100);
}

/** Free space, which needs no decimal from ten of a unit up: "66 GB", "4.2 GB". */
export function formatSpace(bytes: number): string {
  return bytesIn(bytes, 10);
}

function bytesIn(bytes: number, wholeFrom: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= wholeFrom ? 0 : 1;
  const number = new Intl.NumberFormat(locale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(value);
  return t(`units.${UNITS[unit]}`, { value: number });
}

/** A count as the language writes it: "10,000", in Russian "10 000". */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat(locale()).format(value);
}

function clock(date: Date): string {
  return date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

/**
 * English months as the interface writes them, three letters each: newer ICU
 * data writes "Sept" for en-GB, which the mockups do not.
 */
const ENGLISH_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "14 Sep 2026", or "28 Nov" without the year; in Russian "14 сент. 2026 г.", "28 нояб.". */
function dayMonth(date: Date, withYear: boolean): string {
  if (language() === "en") {
    const text = `${date.getDate()} ${ENGLISH_MONTHS[date.getMonth()]}`;
    return withYear ? `${text} ${date.getFullYear()}` : text;
  }
  return date.toLocaleDateString(locale(), { day: "numeric", month: "short", year: withYear ? "numeric" : undefined });
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * When something last happened, as a person would say it: "12 min ago",
 * "Today, 09:15", "Yesterday, 18:42", "28 Nov", "2 Dec 2025". Takes milliseconds.
 */
export function formatWhen(timestamp: number, now = Date.now()): string {
  const step = whenStep(timestamp, now);
  return step.step === "date" ? step.date : t(`when.${step.step}`, step);
}

/** A step of the ladder [formatWhen] writes, with what its words need. */
export type WhenStep =
  | { step: "justNow" }
  | { step: "minutesAgo"; count: number }
  | { step: "today" | "yesterday"; time: string }
  | { step: "date"; date: string };

/**
 * Which step of the ladder a moment falls on, for words that put it in a
 * sentence of their own: "Changed today, 23:06". Takes milliseconds.
 */
export function whenStep(timestamp: number, now = Date.now()): WhenStep {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return { step: "justNow" };
  if (minutes < 60) return { step: "minutesAgo", count: minutes };
  const date = new Date(timestamp);
  const today = new Date(now);
  if (sameDay(date, today)) return { step: "today", time: clock(date) };
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return { step: "yesterday", time: clock(date) };
  return { step: "date", date: dayMonth(date, date.getFullYear() !== today.getFullYear()) };
}

/** The time of day alone: "14:20". */
export function formatClock(timestamp: number): string {
  return clock(new Date(timestamp));
}

/** A short span of time as a countdown says it: "4 s", "12 s", "2 min". */
export function formatSeconds(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return seconds < 60 ? t("units.seconds", { count: seconds }) : t("units.minutes", { count: Math.floor(seconds / 60) });
}

/** The date of a record, always with its year: "14 Sep 2026". */
export function formatDate(timestamp: number): string {
  return dayMonth(new Date(timestamp), true);
}

/** "28 Nov 2026, 14:20". */
export function formatDateTime(timestamp: number): string {
  return t("when.dateTime", { date: formatDate(timestamp), time: clock(new Date(timestamp)) });
}

/**
 * The date of a record in a narrow table column, as short as the language
 * writes it in full: English keeps its three-letter month ("14 Sep 2026"),
 * Russian and Chinese write numbers ("14.09.2026", "2026/9/14"), where the
 * month in words ("14 сент. 2026 г.", "2026年9月14日") would not fit. The
 * inspector and the tooltip have the long form.
 */
export function formatDateCompact(timestamp: number): string {
  const date = new Date(timestamp);
  if (language() === "en") return dayMonth(date, true);
  const digits = language() === "ru" ? "2-digit" : "numeric";
  return date.toLocaleDateString(locale(), { day: digits, month: digits, year: "numeric" });
}

/** [formatDateCompact] with the time: "28 Nov 2026, 14:20", "28.11.2026, 14:20", "2026/11/28 14:20". */
export function formatDateTimeCompact(timestamp: number): string {
  return t("when.dateTime", { date: formatDateCompact(timestamp), time: clock(new Date(timestamp)) });
}

/** `user@address`, with the port only when it is not 22. */
export function hostTarget(host: { username: string; address: string; port: number; transport?: {kind:string} }): string {
  if (host.transport?.kind === "serial") return host.address;
  if (host.transport?.kind === "telnet") return `${host.address.includes(":") && !host.address.startsWith("[") ? `[${host.address}]` : host.address}:${host.port}`;
  const port = host.port === 22 ? "" : `:${host.port}`;
  return `${host.username}@${host.address}${port}`;
}

/**
 * Where a host is reached, "10.0.4.12:5022" or "[fe80::1]:2222". Port 22 is
 * left out, as in hostTarget.
 */
export function hostAddress(host: { address: string; port: number }): string {
  if (host.port === 22) return host.address;
  const bracketed = host.address.includes(":") && !host.address.startsWith("[") ? `[${host.address}]` : host.address;
  return `${bracketed}:${host.port}`;
}

/** Unix permission bits the way `ls -l` writes them: "drwxr-xr-x". */
export function formatMode(permissions: number, kind: "dir" | "file" | "symlink" | "other"): string {
  const type = kind === "dir" ? "d" : kind === "symlink" ? "l" : "-";
  let text = "";
  for (let shift = 6; shift >= 0; shift -= 3) {
    const bits = (permissions >> shift) & 7;
    text += (bits & 4 ? "r" : "-") + (bits & 2 ? "w" : "-") + (bits & 1 ? "x" : "-");
  }
  return type + text;
}

function separatorOf(path: string): string {
  return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

/** Parent of a path, for either kind of separator. The root is its own parent. */
export function parentPath(path: string): string {
  const separator = separatorOf(path);
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  const cut = trimmed.lastIndexOf(separator);
  if (cut < 0) return path;
  if (cut === 0) return separator;
  // "C:\Users" -> "C:\", not "C:".
  const parent = trimmed.slice(0, cut);
  return /^[A-Za-z]:$/.test(parent) ? parent + separator : parent;
}

export function joinPath(dir: string, name: string): string {
  const separator = separatorOf(dir);
  return dir.endsWith(separator) ? dir + name : dir + separator + name;
}

/** A path as the folders that lead to it, outermost first, each with the path it stands for. */
export function pathCrumbs(path: string): { name: string; path: string }[] {
  const crumbs: { name: string; path: string }[] = [];
  let current = path;
  // The loop ends at the root, which is its own parent.
  for (let guard = 0; guard < 64; guard += 1) {
    const parent = parentPath(current);
    if (parent === current) {
      crumbs.unshift({ name: current.replace(/[\\/]+$/, "") || current, path: current });
      break;
    }
    const separator = separatorOf(current);
    const trimmed = current.replace(/[\\/]+$/, "");
    crumbs.unshift({ name: trimmed.slice(trimmed.lastIndexOf(separator) + 1), path: current });
    current = parent;
  }
  return crumbs;
}

/** A path with the home folder written the short way: "~/Projects/site". */
export function tildePath(path: string, home: string | null | undefined): string {
  if (!home || home.length < 2) return path;
  if (path === home) return "~";
  const separator = separatorOf(home);
  return path.startsWith(home + separator) ? `~${path.slice(home.length)}` : path;
}

/** A fingerprint cut to fit a table cell: "SHA256:Zk3vT0a…mR8e". The whole of it is in the inspector. */
export function shortFingerprint(fingerprint: string): string {
  return fingerprint.length > 24 ? `${fingerprint.slice(0, 14)}…${fingerprint.slice(-6)}` : fingerprint;
}

/** A key type as people say it: "ssh-ed25519" is "ED25519", "ecdsa-sha2-nistp256" is "ECDSA 256". */
export function formatAlgorithm(algorithm: string): string {
  const name = algorithm.replace(/-cert-v\d+@openssh\.com$/, "").replace(/@openssh\.com$/, "");
  const hardware = name.startsWith("sk-") ? t("keys.securityKeySuffix") : "";
  const plain = name.replace(/^sk-/, "");
  if (plain === "ssh-ed25519") return `ED25519${hardware}`;
  if (plain === "ssh-rsa" || plain.startsWith("rsa-sha2-")) return "RSA";
  if (plain === "ssh-dss") return "DSA";
  const curve = /^ecdsa-sha2-nistp(\d+)$/.exec(plain);
  if (curve) return `ECDSA ${curve[1]}${hardware}`;
  return algorithm;
}
