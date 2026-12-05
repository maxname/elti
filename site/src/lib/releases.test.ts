// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type GitHubRelease,
  classifyAsset,
  detectOs,
  downloadsFor,
  formatDate,
  formatSize,
  loadLatestRelease,
  parseRelease,
  parseSums,
  primaryDownload,
} from "./releases";

const BASE = "https://github.com/maxname/elti/releases/download/v0.2.0";
const asset = (name: string, size = 1000, digest?: string) => ({ name, size, browser_download_url: `${BASE}/${name}`, ...(digest ? { digest } : {}) });
const HASH = (c: string) => c.repeat(64);

const RELEASE: GitHubRelease = {
  tag_name: "v0.2.0",
  html_url: "https://github.com/maxname/elti/releases/tag/v0.2.0",
  published_at: "2026-12-04T09:12:00Z",
  body: "Elti 0.2.0…\n\n<!-- unsigned: macos windows -->",
  assets: [
    asset("Elti-0.2.0-1.x86_64.rpm", 9_800_000),
    asset("Elti_0.2.0_amd64.AppImage", 84_200_000, `sha256:${HASH("A")}`),
    asset("Elti_0.2.0_amd64.AppImage.sig"),
    asset("Elti_0.2.0_amd64.deb", 9_700_000),
    asset("Elti_0.2.0_android.apk", 31_000_000),
    asset("Elti_0.2.0_arm64-setup.exe", 7_000_000),
    asset("Elti_0.2.0_arm64_en-US.msi", 8_000_000),
    asset("Elti_0.2.0_universal.app.tar.gz", 15_000_000),
    asset("Elti_0.2.0_universal.app.tar.gz.sig"),
    asset("Elti_0.2.0_universal.dmg", 15_400_000),
    asset("Elti_0.2.0_x64-setup.exe", 6_900_000),
    asset("Elti_0.2.0_x64-setup.exe.sig"),
    asset("Elti_0.2.0_x64_en-US.msi", 7_900_000),
    asset("SHA256SUMS", 900),
    asset("latest.json", 2000),
  ],
};

const SUMS = `${HASH("b")}  Elti_0.2.0_universal.dmg\n${HASH("c")} *Elti_0.2.0_x64-setup.exe\nnot a line\n`;

describe("release files", () => {
  it("are told apart by system, architecture and kind", () => {
    expect(classifyAsset("Elti_0.2.0_universal.dmg")).toEqual({ os: "macos", arch: "universal", kind: "dmg" });
    expect(classifyAsset("Elti_0.2.0_x64-setup.exe")).toEqual({ os: "windows", arch: "x64", kind: "exe" });
    expect(classifyAsset("Elti_0.2.0_arm64_en-US.msi")).toEqual({ os: "windows", arch: "arm64", kind: "msi" });
    expect(classifyAsset("Elti_0.2.0_amd64.AppImage")).toEqual({ os: "linux", arch: "x64", kind: "appimage" });
    expect(classifyAsset("Elti_0.2.0_aarch64.AppImage")).toEqual({ os: "linux", arch: "arm64", kind: "appimage" });
    expect(classifyAsset("Elti-0.2.0-1.x86_64.rpm")).toEqual({ os: "linux", arch: "x64", kind: "rpm" });
    expect(classifyAsset("Elti_0.2.0_android.apk")).toEqual({ os: "android", arch: "universal", kind: "apk" });
  });

  it("leave out what is not a download", () => {
    for (const name of ["Elti_0.2.0_universal.app.tar.gz", "Elti_0.2.0_x64-setup.exe.sig", "SHA256SUMS", "latest.json", "Elti.dmg"]) {
      expect(classifyAsset(name), name).toBeNull();
    }
  });
});

