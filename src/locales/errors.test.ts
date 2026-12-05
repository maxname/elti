// Every code the Rust side gives an error (sshterm_core::Error::describe and
// Error::coded, the shell's own refusals) has words in every catalogue, so that
// none falls back to English or to the system's raw text by mistake, and an
// answer to what can be done about it (src/lib/errors.ts, ui-rules §10).

import { describe, expect, it } from "vitest";

import { ERROR_ACTIONS, remedyOf } from "../lib/errors";
import en from "./en.json";
import ru from "./ru.json";
import zhHans from "./zh-Hans.json";

const SOURCES = import.meta.glob(["/crates/*/src/**/*.rs", "/src-tauri/src/**/*.rs"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Said in its own words, on purpose: "invalid" has no code, its message is all there is. */
const UNTRANSLATED = new Set(["invalid"]);

/**
 * The failures R2-12 names, which must never show without a way out beside
 * them: each has at least one action.
 */
const MUST_ACT = [
  "authFailed",
  "timeout",
  "io.connectionRefused",
  "io.hostUnreachable",
  "ssh.channelRefused",
  "io.addressInUse",
  "portInUse",
  "portInUseMac",
  "portInUseWindows",
  "cannotListen",
  "hostKeyChanged",
  "io.diskFull",
  "io.quotaExceeded",
  "io.permissionDenied",
  "sftp.permissionDenied",
  "sftp.failure",
  "connectionLost",
  "locked",
];

/** "port forwarding rule" -> "portForwardingRule", as `Error::describe` names it. */
function camel(words: string): string {
  return words
    .split(/\s+/)
    .map((word, index) => (index === 0 ? word.toLowerCase() : word[0].toUpperCase() + word.slice(1).toLowerCase()))
    .join("");
}

function codes(): Set<string> {
  const found = new Set<string>();
  const add = (pattern: RegExp, text: string, shape = (code: string) => code) => {
    for (const match of text.matchAll(pattern)) found.add(shape(match[1]));
  };
  for (const [file, source] of Object.entries(SOURCES)) {
    // A file's tests make up codes of their own.
    const text = source.split(/#\[cfg\(test\)\]\s*mod tests/)[0];
    // Codes given where an error is made.
    add(/\b(?:coded|refusal|io_refusal|file_error)\(\s*"([A-Za-z][\w.]*)"/g, text);
    add(/\brequired\([^;]*?"(required\.\w+)"\)/g, text);
    // Codes chosen first and given after: `let code = if … { "a" } else { "b" }`, or a match.
    for (const block of text.matchAll(/let code = (?:if|match)[\s\S]*?;/g)) {
      add(/=>\s*"([A-Za-z][\w.]*)"/g, block[0]);
      add(/^\s*"([A-Za-z][\w.]*)"\s*$/gm, block[0]);
    }
    add(/\bcode:\s*"([A-Za-z][\w.]*)"\.into\(\)/g, text);
    add(/\bNotFound\("([^"]+)"\)/g, text, (what) => `notFound.${camel(what)}`);
    add(/\bUnsupported\("([^"]+)"\)/g, text, (what) => `unsupported.${camel(what)}`);
    if (file.endsWith("sshterm-core/src/error.rs")) {
      // The codes `describe` gives the variants, and the library errors it sorts.
      add(/\(\s*"([A-Za-z][\w.]*)"\.into\(\)/g, text);
      add(/=>\s*\{?\s*"([a-z]+\.[A-Za-z.]+)"/g, text);
    }
  }
  return found;
}

function has(key: string, catalogue: { errors: unknown } = en): boolean {
  let node: unknown = catalogue.errors;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

describe("error codes", () => {
  const all = codes();

  it("are found in the Rust sources", () => {
    // A guard against the patterns above going stale: these are known to exist.
    for (const code of [
      "authFailed",
      "hostKeyChanged",
      "portInUse",
      "io.connectionRefused",
      "notFound.host",
      "cli.noHome",
      "ssh.integrity",
      "sftp.other",
      "vaultUnreadable",
      "keyStoreFailed",
    ]) {
      expect(all.has(code), code).toBe(true);
    }
  });

  it("have words in the catalogue", () => {
    const missing = [...all].filter((code) => !UNTRANSLATED.has(code) && !has(code)).sort();
    expect(missing).toEqual([]);
    const missingRu = [...all].filter((code) => !UNTRANSLATED.has(code) && !has(code, ru)).sort();
    expect(missingRu).toEqual([]);
    const missingZh = [...all].filter((code) => !UNTRANSLATED.has(code) && !has(code, zhHans)).sort();
    expect(missingZh).toEqual([]);
  });

  it("are never only the system's own words", () => {
    // "{{detail}}" alone would show "Connection refused (os error 111)" as it came.
    const bare = (catalogue: { errors: unknown }) =>
      [...all]
        .filter((code) => has(code, catalogue))
        .filter((code) => /^\s*\{\{\s*(detail|reason)\s*\}\}\s*$/.test(text(code, catalogue)))
        .sort();
    expect(bare(en)).toEqual([]);
    expect(bare(ru)).toEqual([]);
    expect(bare(zhHans)).toEqual([]);
  });

  it("are given by the core's own failures too, not only by the library's", () => {
    // `Error::Vault` puts its whole text in `{{detail}}`: the vault's failures are coded instead.
    const uncoded = Object.entries(SOURCES)
      .filter(([file]) => !file.endsWith("sshterm-core/src/error.rs"))
      .filter(([, source]) => /\bError::Vault\(/.test(source.split(/#\[cfg\(test\)\]\s*mod tests/)[0]))
      .map(([file]) => file);
    expect(uncoded).toEqual([]);
  });

  it("each have their actions decided", () => {
    const undecided = [...all].filter((code) => remedyOf(code) === undefined).sort();
    expect(undecided).toEqual([]);
  });

  it("that the task names have an action beside them", () => {
    for (const code of MUST_ACT) {
      expect(all.has(code), `${code} is given by the core`).toBe(true);
      expect(remedyOf(code)?.length ?? 0, `${code} has an action`).toBeGreaterThan(0);
    }
  });

  it("have actions with names in every language", () => {
    for (const action of ERROR_ACTIONS) {
      expect(en.errorActions[action], action).toBeTruthy();
      expect(ru.errorActions[action], action).toBeTruthy();
      expect(zhHans.errorActions[action], action).toBeTruthy();
    }
  });
});

function text(key: string, catalogue: { errors: unknown }): string {
  let node: unknown = catalogue.errors;
  for (const part of key.split(".")) node = (node as Record<string, unknown>)[part];
  return node as string;
}
