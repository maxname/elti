//! What the native menus say, in a given language: the titles of the macOS
//! menu bar, and the lines of the menu of the menu bar item (on Windows, of
//! the icon in the system tray). Kept apart from the code that builds the
//! system menus (`menu.rs`, `tray.rs`, macOS and Windows only), so that it
//! is tested on every platform.

// Off macOS only the tests use the menu bar's part, and off macOS and
// Windows the tray's too.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Deserialize;
use sshterm_core::forward::ForwardStatus;
use sshterm_core::model::Id;
use sshterm_core::settings::Language;

use crate::i18n::{error_text, text, text_count};

/// Menu item ids start with this, so that the app's own menu handler can tell them apart.
pub const PREFIX: &str = "tray:";
/// More than this many hosts in "Connect To" would not fit on a laptop screen.
const HOSTS_SHOWN: usize = 15;
/// A failure is shown under its rule, cut to this many characters.
const ERROR_SHOWN: usize = 60;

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
    "native.tray.noRules",
    "native.tray.noneRunning",
    "native.tray.starting",
    "native.tray.failed",
    "native.tray.openSessions",
    "native.tray.connectTo",
    "native.tray.open",
    "native.tray.forwards",
    "native.tray.quit",
    "native.unlock.reason",
    "native.unlock.usePassword",
    "native.unlock.exportReason",
    "native.unlock.eraseReason",
];

/// Keys with a form for each kind of number (`_one`, `_other`, ...).
#[cfg(test)]
pub const COUNTED_KEYS: &[&str] = &["native.tray.running", "native.tray.tooltip"];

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

/// A terminal tab of the main window, as the menu bar item lists it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub tab_id: String,
    pub title: String,
}

/// A port forwarding rule as the menu shows it.
pub struct Rule<'a> {
    pub id: Id,
    pub label: &'a str,
    pub status: ForwardStatus,
}

pub struct HostEntry<'a> {
    pub id: Id,
    pub label: &'a str,
    pub last_connected_at: Option<i64>,
}

/// One line of the menu, before it becomes a system menu item.
#[derive(Debug, Clone, PartialEq)]
pub enum Line {
    /// Grey text that cannot be chosen.
    Note(String),
    /// A line with a check mark: a tunnel, checked while it runs.
    Toggle {
        id: String,
        title: String,
        on: bool,
    },
    Item {
        id: String,
        title: String,
    },
    Submenu {
        title: String,
        items: Vec<(String, String)>,
    },
    Separator,
}

/// What the menu bar item's menu shows, and how many tunnels run (the number
/// beside the glyph).
pub fn lines(
    language: Language,
    rules: &[Rule],
    hosts: &[HostEntry],
    sessions: &[Session],
) -> (Vec<Line>, usize) {
    let t = |key: &str, args: &[(&str, &str)]| text(language, &format!("native.tray.{key}"), args);
    let running = rules
        .iter()
        .filter(|r| matches!(r.status, ForwardStatus::Active { .. }))
        .count();
    let mut out = Vec::new();

    out.push(Line::Note(match (rules.len(), running) {
        (0, _) => t("noRules", &[]),
        (_, 0) => t("noneRunning", &[]),
        (all, n) => text_count(
            language,
            "native.tray.running",
            all,
            &[("running", &n.to_string())],
        ),
    }));
    for rule in rules {
        let (on, title) = match &rule.status {
            ForwardStatus::Active { .. } => (true, rule.label.to_owned()),
            ForwardStatus::Starting => (true, t("starting", &[("label", rule.label)])),
            ForwardStatus::Failed { .. } => (false, t("failed", &[("label", rule.label)])),
            ForwardStatus::Stopped => (false, rule.label.to_owned()),
        };
        out.push(Line::Toggle {
            id: format!("{PREFIX}forward:{}", rule.id),
            title,
            on,
        });
        if let ForwardStatus::Failed { error } = &rule.status {
            out.push(Line::Note(format!(
                "    {}",
                shorten(&error_text(language, error), ERROR_SHOWN)
            )));
        }
    }

    if !sessions.is_empty() {
        out.push(Line::Separator);
        out.push(Line::Note(t("openSessions", &[])));
        out.extend(sessions.iter().map(|s| Line::Item {
            id: format!("{PREFIX}tab:{}", s.tab_id),
            title: s.title.clone(),
        }));
    }

    if !hosts.is_empty() {
        // Most recently used first; never used last, in the vault's order.
        let mut recent: Vec<&HostEntry> = hosts.iter().collect();
        recent.sort_by_key(|h| std::cmp::Reverse(h.last_connected_at.unwrap_or(i64::MIN)));
        out.push(Line::Separator);
        out.push(Line::Submenu {
            title: t("connectTo", &[]),
            items: recent
                .iter()
                .take(HOSTS_SHOWN)
                .map(|h| (format!("{PREFIX}host:{}", h.id), h.label.to_owned()))
                .collect(),
        });
    }

    out.push(Line::Separator);
    out.push(Line::Item {
        id: format!("{PREFIX}open"),
        title: t("open", &[]),
    });
    out.push(Line::Item {
        id: format!("{PREFIX}forwards"),
        title: t("forwards", &[]),
    });
    out.push(Line::Separator);
    out.push(Line::Item {
        id: format!("{PREFIX}quit"),
        title: t("quit", &[]),
    });
    (out, running)
}

