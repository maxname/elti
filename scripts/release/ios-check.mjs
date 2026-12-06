// What the App Store asks of the iOS app, checked before anything is sent to
// it (docs/app-store.md):
//
//   node scripts/release/ios-check.mjs
//       the sources: src-tauri/Info.ios.plist (export compliance, the
//       permission sentences) and their translations in InfoPlist.xcstrings,
//       the privacy manifest (PrivacyInfo.xcprivacy, and that the Xcode
//       project bundles it), the icon set, the listing in fastlane/metadata
//       and the screenshots in fastlane/screenshots
//   node scripts/release/ios-check.mjs --app <Elti.app> [--version 0.1.1] [--build 42]
//       a built app as Xcode made it (on a Mac: plutil reads its Info.plist):
//       the same keys, the three languages, the compiled icon, the privacy
//       manifest, the version
//
// Exits 1 and names every problem; pure Node apart from plutil.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { ICONS, SET, fileName as iconFile, pixels as iconPixels, pngColorType, pngSize } from "../../src-tauri/icon-src/ios-appicon.mjs";
import { DEVICES, LOCALES, SCENES, fileName as screenFile } from "../../site/screens/appstore.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const BUNDLE_ID = "sh.elti.app";
/** The sentences iOS shows before Face ID and the local network, in every language of the app. */
export const USAGE_KEYS = ["NSFaceIDUsageDescription", "NSLocalNetworkUsageDescription"];
export const LANGUAGES = ["en", "ru", "zh-Hans"];
/**
 * The "required reason" APIs the binary calls and why, as PrivacyInfo.xcprivacy
 * declares them: stat/fstat/NSFileModificationDate (file timestamps) and
 * mach_absolute_time (Rust's Instant). App Store Connect refuses an upload
 * that calls one without a reason (ITMS-91053).
 */
export const REQUIRED_REASONS = {
  NSPrivacyAccessedAPICategoryFileTimestamp: ["C617.1", "3B52.1"],
  NSPrivacyAccessedAPICategorySystemBootTime: ["35F9.1"],
};
const APPLE = join(root, "src-tauri", "gen", "apple");
const MANIFEST = join(APPLE, "sshterm-app_iOS", "PrivacyInfo.xcprivacy");
const PBXPROJ = join(APPLE, "sshterm-app.xcodeproj", "project.pbxproj");

// ---- plists ----

/** A property list in XML, as far as Info.plist files go: dict, array, string, integer, real, true, false, date, data. */
export function parsePlist(xml) {
  const tokens = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, "")
    .match(/<[^>]+>|[^<]+/g)
    .filter((t) => t.trim() !== "" || false);
  let i = 0;
  const text = () => {
    let s = "";
    while (i < tokens.length && !tokens[i].startsWith("<")) s += tokens[i++];
    return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  };
  const close = (name) => {
    if (tokens[i++] !== `</${name}>`) throw new Error(`plist: expected </${name}>`);
  };
  function value() {
    const tag = tokens[i++];
    if (tag === "<true/>") return true;
    if (tag === "<false/>") return false;
    if (tag === "<string/>") return "";
    if (tag === "<dict/>") return {};
    if (tag === "<array/>") return [];
    const name = /^<(\w+)>$/.exec(tag)?.[1];
    switch (name) {
      case "plist": {
        const v = value();
        close("plist");
        return v;
      }
      case "dict": {
        const dict = {};
        while (tokens[i] !== "</dict>") {
          if (tokens[i++] !== "<key>") throw new Error("plist: expected <key>");
          const key = text();
          close("key");
          dict[key] = value();
        }
        i++;
        return dict;
      }
      case "array": {
        const array = [];
        while (tokens[i] !== "</array>") array.push(value());
        i++;
        return array;
      }
      case "string":
      case "date":
      case "data": {
        const s = text();
        close(name);
        return s;
      }
      case "integer":
      case "real": {
        const n = Number(text());
        close(name);
        return n;
      }
    }
    throw new Error(`plist: unexpected ${tag}`);
  }
  const start = tokens.findIndex((t) => t.startsWith("<plist"));
  i = start + 1;
  const v = value();
  return v;
}

