// Keyboard Shortcuts: every key Elti answers to on this system, by group,
// with a field that narrows the list by what a shortcut does or by its keys.
// Opened from Help in the menu bar, from the command palette and from
// Settings › General; the main window and Settings each show their own.
//
// The list is src/lib/shortcuts.ts, the one the app matches keys by and the
// site's Keyboard shortcuts page is made from, so it cannot fall behind.

import { Keyboard, Search } from "lucide-react";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Sheet, SheetFooter, SheetTitle } from "../components/ui";
import { DOCS_URL, useCommands } from "../lib/commands";
import { currentOs } from "../lib/platform";
import { SHORTCUTS, SHORTCUT_GROUPS, type Shortcut, type ShortcutGroup, type ShortcutId, chordKeys } from "../lib/shortcuts";
import { notifyError, useStore } from "../lib/store";
import { openUrl } from "@tauri-apps/plugin-opener";

export interface ShortcutRow {
  id: ShortcutId;
  /** What it does. */
  text: string;
  /** Each chord that does it, as the keys to show: [["⌘", "K"]]. */
  chords: string[][];
  /** Where the keys are not Elti's, when there is such a place. */
  note?: string;
}

export interface ShortcutRows {
  group: ShortcutGroup;
  title: string;
  rows: ShortcutRow[];
}

/** How the modifier signs of a Mac are also asked for: by name. */
const MAC_NAMES: Record<string, string[]> = { "⌘": ["cmd", "command"], "⌥": ["option", "opt", "alt"], "⌃": ["ctrl", "control"], "⇧": ["shift"] };

/**
 * A query as keys: "⌃⌘L", "ctrl+shift+p", "Ctrl Shift P" and "cmd k" each
 * give one key a piece, a Mac's signs being pieces of their own.
 */
function keysAsked(query: string): string[] {
  return query.toLowerCase().match(/[⌘⌥⌃⇧]|[^\s+⌘⌥⌃⇧]+/g) ?? [];
}

/**
 * Whether `chord` has every key asked for. Each piece is a whole key ("p" is
 * P, not Page Up); the last one, still being typed, may be the start of one
 * when it is longer than a letter ("ctrl+sh").
 */
function hasKeys(chord: string[], asked: string[]): boolean {
  const names = chord.map((key) => [key.toLowerCase(), ...(MAC_NAMES[key] ?? [])]);
  return asked.every((piece, at) => {
    const starts = at === asked.length - 1 && piece.length > 1;
    return names.some((spellings) => spellings.some((name) => (starts ? name.startsWith(piece) : name === piece)));
  });
}

/**
 * The shortcuts of this system by group, in the order of the catalogue, and
 * of them those `query` asks for: by what a shortcut does (every word of the
 * query, in any order), by its group, or by its keys as the list writes
 * them ("⌘K", "ctrl+shift+p"; on a Mac "cmd k" too). Groups left with
 * nothing are left out, as are shortcuts this system has no keys for.
 */
export function shortcutRows(
  t: (key: `shortcuts.${ShortcutId}` | `shortcuts.groups.${ShortcutGroup}` | "shortcutsWindow.shellsInTerminal") => string,
  mac: boolean,
  query = "",
): ShortcutRows[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const asked = keysAsked(query);
  const all = Object.entries(SHORTCUTS) as [ShortcutId, Shortcut][];
  return SHORTCUT_GROUPS.map((group) => {
    const title = t(`shortcuts.groups.${group}`);
    const rows = all
      .filter(([, shortcut]) => shortcut.group === group)
      .map(([id, shortcut]): ShortcutRow => {
        const row = { id, text: t(`shortcuts.${id}`), chords: (mac ? shortcut.mac : shortcut.other).map((chord) => chordKeys(chord, mac)) };
        return !mac && shortcut.shellsInTerminal ? { ...row, note: t("shortcutsWindow.shellsInTerminal") } : row;
      })
      .filter((row) => row.chords.length > 0)
      .filter((row) => {
        if (words.length === 0) return true;
        const said = `${row.text} ${row.note ?? ""} ${title}`.toLowerCase();
        if (words.every((word) => said.includes(word))) return true;
        return row.chords.some((chord) => hasKeys(chord, asked));
      });
    return { group, title, rows };
  }).filter((group) => group.rows.length > 0);
}

