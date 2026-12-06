// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { REQUIRED_PLATFORMS, classify, latestJson, sha256sums, summed } from "./assets.mjs";
import { releaseName } from "./collect.mjs";
import { ACCOUNT_COMMANDS, CHECKOUT_HOSTS, TEAM_COMMANDS, accountIn } from "./no-account.mjs";
import { changes } from "./notes.mjs";
import { mismatches, parseVersion, readVersions, setVersion } from "./version.mjs";

const texts = {
  packageJson: '{\n  "name": "ssh-term",\n  "private": true,\n  "version": "0.1.0",\n  "dependencies": { "x": "1" }\n}\n',
  tauriConf: '{\n  "productName": "Elti",\n  "version": "0.1.0",\n  "plugins": { "updater": { "windows": { "version": "keep" } } }\n}\n',
  cargoToml: '[workspace]\nmembers = ["a"]\n\n[workspace.package]\nversion = "0.1.0"\nedition = "2024"\n\n[workspace.dependencies]\ntokio = { version = "1" }\n',
  cargoLock: [
    '[[package]]\nname = "elti-cli"\nversion = "0.1.0"\ndependencies = [\n "sshterm-core",\n]\n',
    '[[package]]\nname = "serde"\nversion = "0.1.0"\n',
    '[[package]]\nname = "sshterm-app"\nversion = "0.1.0"\n',
    '[[package]]\nname = "sshterm-core"\nversion = "0.1.0"\n',
  ].join("\n"),
};

describe("the version", () => {
  it("is read from a tag or as typed", () => {
    expect(parseVersion("v0.2.0")).toBe("0.2.0");
    expect(parseVersion("1.10.3")).toBe("1.10.3");
    expect(parseVersion("0.2.0-1")).toBe("0.2.0-1");
  });

  it("is refused when it is not one, or a Windows installer could not carry it", () => {
    for (const bad of ["", "0.2", "v0.2.0.1", "01.2.3", "0.2.0+build", "main", "0.2.0-beta.1", "256.0.0", "1.2.65536"]) {
      expect(() => parseVersion(bad), bad).toThrow();
    }
  });

  it("is read from all four files", () => {
    expect(readVersions(texts)).toEqual({
      "package.json": "0.1.0",
      "src-tauri/tauri.conf.json": "0.1.0",
      "Cargo.toml": "0.1.0",
      "Cargo.lock (sshterm-core)": "0.1.0",
      "Cargo.lock (elti-cli)": "0.1.0",
      "Cargo.lock (sshterm-app)": "0.1.0",
    });
    expect(mismatches(texts)).toEqual([]);
    expect(mismatches(texts, "0.1.0")).toEqual([]);
  });

  it("names each file that does not match the tag", () => {
    expect(mismatches(texts, "0.2.0")).toHaveLength(6);
    const one = { ...texts, tauriConf: texts.tauriConf.replace('"0.1.0"', '"0.1.1"') };
    expect(mismatches(one)).toEqual(["src-tauri/tauri.conf.json has 0.1.1, not 0.1.0"]);
  });

  it("is set everywhere, and nothing else is changed", () => {
    const set = setVersion(texts, "0.2.0");
    expect(mismatches(set, "0.2.0")).toEqual([]);
    expect(set.packageJson).toBe(texts.packageJson.replace('"version": "0.1.0"', '"version": "0.2.0"'));
    expect(JSON.parse(set.tauriConf).plugins.updater.windows.version).toBe("keep");
    expect(set.cargoToml).toContain('tokio = { version = "1" }');
    expect(set.cargoLock).toContain('name = "serde"\nversion = "0.1.0"');
    expect(setVersion(set, "0.2.0")).toEqual(set);
  });

  it("is not set where a file has no place for it", () => {
    expect(() => setVersion({ ...texts, cargoLock: "" }, "0.2.0")).toThrow(/no package/);
    expect(() => setVersion({ ...texts, cargoToml: "[package]\nversion = \"1\"\n" }, "0.2.0")).toThrow(/workspace/);
  });
});

const FILES = [
  "Elti_0.2.0_universal.dmg",
  "Elti_0.2.0_universal.app.tar.gz",
  "Elti_0.2.0_universal.app.tar.gz.sig",
  "Elti_0.2.0_x64-setup.exe",
  "Elti_0.2.0_x64-setup.exe.sig",
  "Elti_0.2.0_x64_en-US.msi",
  "Elti_0.2.0_x64_en-US.msi.sig",
  "Elti_0.2.0_arm64-setup.exe",
  "Elti_0.2.0_arm64-setup.exe.sig",
  "Elti_0.2.0_amd64.AppImage",
  "Elti_0.2.0_amd64.AppImage.sig",
  "Elti_0.2.0_amd64.deb",
  "Elti_0.2.0_amd64.deb.sig",
  "Elti-0.2.0-1.x86_64.rpm",
  "SHA256SUMS",
  "latest.json",
  "release-info.json",
];

