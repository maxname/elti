//! Elti in the macOS menu bar: the glyph, the number of tunnels running next
//! to it, and a menu that turns tunnels on and off, brings back an open
//! session or connects to a host without going through the window first.
//!
//! The menu is the system's own and is built again whenever what it shows
//! changes: a tunnel's state (from the core), the vault or the open sessions
//! (from the main window, through `tray_update`), or the settings.

use std::sync::Mutex;

use serde::Deserialize;
use serde_json::json;
use sshterm_core::forward::ForwardStatus;
use sshterm_core::model::Id;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::{AppState, show_main};

const ID: &str = "elti";
/// Menu item ids start with this, so that the app's own menu handler can tell them apart.
pub const PREFIX: &str = "tray:";
/// More than this many hosts in "Connect To" would not fit on a laptop screen.
const HOSTS_SHOWN: usize = 15;
/// A failure is shown under its rule, cut to this many characters.
const ERROR_SHOWN: usize = 60;

/// A terminal tab of the main window, as the menu lists it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    tab_id: String,
    title: String,
}

static SESSIONS: Mutex<Vec<Session>> = Mutex::new(Vec::new());

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id(ID)
        .icon_templated(icon)
        .tooltip("Elti")
        .menu(&Menu::new(app)?)
        .show_menu_on_left_click(true)
        .build(app)?;
    refresh(app);
    Ok(())
}

/// The sessions open in the main window have changed.
pub fn set_sessions(app: &AppHandle, sessions: Vec<Session>) {
    *SESSIONS.lock().unwrap_or_else(|e| e.into_inner()) = sessions;
    refresh(app);
}

/// Builds the menu again from the state of things now. Safe to call from any
/// thread: the work is done on the main one.
pub fn refresh(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(e) = rebuild(&handle) {
            log::error!("the menu bar item could not be updated: {e}");
        }
    });
}

fn rebuild(app: &AppHandle) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(ID) else {
        return Ok(());
    };
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(());
    };
    let Ok(core) = state.core.clone() else {
        tray.set_visible(false)?;
        return Ok(());
    };
    tray.set_visible(core.settings.get().general.menu_bar)?;

    let vault = core.vault.snapshot();
    let statuses = core.forwards.statuses();
    let rules: Vec<Rule> = vault
        .forwards
        .iter()
        .map(|f| Rule {
            id: f.id,
            label: &f.label,
            status: statuses
                .get(&f.id)
                .cloned()
                .unwrap_or(ForwardStatus::Stopped),
        })
        .collect();
    let hosts: Vec<HostEntry> = vault
        .hosts
        .iter()
        .map(|h| HostEntry {
            id: h.id,
            label: &h.label,
            last_connected_at: h.last_connected_at,
        })
        .collect();
    let sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let (lines, running) = lines(&rules, &hosts, &sessions);

    set_count(&tray, running)?;
    let menu = Menu::new(app)?;
    for line in lines {
        match line {
            Line::Note(text) => menu.append(&MenuItem::new(app, text, false, None::<&str>)?)?,
            Line::Toggle { id, title, on } => menu.append(&CheckMenuItem::with_id(
                app,
                id,
                title,
                true,
                on,
                None::<&str>,
            )?)?,
            Line::Item { id, title } => {
                menu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)?
            }
            Line::Submenu { title, items } => {
                let submenu = Submenu::new(app, title, true)?;
                for (id, title) in items {
                    submenu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)?;
                }
                menu.append(&submenu)?
            }
            Line::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
        }
    }
    tray.set_menu(Some(menu))?;
    Ok(())
}

/// A port forwarding rule as the menu shows it.
struct Rule<'a> {
    id: Id,
    label: &'a str,
    status: ForwardStatus,
}

struct HostEntry<'a> {
    id: Id,
    label: &'a str,
    last_connected_at: Option<i64>,
}

