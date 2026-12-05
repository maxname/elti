//! Elti in the macOS menu bar and in the Windows system tray: the glyph, the
//! number of tunnels running (beside it on a Mac, in its tooltip on
//! Windows), and the panel a click on it opens (tray_panel.rs), which turns
//! tunnels on and off, brings back an open session or connects to a host
//! without going through the window first.
//!
//! The glyph is brought up to date whenever what it says changes: a tunnel's
//! state (from the core), the open sessions (from the main window, through
//! `tray_update`, which the panel hears too), or the settings.
//!
//! What differs is the system's way: a Mac opens the panel on a press and
//! colours the template glyph itself; Windows opens it on a left click and
//! keeps a short system menu (Open Elti, Quit Elti) for a right one, and is
//! given the glyph in the colour of the taskbar (tray_glyph.rs), drawn again
//! when the taskbar turns light or dark.

use std::sync::Mutex;

use serde_json::json;
use sshterm_core::forward::ForwardStatus;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use tauri::image::Image;
#[cfg(windows)]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
#[cfg(not(target_os = "linux"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::i18n;
use crate::menu_text::{PREFIX, Session, tooltip};
#[cfg(not(target_os = "linux"))]
use crate::tray_panel;
use crate::{AppState, show_main};

#[cfg(target_os = "linux")]
#[path = "tray_linux.rs"]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::can_restore;

const ID: &str = "elti";

static SESSIONS: Mutex<Vec<Session>> = Mutex::new(Vec::new());

/// The press that opens the panel: a Mac opens the menus of its menu bar on
/// the press, Windows its flyouts on the release.
#[cfg(target_os = "macos")]
const OPENS_ON: MouseButtonState = MouseButtonState::Down;
#[cfg(windows)]
const OPENS_ON: MouseButtonState = MouseButtonState::Up;

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if !linux::indicator_installed() {
        log::info!("No AppIndicator library is available for Elti's tray icon");
        return Ok(());
    }
    let builder = TrayIconBuilder::with_id(ID).tooltip("Elti");
    #[cfg(not(target_os = "linux"))]
    let builder = builder
        // The panel on a (left) click; on Windows the short menu on a right one.
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state,
                rect,
                ..
            } = event
                && button_state == OPENS_ON
            {
                tray_panel::toggle(tray.app_handle(), rect);
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.icon_templated(Image::from_bytes(crate::tray_glyph::TEMPLATE)?);
    #[cfg(windows)]
    let builder = builder
        .icon(crate::tray_glyph::glyph(taskbar::light())?)
        .menu(&short_menu(app)?);
    #[cfg(target_os = "linux")]
    let builder = builder
        .icon(Image::from_bytes(include_bytes!("../icons/32x32.png"))?)
        .temp_dir_path(app.path().app_cache_dir()?.join("tray"))
        .menu(&linux::menu(app)?);
    builder.build(app)?;
    #[cfg(windows)]
    taskbar::watch(app);
    #[cfg(not(target_os = "linux"))]
    if let Err(e) = tray_panel::create(app) {
        log::error!("the menu bar panel could not be made: {e}");
    }
    #[cfg(target_os = "linux")]
    linux::watch(app);
    refresh(app);
    Ok(())
}

/// The sessions open in the main window have changed; the panel lists them.
pub fn set_sessions(app: &AppHandle, sessions: Vec<Session>) {
    #[cfg(not(target_os = "linux"))]
    let payload = sessions.clone();
    *SESSIONS.lock().unwrap_or_else(|e| e.into_inner()) = sessions;
    #[cfg(not(target_os = "linux"))]
    let _ = app.emit_to(tray_panel::LABEL, "tray-sessions", payload);
    refresh(app);
}

/// The sessions open in the main window, for the panel.
pub fn sessions() -> Vec<Session> {
    SESSIONS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Brings the glyph up to date with the state of things now. Safe to call
/// from any thread: the work is done on the main one.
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
        #[cfg(not(target_os = "linux"))]
        tray_panel::hide(app);
        return Ok(());
    };
    let shown = core.settings.get().general.menu_bar;
    tray.set_visible(shown)?;
    #[cfg(not(target_os = "linux"))]
    if !shown {
        tray_panel::hide(app);
    }
    // On Windows the icon is the only way back to a hidden window: taken
    // away while the window is hidden, it brings the window back first.
    #[cfg(any(windows, target_os = "linux"))]
    if !shown
        && app
            .get_webview_window(crate::window_chrome::MAIN)
            .is_some_and(|w| !w.is_visible().unwrap_or(true))
    {
        show_main(app);
    }

    let statuses = core.forwards.statuses();
    let running = core
        .vault
        .snapshot()
        .forwards
        .iter()
        .filter(|f| matches!(statuses.get(&f.id), Some(ForwardStatus::Active { .. })))
        .count();
    set_count(&tray, running)?;
    #[cfg(not(target_os = "linux"))]
    tray_panel::rename(app);
    #[cfg(windows)]
    {
        taskbar::paint(&tray)?;
        // In the language of the moment.
        tray.set_menu(Some(short_menu(app)?))?;
    }
    #[cfg(target_os = "linux")]
    tray.set_menu(Some(linux::menu(app)?))?;
    Ok(())
}

