import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Look, parseDefaults, parsePresets, parseRanges, settingGaps, settingRows } from "../src/reference/settings.ts";
import { fixture } from "./helpers.ts";

const look: Look = {
  fonts: { "jetbrains-mono": { label: "JetBrains Mono" }, menlo: { label: "Menlo", os: ["macos"] }, consolas: { label: "Consolas", os: ["windows"] } },
  colours: { ember: { label: "Ember" }, paper: { label: "Paper" } },
  matchAppearance: "match",
  matching: { dark: "ember", light: "paper" },
};

const catalogue = {
  settings: {
    general: { language: "Language", languageNote: "Takes effect when Elti is opened again.", system: "System", menuBar: "Menu bar", showTunnels: "Show the tunnels in the menu bar" },
    terminal: { font: "Font", fontSize: "Font size", points: "pt", colours: "Colours", matchAppearance: "Match Appearance", scrollbackLines: "Lines of scrollback", linesPerSession_one: "line for each session", linesPerSession_other: "lines for each session" },
    connections: { keepAliveBefore: "Ask every", keepAliveAfter_one: "second", keepAliveAfter_other: "seconds", keepAliveSeconds: "Seconds between keep-alives" },
    vault: { idleTime: "Time without use" },
  },
  units: { seconds: "{{count}} s", minutes: "{{count}} min" },
};

describe("the defaults", () => {
  it("are read from DEFAULT_SETTINGS by dotted path", () => {
    assert.deepEqual(parseDefaults(fixture("change/base/src/lib/api.ts")), {
      "general.language": "system",
      "terminal.fontSize": 13,
      "terminal.scrollback": 10000,
      "connections.keepAlive": true,
    });
  });

  it("refuse an object that names something instead of holding a value", () => {
    assert.throws(() => parseDefaults(`export const DEFAULT_SETTINGS: Settings = { terminal: { colours: MATCH } };`), /plain object literal/);
  });

  it("refuse a source without them", () => {
    assert.throws(() => parseDefaults("export const OTHER = {};"), /DEFAULT_SETTINGS was not found/);
  });
});

describe("the ranges", () => {
  it("are read from normalised(): clamp and min, through aliases and from self", () => {
    const rs = `
    pub fn normalised(mut self) -> Self {
        let t = &mut self.terminal;
        t.font_size = t.font_size.clamp(9, 28);
        t.scrollback = t.scrollback.min(100_000);
        self.vault.idle_minutes = self.vault.idle_minutes.clamp(1, 24 * 60);
        self
    }
`;
    assert.deepEqual(parseRanges(rs), {
      "terminal.fontSize": { min: 9, max: 28 },
      "terminal.scrollback": { min: 0, max: 100000 },
      "vault.idleMinutes": { min: 1, max: 1440 },
    });
  });

  it("and the presets from IDLE_CHOICES", () => {
    assert.deepEqual(parsePresets("export const IDLE_CHOICES = [1, 5, 15];"), { "vault.idleMinutes": [1, 5, 15] });
  });
});

