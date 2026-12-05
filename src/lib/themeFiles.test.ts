import { expect, it } from "vitest";
import windows from "../test/themes/gradient.json?raw";
import base16 from "../test/themes/gradient.yaml?raw";
import iterm from "../test/themes/Gradient.itermcolors?raw";
import { DEFAULT_SETTINGS } from "./api";
import { chosenTheme, importedColours, terminalColours } from "./terminalLook";
import { exportTheme, importThemes } from "./themeFiles";

it.each([
  ["Gradient.itermcolors", iterm],
  ["gradient.json", windows],
  ["gradient.yaml", base16],
])("imports and exports %s", (path, source) => {
  const [p] = importThemes(path, source);
  expect(p.name).toBe("Gradient");
  expect(p.background).toBe("#000000");
  expect(p.ansi[1]).toBe(path.endsWith("yaml") ? "#888888" : "#111111");
  const [again] = importThemes("again.json", exportTheme(importedColours(p)));
  expect(again.ansi).toEqual(p.ansi);
  expect(again.foreground).toEqual(p.foreground);
});
it("rejects incomplete, oversized and malformed palettes", () => {
  for (const [file, text] of [
    ["a.json", "{}"],
    ["a.yaml", "scheme: Example"],
    ["a.itermcolors", "<plist>"],
    ["a.json", " ".repeat(524289)],
  ])
    expect(() => importThemes(file, text)).toThrow();
});
it("resolves host and profile choices independently and otherwise follows the global palette", () => {
  const look = {
    ...DEFAULT_SETTINGS.terminal,
    colours: "slate",
    themes: { "custom:one": importThemes("one.json", windows)[0] },
    themeOverrides: { "host:h": "custom:one", "profile:h": "ivory" },
  };
  expect(terminalColours(chosenTheme(look, "h", "h"), "light", look.themes).label).toBe("Gradient");
  expect(chosenTheme(look, null, "h")).toBe("ivory");
  expect(chosenTheme(look, "other")).toBe("slate");
});
