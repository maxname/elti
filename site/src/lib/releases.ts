// The latest release of Elti, as the download page shows it. Read from the
// GitHub API when the site is built (no token, no script in the browser):
// release.yml calls the site's deploy hook after each release, so the page is
// rebuilt with it. Without an answer (no release yet, the API down or out of
// requests) the page says the downloads are coming and points at GitHub.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const REPO = "maxname/elti";
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
const API = `https://api.github.com/repos/${REPO}/releases/latest`;

export type Os = "macos" | "windows" | "linux" | "android";
export type Arch = "universal" | "x64" | "arm64";
export type Kind = "dmg" | "exe" | "msi" | "appimage" | "deb" | "rpm" | "apk";

export const OSES: readonly Os[] = ["macos", "windows", "linux", "android"];

export interface Download {
  os: Os;
  arch: Arch;
  kind: Kind;
  name: string;
  /** Bytes. */
  size: number;
  url: string;
  /** Lower-case hex, when GitHub or SHA256SUMS gave it. */
  sha256: string | null;
}

export interface Release {
  version: string;
  tag: string;
  /** ISO 8601. */
  date: string;
  url: string;
  downloads: Download[];
  /** SHA256SUMS on the release, if it is there. */
  sums: string | null;
  /** The systems whose files are not signed (release.yml marks them in the notes). */
  unsigned: Os[];
}

/** The parts of GitHub's release object the page reads. */
export interface GitHubRelease {
  tag_name: string;
  html_url: string;
  published_at: string | null;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  assets: { name: string; size: number; browser_download_url: string; digest?: string | null }[];
}

const KINDS: { suffix: string; os: Os; kind: Kind }[] = [
  { suffix: ".dmg", os: "macos", kind: "dmg" },
  { suffix: "-setup.exe", os: "windows", kind: "exe" },
  { suffix: ".msi", os: "windows", kind: "msi" },
  { suffix: ".AppImage", os: "linux", kind: "appimage" },
  { suffix: ".deb", os: "linux", kind: "deb" },
  { suffix: ".rpm", os: "linux", kind: "rpm" },
  { suffix: ".apk", os: "android", kind: "apk" },
];

const ARCHES: Record<string, Arch> = {
  universal: "universal",
  x64: "x64",
  x86_64: "x64",
  amd64: "x64",
  arm64: "arm64",
  aarch64: "arm64",
};

/** What a release file is for, or null for what is not a download (signatures, the updater's files). */
export function classifyAsset(name: string): { os: Os; arch: Arch; kind: Kind } | null {
  const kind = KINDS.find((k) => name.endsWith(k.suffix));
  if (!kind) return null;
  const stem = name.slice(0, -kind.suffix.length);
  const found = [...stem.matchAll(/(?<=^|[_.-])(universal|aarch64|arm64|x86_64|x64|amd64)(?=$|[_.-])/g)];
  // The APK is one for every processor (Elti_0.2.0_android.apk).
  const arch = found.at(-1)?.[1] ?? (kind.kind === "apk" ? "universal" : null);
  if (!arch) return null;
  return { os: kind.os, arch: ARCHES[arch], kind: kind.kind };
}

/** `sha256sum` output: file name → checksum. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match) sums.set(match[2].trim(), match[1].toLowerCase());
  }
  return sums;
}

/** The order files are listed in under each system: the one to take first, then the others. */
const ORDER: Kind[] = ["dmg", "exe", "msi", "appimage", "deb", "rpm", "apk"];
const ARCH_ORDER: Arch[] = ["universal", "x64", "arm64"];