/// The tooltip of the glyph: the app's name, and the tunnels running.
pub fn tooltip(language: Language, running: usize) -> String {
    match running {
        0 => "Elti".to_owned(),
        n => text_count(language, "native.tray.tooltip", n, &[]),
    }
}

pub fn shorten(text: &str, limit: usize) -> String {
    let line = text.lines().next().unwrap_or_default();
    if line.chars().count() <= limit {
        return line.to_owned();
    }
    let cut: String = line.chars().take(limit - 1).collect();
    format!("{}…", cut.trim_end())
}

/// A failure with the error underneath it, for tests.
#[cfg(test)]
fn caused(
    mut error: sshterm_core::error::Described,
    cause: sshterm_core::error::Described,
) -> sshterm_core::error::Described {
    error.cause = Some(Box::new(cause));
    error
}

/// A failure as the core describes it, for tests.
#[cfg(test)]
fn failure(code: &str, args: &[(&str, &str)], message: &str) -> sshterm_core::error::Described {
    sshterm_core::error::Described {
        code: code.into(),
        args: args
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect(),
        message: message.into(),
        cause: None,
    }
}

#[cfg(test)]
mod tests {
    use sshterm_core::error::Described;

    use super::*;

    use Language::{ChineseSimplified, English, Russian};

    fn id(n: u128) -> Id {
        Id::from_u128(n)
    }

    fn id_str(n: u128) -> String {
        id(n).to_string()
    }

