//! The Settings window: one of a kind, opened from the menu (Cmd+,), the
//! command palette or Ctrl+, and brought to the front when it is open already.
//! It loads the same frontend, which tells it apart by the window's label.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::i18n;

pub const LABEL: &str = "settings";

pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title(title())
        .inner_size(760.0, 640.0)
        .min_inner_size(640.0, 520.0)
        .minimizable(false)
        .maximizable(false);
    // On a Mac the page draws the title bar itself, under the traffic lights.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 21.0));
    builder.build()?;
    Ok(())
}

/// The title it opens with; the page names its section in it once it is up.
fn title() -> String {
    i18n::t("native.window.settings", &[])
}