/** The page's view of a release; null when it has nothing to download. */
export function parseRelease(release: GitHubRelease, sumsText: string | null = null): Release | null {
  if (release.draft || release.prerelease) return null;
  const sums = sumsText ? parseSums(sumsText) : new Map<string, string>();
  const downloads: Download[] = [];
  for (const asset of release.assets) {
    const what = classifyAsset(asset.name);
    if (!what) continue;
    const digest = asset.digest?.startsWith("sha256:") ? asset.digest.slice(7).toLowerCase() : null;
    downloads.push({ ...what, name: asset.name, size: asset.size, url: asset.browser_download_url, sha256: digest ?? sums.get(asset.name) ?? null });
  }
  if (downloads.length === 0) return null;
  downloads.sort((a, b) => ARCH_ORDER.indexOf(a.arch) - ARCH_ORDER.indexOf(b.arch) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const marker = release.body?.match(/<!--\s*unsigned:([^>]*)-->/);
  const unsigned = marker ? OSES.filter((os) => marker[1].split(/[\s,]+/).includes(os)) : [];
  return {
    version: release.tag_name.replace(/^v/, ""),
    tag: release.tag_name,
    date: release.published_at ?? "",
    url: release.html_url,
    downloads,
    sums: release.assets.find((asset) => asset.name === "SHA256SUMS")?.browser_download_url ?? null,
    unsigned,
  };
}

/** A system's files, the one to take first at the top. */
export function downloadsFor(release: Release, os: Os): Download[] {
  return release.downloads.filter((download) => download.os === os);
}

const FIRST: Record<Os, Kind> = { macos: "dmg", windows: "exe", linux: "appimage", android: "apk" };

/** The file to offer first on a system: the .dmg, the x64 (or Arm) installer, the AppImage, the APK. */
export function primaryDownload(release: Release, os: Os, arch: Arch = "x64"): Download | null {
  const files = downloadsFor(release, os);
  const first = FIRST[os];
  const ofKind = files.filter((file) => file.kind === first);
  return ofKind.find((file) => file.arch === arch || file.arch === "universal") ?? ofKind[0] ?? files[0] ?? null;
}

/**
 * The system a browser runs on, from its user agent (and the Client Hints
 * platform, when there is one). An iPhone or iPad is none of them: Elti for
 * iOS is not on the App Store yet. Also inlined into the page
 * (Download.astro), where it runs in the browser.
 */
export function detectOs(userAgent: string, platform = ""): Os | null {
  const ua = `${platform} ${userAgent}`;
  if (/iPhone|iPad|iPod/i.test(ua)) return null;
  if (/Android/i.test(ua)) return "android";
  if (/Mac/i.test(ua)) return "macos";
  if (/Win/i.test(ua)) return "windows";
  if (/CrOS/i.test(ua)) return null;
  if (/Linux|X11/i.test(ua)) return "linux";
  return null;
}

/** The site's languages (i18n/landing.ts). */
type Lang = "en" | "ru" | "zh";

/** "84.2 MB": sizes as the download buttons give them (decimal megabytes). */
export function formatSize(bytes: number, lang: Lang): string {
  const mb = bytes / 1_000_000;
  const text = mb >= 10 ? Math.round(mb).toString() : mb.toFixed(1);
  return lang === "ru" ? `${text.replace(".", ",")} МБ` : `${text} MB`;
}

const DATE_LOCALE: Record<Lang, string> = { en: "en-GB", ru: "ru-RU", zh: "zh-CN" };

/** "4 December 2026" / "4 декабря 2026 г." / "2026年12月4日". */
export function formatDate(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(DATE_LOCALE[lang], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

interface LoadOptions {
  fetch?: Fetch;
  /** Where the last answer is kept between builds; null keeps nothing. */
  cacheFile?: string | null;
  /** How long a kept answer is used without asking again. */
  maxAge?: number;
  now?: () => number;
  log?: (message: string) => void;
}

interface Cached {
  at: number;
  release: Release | null;
}

// Beside the site's other build caches (the build runs in site/).
const DEFAULT_CACHE = join(process.cwd(), "node_modules", ".cache", "elti-site", "latest-release.json");

async function readCache(file: string | null): Promise<Cached | null> {
  if (!file) return null;
  try {
    const cached = JSON.parse(await readFile(file, "utf8")) as Cached;
    return typeof cached.at === "number" ? cached : null;
  } catch {
    return null;
  }
}

async function writeCache(file: string | null, cached: Cached) {
  if (!file) return;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(cached));
  } catch {
    // A cache is a convenience.
  }
}

/** One answer per build, however many pages ask. */
let pending: Promise<Release | null> | null = null;

/**
 * The latest published release, or null when there is none to show. Never
 * throws: a build of the site does not fail because GitHub did not answer.
 */
export function latestRelease(options: LoadOptions = {}): Promise<Release | null> {
  if (options.fetch) return loadLatestRelease(options);
  pending ??= loadLatestRelease(options);
  return pending;
}

export async function loadLatestRelease({
  fetch: get = globalThis.fetch,
  cacheFile = DEFAULT_CACHE,
  maxAge = 10 * 60 * 1000,
  now = Date.now,
  log = (message) => console.warn(`[releases] ${message}`),
}: LoadOptions = {}): Promise<Release | null> {
  const cached = await readCache(cacheFile);
  if (cached && now() - cached.at < maxAge) return cached.release;
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "elti.sh-site-build", "X-GitHub-Api-Version": "2022-11-28" };
  try {
    const response = await get(API, { headers, signal: AbortSignal.timeout(15_000) });
    // No release published yet.
    if (response.status === 404) {
      await writeCache(cacheFile, { at: now(), release: null });
      return null;
    }
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const json = (await response.json()) as GitHubRelease;
    // Checksums GitHub does not give itself come from SHA256SUMS.
    let sums: string | null = null;
    const sumsAsset = json.assets.find((asset) => asset.name === "SHA256SUMS");
    if (sumsAsset && json.assets.some((asset) => classifyAsset(asset.name) && !asset.digest)) {
      try {
        const answer = await get(sumsAsset.browser_download_url, { headers: { "User-Agent": headers["User-Agent"] }, signal: AbortSignal.timeout(15_000) });
        if (answer.ok) sums = await answer.text();
      } catch (error) {
        log(`SHA256SUMS could not be read: ${error}`);
      }
    }
    const release = parseRelease(json, sums);
    await writeCache(cacheFile, { at: now(), release });
    return release;
  } catch (error) {
    log(`the latest release could not be read (${error}); ${cached ? "using the one read before" : "the page says the downloads are coming"}`);
    return cached?.release ?? null;
  }
}
