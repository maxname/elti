//! The Settings window: one of a kind, opened from the menu (Cmd+,), the
//! command palette or Ctrl+, and brought to the front when it is open already.
//! It loads the same frontend, which tells it apart by the window's label.
//! On Windows it goes without the system's frame, as the main window does,
//! and the page draws its title bar with Close (window_chrome.rs).
//!
//! A phone has one window: there Settings is a tab of the main one, and
//! opening it tells the page to show that tab (`show-settings`).

#[cfg(desktop)]
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use tauri::AppHandle;

#[cfg(desktop)]
use crate::i18n;

#[cfg_attr(mobile, allow(dead_code))]
pub const LABEL: &str = "settings";

#[cfg(mobile)]
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    use tauri::Emitter;
    app.emit_to(crate::window_chrome::MAIN, "show-settings", ())
}

#[cfg(desktop)]
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }
    // What the screen has for windows, in the points a window is sized in.
    let room = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| f64::from(monitor.work_area().size.height) / monitor.scale_factor());
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title(title())
        .inner_size(760.0, opening_height(room))
        .min_inner_size(640.0, 520.0)
        .minimizable(false)
        .maximizable(false);
    let builder = crate::window_chrome::framed(builder);
    // On a Mac the page draws the title bar itself, under the traffic lights.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 21.0));
    let window = builder.build()?;
    crate::window_chrome::finish(&window);
    Ok(())
}

/// As tall as General is long, so that it opens without a scroll.
#[cfg(desktop)]
const HEIGHT: f64 = 740.0;
/// The smallest it goes, as `open` builds it.
#[cfg(desktop)]
const SMALLEST_HEIGHT: f64 = 520.0;
/// Left of the screen's room for the window's own title bar and edges.
#[cfg(desktop)]
const FRAME: f64 = 48.0;

/// The height the window opens at: its own, less on a screen too short for
/// it (a small laptop with a taskbar), never under the smallest it goes.
#[cfg(desktop)]
fn opening_height(room: Option<f64>) -> f64 {
    match room {
        Some(room) => HEIGHT.min(room - FRAME).max(SMALLEST_HEIGHT),
        None => HEIGHT,
    }
}

/// The title it opens with; the page names its section in it once it is up.
#[cfg(desktop)]
fn title() -> String {
    i18n::t("native.window.settings", &[])
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[test]
    fn the_window_opens_no_taller_than_the_screen_has_room_for() {
        assert_eq!(opening_height(None), 740.0);
        assert_eq!(opening_height(Some(1040.0)), 740.0);
        // 768 points with a taskbar of 40.
        assert_eq!(opening_height(Some(728.0)), 680.0);
        assert_eq!(opening_height(Some(400.0)), 520.0);
    }
}
