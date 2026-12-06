// @vitest-environment node
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import YAML from "yaml";

import { fit, plainText, token, whatToTest } from "./appstore-connect.mjs";
import {
  REQUIRED_REASONS,
  checkBuiltApp,
  checkIcons,
  checkInfoSources,
  checkManifestInProject,
  checkMetadata,
  checkPrivacyManifest,
  checkSources,
  jpegSize,
  parsePlist,
} from "./ios-check.mjs";

const root = join(import.meta.dirname, "..", "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const plist = () => parsePlist(read("src-tauri/Info.ios.plist"));
const xcstrings = () => JSON.parse(read("src-tauri/gen/apple/sshterm-app_iOS/InfoPlist.xcstrings"));

describe("the iOS app's sources", () => {
  it("are ready for the App Store: plist keys, translations, icons, listing, screenshots", () => {
    expect(checkSources()).toEqual([]);
  });

  it("declare encryption that needs no export documentation, so TestFlight does not stop at the question", () => {
    expect(plist().ITSAppUsesNonExemptEncryption).toBe(false);
    expect(checkInfoSources({ ...plist(), ITSAppUsesNonExemptEncryption: true }, xcstrings())).toEqual([
      expect.stringContaining("ITSAppUsesNonExemptEncryption"),
    ]);
  });

  it("say why Face ID and the local network are wanted, in English, Russian and Chinese", () => {
    const strings = xcstrings();
    delete strings.strings.NSLocalNetworkUsageDescription.localizations.ru;
    strings.strings.NSFaceIDUsageDescription.localizations.en.stringUnit.value = "Something else entirely.";
    expect(checkInfoSources(plist(), strings)).toEqual([
      expect.stringContaining("NSFaceIDUsageDescription: the English"),
      "InfoPlist.xcstrings: NSLocalNetworkUsageDescription is not translated to ru",
    ]);
    const { NSFaceIDUsageDescription: _, ...withoutFaceId } = plist();
    expect(checkInfoSources(withoutFaceId, xcstrings())).toEqual([expect.stringContaining("NSFaceIDUsageDescription is missing")]);
  });

  it("read property lists as Xcode writes them", () => {
    const parsed = parsePlist(`<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict>
      <!-- a comment --><key>a</key><string>x &amp; y</string><key>b</key><true/><key>c</key><array><integer>1</integer><string/></array>
      <key>d</key><dict><key>e</key><false/></dict><key>f</key><dict/></dict></plist>`);
    expect(parsed).toEqual({ a: "x & y", b: true, c: [1, ""], d: { e: false }, f: {} });
  });

  it("keep icons without an alpha channel, which App Store Connect refuses", () => {
    const dir = mkdtempSync(join(tmpdir(), "elti-icons-"));
    try {
      cpSync(join(root, "src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset"), dir, { recursive: true });
      const png = readFileSync(join(dir, "AppIcon-1024.png"));
      png[25] = 6; // RGBA
      writeFileSync(join(dir, "AppIcon-1024.png"), png);
      rmSync(join(dir, "AppIcon-180.png"));
      expect(checkIcons(dir)).toEqual([
        "AppIcon: AppIcon-180.png is missing",
        expect.stringContaining("AppIcon-1024.png has an alpha channel"),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keep Pro, prices and purchases out of the listing, and its texts within App Store Connect's limits", () => {
    const dir = mkdtempSync(join(tmpdir(), "elti-metadata-"));
    try {
      cpSync(join(root, "fastlane/metadata"), dir, { recursive: true });
      writeFileSync(join(dir, "en-US/promotional_text.txt"), "Get Elti Pro for $5 a month.");
      writeFileSync(join(dir, "ru/subtitle.txt"), "SSH-клиент, терминал, SFTP и проброс портов");
      writeFileSync(join(dir, "zh-Hans/privacy_url.txt"), "https://elti.sh/privacy/");
      writeFileSync(join(dir, "en-US/keywords.txt"), "ssh, sftp");
      const problems = checkMetadata(dir);
      expect(problems).toEqual(
        expect.arrayContaining([
          "metadata/en-US/keywords.txt: no spaces around the commas (they count against the 100)",
          expect.stringContaining('metadata/en-US/promotional_text.txt: "Pro"'),
          expect.stringContaining('metadata/en-US/promotional_text.txt: "$5"'),
          expect.stringContaining("metadata/ru/subtitle.txt: 43 characters"),
          "metadata/zh-Hans/privacy_url.txt: https://elti.sh/privacy/, not https://elti.sh/zh/privacy/",
        ]),
      );
      expect(problems).toHaveLength(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("read a JPEG's size, as App Store Connect tells the screenshot sizes apart by it", () => {
    const shot = readFileSync(join(root, "fastlane/screenshots/en-US/iphone-6.9-1-hosts.jpg"));
    expect(jpegSize(shot)).toEqual([1320, 2868]);
    expect(jpegSize(Buffer.from("not a jpeg"))).toBeNull();
  });
});

describe("the privacy manifest", () => {
  const manifest = () => parsePlist(read("src-tauri/gen/apple/sshterm-app_iOS/PrivacyInfo.xcprivacy"));

  it("tracks nothing, collects nothing and gives a reason for every required-reason API", () => {
    expect(checkPrivacyManifest(manifest())).toEqual([]);
    expect(manifest().NSPrivacyAccessedAPITypes.map((t) => t.NSPrivacyAccessedAPIType)).toEqual(Object.keys(REQUIRED_REASONS));
  });

  it("names what is wrong", () => {
    const wrong = {
      NSPrivacyTracking: true,
      NSPrivacyCollectedDataTypes: [{ NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeCrashData" }],
      NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp", NSPrivacyAccessedAPITypeReasons: ["C617.1"] }],
    };
    expect(checkPrivacyManifest(wrong)).toEqual([
      "PrivacyInfo.xcprivacy: NSPrivacyTracking is not false",
      expect.stringContaining("NSPrivacyCollectedDataTypes is not empty"),
      "PrivacyInfo.xcprivacy: NSPrivacyAccessedAPICategoryFileTimestamp has no reason 3B52.1",
      "PrivacyInfo.xcprivacy: no NSPrivacyAccessedAPICategorySystemBootTime",
    ]);
  });

  it("is a resource of the app in the Xcode project, and xcodegen would bundle it too", () => {
    const pbxproj = read("src-tauri/gen/apple/sshterm-app.xcodeproj/project.pbxproj");
    expect(checkManifestInProject(pbxproj)).toEqual([]);
    expect(checkManifestInProject(pbxproj.replace(/^.*PrivacyInfo\.xcprivacy in Resources \*\/,\r?$/m, ""))).toEqual([expect.stringContaining("not in the app's Resources")]);
    const app = YAML.parse(read("src-tauri/gen/apple/project.yml")).targets["sshterm-app_iOS"];
    expect(app.sources.map((s) => (typeof s === "string" ? s : s.path))).toContain("sshterm-app_iOS");
  });
});

describe("a built iOS app", () => {
  const good = {
    CFBundleIdentifier: "sh.elti.app",
    CFBundleShortVersionString: "0.1.1",
    CFBundleVersion: "42",
    ITSAppUsesNonExemptEncryption: false,
    NSFaceIDUsageDescription: "Elti uses Face ID to unlock your vault.",
    NSLocalNetworkUsageDescription: "Elti connects to SSH servers on your network.",
    CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon" } },
    "CFBundleIcons~ipad": { CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon" } },
    UIDeviceFamily: [1, 2],
  };
  const folder = { lproj: ["en.lproj", "ru.lproj", "zh-Hans.lproj"], files: ["Assets.car", "Info.plist", "PrivacyInfo.xcprivacy", "Elti"] };

  it("passes with the keys, the languages, the compiled icon and the build number", () => {
    expect(checkBuiltApp(good, { ...folder, version: "0.1.1", build: 42 })).toEqual([]);
  });

  it("fails without them", () => {
    const { ITSAppUsesNonExemptEncryption: _, CFBundleIcons: __, ...bare } = good;
    expect(checkBuiltApp(bare, { lproj: ["en.lproj"], files: [], version: "0.1.2", build: "7" })).toEqual([
      expect.stringContaining("ITSAppUsesNonExemptEncryption"),
      expect.stringContaining("ru.lproj"),
      expect.stringContaining("zh-Hans.lproj"),
      expect.stringContaining("CFBundleIcons has no primary icon"),
      expect.stringContaining("Assets.car"),
      expect.stringContaining("PrivacyInfo.xcprivacy is missing"),
      "CFBundleShortVersionString is 0.1.1, not 0.1.2",
      "CFBundleVersion is 42, not 7",
    ]);
  });
});

describe("App Store Connect", () => {
  it("is called with an ES256 token Apple can verify", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    const jwt = token({ keyId: "ABC123", issuer: "issuer-uuid", privateKey: pem, now: 1_800_000_000 });
    const [header, payload, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url"))).toEqual({ alg: "ES256", kid: "ABC123", typ: "JWT" });
    expect(JSON.parse(Buffer.from(payload, "base64url"))).toEqual({ iss: "issuer-uuid", iat: 1_800_000_000, exp: 1_800_001_200, aud: "appstoreconnect-v1" });
    expect(verify("sha256", Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("gets What to Test from the changelog, as plain text", () => {
    const changelog = "# Changelog\n\n## Unreleased\n\n- **Phones**: a `tmux` fix, see [docs](https://elti.sh/docs/).\n\n## 0.2.0\n\n- New things.\n  - A detail.\n\n## 0.1.0\n\nFirst.\n";
    expect(whatToTest(changelog, "0.2.0")).toBe("• New things.\n  • A detail.");
    expect(whatToTest(changelog, "0.2.0", "abcdef1234567")).toBe("• Phones: a tmux fix, see docs.");
    expect(whatToTest(changelog.replace(/## Unreleased[\s\S]*?(?=## 0.2.0)/, ""), "0.3.0", "abcdef1234567")).toBe("A build of Elti 0.3.0 from main (abcdef1), not a release.");
    expect(whatToTest(read("CHANGELOG.md"), "0.1.1").length).toBeGreaterThan(100);
    expect(plainText("Use _this_ and snake_case_name")).toBe("Use this and snake_case_name");
  });

  it("keeps What to Test within TestFlight's 4000 characters, cut at a line end", () => {
    const long = Array.from({ length: 200 }, (_, i) => `• Change number ${i} of a long release`).join("\n");
    const cut = fit(long);
    expect(cut.length).toBeLessThanOrEqual(4000);
    expect(cut.endsWith("\n…")).toBe(true);
    expect(cut.split("\n").at(-2)).toMatch(/^• Change number \d+ of a long release$/);
  });
});

describe("the TestFlight workflow", () => {
  const workflow = YAML.parse(read(".github/workflows/testflight.yml"));
  const steps = workflow.jobs.testflight.steps;
  const secrets = ["APPLE_TEAM_ID", "APPLE_API_KEY", "APPLE_API_ISSUER", "APPLE_API_PRIVATE_KEY"];

  it("runs on a release tag, by hand, and on a pull request that changes it", () => {
    expect(workflow.on.push.tags).toEqual(["v*"]);
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.on.pull_request.paths).toContain(".github/workflows/testflight.yml");
  });

  it("uploads only for a tag, or by hand from main or a tag", () => {
    const decide = steps[0].run;
    expect(decide).toMatch(/if \[ "\$EVENT" = push \]; then\n\s+upload=true/);
    expect(decide).toContain("refs/heads/main | refs/tags/v*) upload=true");
    for (const name of ["Upload to TestFlight", "What to Test"]) {
      expect(steps.find((s) => s.name === name).if).toContain("steps.signing.outputs.upload == 'true'");
    }
  });

  it("checks for exactly the Apple secrets its later steps read, before anything else", () => {
    const first = steps[0];
    expect(first.id).toBe("signing");
    for (const name of secrets) expect(first.env).toHaveProperty(name.replace("APPLE_", "HAS_"));
    const read = new Set(JSON.stringify(steps.slice(1)).match(/secrets\.(\w+)/g).map((s) => s.replace("secrets.", "")));
    expect([...read].sort()).toEqual([...secrets].sort());
  });

  it("skips every other step without them, except the cleanup", () => {
    for (const step of steps.slice(1)) {
      if (step.name === "Remove the API key") expect(step.if).toBe("always()");
      else expect(step.if, step.name).toContain("steps.signing.outputs.signed == 'true'");
    }
  });

  it("numbers the build from its own run, signs it in the cloud with the API key, and never builds the account in", () => {
    const build = steps.find((s) => s.name === "Build for the App Store");
    expect(build.run).toContain("--export-method app-store-connect");
    expect(build.run).toContain('\\"bundleVersion\\":\\"$BUILD_NUMBER\\"');
    expect(build.env.BUILD_NUMBER).toBe("${{ github.run_number }}");
    expect(build.env).toHaveProperty("APPLE_API_KEY");
    expect(build.env).toHaveProperty("APPLE_API_ISSUER");
    // The third the Tauri CLI wants for cloud signing, from the step before.
    expect(steps.find((s) => s.name === "The API key").run).toContain('echo "APPLE_API_KEY_PATH=');
    // Built without the account (ELTI_ACCOUNT unset), and checked for it right after.
    expect(build.env).not.toHaveProperty("ELTI_ACCOUNT");
    expect(steps[steps.indexOf(build) + 1].run).toBe("node scripts/release/no-account.mjs");
    const upload = steps.find((s) => s.name === "Upload to TestFlight");
    expect(upload.run).toContain("--upload-package");
    expect(upload.run).toContain("--apiKey");
  });
});