describe("the rows", () => {
  const defaults = { "general.language": "system", "general.menuBar": true, "terminal.font": "jetbrains-mono", "terminal.fontSize": 13, "terminal.colours": "match", "terminal.scrollback": 10000, "connections.keepAlive": true, "connections.keepAliveSeconds": 30, "terminal.sparkles": false };
  const ranges = { "terminal.fontSize": { min: 9, max: 28 }, "terminal.scrollback": { min: 0, max: 100000 }, "connections.keepAliveSeconds": { min: 5, max: 600 } };
  const rows = settingRows({ defaults, ranges, catalogue, lang: "en", look, mac: true });
  const row = (path: string) => rows.find((r) => r.path === path)!;

  it("name each setting with the window's words, values and default", () => {
    assert.deepEqual(row("general.language"), { path: "general.language", pane: "general", row: null, label: "Language", values: "System, English, Русский or 简体中文", switch: false, value: "System", note: "Takes effect when Elti is opened again.", undescribed: false });
    assert.equal(row("general.menuBar").row, "Menu bar");
    assert.equal(row("general.menuBar").value, "On");
    assert.equal(row("terminal.fontSize").values, "9 pt to 28 pt");
    assert.equal(row("terminal.fontSize").value, "13 pt");
    assert.equal(row("terminal.scrollback").values, "up to 100,000 lines for each session");
    assert.equal(row("connections.keepAliveSeconds").value, "30 s");
    assert.equal(row("connections.keepAlive").label, "Ask every … seconds");
  });

  it("offer the faces of the platform described, and say what Match Appearance follows", () => {
    assert.equal(row("terminal.font").values, "JetBrains Mono or Menlo");
    assert.equal(row("terminal.colours").values, "Match Appearance, Ember or Paper");
    assert.equal(row("terminal.colours").value, "Match Appearance: Ember when dark, Paper when light");
  });

  it("keep a setting without words, by its name, at the end", () => {
    assert.equal(rows.at(-1)!.path, "terminal.sparkles");
    assert.equal(rows.at(-1)!.undescribed, true);
    assert.equal(rows.at(-1)!.label, "terminal.sparkles");
  });

  it("leave out what only another platform has", () => {
    const other = settingRows({ defaults, ranges, catalogue, lang: "en", look, mac: false });
    assert.equal(other.some((r) => r.path === "general.menuBar"), false);
    assert.equal(other.find((r) => r.path === "terminal.font")!.values, "JetBrains Mono");
  });

  it("speak Russian with the Russian catalogue's plural forms", () => {
    const ru = { ...catalogue, terminal: undefined, units: { seconds: "{{count}} с" }, settings: { ...catalogue.settings, connections: { ...catalogue.settings.connections, keepAliveSeconds: "Секунд" } } };
    const [r] = settingRows({ defaults: { "connections.keepAliveSeconds": 30 }, ranges, catalogue: ru as never, lang: "ru", look, mac: true });
    assert.equal(r.values, "от 5 с до 600 с");
  });

  it("speak Chinese: a list with the enumeration comma, one plural form, quotes where a choice has a comma", () => {
    const zh = { ...catalogue, units: { seconds_other: "{{count}} 秒" }, settings: { ...catalogue.settings, connections: { ...catalogue.settings.connections, keepAliveSeconds: "秒数" } } };
    const docs = {
      "connections.keepAliveSeconds": { pane: "connections", label: "settings.connections.keepAliveSeconds", unit: "units.seconds" },
      "terminal.cursor": { pane: "terminal", label: "=光标形状", choices: { block: "=方块", bar: "=竖线", underline: "=下划线" } },
      "connections.agentForwarding": { pane: "connections", label: "=代理转发", choices: { perHost: "=关闭，除非主机单独开启", never: "=对所有主机关闭" } },
      "terminal.blink": { pane: "terminal", label: "=闪烁" },
    } as const;
    const [seconds, cursor, forwarding, blink] = settingRows({
      defaults: { "connections.keepAliveSeconds": 30, "terminal.cursor": "block", "connections.agentForwarding": "perHost", "terminal.blink": false },
      ranges,
      catalogue: zh as never,
      lang: "zh",
      look,
      mac: true,
      docs,
    });
    assert.deepEqual([seconds.values, seconds.value], ["5 秒到 600 秒", "30 秒"]);
    assert.equal(cursor.values, "方块、竖线或下划线");
    assert.equal(forwarding.values, "“关闭，除非主机单独开启”或“对所有主机关闭”");
    assert.equal(blink.value, "关");
  });

  it("word a switch shown as a choice, an empty value that means something, and choices with commas", () => {
    const docs = {
      "general.reopenTabs": { pane: "general", label: "=When Elti starts", choices: { true: "=Reopen the tabs", false: "=Show the hosts" } },
      "general.localShell": { pane: "general", label: "=New local terminal", blank: "=Login shell" },
      "connections.agentForwarding": { pane: "connections", label: "=Agent forwarding", choices: { perHost: "=Off, unless a host turns it on", never: "=Off for every host" } },
    } as const;
    const [tabs, shell, forwarding] = settingRows({
      defaults: { "general.reopenTabs": false, "general.localShell": "", "connections.agentForwarding": "perHost" },
      ranges,
      catalogue,
      lang: "en",
      look,
      mac: true,
      docs,
    });
    assert.deepEqual([tabs.values, tabs.value], ["Reopen the tabs or Show the hosts", "Show the hosts"]);
    assert.deepEqual([shell.values, shell.value], [null, "Login shell"]);
    assert.equal(forwarding.values, "“Off, unless a host turns it on” or “Off for every host”");
  });

  it("tell which settings want words and which words have no setting", () => {
    assert.deepEqual(settingGaps({ "terminal.sparkles": false, "terminal.fontSize": 13 }, { "terminal.fontSize": { pane: "terminal", label: "x" }, "terminal.gone": { pane: "terminal", label: "y" } }), {
      undescribed: ["terminal.sparkles"],
      gone: ["terminal.gone"],
      missingWords: [],
    });
    assert.deepEqual(settingGaps({}, { "a.b": { pane: "terminal", label: ["x.before", "=words"], unit: "x.unit" } }, (key) => key !== "x.unit").missingWords, ["x.unit"]);
  });
});
