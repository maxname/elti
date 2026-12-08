// The row of keys above a phone's keyboard, which has none of them: Esc,
// Tab, Ctrl and Alt, and the arrows. Ctrl and Alt stick: tapped, they hold
// for the next key, from the row or the keyboard; tapped twice, they stay
// on until tapped again (PhoneTerminal.dc.html).

export const ARROW_LETTER = { up: "A", down: "B", right: "C", left: "D" } as const;

export const SYMBOLS = ["|", "/", "~", "-", "_", ":"] as const;
export type RowKey = "esc" | "tab" | keyof typeof ARROW_LETTER | (typeof SYMBOLS)[number];
export type Modifier = "ctrl" | "alt";
export type KeyId = RowKey | Modifier | "paste";

export const DEFAULT_KEYS: readonly KeyId[] = [
  "esc", "tab", "ctrl", "alt", "left", "down", "up", "right", ...SYMBOLS, "paste",
];

export const KEY_WIDTH = 44;
export const KEY_GAP = 4;
const PAGE_SIZE = 8;

/** Keep the preference bounded and ordered, including a deliberately empty row. */
export function configuredKeys(value: unknown): readonly KeyId[] {
  if (!Array.isArray(value)) return DEFAULT_KEYS;
  const keys = new Set<KeyId>();
  for (const key of value) {
    if (DEFAULT_KEYS.includes(key)) keys.add(key);
    if (keys.size === DEFAULT_KEYS.length) break;
  }
  return [...keys];
}

/** Each page fits without shrinking a touch target, even on a narrow phone. */
export function keyPages(keys: readonly KeyId[], width: number): KeyId[][] {
  const capacity = Math.max(1, Math.min(PAGE_SIZE, Math.floor((width + KEY_GAP) / (KEY_WIDTH + KEY_GAP))));
  return Array.from({ length: Math.ceil(keys.length / capacity) }, (_, index) =>
    keys.slice(index * capacity, (index + 1) * capacity),
  );
}

export function isArrow(key: KeyId): key is keyof typeof ARROW_LETTER {
  return Object.hasOwn(ARROW_LETTER, key);
}

/** Off; on for the next key (`once`); on until tapped again (`locked`). */
export type Stick = "off" | "once" | "locked";

export interface Modifiers {
  ctrl: Stick;
  alt: Stick;
}

export const NO_MODIFIERS: Modifiers = { ctrl: "off", alt: "off" };

/** A tap on Ctrl or Alt: off → once → locked → off. */
export function tapModifier(modifiers: Modifiers, which: Modifier): Modifiers {
  const next: Record<Stick, Stick> = { off: "once", once: "locked", locked: "off" };
  return { ...modifiers, [which]: next[modifiers[which]] };
}

/** After a key went out: what held for one key lets go; what is locked stays. */
export function afterKey(modifiers: Modifiers): Modifiers {
  return {
    ctrl: modifiers.ctrl === "once" ? "off" : modifiers.ctrl,
    alt: modifiers.alt === "once" ? "off" : modifiers.alt,
  };
}

export function anyHeld(modifiers: Modifiers): boolean {
  return modifiers.ctrl !== "off" || modifiers.alt !== "off";
}

/**
 * What a key of the row sends, with the modifiers held, as xterm would send
 * the same keys from a hardware keyboard: the arrows in their application
 * form when the program asked for it (`ESC O A`), and with a modifier as
 * `ESC [ 1 ; m A` (m: 3 Alt, 5 Ctrl, 7 both).
 */
export function rowKeyText(key: RowKey, modifiers: Modifiers, applicationCursor: boolean): string {
  if (key !== "esc" && key !== "tab" && !isArrow(key)) return typedText(key, modifiers);
  const ctrl = modifiers.ctrl !== "off";
  const alt = modifiers.alt !== "off";
  switch (key) {
    case "esc":
      return alt ? "\x1b\x1b" : "\x1b";
    case "tab":
      return alt ? "\x1b\t" : "\t";
    default: {
      const letter = ARROW_LETTER[key];
      if (ctrl || alt) return `\x1b[1;${1 + (alt ? 2 : 0) + (ctrl ? 4 : 0)}${letter}`;
      return applicationCursor ? `\x1bO${letter}` : `\x1b[${letter}`;
    }
  }
}

/**
 * What typed text becomes with the modifiers held. Ctrl turns a letter into
 * its control character (Ctrl+C is ETX), and so `@ [ \ ] ^ _` and space; `?`
 * becomes DEL. Alt puts ESC before it, as a terminal's Meta does. Only the
 * first character takes them; a keyboard may give a whole word at once.
 */
export function typedText(data: string, modifiers: Modifiers): string {
  if (!anyHeld(modifiers) || data.length === 0) return data;
  const [first, ...rest] = [...data];
  let out = first;
  if (modifiers.ctrl !== "off") out = controlOf(first);
  if (modifiers.alt !== "off") out = `\x1b${out}`;
  return out + rest.join("");
}

/**
 * The Russian keyboard's letters on the Latin keys they share (ЙЦУКЕН on
 * QWERTY). A desktop terminal takes Ctrl+C by the key, whatever the layout;
 * a phone's keyboard gives only the letter, so ctrl then «с» is Ctrl+C here.
 */
const ON_LATIN_KEY: Record<string, string> = Object.fromEntries(
  [..."йцукенгшщзхъфывапролджэячсмитьбюё"].map((letter, i) => [letter, "qwertyuiop[]asdfghjkl;'zxcvbnm,.`"[i]]),
);

function controlOf(typed: string): string {
  const char = ON_LATIN_KEY[typed.toLowerCase()] ?? typed;
  if (char === "?") return "\x7f";
  if (char === " ") return "\x00";
  const code = char.toUpperCase().charCodeAt(0);
  // @ A–Z [ \ ] ^ _ are 64–95: their control characters are 0–31.
  if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  return typed;
}
