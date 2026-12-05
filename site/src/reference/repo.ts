// Where the app's sources are, for the parts of the docs made from them.
// The site is built from site/ (CI, Cloudflare Pages) and its scripts run
// from site/ or the root: look up from the working directory for the
// repository, whose root has src/locales and site/ side by side.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The files the generated parts of the docs are made from, by what they hold. */
export const SOURCES = {
  en: "src/locales/en.json",
  ru: "src/locales/ru.json",
  zh: "src/locales/zh-Hans.json",
  api: "src/lib/api.ts",
  errors: "src/lib/errors.ts",
  lock: "src/lib/lock.ts",
  shortcuts: "src/lib/shortcuts.ts",
  settings: "crates/sshterm-core/src/settings.rs",
  cli: "crates/elti-cli/src/main.rs",
  mcp: "crates/elti-cli/src/mcp.rs",
  menu: "src-tauri/src/menu.rs",
} as const;

export type SourceName = keyof typeof SOURCES;

let found: string | null = null;

/** The root of the repository. */
export function repoRoot(): string {
  if (found) return found;
  let dir = resolve(process.cwd());
  for (;;) {
    if (existsSync(join(dir, SOURCES.en)) && existsSync(join(dir, "site"))) return (found = dir);
    const up = dirname(dir);
    if (up === dir) throw new Error(`The app's sources were not found above ${process.cwd()}: the docs are built from a checkout of the whole repository.`);
    dir = up;
  }
}

/** A source file of the app, as text. */
export function readSource(name: SourceName): string {
  return readFileSync(join(repoRoot(), SOURCES[name]), "utf8");
}

/** A catalogue of the app (src/locales), parsed. */
export function readCatalogue(lang: "en" | "ru" | "zh"): Tree {
  return JSON.parse(readSource(lang)) as Tree;
}

export type Tree = { [key: string]: string | Tree };

/**
 * The text at a dotted key, or null. A plural takes the form `count` needs
 * in `lang` (its `_other` form without a count), with `{{count}}` put in.
 */
export function text(tree: Tree, key: string, count?: { n: number; lang: string; shown: string }): string | null {
  let node: string | Tree | undefined = tree;
  const parts = key.split(".");
  for (const [at, part] of parts.entries()) {
    if (typeof node !== "object") return null;
    const last = at === parts.length - 1;
    const form = last && count ? new Intl.PluralRules(count.lang).select(count.n) : "other";
    node = node[part] ?? (last ? (node[`${part}_${form}`] ?? node[`${part}_other`]) : undefined);
  }
  if (typeof node !== "string") return null;
  return count ? node.replace(/\{\{\s*count\s*\}\}/g, count.shown) : node;
}

/** Every text by its full key ("hosts.count_one"). */
export function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}
