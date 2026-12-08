// The settings the docs list, made from the app: the defaults from
// DEFAULT_SETTINGS (src/lib/api.ts, the same as the Rust defaults in
// crates/sshterm-core/src/settings.rs, which the app's tests hold together),
// the ranges from `normalised()` in settings.rs, and the words from the
// catalogues (src/locales). What is written here is only which words of the
// Settings window name each setting.

import { type Tree, text } from "./repo.ts";

export type Pane = "general" | "terminal" | "connections" | "vault";
export const PANES: readonly Pane[] = ["general", "terminal", "connections", "vault"];

/**
 * How the docs name one setting, in keys into the catalogue (`=…` for words
 * of their own). Several keys are the words around the control, as the
 * window has them: "Reconnect, up to … times".
 */
export interface SettingDoc {
  pane: Pane;
  /** The words beside the control. */
  label: string | readonly string[];
  /** The heading of its row in the window, when the control has words of its own. */
  row?: string;
  /** The words of each value, for a choice. */
  choices?: Record<string, string>;
  /** The unit of a number: a text with `{{count}}`, or words after it. */
  unit?: string;
  /** The words of an empty value, where empty means something: "Login shell". */
  blank?: string;
  /** A note under the control. */
  note?: string;
  /** Only on a Mac / only elsewhere. */
  only?: "mac" | "other";
  /** Not in the window any more: kept so that an old choice is carried over once. */
  retired?: true;
  /** Never in the window: set by hand in settings.json, for support; the page says so in words of its own. */
  hidden?: true;
}

/** Literal words rather than a key into the catalogue. */
const lit = (words: string) => `=${words}`;

/**
 * The settings in the order of the Settings window. A setting the app has and
 * this list has not is still listed, by its name, and the Docs check of a pull
 * request (`pnpm --dir site docs-check`) asks for words here.
 */
