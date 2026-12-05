import { parse } from "yaml";
import type { TerminalColours } from "./terminalLook";

export const ANSI = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;
export interface Palette {
  name: string;
  foreground: string;
  background: string;
  ansi: string[];
  cursor?: string;
  selection?: string;
}
const windows = ANSI.map((k) =>
  k === "brightBlack" ? "brightBlack" : k === "magenta" ? "purple" : k === "brightMagenta" ? "brightPurple" : k,
);
function hexColour(value: unknown): string {
  if (typeof value !== "string" || !/^#?[a-f\d]{6}$/i.test(value)) throw new Error("colour");
  return `#${value.replace(/^#/, "").toUpperCase()}`;
}
function name(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 128) throw new Error("name");
  return value.trim();
}
function iterm(text: string, label: string): Palette {
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("plist");
  function colour(key: string, optional = false): string {
    const entry = Array.from(xml.querySelectorAll("plist > dict > key")).find((e) => e.textContent === key)?.nextElementSibling;
    if (!entry && optional) return "";
    if (entry?.tagName !== "dict") throw new Error(key);
    return (
      "#" +
      ["Red", "Green", "Blue"]
        .map((c) => {
          const component = Array.from(entry.children).find(
            (e) => e.tagName === "key" && e.textContent === `${c} Component`,
          )?.nextElementSibling;
          const n = Number(component?.textContent);
          if (!component?.textContent?.trim() || !Number.isFinite(n) || n < 0 || n > 1) throw new Error(c);
          return Math.round(n * 255)
            .toString(16)
            .padStart(2, "0");
        })
        .join("")
        .toUpperCase()
    );
  }
  return {
    name: name(label),
    foreground: colour("Foreground Color"),
    background: colour("Background Color"),
    ansi: ANSI.map((_, i) => colour(`Ansi ${i} Color`)),
    cursor: colour("Cursor Color", true) || undefined,
    selection: colour("Selection Color", true) || undefined,
  };
}
export function importThemes(filename: string, text: string): Palette[] {
  if (text.length > 512 * 1024) throw new Error("size");
  const ext = filename.split(".").pop()?.toLowerCase();
  if (ext === "itermcolors") return [iterm(text, filename.replace(/\.itermcolors$/i, ""))];
  if (ext === "yaml" || ext === "yml") {
    const doc = parse(text, { schema: "failsafe", maxAliasCount: 0 });
    const colors = doc.palette ?? doc;
    const base = (n: number) => hexColour(colors[`base${n.toString(16).toUpperCase().padStart(2, "0")}`]);
    return [
      {
        name: name(doc.name ?? doc.scheme),
        foreground: base(5),
        background: base(0),
        ansi: [0, 8, 11, 10, 13, 14, 12, 5, 3, 8, 11, 10, 13, 14, 12, 7].map(base),
      },
    ];
  }
  if (ext !== "json") throw new Error("format");
  const doc = JSON.parse(text);
  const entries = Array.isArray(doc) ? doc : (doc.schemes ?? [doc]);
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 64) throw new Error("schemes");
  return entries.map((s) => ({
    name: name(s.name),
    foreground: hexColour(s.foreground),
    background: hexColour(s.background),
    ansi: windows.map((k) => hexColour(s[k])),
    cursor: s.cursorColor ? hexColour(s.cursorColor) : undefined,
    selection: s.selectionBackground ? hexColour(s.selectionBackground) : undefined,
  }));
}
export function exportTheme(colours: TerminalColours): string {
  const { theme } = colours;
  return (
    JSON.stringify(
      {
        name: colours.label,
        background: colours.ground,
        foreground: theme.foreground,
        cursorColor: theme.cursor,
        selectionBackground: theme.selectionBackground?.startsWith("#") ? theme.selectionBackground : undefined,
        ...Object.fromEntries(windows.map((k, i) => [k, theme[ANSI[i]]])),
      },
      null,
      2,
    ) + "\n"
  );
}
