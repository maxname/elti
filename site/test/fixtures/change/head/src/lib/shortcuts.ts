export const SHORTCUT_GROUPS = ["everywhere"];
export const SHORTCUTS = {
  palette: { group: "everywhere", mac: [{ keys: ["KeyP"], meta: true, shift: true }], other: [{ keys: ["KeyP"], ctrl: true, shift: true }] },
  settings: { group: "everywhere", mac: [{ keys: ["Comma"], meta: true }], other: [{ keys: ["Comma"], ctrl: true }] },
};
export function chordKeys(chord: { keys: readonly string[]; meta?: boolean; ctrl?: boolean; shift?: boolean }, mac: boolean): string[] {
  const held = mac ? [chord.ctrl && "⌃", chord.shift && "⇧", chord.meta && "⌘"] : [chord.ctrl && "Ctrl", chord.shift && "Shift"];
  return [...held.filter((k): k is string => typeof k === "string"), ...chord.keys.map((k) => k.replace(/^Key/, "").replace("Comma", ","))];
}