/** The problems of Info.ios.plist and InfoPlist.xcstrings, the sources of the built app's keys. */
export function checkInfoSources(plist, xcstrings) {
  const problems = [];
  if (plist.ITSAppUsesNonExemptEncryption !== false) problems.push("Info.ios.plist: ITSAppUsesNonExemptEncryption has to be <false/> (docs/app-store.md, Export compliance)");
  for (const key of USAGE_KEYS) {
    const english = plist[key];
    if (typeof english !== "string" || english.trim().length < 20) {
      problems.push(`Info.ios.plist: ${key} is missing or too short to tell the person why`);
      continue;
    }
    const entry = xcstrings.strings?.[key];
    if (!entry) {
      problems.push(`InfoPlist.xcstrings: no ${key}`);
      continue;
    }
    for (const lang of LANGUAGES) {
      const unit = entry.localizations?.[lang]?.stringUnit;
      if (!unit || unit.state !== "translated" || !unit.value?.trim()) problems.push(`InfoPlist.xcstrings: ${key} is not translated to ${lang}`);
    }
    const en = entry.localizations?.en?.stringUnit?.value;
    if (en && en !== english) problems.push(`${key}: the English in InfoPlist.xcstrings ("${en}") is not the one in Info.ios.plist ("${english}")`);
  }
  return problems;
}

/**
 * The problems of a built app's Info.plist (as JSON, from plutil) and its
 * folder: what App Store Connect reads from the upload.
 */
export function checkBuiltApp(info, { lproj = [], files = [], version, build } = {}) {
  const problems = [];
  if (info.CFBundleIdentifier !== BUNDLE_ID) problems.push(`CFBundleIdentifier is ${info.CFBundleIdentifier}, not ${BUNDLE_ID}`);
  if (info.ITSAppUsesNonExemptEncryption !== false) problems.push("ITSAppUsesNonExemptEncryption is not false in the built app: Info.ios.plist was not merged");
  for (const key of USAGE_KEYS) if (!info[key]) problems.push(`${key} is missing from the built app`);
  for (const lang of LANGUAGES) if (!lproj.includes(`${lang}.lproj`)) problems.push(`${lang}.lproj is missing: iOS would show the permission sentences in English only`);
  if (!info.CFBundleIcons?.CFBundlePrimaryIcon) problems.push("CFBundleIcons has no primary icon: the AppIcon set was not compiled");
  if (!info["CFBundleIcons~ipad"]?.CFBundlePrimaryIcon) problems.push("CFBundleIcons~ipad has no primary icon: the iPad sizes of AppIcon were not compiled");
  if (!files.includes("Assets.car")) problems.push("Assets.car is missing: no compiled asset catalog, so no icon");
  if (!files.includes("PrivacyInfo.xcprivacy")) problems.push("PrivacyInfo.xcprivacy is missing: App Store Connect refuses an app without its required-reason APIs declared (ITMS-91053)");
  if (version && info.CFBundleShortVersionString !== version) problems.push(`CFBundleShortVersionString is ${info.CFBundleShortVersionString}, not ${version}`);
  if (build && String(info.CFBundleVersion) !== String(build)) problems.push(`CFBundleVersion is ${info.CFBundleVersion}, not ${build}`);
  const families = info.UIDeviceFamily ?? [];
  if (!families.includes(1) || !families.includes(2)) problems.push(`UIDeviceFamily is ${JSON.stringify(families)}: the listing has iPhone and iPad screenshots`);
  return problems;
}

// ---- the privacy manifest ----

/**
 * The problems of a privacy manifest: no tracking and no collected data (the
 * App Privacy answers are "Data Not Collected"), and a reason for every
 * required-reason API in REQUIRED_REASONS.
 */
export function checkPrivacyManifest(manifest) {
  const problems = [];
  if (manifest.NSPrivacyTracking !== false) problems.push("PrivacyInfo.xcprivacy: NSPrivacyTracking is not false");
  if ((manifest.NSPrivacyTrackingDomains ?? []).length) problems.push("PrivacyInfo.xcprivacy: NSPrivacyTrackingDomains is not empty");
  if ((manifest.NSPrivacyCollectedDataTypes ?? []).length) problems.push("PrivacyInfo.xcprivacy: NSPrivacyCollectedDataTypes is not empty, but App Privacy says Data Not Collected");
  const declared = new Map((manifest.NSPrivacyAccessedAPITypes ?? []).map((t) => [t.NSPrivacyAccessedAPIType, t.NSPrivacyAccessedAPITypeReasons ?? []]));
  for (const [api, reasons] of Object.entries(REQUIRED_REASONS)) {
    if (!declared.has(api)) problems.push(`PrivacyInfo.xcprivacy: no ${api}`);
    else for (const reason of reasons) if (!declared.get(api).includes(reason)) problems.push(`PrivacyInfo.xcprivacy: ${api} has no reason ${reason}`);
  }
  return problems;
}