describe("release files", () => {
  it("are told apart by platform, architecture and installer", () => {
    expect(classify("Elti_0.2.0_universal.dmg")).toEqual({ platform: "darwin", arches: ["aarch64", "x86_64"], installer: "dmg" });
    expect(classify("Elti_0.2.0_aarch64.app.tar.gz")).toEqual({ platform: "darwin", arches: ["aarch64"], installer: "app" });
    expect(classify("Elti_0.2.0_x64-setup.exe")).toEqual({ platform: "windows", arches: ["x86_64"], installer: "nsis" });
    expect(classify("Elti_0.2.0_arm64_en-US.msi")).toEqual({ platform: "windows", arches: ["aarch64"], installer: "msi" });
    expect(classify("Elti_0.2.0_amd64.AppImage")).toEqual({ platform: "linux", arches: ["x86_64"], installer: "appimage" });
    expect(classify("Elti-0.2.0-1.x86_64.rpm")).toEqual({ platform: "linux", arches: ["x86_64"], installer: "rpm" });
    for (const other of ["SHA256SUMS", "latest.json", "Elti_0.2.0_amd64.deb.sig", "Elti_0.2.0.dmg", "notes.txt"]) {
      expect(classify(other), other).toBeNull();
    }
  });

  it("make a latest.json for every installed Elti", () => {
    const signatures = Object.fromEntries(FILES.filter((f) => f.endsWith(".sig")).map((f) => [f.slice(0, -4), `sig of ${f.slice(0, -4)}\n`]));
    const manifest = latestJson({
      version: "0.2.0",
      notes: "notes",
      pubDate: "2026-12-04T09:12:00.000Z",
      files: FILES,
      signatures,
      baseUrl: "https://github.com/maxname/elti/releases/download/v0.2.0",
    });
    expect(manifest.version).toBe("0.2.0");
    expect(manifest.pub_date).toBe("2026-12-04T09:12:00.000Z");
    const url = (name) => `https://github.com/maxname/elti/releases/download/v0.2.0/${name}`;
    const p = manifest.platforms;
    for (const platform of REQUIRED_PLATFORMS) expect(p[platform], platform).toBeDefined();
    // One universal bundle for both Macs.
    expect(p["darwin-aarch64"]).toEqual({ signature: "sig of Elti_0.2.0_universal.app.tar.gz", url: url("Elti_0.2.0_universal.app.tar.gz") });
    expect(p["darwin-x86_64-app"]).toEqual(p["darwin-aarch64"]);
    // Windows: the NSIS installer unless the MSI was what installed it.
    expect(p["windows-x86_64"].url).toBe(url("Elti_0.2.0_x64-setup.exe"));
    expect(p["windows-x86_64-msi"].url).toBe(url("Elti_0.2.0_x64_en-US.msi"));
    expect(p["windows-aarch64"].url).toBe(url("Elti_0.2.0_arm64-setup.exe"));
    // Linux: the AppImage, and the .deb for a .deb install.
    expect(p["linux-x86_64"].url).toBe(url("Elti_0.2.0_amd64.AppImage"));
    expect(p["linux-x86_64-deb"].url).toBe(url("Elti_0.2.0_amd64.deb"));
    // No signature, no update: the .rpm, the .dmg.
    expect(p["linux-x86_64-rpm"]).toBeUndefined();
    expect(Object.values(p).some((entry) => entry.url.endsWith(".dmg"))).toBe(false);
    // The plain names come first, as the updater reads them.
    expect(Object.keys(p).slice(0, 5)).toEqual(["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-aarch64", "windows-x86_64"]);
  });

  it("writes the site metadata alongside the updater and checksums", () => {
    const dir = mkdtempSync(join(tmpdir(), "elti-release-"));
    try {
      const files = FILES.slice(0, -3);
      for (const name of files) writeFileSync(join(dir, name), `fixture for ${name}\n`);
      const script = fileURLToPath(new URL("./assets.mjs", import.meta.url));
      execFileSync(process.execPath, [script, dir, "v0.2.0", "maxname/elti", "windows"]);
      const read = (name) => readFileSync(join(dir, name));
      const info = JSON.parse(read("release-info.json"));
      const updater = JSON.parse(read("latest.json"));
      expect(info).toMatchObject({ version: updater.version, date: updater.pub_date, unsigned: ["windows"] });
      const names = [...files, "SHA256SUMS", "latest.json"].sort();
      expect(info.assets.map(({ name }) => name).sort()).toEqual(names);
      for (const asset of info.assets) {
        const bytes = read(asset.name);
        expect(asset.size).toBe(bytes.length);
        expect(asset.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      }
      const checksums = read("SHA256SUMS").toString();
      const dmg = info.assets.find(({ name }) => name.endsWith(".dmg"));
      expect(checksums).toContain(`${dmg.sha256}  ${dmg.name}\n`);
      expect(checksums).not.toContain("release-info.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("are summed, all but the signatures and the files made from them", () => {
    expect(FILES.filter(summed)).toEqual(FILES.slice(0, -3).filter((f) => !f.endsWith(".sig")));
    expect(
      sha256sums([
        { name: "b.deb", sha256: "22" },
        { name: "a.dmg", sha256: "11" },
      ]),
    ).toBe("11  a.dmg\n22  b.deb\n");
  });
});

describe("a build's files", () => {
  it("keep Tauri's names, but the macOS archive gets the version and architecture", () => {
    const bundle = "target/universal-apple-darwin/release/bundle";
    expect(releaseName(`${bundle}/macos/Elti.app.tar.gz`, "0.2.0", "universal")).toBe("Elti_0.2.0_universal.app.tar.gz");
    expect(releaseName(`${bundle}/macos/Elti.app.tar.gz.sig`, "0.2.0", "universal")).toBe("Elti_0.2.0_universal.app.tar.gz.sig");
    expect(releaseName(`${bundle}/dmg/Elti_0.2.0_universal.dmg`, "0.2.0", "universal")).toBe("Elti_0.2.0_universal.dmg");
    expect(releaseName("D:\\a\\bundle\\nsis\\Elti_0.2.0_x64-setup.exe", "0.2.0", "x64")).toBe("Elti_0.2.0_x64-setup.exe");
    expect(classify(releaseName(`${bundle}/macos/Elti.app.tar.gz`, "0.2.0", "universal"))?.installer).toBe("app");
  });

  it("leave out the .app folder", () => {
    expect(releaseName("target/release/bundle/macos/Elti.app", "0.2.0", "universal")).toBeNull();
    expect(releaseName("target/release/bundle/macos/Elti.app/", "0.2.0", "universal")).toBeNull();
  });
});

describe("the notes of a version", () => {
  const changelog = "# Changelog\n\nIntro.\n\n## 0.2.0\n\n- One.\n- Two.\n\n## 0.1.0\n\nThe first.\n";

  it("are its section of the changelog, without the heading, up to the next version", () => {
    expect(changes(changelog, "0.2.0")).toBe("- One.\n- Two.");
    expect(changes(changelog, "0.1.0")).toBe("The first.");
  });

  it("are missing for a version without a section, or with an empty one", () => {
    expect(changes(changelog, "0.3.0")).toBeNull();
    expect(changes(changelog, "0.2")).toBeNull();
    expect(changes("## 0.2.0\n\n## 0.1.0\n\nThe first.\n", "0.2.0")).toBeNull();
  });

  it("are read from Windows line ends too", () => {
    expect(changes(changelog.replaceAll("\n", "\r\n"), "0.2.0")).toBe("- One.\n- Two.");
  });
});

import { packageValues } from './packages.mjs';

describe('downstream manifests', () => {
  const names = ['universal.dmg', 'amd64.deb', 'amd64.AppImage', 'x64-setup.exe', 'arm64-setup.exe'];
  const sums = names.map((name, i) => `${String(i).repeat(64)}  Elti_1.2.3_${name}`).join('\n');
  it('selects the exact architecture and format from the release sums', () => {
    const values = packageValues('v1.2.3', sums, 'MIT', '2026-12-05');
    expect(values.DMG_SHA).toBe('0'.repeat(64));
    expect(values.IMAGE_SHA).toBe('2'.repeat(64));
    expect(values.EXE_ARM_SHA).toBe('4'.repeat(64));
  });
  it('refuses stale, incomplete and ambiguous inputs', () => {
    for (const text of [sums.replace('1.2.3_universal', '1.2.2_universal'), sums.slice(1), `${sums}\n${sums}`]) {
      expect(() => packageValues('v1.2.3', text, 'MIT', '2026-12-05')).toThrow();
    }
  });
});

describe("a release build has no account", () => {
  // A Windows checkout has CRLF line ends.
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

  it("is told by the account's commands in the bundle", () => {
    // As Vite leaves `invoke("account_status")` in a build with ELTI_ACCOUNT=1.
    expect(accountIn('const a={status:()=>T("account_status"),portal:()=>T("account_portal")};')).toEqual(["account_status", "account_portal"]);
    expect(accountIn("x=`account_email`;y='account_logout'")).toEqual(["account_email", "account_logout"]);
    // A release build: other commands, and "account" in the words of other errors.
    expect(accountIn('T("settings_get");const m="The account to sign in as.";const k="accountUnavailable";')).toEqual([]);
  });

  it("is told by Team's commands in the bundle", () => {
    // #109: Settings › Team, the Team hosts and work sign-in all go through these two.
    expect(accountIn('const r=(o,f)=>T("team_request",{action:{operation:o,...f}}),s=(w,l)=>T("team_oauth",{workspace:w,link:l});')).toEqual(["team_request", "team_oauth"]);
    expect(accountIn('const k="team.hostSource",c="requiresTeam";')).toEqual([]);
  });

  it("knows every command of Team, and the core registers them only with the account", () => {
    const called = [...read("src/lib/team.ts").matchAll(/invoke<[^>]*>\("(team_\w+)"/g)].map((m) => m[1]);
    expect([...new Set(called)].sort()).toEqual([...TEAM_COMMANDS].sort());
    const lib = read("src-tauri/src/lib.rs");
    for (const command of TEAM_COMMANDS) {
      expect(lib, command).toMatch(new RegExp(`#\\[cfg\\(elti_account\\)\\]\\s*account::team::${command},`));
    }
  });

  it("is told by a payment provider's checkout or portal in the bundle", () => {
    // #105: lava.top's checkout and its My purchases page; Paddle's checkout and portal.
    expect(accountIn('location.assign("https://app.lava.top/ru/my-purchases")')).toEqual(["lava.top"]);
    expect(accountIn('const u="https://customer-portal.paddle.com/session/x",s="https://cdn.paddle.com/paddle/v2/paddle.js";')).toEqual(["paddle.com"]);
    expect(accountIn('const h="lava.top";')).toEqual(["lava.top"]);
    // Words that only look like them: Mesa's lavapipe (src/lib/renderer.ts), other hosts.
    expect(accountIn('const r=/llvmpipe|lavapipe/i,a="x.lava.topper",b="notpaddle.com";')).toEqual([]);
  });

  it("knows every payment provider of the server", () => {
    // A new provider in server/src/payment-providers.ts needs its host in CHECKOUT_HOSTS.
    const hosts = { lava: "lava.top", paddle: "paddle.com" };
    const providers = read("server/src/payment-providers.ts");
    const imported = [...providers.matchAll(/from ['"]\.\/providers\/(\w+)['"]/g)].map((m) => m[1]);
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.map((name) => hosts[name]).sort()).toEqual([...CHECKOUT_HOSTS].sort());
  });

  it("knows every command of the account the interface calls", () => {
    const called = [...read("src/lib/account.ts").matchAll(/invoke<[^>]*>\("(account_\w+)"/g)].map((m) => m[1]);
    expect(called.length).toBeGreaterThan(0);
    expect([...called].sort()).toEqual([...ACCOUNT_COMMANDS].sort());
  });

  it("is checked after every build of the app in release.yml and testflight.yml, and after the interface's builds in CI", () => {
    const builds = [
      [".github/workflows/release.yml", "--config tauri.release.json"],
      [".github/workflows/release.yml", "pnpm tauri android build"],
      // The App Store build, which goes to TestFlight and the App Store.
      [".github/workflows/testflight.yml", "pnpm tauri ios build"],
      // CI's simulator build.
      [".github/workflows/ci.yml", "pnpm tauri ios build"],
    ];
    for (const [path, build] of builds) {
      const workflow = read(path);
      const after = workflow.slice(workflow.lastIndexOf(build));
      const check = after.indexOf("node scripts/release/no-account.mjs");
      expect(check, `${path}: ${build}`).toBeGreaterThan(0);
      // The very next step: no other step between the build and the check.
      expect(after.slice(0, check).match(/- name: .*/g), `${path}: ${build}`).toEqual(["- name: No account in the build"]);
    }
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toMatch(/- run: pnpm build\n(\s*#.*\n)?\s*- run: node scripts\/release\/no-account\.mjs/);
  });

  it("is never built with ELTI_ACCOUNT by the workflows or the Tauri configuration", () => {
    for (const path of [
      ".github/workflows/release.yml",
      ".github/workflows/testflight.yml",
      ".github/workflows/app-store-metadata.yml",
      ".github/workflows/ci.yml",
      "src-tauri/tauri.conf.json",
      "src-tauri/tauri.android.conf.json",
      "src-tauri/tauri.ios.conf.json",
    ]) {
      // Comments may name it; nothing may set it.
      const code = read(path).split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
      expect(code, path).not.toMatch(/ELTI_ACCOUNT\s*[:=]/);
    }
  });
});
