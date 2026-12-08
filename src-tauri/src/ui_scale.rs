//! The size of the whole interface on a computer (Settings › General,
//! 90 to 125 %): each window asks for the scale the settings name as it reads
//! them (src/lib/uiScale.ts), and the web view draws the page that much
//! larger, as a browser's zoom does. A window's smallest size grows with the
//! scale, so that what fitted at 100 % still fits.
//!
//! The menu bar item's panel is not scaled: it is a window of a fixed size.

use sshterm_core::settings::ui_scale;
use tauri::{LogicalSize, WebviewWindow};

use crate::{settings_window, window_chrome};

/// The smallest a window may be at 100 %: the main one as tauri.conf.json
/// has it, Settings as settings_window.rs builds it.
fn smallest(label: &str) -> Option<(u32, u32)> {
    match label {
        window_chrome::MAIN => Some((760, 480)),
        settings_window::LABEL => Some((640, 520)),
        _ => None,
    }
}

/// The smallest the window `label` may be with the interface at `percent`.
/// Below 100 % it stays as it is: the page then has room to spare.
pub fn smallest_at(label: &str, percent: u16) -> Option<(f64, f64)> {
    let percent = u32::from(ui_scale(percent).max(100));
    // In whole numbers, rounded up: 760 at 110 % is 836, not a little over it.
    let scaled = |size: u32| f64::from((size * percent).div_ceil(100));
    smallest(label).map(|(width, height)| (scaled(width), scaled(height)))
}

/// Draws the page of `window` at `percent` of its size; out of range, the
/// nearest scale the settings keep.
#[tauri::command]
pub fn window_scale(window: WebviewWindow, percent: u16) {
    let Some((width, height)) = smallest_at(window.label(), percent) else {
        return;
    };
    if let Err(e) = window.set_zoom(f64::from(ui_scale(percent)) / 100.0) {
        log::warn!("the interface could not be scaled: {e}");
        return;
    }
    let _ = window.set_min_size(Some(LogicalSize::new(width, height)));
    // A window smaller than it may now be grows to it.
    if let (Ok(size), Ok(factor)) = (window.inner_size(), window.scale_factor()) {
        let now = size.to_logical::<f64>(factor);
        if now.width < width || now.height < height {
            let _ = window.set_size(LogicalSize::new(
                now.width.max(width),
                now.height.max(height),
            ));
        }
    }
}

/// Puts `window` on the whole screen, or back: View › Enter Full Screen is
/// the system's own on a Mac, and this is the palette's, everywhere.
#[tauri::command]
pub fn window_full_screen(window: WebviewWindow) {
    let full = window.is_fullscreen().unwrap_or(false);
    if let Err(e) = window.set_fullscreen(!full) {
        log::warn!("the window could not change to or from the full screen: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_may_not_be_smaller_than_what_fits_at_its_scale() {
        assert_eq!(smallest_at("main", 100), Some((760.0, 480.0)));
        assert_eq!(smallest_at("main", 125), Some((950.0, 600.0)));
        assert_eq!(smallest_at("main", 110), Some((836.0, 528.0)));
        assert_eq!(smallest_at("settings", 125), Some((800.0, 650.0)));
        // Smaller text needs no more room, and no less is allowed.
        assert_eq!(smallest_at("main", 90), Some((760.0, 480.0)));
        // Out of range is the nearest scale.
        assert_eq!(smallest_at("main", 400), smallest_at("main", 125));
        assert_eq!(smallest_at("main", 0), smallest_at("main", 90));
        // The menu bar item's panel keeps its size.
        assert_eq!(smallest_at("tray", 125), None);
    }

    #[test]
    fn the_smallest_sizes_are_the_ones_the_windows_are_built_with() {
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains("\"minWidth\": 760") && conf.contains("\"minHeight\": 480"));
        let settings = include_str!("settings_window.rs");
        assert!(settings.contains(".min_inner_size(640.0, 520.0)"));
    }
}
