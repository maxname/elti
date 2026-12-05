// The generated parts of the docs as the site's build reads them: from the
// app's sources in this checkout, parsed once per build.

import { MATCHING, MATCH_APPEARANCE, TERMINAL_COLOURS, TERMINAL_FONTS } from "../../../src/lib/terminalLook.ts";
import { type Cli, type McpTool, parseCli, parseMcp } from "./cli.ts";
import { type ErrorEntry, errorEntries, parseRemedies } from "./errors.ts";
import { type Tree, readCatalogue, readSource } from "./repo.ts";
import { type Defaults, type Range, type SettingRow, parseDefaults, parsePresets, parseRanges, settingRows } from "./settings.ts";
import { type ShortcutGroupRows, shortcutGroups } from "./shortcuts.ts";

/** The languages of the site: Chinese is Simplified, its catalogue src/locales/zh-Hans.json. */
export type Lang = "en" | "ru" | "zh";

const once = <T>(make: () => T) => {
  let value: T | undefined;
  return () => (value ??= make());
};

export const catalogue = (() => {
  const all = once(() => ({ en: readCatalogue("en"), ru: readCatalogue("ru"), zh: readCatalogue("zh") }));
  return (lang: Lang): Tree => all()[lang];
})();

const settingsSources = once(() => ({
  defaults: parseDefaults(readSource("api")) as Defaults,
  ranges: parseRanges(readSource("settings")) as Record<string, Range>,
  presets: parsePresets(readSource("lock")),
}));

export const LOOK = { fonts: TERMINAL_FONTS, colours: TERMINAL_COLOURS, matchAppearance: MATCH_APPEARANCE, matching: MATCHING };

/** The settings as the Mac app has them. */
export function settings(lang: Lang): SettingRow[] {
  const rows = settingRows({ ...settingsSources(), catalogue: catalogue(lang), lang, look: LOOK, mac: true });
  for (const row of rows) if (row.undescribed) console.warn(`[docs] the setting ${row.path} has no words in site/src/reference/settings.ts (SETTING_DOCS)`);
  return rows;
}

export const cli = once((): Cli => parseCli(readSource("cli")));
export const mcp = once((): McpTool[] => parseMcp(readSource("mcp")));
export const errors = once((): ErrorEntry[] => errorEntries(catalogue("en"), catalogue("ru"), parseRemedies(readSource("errors")), catalogue("zh")));

/** The shortcuts of the desktop app for the selected platform. */
export function shortcuts(lang: Lang, mac: boolean): ShortcutGroupRows[] {
  return shortcutGroups(catalogue(lang), mac);
}