/** The problems of the Xcode project as far as the manifest goes: it is a resource of the app. */
export function checkManifestInProject(pbxproj) {
  return /\/\* PrivacyInfo\.xcprivacy in Resources \*\/,/.test(pbxproj)
    ? []
    : ["project.pbxproj: PrivacyInfo.xcprivacy is not in the app's Resources, so the built app has no privacy manifest"];
}

// ---- the icon set ----

export function checkIcons(dir = SET) {
  const problems = [];
  const contents = JSON.parse(readFileSync(join(dir, "Contents.json"), "utf8"));
  const listed = new Set(contents.images.map((image) => image.filename));
  for (const icon of ICONS) {
    const name = iconFile(icon);
    if (!listed.has(name)) problems.push(`AppIcon: Contents.json does not list ${name}`);
    const path = join(dir, name);
    if (!existsSync(path)) {
      problems.push(`AppIcon: ${name} is missing`);
      continue;
    }
    const png = readFileSync(path);
    const size = iconPixels(icon);
    const [w, h] = pngSize(png);
    if (w !== size || h !== size) problems.push(`AppIcon: ${name} is ${w}×${h}, not ${size}×${size}`);
    if (pngColorType(png) !== 2) problems.push(`AppIcon: ${name} has an alpha channel or a palette; App Store Connect refuses it (node src-tauri/icon-src/ios-appicon.mjs)`);
  }
  if (!contents.images.some((image) => image.idiom === "ios-marketing" && image.size === "1024x1024")) problems.push("AppIcon: no 1024×1024 ios-marketing icon");
  return problems;
}

// ---- the listing ----

/** App Store Connect's limits, in characters. */
export const LIMITS = { "name.txt": 30, "subtitle.txt": 30, "keywords.txt": 100, "promotional_text.txt": 170, "description.txt": 4000, "release_notes.txt": 4000 };
const REQUIRED = ["name.txt", "subtitle.txt", "description.txt", "keywords.txt", "promotional_text.txt", "support_url.txt", "marketing_url.txt", "privacy_url.txt"];
/** The site's folder for each listing language. */
const SITE_PREFIX = { "en-US": "", ru: "/ru", "zh-Hans": "/zh" };
const CATEGORIES = ["DEVELOPER_TOOLS", "UTILITIES", "PRODUCTIVITY", "BUSINESS"];

/**
 * Words the iOS listing must not have: the owner keeps Pro and every way to
 * pay out of the iPhone and iPad app, and App Review refuses a listing that
 * points at buying outside the App Store.
 */
export const FORBIDDEN = [
  /\bpro\b/i, /\bprice/i, /\bpricing\b/i, /\bsubscri/i, /\bpurchase/i, /\bpaid\b/i, /\bpay\b/i, /\btrial\b/i, /\$\d/, /lava\.top/i, /paddle/i,
  /подписк/i, /\bцен[аы]\b/i, /оплат/i, /купить/i, /покупк/i, /₽/,
  /订阅/, /价格/, /购买/, /付费/, /¥/,
];

export function checkMetadata(dir = join(root, "fastlane", "metadata")) {
  const problems = [];
  const read = (path) => readFileSync(path, "utf8").trim();
  for (const file of ["primary_category.txt", "secondary_category.txt"]) {
    const path = join(dir, file);
    if (!existsSync(path)) problems.push(`metadata: ${file} is missing`);
    else if (!CATEGORIES.includes(read(path))) problems.push(`metadata: ${file} is ${read(path)}, not one of ${CATEGORIES.join(", ")}`);
  }
  if (!existsSync(join(dir, "copyright.txt"))) problems.push("metadata: copyright.txt is missing");
  for (const locale of Object.keys(LOCALES)) {
    for (const file of REQUIRED) {
      const path = join(dir, locale, file);
      if (!existsSync(path) || !read(path)) problems.push(`metadata/${locale}: ${file} is missing or empty`);
    }
    for (const file of readdirSync(join(dir, locale))) {
      const text = read(join(dir, locale, file));
      const max = LIMITS[file];
      if (max && [...text].length > max) problems.push(`metadata/${locale}/${file}: ${[...text].length} characters, App Store Connect takes ${max}`);
      if (!file.endsWith("_url.txt")) {
        for (const word of FORBIDDEN) if (word.test(text)) problems.push(`metadata/${locale}/${file}: "${text.match(word)[0]}": no Pro, prices or purchases in the iOS listing`);
      }
    }
    if (existsSync(join(dir, locale, "keywords.txt")) && /,\s|\s,/.test(read(join(dir, locale, "keywords.txt")))) problems.push(`metadata/${locale}/keywords.txt: no spaces around the commas (they count against the 100)`);
    const prefix = SITE_PREFIX[locale];
    const expect = { "support_url.txt": `https://elti.sh${prefix}/docs/`, "privacy_url.txt": `https://elti.sh${prefix}/privacy/`, "marketing_url.txt": `https://elti.sh${prefix}/` };
    for (const [file, url] of Object.entries(expect)) {
      const path = join(dir, locale, file);
      if (existsSync(path) && read(path) !== url) problems.push(`metadata/${locale}/${file}: ${read(path)}, not ${url}`);
    }
  }
  return problems;
}

