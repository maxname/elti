// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import fixture from "./fixtures/release.json" with { type: "json" };
import releaseInfo from "./fixtures/release-info.json" with { type: "json" };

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
    expect(formatSize(null, "en")).toBe("");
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
  const INFO = "https://github.com/maxname/elti/releases/latest/download/release-info.json";
  const MANIFEST = "https://github.com/maxname/elti/releases/latest/download/latest.json";
  const SUMS_URL = "https://github.com/maxname/elti/releases/download/v0.1.1/SHA256SUMS";
  const API = "https://api.github.com/repos/maxname/elti/releases/latest";
  const answer = (body: unknown, status = 200) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const cdn = (url: string) => {
    if (url === INFO) return answer("Not found", 404);
    if (url === MANIFEST) return answer(fixture.manifest);
    if (url === SUMS_URL) return answer(fixture.sums.join("\n"));
    throw new Error(`Unexpected URL: ${url}`);
  };
  const options = { token: "", useFixture: false, backoff: 0, log: () => {} };

  it("reads sizes and signing notes from release-info.json without using the API", async () => {
    const fetch = vi.fn(async (_url: string) => answer(releaseInfo));
    const release = await loadLatestRelease({ ...options, fetch });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO]);
    expect(release).toMatchObject({
      date: releaseInfo.date,
      unsigned: ["macos", "windows"],
      sums: SUMS_URL,
    });
    const asset = releaseInfo.assets.find(({ name }) => name.endsWith("_x64-setup.exe"))!;
    expect(primaryDownload(release, "windows")).toMatchObject({
      ...asset,
      url: SUMS_URL.replace("SHA256SUMS", asset.name),
    });
    expect(release.downloads).toHaveLength(9);
  });

  it("retries release-info.json when a server error interrupts delivery", async () => {
    const fetch = vi.fn(async (_url: string) => answer(releaseInfo));
    fetch.mockResolvedValueOnce(answer("Unavailable", 503));
    expect((await loadLatestRelease({ ...options, fetch })).date).toBe(releaseInfo.date);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO, INFO]);
  });

  it("falls back to the legacy assets if release-info.json stays invalid", async () => {
    const incomplete = { ...releaseInfo, assets: [{ ...releaseInfo.assets[0], sha256: null }] };
    const fetch = vi.fn(async (url: string) => url === INFO ? answer(incomplete) : cdn(url));
    const release = await loadLatestRelease({ ...options, fetch });
    expect(release.date).toBe(fixture.manifest.pub_date);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO, INFO, INFO, MANIFEST, SUMS_URL]);
  });

  it("also lists installers absent from the updater manifest for an older release", async () => {
    const fetch = vi.fn(async (url: string) => cdn(url));
    const release = await loadLatestRelease({ ...options, fetch });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO, MANIFEST, SUMS_URL]);
    expect(release).toMatchObject({ version: "0.1.1", date: fixture.manifest.pub_date, sums: SUMS_URL });
    expect(release.downloads).toHaveLength(9);
    expect(primaryDownload(release, "macos")).toMatchObject({
      name: "Elti_0.1.1_universal.dmg",
      sha256: fixture.sums.find((line) => line.endsWith(".dmg"))?.split(" ")[0],
      size: null,
    });
    expect(primaryDownload(release, "android")?.url).toBe(SUMS_URL.replace("SHA256SUMS", "Elti_0.1.1_android.apk"));
  });

  it("retries a 403 and an interrupted response body", async () => {
    let calls = 0;
    const fetch = vi.fn(async (url: string) => {
      if (url === MANIFEST && ++calls === 1) return answer("Forbidden", 403);
      if (url === SUMS_URL && calls === 2) {
        return new Response(new ReadableStream({
          start(stream) {
            stream.error(new TypeError("connection closed"));
          },
        }));
      }
      return cdn(url);
    });
    expect((await loadLatestRelease({ ...options, fetch })).version).toBe("0.1.1");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO, MANIFEST, MANIFEST, SUMS_URL, MANIFEST, SUMS_URL]);
  });

  it("fails the build when the checksum list omits a file from the manifest", async () => {
    const fetch = vi.fn(async (url: string) => url === SUMS_URL ? answer(fixture.sums.slice(0, -1).join("\n")) : cdn(url));
    await expect(loadLatestRelease({ ...options, fetch })).rejects.toThrow(/after 3 attempts.*disagree.*ELTI_RELEASE_FIXTURE=1/);
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it("can build when the CDN metadata has no date", async () => {
    const fetch = async (url: string) => url === MANIFEST ? answer({ ...fixture.manifest, pub_date: null }) : cdn(url);
    expect((await loadLatestRelease({ ...options, fetch })).date).toBe("");
  });

  it("fails rather than silently publishing when access is denied and no token is configured", async () => {
    const fetch = vi.fn(async (_url: string) => answer("Forbidden", 403));
    await expect(loadLatestRelease({ ...options, fetch })).rejects.toThrow(/HTTP 403/);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO, INFO, INFO, MANIFEST, MANIFEST, MANIFEST]);
  });

  it("falls back to the authenticated API when the CDN is unavailable", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== API) {
        expect(init?.headers).toBeUndefined();
        return answer("Unavailable", 503);
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-token");
      return answer(RELEASE);
    });
    expect((await loadLatestRelease({ ...options, token: "test-token", fetch })).version).toBe("0.2.0");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INFO, INFO, INFO, MANIFEST, MANIFEST, MANIFEST, API]);
  });

  it("keeps the CDN release when API metadata is for another tag or the API returns 403", async () => {
    const log = vi.fn();
    for (const forbidden of [false, true]) {
      const fetch = async (url: string) => {
        if (url !== API) return cdn(url);
        return forbidden ? answer("API rate limit exceeded", 403) : answer(RELEASE);
      };
      const release = await loadLatestRelease({ ...options, token: "test-token", fetch, log });
      expect(release.version).toBe("0.1.1");
      expect(release.downloads[0].size).toBeNull();
    }
    expect(log).toHaveBeenCalledWith(expect.stringContaining("HTTP 403"));
  });

  it("adds file sizes and signing notes from the API for the same tag", async () => {
    const name = "Elti_0.1.1_universal.dmg";
    const fetch = async (url: string) => url === API ? answer({
      ...RELEASE,
      tag_name: "v0.1.1",
      assets: [{ name, size: 15_400_000, browser_download_url: SUMS_URL.replace("SHA256SUMS", name) }],
    }) : cdn(url);
    const release = await loadLatestRelease({ ...options, token: "test-token", fetch });
    expect(release).toMatchObject({ date: RELEASE.published_at, unsigned: ["macos", "windows"] });
    expect(release.downloads).toHaveLength(9);
    expect(release.downloads.find((file) => file.name === name)?.size).toBe(15_400_000);
  });

  it("uses the offline fixture only when selected, even if a token is configured", async () => {
    const fetch = vi.fn();
    expect(await loadLatestRelease({ ...options, useFixture: true, token: "test-token", fetch })).toMatchObject({
      version: "0.1.1", unsigned: ["macos", "windows"],
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
