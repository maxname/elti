//! Elti in the macOS menu bar and in the Windows system tray: the glyph, the
//! number of tunnels running (beside it on a Mac, in its tooltip on
//! Windows), and a menu that turns tunnels on and off, brings back an open
//! session or connects to a host without going through the window first.
//!
//! The menu is the system's own and is built again whenever what it shows
//! changes: a tunnel's state (from the core), the vault or the open sessions
//! (from the main window, through `tray_update`), or the settings.
//!
//! The same menu on both. What differs is the system's way: a Mac opens the
//! menu on a click and colours the template glyph itself; Windows opens it
//! on a right click, brings the window back on a left one, and is given the
//! glyph in the colour of the taskbar (tray_glyph.rs), drawn again when the
//! taskbar turns light or dark.

use std::sync::Mutex;

use serde_json::json;
use sshterm_core::forward::ForwardStatus;
use sshterm_core::model::Id;
#[cfg(target_os = "macos")]
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(windows)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::i18n;
use crate::menu_text::{HostEntry, Line, PREFIX, Rule, Session, lines, tooltip};
use crate::{AppState, show_main};

const ID: &str = "elti";

static SESSIONS: Mutex<Vec<Session>> = Mutex::new(Vec::new());

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let builder = TrayIconBuilder::with_id(ID)
        .tooltip("Elti")
        .menu(&Menu::new(app)?);
    #[cfg(target_os = "macos")]
    let builder = builder
        .icon_templated(Image::from_bytes(crate::tray_glyph::TEMPLATE)?)
        .show_menu_on_left_click(true);
    #[cfg(windows)]
    let builder = builder
        .icon(crate::tray_glyph::glyph(taskbar::light())?)
        // The menu on a right click; a left click brings the window back.
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    builder.build(app)?;
    #[cfg(windows)]
    taskbar::watch(app);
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
    let shown = core.settings.get().general.menu_bar;
    tray.set_visible(shown)?;
    // On Windows the icon is the only way back to a hidden window: taken
    // away while the window is hidden, it brings the window back first.
    #[cfg(windows)]
    if !shown
        && app
            .get_webview_window(crate::window_chrome::MAIN)
            .is_some_and(|w| !w.is_visible().unwrap_or(true))
    {
        show_main(app);
    }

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
    #[cfg(windows)]
    taskbar::paint(&tray)?;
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
/// Windows shows no text beside an icon: there the tooltip says it.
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