    fn titles(lines: &[Line]) -> Vec<String> {
        lines
            .iter()
            .map(|line| match line {
                Line::Note(text) => format!("({text})"),
                Line::Toggle { title, on, .. } => {
                    format!("{}{title}", if *on { "[x] " } else { "[ ] " })
                }
                Line::Item { title, .. } => title.clone(),
                Line::Submenu { title, items } => format!(
                    "{title} > {}",
                    items
                        .iter()
                        .map(|(_, t)| t.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                Line::Separator => "---".to_owned(),
            })
            .collect()
    }

    fn rules() -> Vec<Rule<'static>> {
        vec![
            Rule {
                id: id(1),
                label: "Staging database",
                status: ForwardStatus::Active { since: 0 },
            },
            Rule {
                id: id(2),
                label: "Browse from the bastion",
                status: ForwardStatus::Starting,
            },
            Rule {
                id: id(3),
                label: "Preview",
                status: ForwardStatus::Stopped,
            },
            Rule {
                id: id(4),
                label: "Grafana",
                status: ForwardStatus::Failed {
                    error: caused(
                        failure(
                            "portInUseMac",
                            &[
                                ("address", "127.0.0.1:3000"),
                                ("reason", "Address already in use (os error 48)"),
                            ],
                            "127.0.0.1:3000 is already in use on this Mac. Stop what is listening there or change the port.",
                        ),
                        failure(
                            "io.addressInUse",
                            &[("detail", "Address already in use (os error 48)")],
                            "Address already in use (os error 48)",
                        ),
                    ),
                },
            },
        ]
    }

    #[test]
    fn tunnels_say_how_they_are_and_failures_say_why() {
        let rules = rules();
        let (lines, running) = lines(English, &rules, &[], &[]);
        assert_eq!(running, 1, "a tunnel still starting is not counted yet");
        assert_eq!(
            titles(&lines),
            [
                "(1 of 4 tunnels running)",
                "[x] Staging database",
                "[x] Browse from the bastion (starting…)",
                "[ ] Preview",
                "[ ] Grafana (failed)",
                "(    127.0.0.1:3000 is already in use on this Mac. Stop what is…)",
                "---",
                "Open Elti",
                "Port Forwarding…",
                "---",
                "Quit Elti",
            ]
        );
        assert!(
            matches!(&lines[1], Line::Toggle { id, .. } if id == &format!("tray:forward:{}", id_str(1)))
        );
    }

    #[test]
    fn the_menu_bar_item_speaks_russian() {
        let rules = rules();
        let hosts = [HostEntry {
            id: id(10),
            label: "nas",
            last_connected_at: None,
        }];
        let sessions = [Session {
            tab_id: "t1".into(),
            title: "nas".into(),
        }];
        let (lines, _) = lines(Russian, &rules, &hosts, &sessions);
        assert_eq!(
            titles(&lines),
            [
                "(Запущено туннелей: 1 из 4)",
                "[x] Staging database",
                "[x] Browse from the bastion (запускается…)",
                "[ ] Preview",
                "[ ] Grafana (сбой)",
                "(    127.0.0.1:3000 на этом Mac уже занят. Остановите то, что та…)",
                "---",
                "(Открытые сеансы)",
                "nas",
                "---",
                "Подключиться к > nas",
                "---",
                "Открыть Elti",
                "Проброс портов…",
                "---",
                "Завершить Elti",
            ]
        );
        let (empty, _) = super::lines(Russian, &[], &[], &[]);
        assert_eq!(titles(&empty)[0], "(Правил проброса портов нет)");
        let stopped = [Rule {
            id: id(1),
            label: "db",
            status: ForwardStatus::Stopped,
        }];
        let (none, _) = super::lines(Russian, &stopped, &[], &[]);
        assert_eq!(titles(&none)[0], "(Туннели не запущены)");
    }

    #[test]
    fn the_menu_bar_item_speaks_chinese() {
        let rules = rules();
        let hosts = [HostEntry {
            id: id(10),
            label: "nas",
            last_connected_at: None,
        }];
        let sessions = [Session {
            tab_id: "t1".into(),
            title: "nas".into(),
        }];
        let (lines, _) = lines(ChineseSimplified, &rules, &hosts, &sessions);
        let shown = titles(&lines);
        assert_eq!(
            shown[..5],
            [
                "(1/4 个隧道正在运行)",
                "[x] Staging database",
                "[x] Browse from the bastion（正在启动…）",
                "[ ] Preview",
                "[ ] Grafana（失败）",
            ]
        );
        assert!(
            shown[5].starts_with("(    127.0.0.1:3000 在这台 Mac 上已被占用。"),
            "{}",
            shown[5]
        );
        assert_eq!(
            shown[6..],
            [
                "---",
                "(打开的会话)",
                "nas",
                "---",
                "连接到 > nas",
                "---",
                "打开 Elti",
                "端口转发…",
                "---",
                "退出 Elti",
            ]
        );
        let (empty, _) = super::lines(ChineseSimplified, &[], &[], &[]);
        assert_eq!(titles(&empty)[0], "(没有端口转发规则)");
    }

    #[test]
    fn a_failure_without_words_of_its_own_is_shown_in_english() {
        let rules = [Rule {
            id: id(1),
            label: "db",
            status: ForwardStatus::Failed {
                error: Described::plain("SOCKS5: unsupported command"),
            },
        }];
        let (lines, _) = lines(Russian, &rules, &[], &[]);
        assert_eq!(titles(&lines)[2], "(    SOCKS5: unsupported command)");
    }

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
        assert_eq!(
            text_count(English, "native.tray.running", 1, &[("running", "1")]),
            "1 of 1 tunnel running"
        );
    }

    #[test]
    fn sessions_and_recent_hosts_come_after_the_tunnels() {
        let hosts = [
            HostEntry {
                id: id(10),
                label: "nas",
                last_connected_at: None,
            },
            HostEntry {
                id: id(11),
                label: "db-primary",
                last_connected_at: Some(300),
            },
            HostEntry {
                id: id(12),
                label: "web-01",
                last_connected_at: Some(500),
            },
        ];
        let sessions = [Session {
            tab_id: "t1".into(),
            title: "db-primary".into(),
        }];
        let (lines, running) = lines(English, &[], &hosts, &sessions);
        assert_eq!(running, 0);
        assert_eq!(
            titles(&lines),
            [
                "(No port forwarding rules)",
                "---",
                "(Open Sessions)",
                "db-primary",
                "---",
                "Connect To > web-01, db-primary, nas",
                "---",
                "Open Elti",
                "Port Forwarding…",
                "---",
                "Quit Elti",
            ]
        );
        assert!(matches!(&lines[3], Line::Item { id, .. } if id == "tray:tab:t1"));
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

    #[test]
    fn a_failure_is_cut_to_its_first_line() {
        assert_eq!(shorten("short", 10), "short");
        assert_eq!(shorten("first line\nsecond", 40), "first line");
        assert_eq!(shorten("a very long reason indeed", 10), "a very lo…");
    }
}