export const SETTING_DOCS: Record<string, SettingDoc> = {
  "general.appearance": {
    pane: "general",
    label: "settings.general.appearance",
    choices: { system: "settings.general.matchSystem", dark: "settings.general.dark", light: "settings.general.light" },
  },
  "general.language": {
    pane: "general",
    label: "settings.general.language",
    choices: { system: "settings.general.system", en: lit("English"), ru: lit("Русский"), "zh-Hans": lit("简体中文") },
    note: "settings.general.languageNote",
  },
  // A computer's: a phone follows the system's text size. The scales are those of src/lib/uiScale.ts.
  "general.uiScale": {
    pane: "general",
    label: "settings.general.uiScale",
    choices: { 90: lit("90 %"), 95: lit("95 %"), 100: lit("100 %"), 105: lit("105 %"), 110: lit("110 %"), 115: lit("115 %"), 120: lit("120 %"), 125: lit("125 %") },
  },
  "general.reopenTabs": {
    pane: "general",
    label: "settings.general.whenStarts",
    choices: { true: "settings.general.reopenTabs", false: "settings.general.showHosts" },
  },
  "general.openAtLogin": { pane: "general", label: "settings.general.openAtLogin" },
  // Environments chooses what new tabs open now (MAK-118); this carries an old choice over.
  "general.localShell": { pane: "general", label: "settings.general.newLocalTerminal", retired: true },
  "general.menuBar": { pane: "general", row: "settings.general.menuBar", label: "settings.general.showTunnels", only: "mac" },
  "general.keepRunning": { pane: "general", row: "settings.general.menuBar", label: "settings.general.keepRunning", note: "settings.general.keepRunningNote", only: "mac" },
  "general.askBeforeClosingTab": { pane: "general", row: "settings.general.closing", label: "settings.general.askBeforeClosingTab" },
  "general.askBeforeQuitting": { pane: "general", row: "settings.general.closing", label: "settings.general.askBeforeQuitting" },
  "general.checkUpdates": { pane: "general", row: "settings.general.updates", label: "settings.general.checkUpdates" },

  "terminal.font": { pane: "terminal", label: "settings.terminal.font" },
  "terminal.fontSize": { pane: "terminal", label: "settings.terminal.fontSize", unit: "settings.terminal.points" },
  "terminal.ligatures": { pane: "terminal", label: "settings.terminal.ligatures" },
  "terminal.colours": { pane: "terminal", label: "settings.terminal.colours" },
  "terminal.cursor": {
    pane: "terminal",
    row: "settings.terminal.cursor",
    label: "settings.terminal.cursorShape",
    choices: { block: "settings.terminal.block", bar: "settings.terminal.bar", underline: "settings.terminal.underline" },
  },
  "terminal.cursorBlink": { pane: "terminal", row: "settings.terminal.cursor", label: "settings.terminal.blink" },
  "terminal.scrollback": { pane: "terminal", row: "settings.terminal.scrollback", label: "settings.terminal.scrollbackLines", unit: "settings.terminal.linesPerSession" },
  "terminal.optionIsMeta": { pane: "terminal", row: "settings.terminal.keyboard", label: "settings.terminal.optionIsMeta", note: "settings.terminal.optionIsMetaNote", only: "mac" },
  "terminal.askBeforeMultilinePaste": {
    pane: "terminal",
    row: "settings.terminal.pasting",
    label: "settings.terminal.askBeforePaste",
    note: "settings.terminal.askBeforePasteNote",
  },
  "terminal.copyOnSelect": { pane: "terminal", row: "settings.terminal.selecting", label: "settings.terminal.copyOnSelect" },
  "terminal.renderer": { pane: "terminal", label: lit("Renderer"), hidden: true },
  "terminal.bell": { pane: "terminal", label: "settings.terminal.bell", choices: { flash: "settings.terminal.bellFlash", off: "settings.terminal.bellOff" } },
  "terminal.tabShows.folder": { pane: "terminal", row: "settings.terminal.tabName", label: "settings.terminal.tabFolder" },
  "terminal.tabShows.program": { pane: "terminal", row: "settings.terminal.tabName", label: "settings.terminal.tabProgram" },
  "terminal.tabShows.branch": { pane: "terminal", row: "settings.terminal.tabName", label: "settings.terminal.tabBranch" },
  "terminal.tabShows.environment": { pane: "terminal", row: "settings.terminal.tabName", label: "settings.terminal.tabEnvironment", note: "settings.terminal.tabNameNote" },
  "terminal.shellIntegration": {
    pane: "terminal",
    row: "settings.terminal.shellIntegration",
    label: "settings.terminal.shellIntegrationOn",
    note: "settings.terminal.shellIntegrationNote",
  },

  "connections.keepAlive": { pane: "connections", row: "settings.connections.keepAlive", label: ["settings.connections.keepAliveBefore", "settings.connections.keepAliveAfter"] },
  "connections.keepAliveSeconds": { pane: "connections", row: "settings.connections.keepAlive", label: "settings.connections.keepAliveSeconds", unit: "units.seconds" },
  "connections.keepAliveMax": { pane: "connections", row: "settings.connections.keepAlive", label: ["settings.connections.lostBefore", "settings.connections.lostAfter"] },
  "connections.reconnect": { pane: "connections", row: "settings.connections.whenLost", label: ["settings.connections.reconnectBefore", "settings.connections.reconnectAfter"] },
  "connections.reconnectAttempts": { pane: "connections", row: "settings.connections.whenLost", label: "settings.connections.reconnectAttempts" },
  "connections.connectTimeoutSeconds": {
    pane: "connections",
    row: "settings.connections.connecting",
    label: ["settings.connections.timeoutBefore", "settings.connections.timeoutAfter"],
    unit: "units.seconds",
  },
  "newHost.user": { pane: "connections", label: "settings.connections.newHostUser" },
  "newHost.port": { pane: "connections", label: "settings.connections.newHostPort" },
  "newHost.keyId": { pane: "connections", label: "settings.connections.key" },
  "connections.useAgent": { pane: "connections", row: "settings.connections.agent", label: "settings.connections.useAgentMac" },
  "connections.agentForwarding": {
    pane: "connections",
    label: "settings.connections.agentForwarding",
    choices: { perHost: "settings.connections.forwardingPerHost", never: "settings.connections.forwardingNever" },
  },
  "connections.newHostKey": {
    pane: "connections",
    label: "settings.connections.newHostKey",
    choices: { ask: "settings.connections.newKeyAsk", trust: "settings.connections.newKeyTrust", refuse: "settings.connections.newKeyRefuse" },
  },

  "vault.lockOnSleep": { pane: "vault", row: "settings.vault.lockTheVault", label: "settings.vault.onSleepMac" },
  "vault.lockWhenIdle": { pane: "vault", row: "settings.vault.lockTheVault", label: ["settings.vault.after", "settings.vault.withoutUse"] },
  "vault.idleMinutes": { pane: "vault", row: "settings.vault.lockTheVault", label: "settings.vault.idleTime", unit: "units.minutes" },
  "vault.touchId": { pane: "vault", row: "settings.vault.unlockIt", label: "settings.vault.withTouchId", only: "mac" },
  "vault.keepSessions": { pane: "vault", row: "settings.vault.whileLocked", label: "settings.vault.keepSessions" },
};

