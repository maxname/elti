// The download page reads GitHub release assets at build time.
// release.yml calls the site's deploy hook after each publication.

import { setTimeout as delay } from "node:timers/promises";
import fixture from "./fixtures/release-info.json" with { type: "json" };

export const REPO = "maxname/elti";
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
const LATEST_INFO = `${RELEASES_URL}/latest/download/release-info.json`;
const LATEST_MANIFEST = `${RELEASES_URL}/latest/download/latest.json`;
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-\d+)?$/;

export type Os = "macos" | "windows" | "linux" | "android";
export type Arch = "universal" | "x64" | "arm64";
export type Kind = "dmg" | "exe" | "msi" | "appimage" | "deb" | "rpm" | "apk";

export const OSES: readonly Os[] = ["macos", "windows", "linux", "android"];

export interface Download {
  os: Os;
  arch: Arch;
  kind: Kind;
  name: string;
  /** Bytes, when known. */
  size: number | null;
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
  // The APK combines the release ABIs (Elti_0.2.0_android.apk).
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

function sortDownloads(downloads: Download[]): Download[] {
  return downloads.sort((a, b) => ARCH_ORDER.indexOf(a.arch) - ARCH_ORDER.indexOf(b.arch) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** The page's view of a release; null when it has nothing to download. */
export function parseRelease(release: GitHubRelease, sumsText: string | null = null): Release | null {
  if (release.draft || release.prerelease || !VERSION.test(release.tag_name?.slice(1)) || !release.tag_name.startsWith("v")) return null;
  const base = `${RELEASES_URL}/download/${release.tag_name}`;
  const sums = sumsText ? parseSums(sumsText) : new Map<string, string>();
  const downloads: Download[] = [];
  for (const asset of release.assets) {
    const what = classifyAsset(asset.name);
    if (!what || asset.browser_download_url !== `${base}/${encodeURIComponent(asset.name)}`) continue;
    const digest = asset.digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1].toLowerCase();
    const size = Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : null;
    downloads.push({ ...what, name: asset.name, size, url: asset.browser_download_url, sha256: digest ?? sums.get(asset.name) ?? null });
  }
  if (downloads.length === 0) return null;
  const marker = release.body?.match(/<!--\s*unsigned:([^>]*)-->/);
  const unsigned = marker ? OSES.filter((os) => marker[1].split(/[\s,]+/).includes(os)) : [];
  return {
    version: release.tag_name.replace(/^v/, ""),
    tag: release.tag_name,
    date: release.published_at ?? "",
    url: `${RELEASES_URL}/tag/${release.tag_name}`,
    downloads: sortDownloads(downloads),
    sums: release.assets.some((asset) => asset.name === "SHA256SUMS") ? `${base}/SHA256SUMS` : null,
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
export function formatSize(bytes: number | null, lang: Lang): string {
  if (bytes === null) return "";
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
  token?: string;
  useFixture?: boolean;
  backoff?: number;
  log?: (message: string) => void;
}

interface Manifest {
  version?: unknown;
  pub_date?: unknown;
  platforms?: Record<string, { url?: string }>;
}

function manifestVersion(manifest: Manifest): string {
  if (typeof manifest?.version !== "string" || !VERSION.test(manifest.version)) {
    throw new Error("latest.json has no valid version");
  }
  return manifest.version;
}

function fromAssets(manifest: Manifest, sumsText: string): Release {
  const version = manifestVersion(manifest);
  const tag = `v${version}`;
  const base = `${RELEASES_URL}/download/${tag}`;
  const sums = parseSums(sumsText);
  if (sums.size !== sumsText.trim().split("\n").length) {
    throw new Error("SHA256SUMS contains an invalid or duplicate entry");
  }
  const assetUrl = (name: string) => `${base}/${encodeURIComponent(name)}`;
  const urls = new Set([...sums.keys()].map(assetUrl));
  const updates = Object.values(manifest.platforms ?? {});
  if (updates.length === 0 || updates.some((entry) => !entry?.url || !urls.has(entry.url))) {
    throw new Error("latest.json and SHA256SUMS disagree on the updater files");
  }
  return fromFiles(
    version,
    typeof manifest.pub_date === "string" && Number.isFinite(Date.parse(manifest.pub_date)) ? manifest.pub_date : "",
    [],
    [...sums].map(([name, sha256]) => ({ name, sha256, size: null })),
    "SHA256SUMS",
  );
}

type ReleaseFile = Pick<Download, "name" | "size" | "sha256">;

function fromFiles(version: string, date: string, unsigned: Os[], files: ReleaseFile[], source: string): Release {
  const tag = `v${version}`;
  const base = `${RELEASES_URL}/download/${tag}`;
  const downloads: Download[] = [];
  for (const file of files) {
    // Match the bundle names in release.yml, including the RPM's different prefix.
    const { name } = file;
    if (!/^[\w.+-]+$/.test(name) || !(name.startsWith(`Elti_${version}_`) || name.startsWith(`Elti-${version}-`))) continue;
    const what = classifyAsset(name);
    if (what) downloads.push({ ...what, ...file, url: `${base}/${encodeURIComponent(name)}` });
  }
  if (downloads.length === 0) throw new Error(`${source} has no installers for Elti ${version}`);
  return {
    version,
    tag,
    date,
    url: `${RELEASES_URL}/tag/${tag}`,
    downloads: sortDownloads(downloads),
    sums: `${base}/SHA256SUMS`,
    unsigned,
  };
}

interface ReleaseInfo {
  version?: unknown;
  date?: unknown;
  unsigned?: unknown;
  assets?: unknown;
}

function fromInfo(info: ReleaseInfo): Release {
  if (
    typeof info?.version !== "string" || !VERSION.test(info.version) ||
    typeof info.date !== "string" || !Number.isFinite(Date.parse(info.date)) ||
    !Array.isArray(info.unsigned) || info.unsigned.some((os) => !OSES.includes(os)) ||
    !Array.isArray(info.assets)
  ) {
    throw new Error("release-info.json has invalid release metadata");
  }

  const assets: ReleaseFile[] = [];
  const names = new Set<string>();
  for (const asset of info.assets) {
    if (
      typeof asset?.name !== "string" || !asset.name || names.has(asset.name) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
      typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(asset.sha256)
    ) {
      throw new Error("release-info.json has an invalid or duplicate asset");
    }
    names.add(asset.name);
    assets.push({ name: asset.name, size: asset.size, sha256: asset.sha256.toLowerCase() });
  }
  return fromFiles(info.version, info.date, info.unsigned, assets, "release-info.json");
}

class HttpError extends Error {
  constructor(url: string, readonly status: number) {
    super(`${url} returned HTTP ${status}`);
  }
}

async function request(get: Fetch, url: string, headers?: HeadersInit): Promise<Response> {
  const response = await get(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new HttpError(url, response.status);
  }
  return response;
}

async function retry<T>(read: () => Promise<T>, backoff: number): Promise<T> {
  for (const wait of [backoff, backoff * 2]) {
    try {
      return await read();
    } catch {
      await delay(wait);
    }
  }
  return read();
}

/** One answer per build, however many pages ask. */
let pending: Promise<Release> | undefined;

export function latestRelease(): Promise<Release> {
  return pending ??= loadLatestRelease();
}

export async function loadLatestRelease({
  fetch: get = globalThis.fetch,
  token = process.env.GITHUB_TOKEN,
  useFixture = process.env.ELTI_RELEASE_FIXTURE === "1",
  backoff = 250,
  log = (message) => console.warn(`[releases] ${message}`),
}: LoadOptions = {}): Promise<Release> {
  if (useFixture) return fromInfo(fixture);

  const failures: string[] = [];
  try {
    const info = await retry(async () => {
      try {
        return fromInfo(await (await request(get, LATEST_INFO)).json());
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) return null;
        throw error;
      }
    }, backoff);
    if (info) return info;
  } catch (error) {
    failures.push(`GitHub release-info.json: ${error}`);
  }
  let release: Release | undefined;
  try {
    release = await retry(async () => {
      const manifest: Manifest = await (await request(get, LATEST_MANIFEST)).json();
      // Pin the checksums to the manifest's tag so a publication between requests
      // cannot mix two releases.
      const sums = await (await request(get, `${RELEASES_URL}/download/v${manifestVersion(manifest)}/SHA256SUMS`)).text();
      return fromAssets(manifest, sums);
    }, backoff);
  } catch (error) {
    failures.push(`GitHub release assets: ${error}`);
  }

  if (token) {
    try {
      const api = await retry(async () => {
        const response = await request(get, API, {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        });
        const result = parseRelease(await response.json());
        if (!result) throw new Error("no published release with installers");
        return result;
      }, backoff);
      if (!release) {
        log(`${failures.join(" | ")}. Using the authenticated GitHub API.`);
        return api;
      }
      if (api.tag === release.tag) {
        release.date = api.date || release.date;
        release.unsigned = api.unsigned;
        const sizes = new Map(api.downloads.map(({ name, size }) => [name, size]));
        for (const file of release.downloads) file.size = sizes.get(file.name) ?? null;
      }
    } catch (error) {
      failures.push(`authenticated GitHub API: ${error}`);
    }
  }
  if (release) {
    if (failures.length) log(failures.join(" | "));
    return release;
  }
  throw new Error(`Could not load the latest Elti release after 3 attempts per source. ${failures.join(" | ")}. For an offline build, set ELTI_RELEASE_FIXTURE=1.`);
}
