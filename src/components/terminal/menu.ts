// The terminal's context menu: copy, paste, find, clear, select all. Each
// goes the way its key goes (./keys.ts, and the find and clear keys of
// TerminalView), so the menu and the keyboard cannot come apart.

import { type MenuAction, type MenuEntry, SEPARATOR } from "../../lib/contextMenu";
import { t } from "../../lib/i18n";
import { shortcutText } from "../../lib/shortcuts";
import type { ScreenControl } from "./Screen";

/** What can be done with the screen of a pane; `find` opens the find bar over it. */
export function terminalActions(
  screen: ScreenControl | null,
  mac: boolean,
  find: () => void,
): Record<"copy" | "paste" | "find" | "clear" | "selectAll", MenuAction> {
  return {
    copy: {
      id: "copy",
      label: t("contextMenu.copy"),
      keys: shortcutText("copySelection", mac),
      // Nothing selected, nothing to copy.
      disabled: !screen?.hasSelection,
      run: () => {
        screen?.copy();
        screen?.focus();
      },
    },
    paste: {
      id: "paste",
      label: t("contextMenu.paste"),
      keys: shortcutText("pasteClipboard", mac),
      // A shell that is not open takes nothing.
      disabled: !screen?.open,
      run: () => screen?.pasteClipboard(),
    },
    find: { id: "find", label: t("contextMenu.find"), keys: shortcutText("findInTerminal", mac), disabled: !screen, run: find },
    clear: {
      id: "clear",
      label: t("contextMenu.clear"),
      keys: shortcutText("clearTerminal", mac),
      disabled: !screen,
      run: () => {
        screen?.clear();
        screen?.focus();
      },
    },
    selectAll: {
      id: "selectAll",
      label: t("contextMenu.selectAll"),
      disabled: !screen,
      run: () => {
        screen?.selectAll();
        screen?.focus();
      },
    },
  };
}

export function terminalMenu(actions: ReturnType<typeof terminalActions>): MenuEntry[] {
  return [actions.copy, actions.paste, actions.selectAll, SEPARATOR, actions.find, actions.clear];
}