export type Value = string | number | boolean | null;
export type Defaults = Record<string, Value>;

/** The object literal of `export const <name> = { … };` in a TypeScript source. */
function objectLiteral(source: string, name: string): string {
  const start = new RegExp(`export const ${name}(?:\\s*:\\s*[\\w<>]+)?\\s*=\\s*\\{`).exec(source);
  if (!start) throw new Error(`${name} was not found`);
  const open = start.index + start[0].length - 1;
  let depth = 0;
  let quote: string | null = null;
  for (let at = open; at < source.length; at++) {
    const c = source[at];
    if (quote) {
      if (c === "\\") at++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return source.slice(open, at + 1);
  }
  throw new Error(`${name} does not end`);
}

/**
 * The defaults of `DEFAULT_SETTINGS` in src/lib/api.ts, by dotted path
 * ("terminal.fontSize"). The object must be a plain literal: names in it
 * would be a different source of truth.
 */
export function parseDefaults(apiTs: string): Defaults {
  const literal = objectLiteral(apiTs, "DEFAULT_SETTINGS");
  let object: Record<string, Record<string, Value | Record<string, Value>>>;
  try {
    // Our own source, and a literal of values only: a name in it fails here.
    object = new Function(`"use strict"; return (${literal});`)() as typeof object;
  } catch (error) {
    throw new Error(`DEFAULT_SETTINGS is read as a plain object literal of values, and this one could not be: ${error}`);
  }
  const out: Defaults = {};
  for (const [section, values] of Object.entries(object)) {
    for (const [key, value] of Object.entries(values)) {
      // A group of switches (what a tab's name shows) is one setting each.
      if (value !== null && typeof value === "object") {
        for (const [part, each] of Object.entries(value)) out[`${section}.${key}.${part}`] = each;
      } else out[`${section}.${key}`] = value;
    }
  }
  if (Object.keys(out).length === 0) throw new Error("DEFAULT_SETTINGS is empty");
  return out;
}

const camel = (snake: string) => snake.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** A number as Rust writes it in `normalised()`: `100_000`, `24 * 60`. */
function number(expression: string): number {
  const clean = expression.replace(/_/g, "").trim();
  if (!/^[\d\s*+]+$/.test(clean)) throw new Error(`Not a plain number: ${expression}`);
  return clean.split("+").reduce((sum, term) => sum + term.split("*").reduce((product, n) => product * Number(n), 1), 0);
}

export interface Range {
  min: number;
  max: number | null;
}

/** The range of each number, from `normalised()` in settings.rs: `.clamp(min, max)` and `.min(max)`. */
export function parseRanges(settingsRs: string): Record<string, Range> {
  const start = settingsRs.indexOf("fn normalised(");
  if (start < 0) throw new Error("normalised() was not found in settings.rs");
  const body = settingsRs.slice(start, settingsRs.indexOf("\n    }\n", start));
  const aliases = new Map<string, string>();
  for (const m of body.matchAll(/let (\w+) = &mut self\.(\w+);/g)) aliases.set(m[1], camel(m[2]));
  const out: Record<string, Range> = {};
  for (const m of body.matchAll(/(?:self\.)?(\w+)\.(\w+) = (?:self\.)?\w+\.\w+\.(clamp|min)\(([^;]*)\);/g)) {
    const [, owner, field, how, args] = m;
    const section = aliases.get(owner) ?? camel(owner);
    if (how === "clamp") {
      const [min, max] = args.split(/,(?![^(]*\))/);
      out[`${section}.${camel(field)}`] = { min: number(min), max: number(max) };
    } else {
      out[`${section}.${camel(field)}`] = { min: 0, max: number(args) };
    }
  }
  return out;
}

/** The values offered for a number, where the window offers a list: `IDLE_CHOICES` of src/lib/lock.ts. */
export function parsePresets(lockTs: string): Record<string, number[]> {
  const m = /export const IDLE_CHOICES\s*=\s*\[([^\]]*)\]/.exec(lockTs);
  if (!m) throw new Error("IDLE_CHOICES was not found in src/lib/lock.ts");
  return { "vault.idleMinutes": m[1].split(",").map((n) => number(n)) };
}

