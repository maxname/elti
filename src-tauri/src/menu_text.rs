//! What the native menus say, in a given language: the titles of the macOS
//! menu bar, the tooltip of the menu bar item (of the icon in the system
//! tray on Windows) and the short menu a right click on that icon opens on
//! Windows. The menu bar item's panel is a page (src/views/MenuBarPanel.tsx)
//! and says its own words. Kept apart from the code that builds the system
//! menus (`menu.rs`, `tray.rs`, macOS and Windows only), so that it is
//! tested on every platform.

// Off macOS only the tests use the menu bar's part, and off macOS and
// Windows the tray's too.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::{Deserialize, Serialize};
use sshterm_core::settings::Language;

use crate::i18n::{text, text_count};

/// Menu item ids start with this, so that the app's own menu handler can tell them apart.
pub const PREFIX: &str = "tray:";

/// The keys the menus use; a test checks that each is in every catalogue.
#[cfg(test)]
pub const KEYS: &[&str] = &[
    "native.menu.app.about",
    "native.menu.app.settings",
    "native.menu.app.lockVault",
    "native.menu.app.installCli",
    "native.menu.app.services",
    "native.menu.app.hide",
    "native.menu.app.hideOthers",
    "native.menu.app.showAll",
    "native.menu.app.quit",
    "native.menu.shell.title",
    "native.menu.shell.newLocalTerminal",
    "native.menu.shell.showEnvironments",
    "native.menu.shell.closeTab",
    "native.menu.edit.title",
    "native.menu.edit.undo",
    "native.menu.edit.redo",
    "native.menu.edit.cut",
    "native.menu.edit.copy",
    "native.menu.edit.paste",
    "native.menu.edit.selectAll",
    "native.menu.window.title",
    "native.menu.window.minimize",
    "native.menu.window.zoom",
    "native.menu.window.fullScreen",
    "native.window.settings",
    "native.window.menuBarPanel",
    "native.window.trayPanel",
    "native.tray.open",
    "native.tray.quit",
    "native.unlock.reason",
    "native.unlock.usePassword",
    "native.unlock.exportReason",
    "native.unlock.eraseReason",
    "native.unlock.syncApproveReason",
    "native.unlock.syncPhraseReason",
    "native.unlock.syncRemoveReason",
];

/// Keys with a form for each kind of number (`_one`, `_other`, ...).
#[cfg(test)]
pub const COUNTED_KEYS: &[&str] = &["native.tray.tooltip"];

/// The titles of the macOS menu bar.
#[derive(Debug, Clone, PartialEq)]
pub struct AppMenu {
    pub about: String,
    pub settings: String,
    pub lock_vault: String,
    pub install_cli: String,
    pub services: String,
    pub hide: String,
    pub hide_others: String,
    pub show_all: String,
    pub quit: String,
    pub shell: String,
    pub new_local_terminal: String,
    pub show_environments: String,
    pub close_tab: String,
    pub edit: String,
    pub undo: String,
    pub redo: String,
    pub cut: String,
    pub copy: String,
    pub paste: String,
    pub select_all: String,
    pub window: String,
    pub minimize: String,
    pub zoom: String,
    pub full_screen: String,
}

pub fn app_menu(language: Language) -> AppMenu {
    let t = |key: &str| text(language, &format!("native.menu.{key}"), &[]);
    AppMenu {
        about: t("app.about"),
        settings: t("app.settings"),
        lock_vault: t("app.lockVault"),
        install_cli: t("app.installCli"),
        services: t("app.services"),
        hide: t("app.hide"),
        hide_others: t("app.hideOthers"),
        show_all: t("app.showAll"),
        quit: t("app.quit"),
        shell: t("shell.title"),
        new_local_terminal: t("shell.newLocalTerminal"),
        show_environments: t("shell.showEnvironments"),
        close_tab: t("shell.closeTab"),
        edit: t("edit.title"),
        undo: t("edit.undo"),
        redo: t("edit.redo"),
        cut: t("edit.cut"),
        copy: t("edit.copy"),
        paste: t("edit.paste"),
        select_all: t("edit.selectAll"),
        window: t("window.title"),
        minimize: t("window.minimize"),
        zoom: t("window.zoom"),
        full_screen: t("window.fullScreen"),
    }
}

/// A terminal tab of the main window, as the menu bar item's panel lists it:
/// the main window says which are open (`tray_update`), the panel asks
/// (`tray_sessions`) and hears of changes (`tray-sessions`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub tab_id: String,
    pub title: String,
    /// The colour label of the host in front, by its name; none for a shell on this computer.
    #[serde(default)]
    pub color: Option<String>,
    /// When the session opened, in milliseconds since the epoch.
    #[serde(default)]
    pub since: Option<i64>,
}

