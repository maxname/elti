//! Elti in the macOS menu bar: the glyph, the number of tunnels running next
//! to it, and a menu that turns tunnels on and off, brings back an open
//! session or connects to a host without going through the window first.
//!
//! The menu is the system's own and is built again whenever what it shows
//! changes: a tunnel's state (from the core), the vault or the open sessions
//! (from the main window, through `tray_update`), or the settings.

use std::sync::Mutex;

use serde_json::json;
use sshterm_core::forward::ForwardStatus;
use sshterm_core::model::Id;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::i18n;
use crate::menu_text::{HostEntry, Line, PREFIX, Rule, Session, lines, tooltip};
use crate::{AppState, show_main};

const ID: &str = "elti";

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
    let (lines, running) = lines(i18n::current(), &rules, &hosts, &sessions);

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

/// The number beside the glyph: tunnels running, none when there are none.
fn set_count(tray: &TrayIcon<Wry>, running: usize) -> tauri::Result<()> {
    tray.set_title((running > 0).then(|| running.to_string()))?;
    tray.set_tooltip(Some(tooltip(i18n::current(), running)))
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
        "quit" => crate::quit::request(app, crate::quit::Path::Menu),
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
        Some(ForwardStatus::Active { .. } | ForwardStatus::Starting)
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