export interface Look {
  /** Faces by key: their names, and where they are offered (everywhere when absent). */
  fonts: Record<string, { label: string; os?: readonly string[] }>;
  /** Sets of colours by key: their names. */
  colours: Record<string, { label: string }>;
  /** The key of following the appearance. */
  matchAppearance: string;
  /** The sets it follows with. */
  matching: { dark: string; light: string };
}

export interface SettingRow {
  path: string;
  pane: Pane;
  /** The heading of its row in the window, when it differs from the label. */
  row: string | null;
  label: string;
  /** The values it takes: a choice or a range, in words. Null for a switch or free text. */
  values: string | null;
  /** On or off. */
  switch: boolean;
  /** The default, in words. */
  value: string;
  note: string | null;
  /** Not described in SETTING_DOCS: listed by its name. */
  undescribed: boolean;
}

export interface Words {
  on: string;
  off: string;
  empty: string;
  none: string;
  /** "A, B or C". */
  list: (items: string[]) => string;
  /** Between a name and what it means: ": ". */
  colon: string;
  upTo: (max: string) => string;
  between: (min: string, max: string) => string;
  /** A choice quoted, where a choice has a comma of its own. */
  quote: (words: string) => string;
  /** "Ember when dark, Paper when light". */
  matching: (dark: string, light: string) => string;
}

