// The machine in front of the user is "this PC" on Windows, as Windows calls
// itself, where elsewhere the words say "this computer" (src/lib/platform.ts,
// `onThisMachine`). Every such text has its Windows twin beside it, in each
// language; in Russian Windows says «этот компьютер», so the twin is the same,
// and in Chinese 此电脑 as a name, 这台电脑 in a sentence (docs/i18n-glossary.md).

import { describe, expect, it } from "vitest";

import en from "./en.json";
import ru from "./ru.json";
import zh from "./zh-Hans.json";

/** The interface's code, where the texts are picked by key, and the core's, which picks the codes of errors. */
const SOURCES = Object.values(
  import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "/crates/*/src/**/*.rs"], { query: "?raw", import: "default", eager: true }),
) as string[];

type Catalogue = Record<string, unknown>;

/** Every text of a catalogue by its key. */
function texts(catalogue: Catalogue, prefix = ""): Map<string, string> {
  const found = new Map<string, string>();
  for (const [key, value] of Object.entries(catalogue)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") found.set(path, value);
    else for (const [inner, text] of texts(value as Catalogue, path)) found.set(inner, text);
  }
  return found;
}

const COMPUTER = /\b(?:this|This|the) [Cc]omputer\b/;

/** Words for a system of their own, beside those of the others: Windows has its own already. */
const PER_SYSTEM = new Set(["environments.groups.local.linux"]);

/** Where the Windows words of a key are: `…Windows` (before a plural's `_one`), `…Computer` as `…Pc`, a `computer` group as `pc`. */
function twins(path: string): string[] {
  const parts = path.split(".");
  const last = parts.at(-1) ?? "";
  const swap = (name: string) => [...parts.slice(0, -1), name].join(".");
  const [stem, plural] = last.split(/(?=_(?:zero|one|two|few|many|other)$)/);
  return [
    swap(`${stem}Windows${plural ?? ""}`),
    swap(last.replace(/Computer$/, "Pc")),
    parts.map((part) => (part === "computer" ? "pc" : part)).join("."),
  ].filter((twin) => twin !== path);
}

function asOnAPc(text: string): string {
  return text
    .replace(/\bthis computer\b/g, "this PC")
    .replace(/\bThis [Cc]omputer\b/g, "This PC")
    .replace(/\bthe computer\b/g, "the PC");
}

describe("a text naming this computer", () => {
  const english = texts(en);
  const russian = texts(ru);
  const chinese = texts(zh);
  /** Chinese keeps only the `_other` form of a plural. */
  const inChinese = (key: string) => chinese.get(key) ?? chinese.get(key.replace(/_(?:one|few|many)$/, "_other"));
  const named = [...english].filter(([path, text]) => COMPUTER.test(text) && !PER_SYSTEM.has(path));

  it("is found: the check below has something to check", () => {
    expect(named.length).toBeGreaterThan(20);
  });

  it.each(named.map(([path]) => path))("%s has a twin for Windows that says this PC", (path) => {
    const twin = twins(path).find((key) => english.has(key));
    expect(twin, `no Windows words beside ${path}`).toBeDefined();
    expect(english.get(twin!)).toBe(asOnAPc(english.get(path)!));
    expect(russian.get(twin!)).toBe(russian.get(path));
    expect([inChinese(path), "此电脑"]).toContain(inChinese(twin!));
  });

  it.each(named.map(([path]) => path))("%s has its Windows twin picked somewhere", (path) => {
    const twin = twins(path).find((key) => english.has(key))!;
    // A group of words picked by the name of the machine, as `forwards.place.${key}.here`.
    const group = twin.split(".").slice(0, -2).join(".");
    // An error's words are picked by the code the core gives it.
    const code = twin.startsWith("errors.") ? twin.slice("errors.".length) : null;
    // A plural is picked by its stem.
    const stem = twin.replace(/_(?:zero|one|two|few|many|other)$/, "");
    const used = SOURCES.some(
      (text) =>
        text.includes(`"${twin}"`) ||
        text.includes(`"${stem}"`) ||
        (code !== null && text.includes(`"${code}"`)) ||
        (group !== "" && text.includes(`\`${group}.\${`) && text.includes('windows: "pc"')),
    );
    expect(used, `${twin} is not used`).toBe(true);
  });
});