describe("a release", () => {
  it("lists each system's files, the one to take first at the top", () => {
    const release = parseRelease(RELEASE, SUMS)!;
    expect(release).toMatchObject({ version: "0.2.0", tag: "v0.2.0", date: "2026-12-04T09:12:00Z", sums: `${BASE}/SHA256SUMS` });
    expect(downloadsFor(release, "macos").map((d) => d.name)).toEqual(["Elti_0.2.0_universal.dmg"]);
    expect(downloadsFor(release, "windows").map((d) => d.name)).toEqual([
      "Elti_0.2.0_x64-setup.exe",
      "Elti_0.2.0_x64_en-US.msi",
      "Elti_0.2.0_arm64-setup.exe",
      "Elti_0.2.0_arm64_en-US.msi",
    ]);
    expect(downloadsFor(release, "linux").map((d) => d.name)).toEqual(["Elti_0.2.0_amd64.AppImage", "Elti_0.2.0_amd64.deb", "Elti-0.2.0-1.x86_64.rpm"]);
    expect(downloadsFor(release, "android").map((d) => d.name)).toEqual(["Elti_0.2.0_android.apk"]);
  });

  it("takes each file's checksum from GitHub, or else from SHA256SUMS", () => {
    const release = parseRelease(RELEASE, SUMS)!;
    const sha = (name: string) => release.downloads.find((d) => d.name === name)?.sha256;
    expect(sha("Elti_0.2.0_amd64.AppImage")).toBe(HASH("a"));
    expect(sha("Elti_0.2.0_universal.dmg")).toBe(HASH("b"));
    expect(sha("Elti_0.2.0_x64-setup.exe")).toBe(HASH("c"));
    expect(sha("Elti_0.2.0_amd64.deb")).toBeNull();
  });

  it("knows which systems' files are unsigned", () => {
    expect(parseRelease(RELEASE)!.unsigned).toEqual(["macos", "windows"]);
    expect(parseRelease({ ...RELEASE, body: "<!-- unsigned: none -->" })!.unsigned).toEqual([]);
    expect(parseRelease({ ...RELEASE, body: null })!.unsigned).toEqual([]);
  });

  it("offers first the .dmg, the installer for the processor, the AppImage", () => {
    const release = parseRelease(RELEASE)!;
    expect(primaryDownload(release, "macos")?.name).toBe("Elti_0.2.0_universal.dmg");
    expect(primaryDownload(release, "macos", "arm64")?.name).toBe("Elti_0.2.0_universal.dmg");
    expect(primaryDownload(release, "windows")?.name).toBe("Elti_0.2.0_x64-setup.exe");
    expect(primaryDownload(release, "windows", "arm64")?.name).toBe("Elti_0.2.0_arm64-setup.exe");
    expect(primaryDownload(release, "linux")?.name).toBe("Elti_0.2.0_amd64.AppImage");
    expect(primaryDownload(release, "android")?.name).toBe("Elti_0.2.0_android.apk");
    const noAppImage = parseRelease({ ...RELEASE, assets: RELEASE.assets.filter((a) => !a.name.includes("AppImage")) })!;
    expect(primaryDownload(noAppImage, "linux")?.name).toBe("Elti_0.2.0_amd64.deb");
    const macOnly = parseRelease({ ...RELEASE, assets: [asset("Elti_0.2.0_universal.dmg")] })!;
    expect(primaryDownload(macOnly, "linux")).toBeNull();
  });

  it("is nothing to show when it is a draft, a pre-release, or has no installers", () => {
    expect(parseRelease({ ...RELEASE, draft: true })).toBeNull();
    expect(parseRelease({ ...RELEASE, prerelease: true })).toBeNull();
    expect(parseRelease({ ...RELEASE, assets: [asset("SHA256SUMS"), asset("latest.json")] })).toBeNull();
  });

  it("reads SHA256SUMS as sha256sum writes it", () => {
    expect([...parseSums(SUMS)]).toEqual([
      ["Elti_0.2.0_universal.dmg", HASH("b")],
      ["Elti_0.2.0_x64-setup.exe", HASH("c")],
    ]);
  });
});