const joined = (items: string[], comma: string, or: string) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(comma)}${or}${items[items.length - 1]}`);

// Chinese puts a space between its own characters and Latin letters or digits, and none between two of its own.
const CJK = /[\u2e80-\u9fff\uff00-\uffef“”]/;
const spaced = (left: string, word: string, right: string) => `${left}${CJK.test(left.slice(-1)) ? "" : " "}${word}${CJK.test(right.charAt(0)) ? "" : " "}${right}`;

export const WORDS: Record<"en" | "ru" | "zh", Words> = {
  en: {
    on: "On",
    off: "Off",
    empty: "Empty",
    none: "None",
    list: (items) => joined(items, ", ", " or "),
    colon: ": ",
    upTo: (max) => `up to ${max}`,
    between: (min, max) => `${min} to ${max}`,
    quote: (words) => `“${words}”`,
    matching: (dark, light) => `${dark} when dark, ${light} when light`,
  },
  ru: {
    on: "Вкл.",
    off: "Выкл.",
    empty: "Пусто",
    none: "Нет",
    list: (items) => joined(items, ", ", " или "),
    colon: ": ",
    upTo: (max) => `до ${max}`,
    between: (min, max) => `от ${min} до ${max}`,
    quote: (words) => `«${words}»`,
    matching: (dark, light) => `${dark} в тёмном, ${light} в светлом`,
  },
  zh: {
    on: "开",
    off: "关",
    empty: "空",
    none: "无",
    list: (items) => (items.length < 2 ? items.join("") : spaced(items.slice(0, -1).join("、"), "或", items[items.length - 1])),
    colon: "：",
    upTo: (max) => `最多 ${max}`,
    between: (min, max) => spaced(min, "到", max),
    quote: (words) => `“${words}”`,
    matching: (dark, light) => `深色时为 ${dark}，浅色时为 ${light}`,
  },
};

function say(catalogue: Tree, key: string, count?: { n: number; lang: string; shown: string }): string {
  if (key.startsWith("=")) return key.slice(1);
  const found = text(catalogue, key, count);
  if (found !== null) return found;
  // Words the app no longer has: the page says the key, the Docs check names it.
  console.warn(`[docs] the catalogue has no ${key} (site/src/reference/settings.ts)`);
  return key;
}

/** "A, B or C"; with the choices quoted where one has a comma of its own. */
function list(items: string[], words: Words): string {
  const shown = items.some((item) => /,\s|[，、]/.test(item)) ? items.map(words.quote) : items;
  return words.list(shown);
}

export interface SettingsInput {
  defaults: Defaults;
  ranges: Record<string, Range>;
  catalogue: Tree;
  lang: "en" | "ru" | "zh";
  look: Look;
  /** The values offered for a number, where the window offers a list. */
  presets?: Record<string, readonly number[]>;
  /** The platform described. */
  mac: boolean;
  docs?: Record<string, SettingDoc>;
}

/** Every setting with its words, values and default, in the order of the window. */
export function settingRows({ defaults, ranges, catalogue, lang, look, presets = {}, mac, docs = SETTING_DOCS }: SettingsInput): SettingRow[] {
  const words = WORDS[lang];
  const format = (n: number) => n.toLocaleString({ en: "en-US", ru: "ru-RU", zh: "zh-CN" }[lang]);
  const os = mac ? "macos" : null;
  const rows: SettingRow[] = [];
  const described = Object.keys(docs).filter((path) => path in defaults);
  const undescribed = Object.keys(defaults).filter((path) => !(path in docs));

  for (const path of [...described, ...undescribed]) {
    const doc = docs[path];
    if (doc?.retired || doc?.hidden || (doc?.only && doc.only !== (mac ? "mac" : "other"))) continue;
    const value = defaults[path];
    const range = ranges[path];
    // A number with its unit: "30 s", "10,000 lines for each session", "13 pt".
    const withUnit = (n: number) => {
      const shown = format(n);
      if (!doc?.unit) return shown;
      const unit = say(catalogue, doc.unit, { n, lang, shown });
      return unit.includes(shown) ? unit : `${shown} ${unit}`;
    };
    let values: string | null = null;
    let shown: string;

    if (path === "terminal.font") {
      const offered = Object.entries(look.fonts).filter(([, font]) => !font.os || (os !== null && font.os.includes(os)));
      values = list(offered.map(([, font]) => font.label), words);
      shown = look.fonts[String(value)]?.label ?? String(value);
    } else if (path === "terminal.colours") {
      const match = say(catalogue, "settings.terminal.matchAppearance");
      values = list([match, ...Object.values(look.colours).map((c) => c.label)], words);
      shown =
        value === look.matchAppearance
          ? `${match}${words.colon}${words.matching(look.colours[look.matching.dark]?.label ?? look.matching.dark, look.colours[look.matching.light]?.label ?? look.matching.light)}`
          : (look.colours[String(value)]?.label ?? String(value));
    } else if (doc?.choices) {
      values = list(Object.values(doc.choices).map((key) => say(catalogue, key)), words);
      shown = say(catalogue, doc.choices[String(value)] ?? `=${value}`);
    } else if (typeof value === "boolean") {
      shown = value ? words.on : words.off;
    } else if (typeof value === "number") {
      if (presets[path]) values = list(presets[path].map(withUnit), words);
      else if (range) values = range.min === 0 && range.max !== null ? words.upTo(withUnit(range.max)) : words.between(withUnit(range.min), range.max === null ? "…" : withUnit(range.max));
      shown = withUnit(value);
    } else if (value === null) {
      shown = words.none;
    } else {
      shown = value === "" ? (doc?.blank ? say(catalogue, doc.blank) : words.empty) : String(value);
    }

    const label = doc ? (typeof doc.label === "string" ? [doc.label] : doc.label).map((key) => say(catalogue, key)).join(" … ") : path;
    const row = doc?.row ? say(catalogue, doc.row) : null;
    rows.push({
      path,
      pane: doc?.pane ?? (PANES.includes(path.split(".")[0] as Pane) ? (path.split(".")[0] as Pane) : "connections"),
      row: row && row !== label ? row : null,
      label,
      values,
      switch: typeof value === "boolean",
      value: shown,
      note: doc?.note ? say(catalogue, doc.note) : null,
      undescribed: !doc,
    });
  }
  return rows;
}

/** The keys into the catalogue a description uses. */
function keysOf(doc: SettingDoc): string[] {
  const keys = [...(typeof doc.label === "string" ? [doc.label] : doc.label), doc.row, doc.note, doc.unit, doc.blank, ...Object.values(doc.choices ?? {})];
  return keys.filter((key): key is string => !!key && !key.startsWith("="));
}

/**
 * What SETTING_DOCS lacks for this version of the app: settings it does not
 * describe, descriptions of settings that are gone, and words it names that
 * the catalogue (`has`) no longer has.
 */
export function settingGaps(
  defaults: Defaults,
  docs: Record<string, SettingDoc> = SETTING_DOCS,
  has: (key: string) => boolean = () => true,
): { undescribed: string[]; gone: string[]; missingWords: string[] } {
  return {
    undescribed: Object.keys(defaults).filter((path) => !(path in docs)),
    gone: Object.keys(docs).filter((path) => !(path in defaults)),
    missingWords: [...new Set(Object.values(docs).flatMap(keysOf))].filter((key) => !has(key)),
  };
}
