//! Open Elti when I log in (Settings › General): a login item on macOS, the
//! Run key on Windows, an XDG autostart entry on Linux, through
//! `tauri-plugin-autostart`. The system keeps the truth of it, since the
//! user may take Elti out of the login items there: at the start the
//! setting is brought in line with what the system says.

use sshterm_core::Error;
use sshterm_core::error::Described;
use sshterm_core::settings::Settings;
use tauri::AppHandle;

#[cfg(desktop)]
use tauri_plugin_autostart::ManagerExt;

#[cfg(desktop)]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_autostart::Builder::new().build()
}

/// Whether the system starts Elti at login now; `None` when it cannot tell.
fn enabled(app: &AppHandle) -> Option<bool> {
    #[cfg(desktop)]
    {
        app.autolaunch()
            .is_enabled()
            .map_err(|e| log::warn!("whether Elti opens at login cannot be read: {e}"))
            .ok()
    }
    #[cfg(mobile)]
    {
        let _ = app;
        None
    }
}

/// The setting as the system has it, when that differs from what is kept:
/// `Some` with the settings to keep instead.
pub fn reconcile(app: &AppHandle, settings: &Settings) -> Option<Settings> {
    let system = enabled(app)?;
    (system != settings.general.open_at_login).then(|| {
        let mut changed = settings.clone();
        changed.general.open_at_login = system;
        changed
    })
}

/// Asks the system to start Elti at login, or not to.
pub fn apply(app: &AppHandle, open: bool) -> Result<(), Described> {
    #[cfg(desktop)]
    {
        let manager = app.autolaunch();
        let done = if open {
            manager.enable()
        } else {
            manager.disable()
        };
        done.map_err(|e| not_changed(open, e.to_string()))
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(not_changed(open, "not on this platform".into()))
    }
}

fn not_changed(open: bool, reason: String) -> Described {
    Error::coded(
        if open {
            "loginItemNotAdded"
        } else {
            "loginItemNotRemoved"
        },
        format!(
            "the system would not {} Elti at login: {reason}",
            if open { "start" } else { "stop starting" }
        ),
        [("reason", reason)],
    )
    .describe()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_item_that_failed_says_which_way_and_why() {
        let added = not_changed(true, "denied".into());
        assert_eq!(added.code, "loginItemNotAdded");
        assert_eq!(added.args["reason"], "denied");
        let removed = not_changed(false, "denied".into());
        assert_eq!(removed.code, "loginItemNotRemoved");
    }
}