describe("the browser's system", () => {
  it("is told from the user agent", () => {
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15")).toBe("macos");
    expect(detectOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0")).toBe("windows");
    expect(detectOs("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("linux");
    expect(detectOs("Mozilla/5.0 (X11; Ubuntu; Linux x86_64) Chrome/131.0", "Linux")).toBe("linux");
  });

  it("is Android on an Android phone, though its user agent says Linux", () => {
    expect(detectOs("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile")).toBe("android");
    expect(detectOs("Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/131.0", "Android")).toBe("android");
  });

  it("is none of them on an iPhone, an iPad or a Chromebook", () => {
    expect(detectOs("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148")).toBeNull();
    expect(detectOs("Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X)")).toBeNull();
    expect(detectOs("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/131.0")).toBeNull();
    expect(detectOs("")).toBeNull();
  });
});

describe("sizes and dates", () => {
  it("are written for each language", () => {
    expect(formatSize(84_200_000, "en")).toBe("84 MB");
    expect(formatSize(6_900_000, "en")).toBe("6.9 MB");
    expect(formatSize(6_900_000, "ru")).toBe("6,9 МБ");
    expect(formatDate("2026-12-04T09:12:00Z", "en")).toBe("4 December 2026");
    expect(formatDate("2026-12-04T09:12:00Z", "ru")).toMatch(/^4 декабря 2026/);
    expect(formatSize(6_900_000, "zh")).toBe("6.9 MB");
    expect(formatDate("2026-12-04T09:12:00Z", "zh")).toBe("2026年12月4日");
    expect(formatDate("", "en")).toBe("");
  });
});

describe("reading the latest release", () => {
  const dirs: string[] = [];
  const cacheFile = () => {
    const dir = mkdtempSync(join(tmpdir(), "elti-site-"));
    dirs.push(dir);
    return join(dir, "cache", "latest.json");
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const answer = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const quiet = () => {};

  it("asks GitHub, reads SHA256SUMS for what GitHub has no checksum for, and keeps the answer", async () => {
    const fetch = vi.fn(async (url: string) => (url.endsWith("/SHA256SUMS") ? answer(SUMS) : answer(RELEASE)));
    const file = cacheFile();
    const release = await loadLatestRelease({ fetch, cacheFile: file, now: () => 1000, log: quiet });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["https://api.github.com/repos/maxname/elti/releases/latest", `${BASE}/SHA256SUMS`]);
    expect(release?.version).toBe("0.2.0");
    expect(release?.downloads.find((d) => d.kind === "dmg")?.sha256).toBe(HASH("b"));
    expect(JSON.parse(readFileSync(file, "utf8")).release.version).toBe("0.2.0");

    // Within ten minutes the kept answer is used.
    const again = vi.fn();
    expect((await loadLatestRelease({ fetch: again, cacheFile: file, now: () => 2000, log: quiet }))?.version).toBe("0.2.0");
    expect(again).not.toHaveBeenCalled();
  });

  it("says there is nothing yet when there is no release", async () => {
    const fetch = vi.fn(async () => answer({ message: "Not Found" }, 404));
    expect(await loadLatestRelease({ fetch, cacheFile: null, log: quiet })).toBeNull();
  });

  it("falls back to the answer kept before when GitHub does not answer", async () => {
    const file = cacheFile();
    await loadLatestRelease({ fetch: async (url) => (url.endsWith("SHA256SUMS") ? answer(SUMS) : answer(RELEASE)), cacheFile: file, now: () => 0, log: quiet });
    const log = vi.fn();
    const limited = vi.fn(async () => answer({ message: "API rate limit exceeded" }, 403));
    const release = await loadLatestRelease({ fetch: limited, cacheFile: file, now: () => 60 * 60 * 1000, log });
    expect(release?.version).toBe("0.2.0");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("using the one read before"));
  });

  it("never fails the build", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await loadLatestRelease({ fetch: down, cacheFile: null, log: quiet })).toBeNull();
    const broken = vi.fn(async () => answer("<html>", 200));
    expect(await loadLatestRelease({ fetch: broken, cacheFile: null, log: quiet })).toBeNull();
  });
});