/// One line of the menu, before it becomes a system menu item.
#[derive(Debug, Clone, PartialEq)]
enum Line {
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

/// What the menu shows, and how many tunnels run (the number beside the glyph).
fn lines(rules: &[Rule], hosts: &[HostEntry], sessions: &[Session]) -> (Vec<Line>, usize) {
    let running = rules
        .iter()
        .filter(|r| matches!(r.status, ForwardStatus::Active))
        .count();
    let mut out = Vec::new();

    out.push(Line::Note(match (rules.len(), running) {
        (0, _) => "No port forwarding rules".to_owned(),
        (_, 0) => "No tunnels running".to_owned(),
        (all, n) => format!(
            "{n} of {all} {} running",
            if all == 1 { "tunnel" } else { "tunnels" }
        ),
    }));
    for rule in rules {
        let (on, title) = match &rule.status {
            ForwardStatus::Active => (true, rule.label.to_owned()),
            ForwardStatus::Starting => (true, format!("{} (starting…)", rule.label)),
            ForwardStatus::Failed { .. } => (false, format!("{} (failed)", rule.label)),
            ForwardStatus::Stopped => (false, rule.label.to_owned()),
        };
        out.push(Line::Toggle {
            id: format!("{PREFIX}forward:{}", rule.id),
            title,
            on,
        });
        if let ForwardStatus::Failed { error } = &rule.status {
            out.push(Line::Note(format!("    {}", shorten(error, ERROR_SHOWN))));
        }
    }

    if !sessions.is_empty() {
        out.push(Line::Separator);
        out.push(Line::Note("Open Sessions".to_owned()));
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
            title: "Connect To".to_owned(),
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
        title: "Open Elti".to_owned(),
    });
    out.push(Line::Item {
        id: format!("{PREFIX}forwards"),
        title: "Port Forwarding…".to_owned(),
    });
    out.push(Line::Separator);
    out.push(Line::Item {
        id: format!("{PREFIX}quit"),
        title: "Quit Elti".to_owned(),
    });
    (out, running)
}

/// The number beside the glyph: tunnels running, none when there are none.
fn set_count(tray: &TrayIcon<Wry>, running: usize) -> tauri::Result<()> {
    tray.set_title((running > 0).then(|| running.to_string()))?;
    let tooltip = match running {
        0 => "Elti".to_owned(),
        1 => "Elti, 1 tunnel running".to_owned(),
        n => format!("Elti, {n} tunnels running"),
    };
    tray.set_tooltip(Some(tooltip))
}

fn shorten(text: &str, limit: usize) -> String {
    let line = text.lines().next().unwrap_or_default();
    if line.chars().count() <= limit {
        return line.to_owned();
    }
    let cut: String = line.chars().take(limit - 1).collect();
    format!("{}…", cut.trim_end())
}

/// Acts on a click in the menu; `false` when the item is not one of ours.
pub fn handle(app: &AppHandle, id: &str) -> bool {
    let Some(action) = id.strip_prefix(PREFIX) else {
        return false;
    };
    let (what, arg) = action.split_once(':').unwrap_or((action, ""));
    match what {
        "forward" => toggle_forward(app, arg),
        "tab" => {
            show_main(app);
            let _ = app.emit_to("main", "tray", json!({ "action": "tab", "id": arg }));
        }
        "host" => {
            show_main(app);
            let _ = app.emit_to("main", "tray", json!({ "action": "connect", "id": arg }));
        }
        "forwards" => {
            show_main(app);
            let _ = app.emit_to("main", "tray", json!({ "action": "forwards" }));
        }
        "open" => show_main(app),
        "quit" => app.exit(0),
        _ => {}
    }
    true
}

/// Starts a rule that is off or failed, stops one that runs. A question the
/// start needs (a host key, a password) brings the main window up.
fn toggle_forward(app: &AppHandle, id: &str) {
    let Ok(id) = id.parse::<Id>() else { return };
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Ok(core) = state.core.clone() else { return };
    let running = matches!(
        core.forwards.statuses().get(&id),
        Some(ForwardStatus::Active | ForwardStatus::Starting)
    );
    if running {
        core.forwards.stop(id);
    } else {
        tauri::async_runtime::spawn(async move {
            // A failure is kept as the rule's state, and shown in the menu and the window.
            if let Err(e) = core.forwards.start(&core.ssh(), id).await {
                log::info!("a tunnel started from the menu bar failed: {e}");
            }
        });
    }
    // The check mark flips on click; the menu is built again to show the real state.
    refresh(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u128) -> Id {
        Id::from_u128(n)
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

    #[test]
    fn tunnels_say_how_they_are_and_failures_say_why() {
        let rules = [
            Rule { id: id(1), label: "Staging database", status: ForwardStatus::Active },
            Rule { id: id(2), label: "Browse from the bastion", status: ForwardStatus::Starting },
            Rule { id: id(3), label: "Preview", status: ForwardStatus::Stopped },
            Rule {
                id: id(4),
                label: "Grafana",
                status: ForwardStatus::Failed {
                    error: "127.0.0.1:3000 is already in use on this Mac. Stop what is listening there or change the port.".into(),
                },
            },
        ];
        let (lines, running) = lines(&rules, &[], &[]);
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

    fn id_str(n: u128) -> String {
        id(n).to_string()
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
        let (lines, running) = lines(&[], &hosts, &sessions);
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
    fn a_failure_is_cut_to_its_first_line() {
        assert_eq!(shorten("short", 10), "short");
        assert_eq!(shorten("first line\nsecond", 40), "first line");
        assert_eq!(shorten("a very long reason indeed", 10), "a very lo…");
    }
}
