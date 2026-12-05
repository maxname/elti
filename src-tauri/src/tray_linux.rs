//! Tauri's Linux tray uses AppIndicator. It receives native menu actions,
//! but cannot provide the icon's position for the desktop panel.

use std::time::Duration;

use gio::{
    BusType, Cancellable, DBusCallFlags,
    glib::{Variant, variant::ToVariant},
};
use sshterm_core::forward::ForwardStatus;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Wry};
use uuid::Uuid;

use super::{ID, PREFIX, sessions};
use crate::{AppState, i18n};

const WATCHER: &str = "org.kde.StatusNotifierWatcher";

pub(super) fn indicator_installed() -> bool {
    ["libayatana-appindicator3.so.1", "libappindicator3.so.1"]
        .iter()
        .any(|name| {
            // SAFETY: these are the two fixed system libraries the tray crate loads.
            unsafe { libloading::Library::new(*name) }.is_ok()
        })
}

fn has_host() -> bool {
    gio::bus_get_sync(BusType::Session, None::<&Cancellable>)
        .ok()
        .and_then(|bus| {
            bus.call_sync(
                Some(WATCHER),
                "/StatusNotifierWatcher",
                "org.freedesktop.DBus.Properties",
                "Get",
                Some(&(WATCHER, "IsStatusNotifierHostRegistered").to_variant()),
                None,
                DBusCallFlags::NO_AUTO_START,
                250,
                None::<&Cancellable>,
            )
            .ok()
        })
        .and_then(|reply| reply.get::<(Variant,)>())
        .and_then(|(value,)| value.get::<bool>())
        .unwrap_or(false)
}

pub fn can_restore(app: &AppHandle, shown: bool) -> bool {
    shown && app.tray_by_id(ID).is_some() && has_host()
}

/// The tray host can disappear while the app is hidden, for example when a
/// panel restarts. In that case the window comes back on its own.
pub(super) fn watch(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let Some(window) = app.get_webview_window(crate::window_chrome::MAIN) else {
                continue;
            };
            if window.is_visible().unwrap_or(true) {
                continue;
            }
            let handle = app.clone();
            let restorable =
                tauri::async_runtime::spawn_blocking(move || can_restore(&handle, true))
                    .await
                    .unwrap_or(true);
            if restorable {
                continue;
            }
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !window.is_visible().unwrap_or(true) {
                    crate::show_main(&handle);
                }
            });
        }
    });
}

fn item(app: &AppHandle, action: &str, title: &str) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, format!("{PREFIX}{action}"), title, true, None::<&str>)
}

pub(super) fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let language = i18n::current();
    let text = crate::menu_text::tray_menu(language);
    let t = |key| i18n::text(language, key, &[]);
    let menu = Menu::new(app)?;
    menu.append(&item(app, "open", &text.open)?)?;
    if let Some(state) = app.try_state::<AppState>()
        && let Ok(core) = &state.core
        && !core.vault.is_locked()
    {
        let vault = core.vault.snapshot();
        let statuses = core.forwards.statuses();
        if !vault.forwards.is_empty() {
            let submenu = Submenu::new(app, t("menuBar.tunnels"), true)?;
            for rule in vault.forwards {
                let (action, checked, enabled) = rule_action(statuses.get(&rule.id));
                submenu.append(&CheckMenuItem::with_id(
                    app,
                    format!("{PREFIX}{action}:{}", rule.id),
                    rule.label,
                    enabled,
                    checked,
                    None::<&str>,
                )?)?;
            }
            menu.append(&submenu)?;
        }
        let open = sessions();
        if !open.is_empty() {
            let submenu = Submenu::new(app, t("menuBar.sessions"), true)?;
            for session in open {
                submenu.append(&item(
                    app,
                    &format!("tab:{}", session.tab_id),
                    &session.title,
                )?)?;
            }
            menu.append(&submenu)?;
        }
        if !vault.hosts.is_empty() {
            let submenu = Submenu::new(app, t("menuBar.found"), true)?;
            for host in vault.hosts {
                submenu.append(&item(app, &format!("host:{}", host.id), &host.label)?)?;
            }
            menu.append(&submenu)?;
        }
        menu.append(&item(app, "forwards", &t("menuBar.forwards"))?)?;
    }
    menu.append(&item(app, "settings", &t("menuBar.settings"))?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item(app, "quit", &text.quit)?)?;
    Ok(menu)
}

fn rule_action(status: Option<&ForwardStatus>) -> (&'static str, bool, bool) {
    match status {
        Some(ForwardStatus::Active { .. }) => ("stop", true, true),
        Some(ForwardStatus::Starting) => ("start", false, false),
        _ => ("start", false, true),
    }
}

pub(super) fn toggle(app: &AppHandle, action: &str, id: &str) {
    let Ok(id) = Uuid::parse_str(id) else { return };
    let Some(core) = app
        .try_state::<AppState>()
        .and_then(|state| state.core.as_ref().ok().cloned())
    else {
        return;
    };
    if core.vault.is_locked() {
        crate::show_main(app);
        return;
    }
    if action == "stop" {
        core.forwards.stop(id);
    } else {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = core.forwards.start(&core.ssh(), id).await {
                log::info!("Could not start a forward from the tray: {error}");
                let _ = app.emit("forward-status", serde_json::json!({"id": id, "status": ForwardStatus::Failed { error: error.describe() }}));
                super::refresh(&app);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_checks_running_rules_and_ignores_starting_ones() {
        assert_eq!(rule_action(None), ("start", false, true));
        assert_eq!(
            rule_action(Some(&ForwardStatus::Starting)),
            ("start", false, false)
        );
        assert_eq!(
            rule_action(Some(&ForwardStatus::Active { since: 1 })),
            ("stop", true, true)
        );
    }
}
