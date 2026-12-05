// The error messages the docs list: every code of `errors` in the app's
// catalogues (src/locales), in English, Russian and Simplified Chinese, with the actions the
// app offers beside each (REMEDIES of src/lib/errors.ts).

import { type Tree, flatten, text } from "./repo.ts";

export interface ErrorEntry {
  /** `timeout`, `ssh.kex`. */
  code: string;
  /** The family it belongs to (`ssh`), or "" for a code of its own. */
  family: string;
  en: string;
  ru: string;
  zh: string;
  /** Keys of `errorActions`: what the app offers beside it. */
  actions: string[];
}

/** REMEDIES of src/lib/errors.ts, by code (`family.*` for a whole family). */
export function parseRemedies(errorsTs: string): Record<string, string[]> {
  const start = errorsTs.indexOf("export const REMEDIES");
  if (start < 0) throw new Error("REMEDIES was not found in src/lib/errors.ts");
  const body = errorsTs.slice(errorsTs.indexOf("{", start) + 1, errorsTs.indexOf("\n};", start));
  const out: Record<string, string[]> = {};
  for (const m of body.matchAll(/^\s*"?([\w.*]+)"?\s*:\s*\[([^\]]*)\]/gm)) {
    out[m[1]] = [...m[2].matchAll(/"(\w+)"/g)].map((a) => a[1]);
  }
  if (Object.keys(out).length === 0) throw new Error("REMEDIES is empty");
  return out;
}

/** As `remedyOf` in src/lib/errors.ts: its own entry, or its family's; an undecided code is worth trying again. */
function remedyOf(remedies: Record<string, string[]>, code: string): string[] {
  if (code in remedies) return remedies[code];
  const dot = code.indexOf(".");
  return (dot > 0 ? remedies[`${code.slice(0, dot)}.*`] : undefined) ?? ["tryAgain"];
}

/** Every error code, in the order of the catalogue, with its words in each language (English where one has none). */
export function errorEntries(en: Tree, ru: Tree, remedies: Record<string, string[]>, zh: Tree = en): ErrorEntry[] {
  const english = en.errors;
  if (typeof english !== "object") throw new Error("The catalogue has no errors");
  const seen = new Set<string>();
  const out: ErrorEntry[] = [];
  for (const key of flatten(english).keys()) {
    // Plural forms are one code.
    const code = key.replace(/_(zero|one|two|few|many|other)$/, "");
    if (seen.has(code)) continue;
    seen.add(code);
    const dot = code.indexOf(".");
    out.push({
      code,
      family: dot > 0 ? code.slice(0, dot) : "",
      en: text(en, `errors.${code}`) ?? "",
      ru: text(ru, `errors.${code}`) ?? text(en, `errors.${code}`) ?? "",
      zh: text(zh, `errors.${code}`) ?? text(en, `errors.${code}`) ?? "",
      actions: remedyOf(remedies, code),
    });
  }
  return out;
}

/** The entries by family, families in the order they first appear, codes of their own first. */
export function byFamily(entries: ErrorEntry[]): [family: string, entries: ErrorEntry[]][] {
  const groups = new Map<string, ErrorEntry[]>([["", []]]);
  for (const entry of entries) {
    if (!groups.has(entry.family)) groups.set(entry.family, []);
    groups.get(entry.family)!.push(entry);
  }
  return [...groups].filter(([, list]) => list.length > 0);
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

/** A message as HTML: its values (`{{host}}`) as <var>, the rest escaped. */
export function messageHtml(message: string): string {
  return message
    .replace(/[&<>"]/g, (c) => ESCAPES[c])
    .replace(/\{\{\s*(\w+)[^}]*\}\}/g, (_, name: string) => `<var>${name}</var>`);
}
