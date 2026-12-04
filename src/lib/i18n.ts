// The interface's words, in English and Russian (src/locales). The language is
// the one Settings › General names, or for "System" the first of the system's
// preferred languages the app speaks. The Rust shell reads the same files for
// the menus (src-tauri/src/i18n.rs) and resolves "System" the same way.

import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import en from "../locales/en.json";
import ru from "../locales/ru.json";

export type Language = "en" | "ru";
export type LanguageSetting = "system" | Language;

export const LANGUAGES: readonly Language[] = ["en", "ru"];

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
    const primary = tag.split(/[-_]/)[0].toLowerCase();
    const found = LANGUAGES.find((language) => language === primary);
    if (found) return found;
  }
  return "en";
}

/**
 * The locale dates and numbers are written in. English is British English, as
 * the interface is: the day before the month, a 24-hour clock.
 */
export function localeOf(language: Language): string {
  return language === "ru" ? "ru-RU" : "en-GB";
}

// Until the core says otherwise, the web view's idea of the system language.
let systemLanguages: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages;
let setting: LanguageSetting = "system";

export const i18n = i18next.createInstance();

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ru: { translation: ru } },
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
  return i18n.language === "ru" ? "ru" : "en";
}

/** The locale of the language spoken now, for `Intl`. */
export function locale(): string {
  return localeOf(language());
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
