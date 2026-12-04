//! Quitting, from the menu bar, the menu bar item or the main window's close
//! button: with sessions open, and Ask before quitting on (Settings ›
//! General), the main window asks first and quits on a yes (`app_quit`).

use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

/// Whether the settings ask to be asked before quitting.
pub(crate) fn asks(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .and_then(|state| {
            state
                .core
                .as_ref()
                .ok()
                .map(|core| core.settings.get().general.ask_before_quitting)
        })
        .unwrap_or(false)
}

/// What to do about a request to quit.
#[derive(Debug, PartialEq, Eq)]
pub enum Quit {
    /// Quit now.
    Now,
    /// The main window knows what is open: it asks, or quits at once.
    AskTheWindow,
}

/// With nothing to ask with (no main window) or no wish to be asked, Elti
/// quits at once.
pub fn decide(asks: bool, has_window: bool) -> Quit {
    if asks && has_window {
        Quit::AskTheWindow
    } else {
        Quit::Now
    }
}

pub fn request(app: &AppHandle) {
    let window = app.get_webview_window("main");
    match decide(asks(app), window.is_some()) {
        Quit::Now => app.exit(0),
        Quit::AskTheWindow => {
            // The question is asked where it can be seen.
            crate::show_main(app);
            let _ = app.emit_to("main", "menu", "quit");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quits_at_once_unless_the_window_is_there_to_ask() {
        assert_eq!(decide(true, true), Quit::AskTheWindow);
        assert_eq!(decide(false, true), Quit::Now);
        assert_eq!(decide(true, false), Quit::Now);
        assert_eq!(decide(false, false), Quit::Now);
    }
}