/** The keys of one shortcut: each chord's keys side by side, the chords with "or" between. */
function Chords({ chords, or }: { chords: string[][]; or: string }) {
  return (
    <span className="flex flex-none flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
      {chords.map((chord, at) => (
        <Fragment key={at}>
          {at > 0 && <span className="text-[11px] text-ink3">{or}</span>}
          <span className="flex items-center gap-[3px]">
            {chord.map((key, index) => (
              <kbd key={index} className="kbd">
                {key}
              </kbd>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

export function ShortcutsSheet() {
  const open = useCommands((s) => s.shortcutsOpen);
  return open ? <ShortcutsPanel /> : null;
}

function ShortcutsPanel() {
  const { t, i18n } = useTranslation();
  const info = useStore((s) => s.info);
  const mac = currentOs(info) === "macos";
  const [query, setQuery] = useState("");
  const close = () => useCommands.getState().setShortcutsOpen(false);
  // Escape empties a search first, and closes the sheet from an empty one. The sheet hears
  // Escape before any field in it does, so this listens before the sheet starts to.
  const typedNow = useRef(query);
  typedNow.current = query;
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !typedNow.current || !(event.target instanceof HTMLInputElement) || event.target.type !== "search") return;
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  // The words are in the rows, so another language makes them again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => shortcutRows(t, mac, query), [t, i18n.language, mac, query]);
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const typed = query.trim();
  const shownQuery = typed.length > 80 ? `${typed.slice(0, 80)}…` : typed;
  const site = function openSite() {
    void openUrl(`${DOCS_URL}shortcuts/`).catch((error) => notifyError(error, { tryAgain: openSite }));
  };

  return (
    // Nothing in it is kept: Escape and a click beside it close it, whatever was typed in the search.
    <Sheet label={t("shortcutsWindow.title")} width={620} discardFreely onClose={close} onSubmit={close}>
      <SheetTitle mark={<Keyboard size={16} className="flex-none text-ink2" style={{ strokeWidth: 1.7 }} />}>{t("shortcutsWindow.title")}</SheetTitle>
      <div className="flex-none px-6 pb-3">
        <label className="field flex h-7 items-center gap-2 px-2">
          <Search aria-hidden size={13} className="flex-none text-ink3" style={{ strokeWidth: 2 }} />
          <input
            type="search"
            data-autofocus
            value={query}
            placeholder={t("shortcutsWindow.search")}
            aria-label={t("shortcutsWindow.search")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-ink outline-0 placeholder:text-ink3"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {/* Tall enough for a group or two whatever the search leaves, so the sheet does not jump as it is typed in. */}
      <div className="shortcuts-list min-h-0 flex-1 overflow-y-auto px-6 pb-4" tabIndex={0} aria-label={t("shortcutsWindow.title")}>
        {groups.length === 0 && <p className="py-8 text-center text-[13px] break-words text-ink3">{t("shortcutsWindow.nothing", { query: shownQuery })}</p>}
        {groups.map((group) => (
          <section key={group.group} aria-labelledby={`shortcuts-${group.group}`} className="pb-2">
            <h3 id={`shortcuts-${group.group}`} className="pt-[9px] pb-1 text-[11px] leading-[14px] font-semibold text-ink3">
              {group.title}
            </h3>
            <dl>
              {group.rows.map((row) => (
                <div key={row.id} className="flex min-h-7 flex-wrap items-center gap-x-4 border-t border-edge py-1">
                  <dt className="min-w-0 flex-1 text-[13px] leading-[18px] break-words">{row.text}</dt>
                  <dd>
                    <Chords chords={row.chords} or={t("shortcutsWindow.or")} />
                  </dd>
                  {/* Under the two, the width of the row. */}
                  {row.note && <dd className="basis-full pb-0.5 text-[11px] leading-[14px] break-words text-ink3">{row.note}</dd>}
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p aria-live="polite" className="sr-only">
        {typed ? t("shortcutsWindow.found", { count }) : ""}
      </p>
      <SheetFooter
        danger={
          <Button size="lg" onClick={site}>
            {t("shortcutsWindow.onSite")}
          </Button>
        }
      >
        <Button kind="primary" size="lg" type="submit" keys="↵">
          {t("common.done")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
