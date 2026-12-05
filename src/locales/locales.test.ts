// The catalogues must say the same things: the same keys, every plural form
// each language needs, and the same values put into each text. The Rust
// shell reads these files too (src-tauri/src/i18n.rs).

import { describe, expect, it } from "vitest";

import en from "./en.json";
import ru from "./ru.json";
import zhHans from "./zh-Hans.json";

type Tree = { [key: string]: string | Tree };

const CATALOGUES: Record<string, Tree> = { en, ru, "zh-Hans": zhHans };
/** The languages translated from English. */
const TRANSLATIONS = Object.keys(CATALOGUES).filter((language) => language !== "en");
const PLURAL = /_(zero|one|two|few|many|other)$/;

/** Every text by its full key ("hosts.count_one"). */
function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

interface Entry {
  /** The plural forms present, or null for a plain text. */
  forms: Set<string> | null;
  values: Set<string>;
  tags: Set<string>;
}

/** The keys as code uses them, without plural suffixes, with what each text takes. */
function entries(tree: Tree): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const [key, text] of flatten(tree)) {
    const plural = PLURAL.exec(key);
    const base = plural ? key.slice(0, plural.index) : key;
    const entry = out.get(base) ?? { forms: plural ? new Set<string>() : null, values: new Set<string>(), tags: new Set<string>() };
    if (plural) {
      if (!entry.forms) throw new Error(`${key}: a plain text and plural forms share the key`);
      entry.forms.add(plural[1]);
    } else if (entry.forms) {
      throw new Error(`${key}: a plain text and plural forms share the key`);
    }
    for (const match of text.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}/g)) entry.values.add(match[1]);
    for (const match of text.matchAll(/<(\w+)\s*\/?>/g)) entry.tags.add(match[1]);
    out.set(base, entry);
  }
  return out;
}

const sorted = (set: Iterable<string>) => [...set].sort();

describe("the catalogues", () => {
  const all = Object.fromEntries(Object.entries(CATALOGUES).map(([language, tree]) => [language, entries(tree)]));

  it("have the same keys", () => {
    for (const language of TRANSLATIONS) expect({ language, keys: sorted(all[language].keys()) }).toEqual({ language, keys: sorted(all.en.keys()) });
  });

  // `detail` is a library's or the system's own English words about an error
  // (errors.*): a translation may say the same in its own words without it.
  const OPTIONAL = new Set(["detail"]);

  it("put the same values and tags into each text", () => {
    const needed = (values: Set<string>) => sorted([...values].filter((value) => !OPTIONAL.has(value)));
    for (const language of TRANSLATIONS) {
      for (const [key, entry] of all.en) {
        const other = all[language].get(key);
        if (!other) continue;
        expect({ language, key, values: needed(other.values) }).toEqual({ language, key, values: needed(entry.values) });
        for (const value of other.values) expect({ language, key, value, known: entry.values.has(value) }).toEqual({ language, key, value, known: true });
        expect({ language, key, tags: sorted(other.tags) }).toEqual({ language, key, tags: sorted(entry.tags) });
      }
    }
  });

  it("have every plural form each language needs", () => {
    for (const [language, map] of Object.entries(all)) {
      const needed = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
      for (const [key, entry] of map) {
        const other = all[language === "en" ? "ru" : "en"].get(key);
        // A text with forms in one language has them in every other: code passes `count` to all.
        expect({ key, plural: entry.forms !== null }).toEqual({ key, plural: other ? other.forms !== null : entry.forms !== null });
        if (!entry.forms) continue;
        for (const form of needed) {
          // "other" in Russian is for fractions, which no count here is; it is there all the same.
          expect({ key, language, has: entry.forms.has(form) }).toEqual({ key, language, has: true });
        }
        // And no more: a form the language does not have is never shown (Chinese has only "other").
        for (const form of entry.forms) expect({ key, language, form, used: needed.includes(form as Intl.LDMLPluralRule) }).toEqual({ key, language, form, used: true });
      }
    }
  });

  it("write Chinese with Chinese punctuation", () => {
    for (const [key, text] of flatten(zhHans)) {
      // A full stop, comma or question mark after Chinese is the full-width one.
      expect({ key, halfWidth: /\p{Script=Han}[,?!;]/u.test(text) }).toEqual({ key, halfWidth: false });
      // No straight quotes around words: “” as in the rest of the text.
      expect({ key, straight: /"/.test(text) }).toEqual({ key, straight: false });
    }
  });

  it("leave no text empty", () => {
    for (const [language, tree] of Object.entries(CATALOGUES)) {
      for (const [key, text] of flatten(tree)) expect({ language, key, empty: text.trim() === "" }).toEqual({ language, key, empty: false });
    }
  });
});