/// The short menu of the icon in the Windows system tray, opened by a right
/// click: the way back to the window and out of Elti when the panel (a left
/// click) is not what is wanted.
/// (No such menu on a Mac: the panel has it all.)
#[cfg_attr(target_os = "macos", allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
pub struct TrayMenu {
    pub open: String,
    pub quit: String,
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn tray_menu(language: Language) -> TrayMenu {
    TrayMenu {
        open: text(language, "native.tray.open", &[]),
        quit: text(language, "native.tray.quit", &[]),
    }
}

/// The name of the menu bar item's panel as a window, which a screen reader
/// says as it comes up: the menu bar's on a Mac, the system tray's on Windows.
pub fn panel_title(language: Language, mac: bool) -> String {
    let key = if mac {
        "native.window.menuBarPanel"
    } else {
        "native.window.trayPanel"
    };
    text(language, key, &[])
}

/// The tooltip of the glyph: the app's name, and the tunnels running.
pub fn tooltip(language: Language, running: usize) -> String {
    match running {
        0 => "Elti".to_owned(),
        n => text_count(language, "native.tray.tooltip", n, &[]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use Language::{ChineseSimplified, English, Russian};

    #[test]
    fn the_tooltip_counts_tunnels_in_each_language() {
        assert_eq!(tooltip(English, 0), "Elti");
        assert_eq!(tooltip(English, 1), "Elti, 1 tunnel running");
        assert_eq!(tooltip(English, 3), "Elti, 3 tunnels running");
        assert_eq!(tooltip(Russian, 0), "Elti");
        assert_eq!(tooltip(Russian, 1), "Elti, запущен 1 туннель");
        assert_eq!(tooltip(Russian, 3), "Elti, запущено 3 туннеля");
        assert_eq!(tooltip(Russian, 5), "Elti, запущено 5 туннелей");
        assert_eq!(tooltip(Russian, 21), "Elti, запущен 21 туннель");
        assert_eq!(tooltip(ChineseSimplified, 0), "Elti");
        assert_eq!(tooltip(ChineseSimplified, 1), "Elti，1 个隧道正在运行");
        assert_eq!(tooltip(ChineseSimplified, 5), "Elti，5 个隧道正在运行");
    }

    #[test]
    fn the_tray_icons_own_menu_speaks_each_language() {
        assert_eq!(
            tray_menu(English),
            TrayMenu {
                open: "Open Elti".into(),
                quit: "Quit Elti".into()
            }
        );
        assert_eq!(tray_menu(Russian).open, "Открыть Elti");
        assert_eq!(tray_menu(Russian).quit, "Завершить Elti");
        assert_eq!(tray_menu(ChineseSimplified).quit, "退出 Elti");
    }

    #[test]
    fn the_panel_is_named_for_where_it_is() {
        assert_eq!(panel_title(English, true), "Elti in the menu bar");
        assert_eq!(panel_title(English, false), "Elti in the system tray");
        assert_eq!(panel_title(Russian, true), "Elti в строке меню");
        assert_eq!(panel_title(ChineseSimplified, false), "系统托盘中的 Elti");
    }

    #[test]
    fn a_session_from_the_main_window_may_come_without_a_colour_or_a_time() {
        let full: Session = serde_json::from_value(serde_json::json!({
            "tabId": "t1", "title": "db-primary", "color": "blue", "since": 1_700_000_000_000_i64
        }))
        .unwrap();
        assert_eq!(full.color.as_deref(), Some("blue"));
        assert_eq!(full.since, Some(1_700_000_000_000));
        let bare: Session =
            serde_json::from_value(serde_json::json!({ "tabId": "t2", "title": "zsh" })).unwrap();
        assert_eq!((bare.color, bare.since), (None, None));
        // And goes on to the panel as it came.
        let sent = serde_json::to_value(&full).unwrap();
        assert_eq!(sent["tabId"], "t1");
        assert_eq!(sent["since"], 1_700_000_000_000_i64);
    }

    #[test]
    fn the_menu_bar_has_titles_in_every_language() {
        let english = app_menu(English);
        let russian = app_menu(Russian);
        assert_eq!(english.settings, "Settings…");
        assert_eq!(russian.settings, "Настройки…");
        assert_eq!(english.shell, "Shell");
        assert_eq!(russian.shell, "Оболочка");
        assert_eq!(russian.edit, "Правка");
        assert_eq!(russian.quit, "Завершить Elti");
        assert_eq!(russian.close_tab, "Закрыть вкладку");
        let all = format!("{russian:?}");
        assert!(!all.contains("native."), "a key was not found: {all}");

        let chinese = app_menu(ChineseSimplified);
        assert_eq!(chinese.settings, "设置…");
        assert_eq!(chinese.edit, "编辑");
        assert_eq!(chinese.copy, "拷贝");
        assert_eq!(chinese.quit, "退出 Elti");
        assert_eq!(chinese.full_screen, "进入全屏幕");
        let all = format!("{chinese:?}");
        assert!(!all.contains("native."), "a key was not found: {all}");
    }
}
