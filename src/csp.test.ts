// The Content Security Policy the Tauri shell puts on the page (R2-16), and
// the page's side of the bargain: it loads nothing the policy would refuse.
// The policy itself was checked in a browser against every screen; these
// tests keep it from being loosened, or outgrown, without anyone noticing.

import { describe, expect, it } from "vitest";

import tauriConf from "../src-tauri/tauri.conf.json";

type Policy = Record<string, string | string[]>;

const security = tauriConf.app.security as {
  csp: Policy | string | null;
  dangerousDisableAssetCspModification?: boolean | string[];
};

/** The policy as directive → sources, whichever form the config uses. */
function directives(csp: Policy | string | null): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (csp === null) return map;
  const entries: [string, string | string[]][] =
    typeof csp === "string"
      ? csp
          .split(";")
          .map((part) => part.trim().split(/\s+/))
          .filter((words) => words[0])
          .map(([name, ...sources]) => [name, sources])
      : Object.entries(csp);
  for (const [name, sources] of entries) {
    map.set(name, (Array.isArray(sources) ? sources : sources.split(/\s+/)).filter(Boolean));
  }
  return map;
}

const policy = directives(security.csp);
/** What a fetch of this kind may load: its own directive, or default-src. */
const sources = (name: string) => policy.get(name) ?? policy.get("default-src") ?? [];

// Sources of the app, without the tests (which name forbidden things on purpose).
const code = import.meta.glob<string>(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});
// Vitest hands CSS over empty even as ?raw, so stylesheets are read from disk.
// node:fs is imported by a computed name: the app's types know no Node.
const { readFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
  readFileSync: (path: URL, encoding: "utf8") => string;
};
const styles = Object.fromEntries(
  Object.keys(import.meta.glob("./**/*.css")).map((file) => [file, readFileSync(new URL(file, import.meta.url), "utf8")]),
);

describe("content security policy", () => {
  it("is set", () => {
    expect(security.csp).not.toBeNull();
    expect(policy.get("default-src")).toEqual(["'self'"]);
  });

  it("runs only the app's own scripts: no inline script, no eval", () => {
    expect(sources("script-src")).toEqual(["'self'"]);
    for (const [name, list] of policy) {
      if (name.startsWith("script-src") || name === "default-src") {
        expect(list, name).not.toContain("'unsafe-inline'");
        expect(list, name).not.toContain("'unsafe-eval'");
        expect(list, name).not.toContain("'wasm-unsafe-eval'");
      }
    }
  });

  it("lets the page reach the Rust side and nothing else", () => {
    // ipc: is the IPC scheme on macOS and Linux, http://ipc.localhost on Windows.
    // Without them invoke() still works, but falls back to postMessage with an
    // error in the console.
    expect(sources("connect-src")).toEqual(["'self'", "ipc:", "http://ipc.localhost"]);
  });

  it("allows no remote origin, wildcard or whole scheme anywhere", () => {
    const loose = /^(\*|https?:|wss?:|blob:|filesystem:)$|\*|^https?:\/\/(?!ipc\.localhost$)/;
    for (const [name, list] of policy) {
      for (const source of list) expect(loose.test(source), `${name} ${source}`).toBe(false);
    }
  });

  it("shuts what the app never uses", () => {
    for (const name of ["object-src", "base-uri", "form-action", "frame-src", "worker-src", "media-src"]) {
      expect(policy.get(name), name).toEqual(["'none'"]);
    }
  });

  it("allows inline styles, which xterm needs, and keeps Tauri from voiding that with a nonce", () => {
    // xterm writes <style> elements and style attributes. A nonce or hash in
    // style-src makes the browser ignore 'unsafe-inline', so Tauri must not add one.
    expect(sources("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(security.dangerousDisableAssetCspModification).toEqual(["style-src"]);
  });

  it("allows data: only where the build needs it", () => {
    // The check mark in styles.css is a data: SVG; Vite inlines the smallest
    // JetBrains Mono subset (cyrillic-ext, 2 kB) as a data: font.
    expect(sources("img-src")).toEqual(["'self'", "data:"]);
    expect(sources("font-src")).toEqual(["'self'", "data:"]);
    for (const [name, list] of policy) {
      if (list.includes("data:")) expect(["img-src", "font-src"], name).toContain(name);
    }
  });
});

describe("the page under that policy", () => {
  it("finds the sources to check", () => {
    expect(Object.keys(code).length).toBeGreaterThan(10);
    expect(styles["./styles.css"]).toContain("sand.png");
  });

  it("loads stylesheet images and fonts only from the app or data:", () => {
    for (const [file, text] of Object.entries(styles)) {
      for (const [, url] of text.matchAll(/url\(\s*["']?([^"')]+)/g)) {
        expect(/^(data:|\.{0,2}\/|[\w-]+\/)/.test(url) && !/^\/\//.test(url), `${file}: ${url}`).toBe(true);
      }
      expect(text, file).not.toMatch(/@import\s+(url\()?["']?(https?:)?\/\//);
    }
  });

  it("uses nothing the policy refuses: eval, workers, sockets, frames, remote fetches", () => {
    const refused: [RegExp, string][] = [
      [/\beval\s*\(/, "eval"],
      [/\bnew\s+Function\s*\(/, "new Function"],
      [/\bnew\s+(Shared)?Worker\s*\(/, "a worker"],
      [/\bnew\s+WebSocket\s*\(/, "a WebSocket"],
      [/\bnew\s+EventSource\s*\(/, "an EventSource"],
      [/<iframe\b/, "a frame"],
      [/\bfetch\s*\(\s*["'`]https?:/, "a remote fetch"],
      [/\bsetTimeout\s*\(\s*["'`]/, "setTimeout with a string"],
    ];
    for (const [file, text] of Object.entries(code)) {
      for (const [pattern, what] of refused) expect(pattern.test(text), `${file} uses ${what}`).toBe(false);
    }
  });
});