/** The site's page behind each privacy URL: the listing must not link to a page that is not there. */
export function checkPrivacyPages() {
  const pages = { "en-US": "site/src/content/docs/privacy.md", ru: "site/src/content/docs/ru/privacy.md", "zh-Hans": "site/src/content/docs/zh/privacy.md" };
  return Object.entries(pages)
    .filter(([, page]) => !existsSync(join(root, page)))
    .map(([locale, page]) => `metadata/${locale}/privacy_url.txt points at ${page}, which is missing`);
}

// ---- the screenshots ----

/** A JPEG's size from its first SOF marker, or null when it is not a baseline or progressive JPEG. */
export function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 0xff) return null;
    const marker = buffer[i + 1];
    const length = buffer.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return [buffer.readUInt16BE(i + 7), buffer.readUInt16BE(i + 5)];
    i += 2 + length;
  }
  return null;
}

export function checkScreenshots(dir = join(root, "fastlane", "screenshots")) {
  const problems = [];
  for (const locale of Object.keys(LOCALES)) {
    const folder = join(dir, locale);
    const expected = new Set();
    for (const [device, { pixels }] of Object.entries(DEVICES)) {
      for (const scene of SCENES) {
        const name = screenFile(device, scene);
        expected.add(name);
        const path = join(folder, name);
        if (!existsSync(path)) {
          problems.push(`screenshots/${locale}/${name} is missing (pnpm --dir site appstore-screens)`);
          continue;
        }
        const size = jpegSize(readFileSync(path));
        if (!size) problems.push(`screenshots/${locale}/${name} is not a JPEG`);
        else if (size[0] !== pixels[0] || size[1] !== pixels[1]) problems.push(`screenshots/${locale}/${name} is ${size.join("×")}, not ${pixels.join("×")}`);
      }
    }
    if (existsSync(folder)) for (const name of readdirSync(folder)) if (!expected.has(name)) problems.push(`screenshots/${locale}/${name} is not one of the listing's (deliver would upload it)`);
  }
  return problems;
}

// ---- running it ----

export function checkSources() {
  const plist = parsePlist(readFileSync(join(root, "src-tauri", "Info.ios.plist"), "utf8"));
  const xcstrings = JSON.parse(readFileSync(join(root, "src-tauri", "gen", "apple", "sshterm-app_iOS", "InfoPlist.xcstrings"), "utf8"));
  return [
    ...checkInfoSources(plist, xcstrings),
    ...checkPrivacyManifest(parsePlist(readFileSync(MANIFEST, "utf8"))),
    ...checkManifestInProject(readFileSync(PBXPROJ, "utf8")),
    ...checkIcons(),
    ...checkMetadata(),
    ...checkPrivacyPages(),
    ...checkScreenshots(),
  ];
}

function checkApp(app, version, build) {
  const info = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", join(app, "Info.plist")], { encoding: "utf8" }));
  const files = readdirSync(app);
  const lproj = files.filter((f) => f.endsWith(".lproj") && statSync(join(app, f)).isDirectory() && existsSync(join(app, f, "InfoPlist.strings")));
  const manifest = join(app, "PrivacyInfo.xcprivacy");
  const manifestProblems = existsSync(manifest)
    ? checkPrivacyManifest(JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", manifest], { encoding: "utf8" })))
    : [];
  return [...checkBuiltApp(info, { lproj, files, version, build }), ...manifestProblems];
}

function main(argv) {
  const { values } = parseArgs({ args: argv, options: { app: { type: "string" }, version: { type: "string" }, build: { type: "string" } } });
  const problems = values.app ? checkApp(values.app, values.version, values.build) : checkSources();
  if (problems.length) {
    console.error(`The iOS app is not ready for the App Store:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  console.log(values.app ? `${values.app}: ready for the App Store` : "Info.ios.plist, the privacy manifest, the icons, the listing and the screenshots are ready for the App Store");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
