//! The menu bar item's panel: a small window without a frame under the glyph
//! in the macOS menu bar (beside the icon in the Windows system tray), drawn
//! by the page as MenuBar.dc.html has it (src/views/MenuBarPanel.tsx), where
//! a system menu used to be.
//!
//! It is made once, hidden, with the menu bar item, so that a click shows it
//! at once. A click on the icon puts it up next to the icon, on the screen
//! the icon is on (tray_place.rs); a click outside it, Esc, a second click
//! on the icon or anything chosen in it takes it away. The page says how
//! tall it is (`tray_panel_resize`) and what was chosen (`tray_panel_act`).
//!
//! On a Mac it is a panel that does not activate Elti (mac_panel.rs): the
//! app being worked in stays in front and the main window stays behind it,
//! while the search field has the keyboard. On Windows it is an ordinary
//! window kept on top, without a taskbar button, that goes when it loses
//! the keyboard.

use std::sync::Mutex;
use std::time::Instant;

use tauri::Rect as IconRect;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::tray_place::{self, Align, Rect, Screen};

pub const LABEL: &str = "tray";
/// As wide as MenuBar.dc.html draws it.
const WIDTH: f64 = 330.0;
/// Until the page has said how tall it is.
const FIRST_HEIGHT: f64 = 360.0;

/// The icon the panel opened from, in the units the panel is placed in
/// (points on a Mac, pixels on Windows), and the screen it is on.
#[derive(Clone, Copy)]
struct Anchor {
    icon: Rect,
    screen: Screen,
}

struct State {
    anchor: Option<Anchor>,
    /// How tall the page says it is, in points (CSS pixels).
    height: f64,
    /// When it last went away by losing the keyboard.
    blurred_at: Option<Instant>,
}

static STATE: Mutex<State> = Mutex::new(State {
    anchor: None,
    height: FIRST_HEIGHT,
    blurred_at: None,
});

fn state() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Makes the panel, hidden. Main thread (the app's setup).
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title(title())
        .inner_size(WIDTH, FIRST_HEIGHT)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .closable(false)
        .decorations(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .shadow(true)
        .focused(false)
        .visible(false);
    // A click in it acts at once, even before it has the keyboard.
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    crate::mac_panel::convert(&window)?;
    // Corners rounded as the system rounds a flyout's.
    #[cfg(windows)]
    crate::window_chrome::finish(&window);
    Ok(())
}

/// The panel's name as a window, in the language of the moment.
fn title() -> String {
    crate::menu_text::panel_title(crate::i18n::current(), cfg!(target_os = "macos"))
}

/// Names the panel again in the language just chosen.
pub fn rename(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.set_title(&title());
    }
}

/// A click on the icon at `icon` (in pixels, as the system tray reports it):
/// the panel comes up there, or goes if it is up.
pub fn toggle(app: &AppHandle, icon: IconRect) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let shown = window.is_visible().unwrap_or(false);
    let blurred_ago = state().blurred_at.map(|at| at.elapsed());
    if !tray_place::click_opens(shown, blurred_ago) {
        hide(app);
        return;
    }
    let Some(anchor) = anchor(app, icon) else {
        log::warn!("no screen to put the menu bar panel on");
        return;
    };
    state().anchor = Some(anchor);
    place(&window);
    // The page reads the vault and the tunnels again, and puts the keyboard in its search field.
    let _ = window.emit("tray-panel-shown", ());
    show(&window);
}

/// Takes the panel away, if it is up.
pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL)
        && window.is_visible().unwrap_or(false)
    {
        let _ = window.hide();
    }
}

/// The panel lost the keyboard: a click elsewhere, another app, the icon itself.
pub fn blurred(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        state().blurred_at = Some(Instant::now());
        let _ = window.hide();
    }
}

