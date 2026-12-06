// Checks that a built interface (dist/) has no account in it: no Settings ›
// Account, no sign-in, no customer portal, no checkout (lava.top, Paddle), no
// Team (Settings › Team, the Team hosts and work sign-in). Those are built only with
// ELTI_ACCOUNT=1 (src/lib/features.ts) until the paid service is live, and a
// build without it leaves the pane and its commands out of the bundle
// altogether. CI runs this after `pnpm build`, and release.yml after each
// build of the app, so a release cannot ship them by mistake.
//
//   node scripts/release/no-account.mjs [dist]

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The Tauri commands of the account (src/lib/account.ts): any one of them in the bundle means the pane is in it. */
export const ACCOUNT_COMMANDS = [
  "account_status",
  "account_email",
  "account_verify",
  "account_oauth",
  "account_exchange",
  "account_cancel",
  "account_logout",
  "account_portal",
];

/** The Tauri commands of Team (src/lib/team.ts), registered in src-tauri/src/lib.rs only with `cfg(elti_account)`. */
export const TEAM_COMMANDS = ["team_request", "team_oauth"];

/**
 * The payment providers (server/src/providers): their checkout and their
 * customer portal open from the account only, through the server and
 * `account_portal`, so a build without the account names neither.
 */
export const CHECKOUT_HOSTS = ["lava.top", "paddle.com"];

/** The account and Team commands that a script's text calls, and the payment providers it names. */
export function accountIn(text) {
  const commands = [...ACCOUNT_COMMANDS, ...TEAM_COMMANDS].filter((command) => text.includes(`"${command}"`) || text.includes(`'${command}'`) || text.includes(`\`${command}\``));
  const hosts = CHECKOUT_HOSTS.filter((host) => new RegExp(`(^|[^\\w.-]|[\\w-]\\.)${host.replace(".", "\\.")}($|[^\\w.-])`).test(text));
  return [...commands, ...hosts];
}

function scripts(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return scripts(path);
    return /\.(m?js)$/.test(entry.name) ? [path] : [];
  });
}

function main([given]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const dist = given ?? join(root, "dist");
  let files;
  try {
    files = scripts(dist);
  } catch (error) {
    console.error(`no-account: ${dist} could not be read (${error.message}): build the interface first`);
    return 2;
  }
  if (files.length === 0) {
    console.error(`no-account: ${dist} has no scripts: build the interface first`);
    return 2;
  }
  const found = files.flatMap((file) => accountIn(readFileSync(file, "utf8")).map((command) => `${file}: ${command}`));
  if (found.length > 0) {
    console.error(`no-account: this build has the account in it, which only a build with ELTI_ACCOUNT=1 should:\n${found.join("\n")}`);
    return 1;
  }
  console.log(`no-account: ${files.length} scripts in ${dist}, none with the account`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
