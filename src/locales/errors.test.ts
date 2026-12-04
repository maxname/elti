// Every code the Rust side gives an error (sshterm_core::Error::describe and
// Error::coded, the shell's own refusals) has words in the catalogue, so that
// none falls back to English by mistake.

import { describe, expect, it } from "vitest";

import en from "./en.json";

const SOURCES = import.meta.glob(["/crates/*/src/**/*.rs", "/src-tauri/src/**/*.rs"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/**
 * Said in the library's or the server's own words, on purpose: "invalid" has
 * no code, the rest carry text that only the library or the server knows.
 */
const UNTRANSLATED = new Set(["invalid", "ssh.other", "io.other", "key", "sftp", "json"]);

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
      add(/=>\s*"([a-z]+\.[A-Za-z.]+)"/g, text);
    }
  }
  return found;
}

function has(key: string): boolean {
  let node: unknown = en.errors;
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
    for (const code of ["authFailed", "hostKeyChanged", "portInUse", "io.connectionRefused", "notFound.host", "cli.noHome"]) {
      expect(all.has(code), code).toBe(true);
    }
  });

  it("have words in the catalogue", () => {
    const missing = [...all].filter((code) => !UNTRANSLATED.has(code) && !has(code)).sort();
    expect(missing).toEqual([]);
  });
});