/// The short menu a right click on the icon opens on Windows: back to the
/// window, and out, for when the panel is not what is wanted.
#[cfg(windows)]
fn short_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let text = crate::menu_text::tray_menu(i18n::current());
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        format!("{PREFIX}open"),
        text.open,
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        format!("{PREFIX}quit"),
        text.quit,
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// The number beside the glyph: tunnels running, none when there are none.
/// Windows shows no text beside an icon: there the tooltip says it.
fn set_count(tray: &TrayIcon<Wry>, running: usize) -> tauri::Result<()> {
    tray.set_title((running > 0).then(|| running.to_string()))?;
    tray.set_tooltip(Some(tooltip(i18n::current(), running)))
}

/// Acts on a click in the Windows icon's short menu; `false` when the item
/// is not one of ours.
pub fn handle(app: &AppHandle, id: &str) -> bool {
    let Some(action) = id.strip_prefix(PREFIX) else {
        return false;
    };
    let (what, arg) = action.split_once(':').unwrap_or((action, ""));
    act(app, what, arg);
    true
}

/// Does what was chosen in the panel or the short menu.
pub fn act(app: &AppHandle, what: &str, arg: &str) {
    match what {
        #[cfg(target_os = "linux")]
        "start" | "stop" => linux::toggle(app, what, arg),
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
        "settings" => {
            if let Err(e) = crate::settings_window::open(app) {
                log::error!("the Settings window could not be opened: {e}");
            }
        }
        // The same way out as Cmd+Q: with sessions open, Elti may ask first.
        "quit" => crate::quit::request(app, crate::quit::Path::Menu),
        _ => log::warn!("the menu bar panel asked for {what}, which is not a thing it does"),
    }
}

/// Whether the Windows taskbar is light or dark, and the glyph in its colour.
#[cfg(windows)]
mod taskbar {
    use std::sync::Mutex;

    use tauri::tray::TrayIcon;
    use tauri::{AppHandle, Wry};
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET, RRF_RT_REG_DWORD,
        RegCloseKey, RegGetValueW, RegNotifyChangeKeyValue, RegOpenKeyExW,
    };

    use crate::tray_glyph::{PERSONALIZE, SYSTEM_USES_LIGHT_THEME, glyph, light_taskbar};

    /// The taskbar the glyph was last drawn for: light or not.
    static PAINTED: Mutex<Option<bool>> = Mutex::new(None);

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// Whether the taskbar is light now.
    pub fn light() -> bool {
        let key = wide(PERSONALIZE);
        let name = wide(SYSTEM_USES_LIGHT_THEME);
        let mut value: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: NUL-terminated wide strings, and a u32 with its size for a DWORD.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&raw mut value).cast(),
                &mut size,
            )
        };
        light_taskbar((status == 0).then_some(value))
    }

    /// Draws the glyph again if the taskbar turned light or dark since.
    pub fn paint(tray: &TrayIcon<Wry>) -> tauri::Result<()> {
        let light = light();
        let mut painted = PAINTED.lock().unwrap_or_else(|e| e.into_inner());
        if *painted != Some(light) {
            tray.set_icon(Some(glyph(light)?))?;
            *painted = Some(light);
        }
        Ok(())
    }

    /// Watches the taskbar's colour: Windows writes it under Personalize when
    /// the mode changes, and the menu is built again, the glyph with it. The
    /// thread waits for as long as Elti runs; it ends with the process.
    pub fn watch(app: &AppHandle) {
        let app = app.clone();
        let started = std::thread::Builder::new()
            .name("taskbar-colour".into())
            .spawn(move || {
                let path = wide(PERSONALIZE);
                let mut key: HKEY = std::ptr::null_mut();
                // SAFETY: a NUL-terminated wide string, and a place for the key.
                if unsafe {
                    RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, KEY_NOTIFY, &mut key)
                } != 0
                {
                    log::info!("the taskbar's colour cannot be watched");
                    return;
                }
                // Other values live under the key too (the apps' mode, the
                // accent colour): only a taskbar turned light or dark counts.
                let mut was = light();
                // SAFETY: an open key; no event, so each call waits for the next change.
                while unsafe {
                    RegNotifyChangeKeyValue(
                        key,
                        0,
                        REG_NOTIFY_CHANGE_LAST_SET,
                        std::ptr::null_mut(),
                        0,
                    )
                } == 0
                {
                    let now = light();
                    if now != was {
                        was = now;
                        super::refresh(&app);
                    }
                }
                // SAFETY: the key opened above, closed once.
                unsafe { RegCloseKey(key) };
            });
        if let Err(e) = started {
            log::info!("the taskbar's colour cannot be watched: {e}");
        }
    }
}