/// The page is `height` points tall: the panel takes that, as much as the
/// screen has room for (the page scrolls the rest).
pub fn resize(app: &AppHandle, height: f64) {
    if !height.is_finite() || height <= 0.0 {
        return;
    }
    state().height = height.ceil();
    if let Some(window) = app.get_webview_window(LABEL) {
        place(&window);
    }
}

/// Sizes and places the panel by its icon; before the first click, sizes it only.
fn place(window: &WebviewWindow) {
    let (anchor, height) = {
        let state = state();
        (state.anchor, state.height)
    };
    let Some(Anchor { icon, screen }) = anchor else {
        let _ = window.set_size(tauri::LogicalSize::new(WIDTH, height));
        return;
    };
    #[cfg(target_os = "macos")]
    {
        let (x, y, h) = tray_place::place(
            &screen,
            icon,
            (WIDTH, height),
            Align::Start,
            tray_place::MAC,
        );
        let _ = window.set_size(tauri::LogicalSize::new(WIDTH, h));
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
    #[cfg(windows)]
    {
        let scale = screen.scale;
        let spacing = tray_place::Spacing {
            gap: tray_place::WINDOWS.gap * scale,
            margin: tray_place::WINDOWS.margin * scale,
        };
        let size = (WIDTH * scale, height * scale);
        let (x, y, h) = tray_place::place(&screen, icon, size, Align::Centre, spacing);
        // Moved to its screen first, so that a change of scale there does not undo the size.
        let _ = window.set_position(tauri::PhysicalPosition::new(
            x.round() as i32,
            y.round() as i32,
        ));
        let _ = window.set_size(tauri::PhysicalSize::new(
            size.0.round() as u32,
            h.round() as u32,
        ));
    }
}

/// The icon and its screen in the units the panel is placed in.
#[cfg(target_os = "macos")]
fn anchor(_app: &AppHandle, icon: IconRect) -> Option<Anchor> {
    // Screens of different scales overlap in pixels, not in points: the
    // screen is the one under the pointer (which has just clicked the icon),
    // and the icon's pixels are that screen's.
    let screens = crate::mac_panel::screens();
    let screen = *tray_place::screen_at(&screens, crate::mac_panel::pointer())?;
    Some(Anchor {
        icon: in_units(icon, screen.scale),
        screen,
    })
}

/// The icon and its screen in pixels, as Windows lays the desktop out.
#[cfg(windows)]
fn anchor(app: &AppHandle, icon: IconRect) -> Option<Anchor> {
    let screens: Vec<Screen> = app
        .available_monitors()
        .ok()?
        .iter()
        .map(|monitor| {
            let (position, size) = (monitor.position(), monitor.size());
            let work = monitor.work_area();
            Screen {
                frame: Rect::new(
                    position.x.into(),
                    position.y.into(),
                    size.width.into(),
                    size.height.into(),
                ),
                work: Rect::new(
                    work.position.x.into(),
                    work.position.y.into(),
                    work.size.width.into(),
                    work.size.height.into(),
                ),
                scale: monitor.scale_factor(),
            }
        })
        .collect();
    let icon = in_units(icon, 1.0);
    let centre = (icon.x + icon.w / 2.0, icon.y + icon.h / 2.0);
    let screen = *tray_place::screen_at(&screens, centre)?;
    Some(Anchor { icon, screen })
}

/// The icon's rectangle, its pixels divided by `scale`.
fn in_units(icon: IconRect, scale: f64) -> Rect {
    let position = icon.position.to_physical::<f64>(1.0);
    let size = icon.size.to_physical::<f64>(1.0);
    Rect::new(
        position.x / scale,
        position.y / scale,
        size.width / scale,
        size.height / scale,
    )
}

/// Puts the panel up with the keyboard in it.
fn show(window: &WebviewWindow) {
    // Not `show` and `set_focus` on a Mac: they would activate Elti, and
    // bring the main window up with it.
    #[cfg(target_os = "macos")]
    crate::mac_panel::show(window);
    #[cfg(windows)]
    {
        let _ = window.show();
        let _ = window.set_focus();
    }
}
