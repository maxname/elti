// The interface's words, in English, Russian and Simplified Chinese
// (src/locales). The language is
// the one Settings › General names, or for "System" the first of the system's
// preferred languages the app speaks. The Rust shell reads the same files for
// the menus (src-tauri/src/i18n.rs) and resolves "System" the same way.

import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import en from "../locales/en.json";
import ru from "../locales/ru.json";
import zhHans from "../locales/zh-Hans.json";

export type Language = "en" | "ru" | "zh-Hans";
export type LanguageSetting = "system" | Language;

export const LANGUAGES: readonly Language[] = ["en", "ru", "zh-Hans"];

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: typeof en };
  }
}

/**
 * The language to speak: the one chosen, or for "system" the first of the
 * preferred languages (BCP 47 tags, most wanted first) the app is written in;
 * English when there is none.
 */
export function resolveLanguage(setting: LanguageSetting, preferred: readonly string[]): Language {
  if (setting !== "system") return setting;
  for (const tag of preferred) {
    const found = spoken(tag);
    if (found) return found;
  }
  return "en";
}

/**
 * The language the app speaks for one BCP 47 tag, if any. Chinese is
 * Simplified for "zh" alone, the Hans script and the mainland, Singapore and
 * Malaysia; Hant, Taiwan, Hong Kong and Macau write Traditional, which the app
 * does not, so such a tag is passed over (as the core does, settings.rs).
 * Any other Chinese tag (another region, or "zh-Latn", pinyin) gets Simplified.
 */
function spoken(tag: string): Language | undefined {
  const [primary, ...rest] = tag.toLowerCase().split(/[-_.@]/);
  if (primary === "zh") {
    for (const part of rest) {
      if (["hans", "cn", "sg", "my"].includes(part)) return "zh-Hans";
      if (["hant", "tw", "hk", "mo"].includes(part)) return undefined;
    }
    return "zh-Hans";
  }
  return LANGUAGES.find((language) => language === primary);
}

const LOCALES: Record<Language, string> = { en: "en-GB", ru: "ru-RU", "zh-Hans": "zh-CN" };

/**
 * The locale dates and numbers are written in. English is British English, as
 * the interface is: the day before the month, a 24-hour clock. Chinese is the
 * mainland's: "2026年9月14日", "10,000".
 */
export function localeOf(language: Language): string {
  return LOCALES[language];
}

// Until the core says otherwise, the web view's idea of the system language.
let systemLanguages: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages;
let setting: LanguageSetting = "system";

export const i18n = i18next.createInstance();

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ru: { translation: ru }, "zh-Hans": { translation: zhHans } },
  lng: resolveLanguage(setting, systemLanguages),
  fallbackLng: "en",
  supportedLngs: [...LANGUAGES],
  // React escapes what it renders; i18next escaping it again would show entities.
  interpolation: { escapeValue: false },
  initAsync: false,
});

export const t = i18n.t.bind(i18n);

/** The language spoken now. */
export function language(): Language {
  return LANGUAGES.find((language) => language === i18n.language) ?? "en";
}

/** The locale of the language spoken now, for `Intl`. */
export function locale(): string {
  return localeOf(language());
}

/** How a language joins the pieces of its texts. */
interface Punctuation {
  /** Between the parts of one sentence: ", "; in Chinese "，". */
  comma: string;
  /** Between names in a row: ", "; in Chinese the enumeration comma "、". */
  enumeration: string;
  /** At the end of a sentence: "."; in Chinese "。". */
  stop: string;
  /** Between two sentences: a space; in Chinese nothing. */
  gap: string;
}

const LATIN: Punctuation = { comma: ", ", enumeration: ", ", stop: ".", gap: " " };
const PUNCTUATION: Record<Language, Punctuation> = {
  en: LATIN,
  ru: LATIN,
  "zh-Hans": { comma: "，", enumeration: "、", stop: "。", gap: "" },
};

/** A piece of text; an empty one, or none, is left out. */
type Piece = string | null | undefined | false;

/** The punctuation of the language spoken now. */
export function punctuation(): Punctuation {
  return PUNCTUATION[language()];
}

/** Parts of one sentence: "1 running, 2 failed"; in Chinese "1 条运行中，2 条失败". */
export function clauses(parts: readonly Piece[]): string {
  return parts.filter(Boolean).join(punctuation().comma);
}

/** Names one after another: "web-01, web-02"; in Chinese "web-01、web-02". */
export function enumerate(names: readonly Piece[]): string {
  return names.filter(Boolean).join(punctuation().enumeration);
}

/** A text as a sentence of its own: with a full stop, unless it ends with one already. */
export function sentence(text: string): string {
  const trimmed = text.trim();
  return !trimmed || /[.!?…:。！？：]$/.test(trimmed) ? trimmed : trimmed + punctuation().stop;
}

/** Sentences one after another, the empty ones left out. */
export function sentences(...texts: readonly Piece[]): string {
  return texts.filter(Boolean).join(punctuation().gap);
}

function apply() {
  const next = resolveLanguage(setting, systemLanguages);
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (i18n.language !== next) void i18n.changeLanguage(next);
}

/** The system's preferred languages, as the core read them (the web view's may differ on a Mac). */
export function setSystemLanguages(languages: readonly string[]) {
  if (languages.length === 0) return;
  systemLanguages = languages;
  apply();
}

/** Speaks the language the settings name, from now on. */
export function applyLanguageSetting(next: LanguageSetting) {
  setting = next;
  apply();
}
