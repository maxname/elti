const UNITS = ["B", "kB", "MB", "GB", "TB"];

/** The interface is in English, so dates are too, whatever the system language. */
const LOCALE = "en-GB";

export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

function clock(date: Date): string {
  return date.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * When something last happened, as a person would say it: "12 min ago",
 * "Today, 09:15", "Yesterday, 18:42", "28 Nov", "2 Dec 2025". Takes milliseconds.
 */
export function formatWhen(timestamp: number, now = Date.now()): string {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const date = new Date(timestamp);
  const today = new Date(now);
  if (sameDay(date, today)) return `Today, ${clock(date)}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return `Yesterday, ${clock(date)}`;
  return date.toLocaleDateString(LOCALE, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

/** The date of a record, always with its year: "14 Sep 2026". */
/** A short span of time as a countdown says it: "4 s", "12 s", "2 min". */
export function formatSeconds(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
}

export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
}

/** "28 Nov 2026, 14:20". */
export function formatDateTime(timestamp: number): string {
  return `${formatDate(timestamp)}, ${clock(new Date(timestamp))}`;
}

/** `user@address`, with the port only when it is not 22. */
export function hostTarget(host: { username: string; address: string; port: number }): string {
  const port = host.port === 22 ? "" : `:${host.port}`;
  return `${host.username}@${host.address}${port}`;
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
  const hardware = name.startsWith("sk-") ? ", security key" : "";
  const plain = name.replace(/^sk-/, "");
  if (plain === "ssh-ed25519") return `ED25519${hardware}`;
  if (plain === "ssh-rsa" || plain.startsWith("rsa-sha2-")) return "RSA";
  if (plain === "ssh-dss") return "DSA";
  const curve = /^ecdsa-sha2-nistp(\d+)$/.exec(plain);
  if (curve) return `ECDSA ${curve[1]}${hardware}`;
  return algorithm;
}
