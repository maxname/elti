// What the TestFlight workflow asks of App Store Connect, with the team's
// API key (https://developer.apple.com/documentation/appstoreconnectapi):
//
//   node scripts/release/appstore-connect.mjs app-id
//       prints the app's Apple ID (the number altool --upload-package wants),
//       found by its bundle ID, sh.elti.app
//   node scripts/release/appstore-connect.mjs whats-new <version> <build> <file>
//       waits for the uploaded build <version> (<build>) to appear, then sets
//       its TestFlight "What to Test" (en-US) to the text in <file>
//   node scripts/release/appstore-connect.mjs notes <version> [<sha>]
//       prints the "What to Test" text for <version>: its CHANGELOG.md
//       section, as plain text; for a build from main, the "Unreleased"
//       section when there is one; else a line naming the commit
//
// The key comes from the environment: APPLE_API_KEY (its ID), APPLE_API_ISSUER
// and APPLE_API_KEY_PATH (the .p8 file). Only Node's built-ins.

import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changes } from "./notes.mjs";

export const BUNDLE_ID = "sh.elti.app";
const API = "https://api.appstoreconnect.apple.com/v1";
/** TestFlight's limit for "What to Test". */
export const WHATS_NEW_MAX = 4000;

const base64url = (data) => Buffer.from(data).toString("base64url");

/**
 * A token for the App Store Connect API: an ES256 JWT signed with the team's
 * key, good for 20 minutes (the most Apple allows).
 */
export function token({ keyId, issuer, privateKey, now = Math.floor(Date.now() / 1000) }) {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iss: issuer, iat: now, exp: now + 1200, aud: "appstoreconnect-v1" }));
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), { key: createPrivateKey(privateKey), dsaEncoding: "ieee-p1363" });
  return `${header}.${payload}.${base64url(signature)}`;
}

/**
 * CHANGELOG.md's Markdown as TestFlight shows text: plain, with bullets.
 * Emphasis, code marks and link targets go; the words stay.
 */
export function plainText(markdown) {
  return markdown
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^(\s*)[-*] /, "$1• ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/(^|\W)_([^_]+)_(?=\W|$)/g, "$1$2"),
    )
    .join("\n")
    .trim();
}

/** Cuts `text` to TestFlight's limit at a line end, saying so. */
export function fit(text, max = WHATS_NEW_MAX) {
  if (text.length <= max) return text;
  const more = "\n…";
  const cut = text.slice(0, max - more.length);
  const end = cut.lastIndexOf("\n");
  return (end > 0 ? cut.slice(0, end) : cut) + more;
}

/** The "What to Test" text of a build of `version` (see the top of this file). */
export function whatToTest(changelog, version, sha) {
  const section = (sha && changes(changelog, "Unreleased")) || changes(changelog, version);
  if (section) return fit(plainText(section));
  return sha ? `A build of Elti ${version} from main (${sha.slice(0, 7)}), not a release.` : `Elti ${version}.`;
}

function credentials(env = process.env) {
  const keyId = env.APPLE_API_KEY;
  const issuer = env.APPLE_API_ISSUER;
  const path = env.APPLE_API_KEY_PATH;
  if (!keyId || !issuer || !path) throw new Error("APPLE_API_KEY, APPLE_API_ISSUER and APPLE_API_KEY_PATH have to be set");
  return { keyId, issuer, privateKey: readFileSync(path, "utf8") };
}

async function call(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token(credentials())}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) {
    // Apple's errors name what is wrong (a role the key lacks, a missing app); never the key.
    let detail = text;
    try {
      detail = JSON.parse(text).errors.map((e) => `${e.title}: ${e.detail}`).join("; ");
    } catch {
      // Not JSON: as it came.
    }
    throw new Error(`${method} ${path}: ${response.status} ${detail}`);
  }
  return text ? JSON.parse(text) : null;
}

export async function appId() {
  const { data } = await call("GET", `/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}&fields[apps]=bundleId,name`);
  const app = data.find((a) => a.attributes.bundleId === BUNDLE_ID);
  if (!app) throw new Error(`No app with the bundle ID ${BUNDLE_ID} in App Store Connect for this key's team: create it there first (docs/app-store.md)`);
  return app.id;
}

/** Waits for App Store Connect to list the build just uploaded (it takes a few minutes), up to `minutes`. */
async function findBuild(app, version, build, minutes = 30) {
  const query = `/builds?filter[app]=${app}&filter[version]=${encodeURIComponent(build)}&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&fields[builds]=version,processingState`;
  const end = Date.now() + minutes * 60_000;
  for (;;) {
    const { data } = await call("GET", query);
    if (data.length) return data[0];
    if (Date.now() > end) throw new Error(`Build ${version} (${build}) did not appear in App Store Connect in ${minutes} minutes`);
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
}

export async function setWhatsNew(version, build, text, locale = "en-US") {
  const app = await appId();
  const found = await findBuild(app, version, build);
  const { data } = await call("GET", `/builds/${found.id}/betaBuildLocalizations`);
  const existing = data.find((l) => l.attributes.locale === locale);
  if (existing) {
    await call("PATCH", `/betaBuildLocalizations/${existing.id}`, {
      data: { type: "betaBuildLocalizations", id: existing.id, attributes: { whatsNew: text } },
    });
  } else {
    await call("POST", "/betaBuildLocalizations", {
      data: {
        type: "betaBuildLocalizations",
        attributes: { locale, whatsNew: text },
        relationships: { build: { data: { type: "builds", id: found.id } } },
      },
    });
  }
  return found;
}

async function main([command, ...args]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  switch (command) {
    case "app-id":
      console.log(await appId());
      return 0;
    case "notes": {
      const [version, sha] = args;
      if (!version) break;
      console.log(whatToTest(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version, sha));
      return 0;
    }
    case "whats-new": {
      const [version, build, file] = args;
      if (!version || !build || !file) break;
      const found = await setWhatsNew(version, build, fit(readFileSync(file, "utf8").trim()));
      console.log(`What to Test set on ${version} (${build}), ${found.attributes.processingState.toLowerCase()}`);
      return 0;
    }
  }
  console.error("usage: appstore-connect.mjs app-id | notes <version> [<sha>] | whats-new <version> <build> <file>");
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    return 1;
  });
}
