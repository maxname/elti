//! The windows' frames.
//!
//! On a Mac the page draws the title bar under the traffic lights
//! (`titleBarStyle: Overlay` in tauri.conf.json). On Windows the page draws
//! all of it, the Minimize, Maximize and Close buttons included
//! (WinHosts.dc.html), so the window goes without the system's frame; the
//! system still gives it its shadow, its edges to resize by, its system menu
//! and, on Windows 11, corners rounded to 8 px. The Settings window is
//! framed the same way. Elsewhere the system's title bar stays.
//!
//! tauri.conf.json describes the main window but leaves it to `create_main`
//! (`"create": false`), so that the frame is right from the first frame
//! rather than taken off a window already on screen.

// Snap Layouts and the system menu are a Windows matter; elsewhere only the
// tests use that half.
#![cfg_attr(not(windows), allow(dead_code))]

#[cfg(desktop)]
use tauri::Manager;
use tauri::utils::config::WindowConfig;
use tauri::{AppHandle, Runtime, WebviewWindow, WebviewWindowBuilder};

pub const MAIN: &str = "main";

/// Whether the page draws the whole title bar, window buttons included.
pub const OWN_TITLE_BAR: bool = cfg!(windows);

/// The main window as tauri.conf.json describes it, with the frame this
/// platform gets.
fn main_config(mut config: WindowConfig, own_title_bar: bool) -> WindowConfig {
    if own_title_bar {
        config.decorations = false;
        // Without its frame a window keeps the system's shadow and edges only
        // when asked; Windows 11 then also rounds its corners.
        config.shadow = true;
    }
    // Made here, now: Tauri would otherwise make it again.
    config.create = true;
    config
}

/// Opens the main window.
pub fn create_main(app: &AppHandle) -> tauri::Result<()> {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .cloned()
    else {
        return Ok(());
    };
    let window =
        WebviewWindowBuilder::from_config(app, &main_config(config, OWN_TITLE_BAR))?.build()?;
    finish(&window);
    Ok(())
}

/// A window made in code (Settings) with the frame this platform gets: on
/// Windows none, the page drawing the title bar, as for the main window.
/// Phones have one window, without a frame to speak of.
#[cfg(desktop)]
pub fn framed<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    if OWN_TITLE_BAR {
        builder.decorations(false).shadow(true)
    } else {
        builder
    }
}

/// What a window without the system's frame needs once it is made: corners
/// rounded as the system rounds a window's.
pub fn finish<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(windows)]
    win::round_corners(window);
    let _ = window;
}

/// Snap Layouts came with Windows 11, build 22000.
const SNAP_LAYOUTS_SINCE: u32 = 22000;

fn offers_snap_layouts(build: u32) -> bool {
    build >= SNAP_LAYOUTS_SINCE
}

/// Virtual-key codes: the left Windows key, and Z.
const VK_LWIN: u16 = 0x5B;
const VK_Z: u16 = 0x5A;

/// Win+Z, which brings up Snap Layouts for the window in front: each key
/// down, then up in the reverse order, as `(key, up)`.
const WIN_Z: [(u16, bool); 4] = [
    (VK_LWIN, false),
    (VK_Z, false),
    (VK_Z, true),
    (VK_LWIN, true),
];

/// Whether to ask for Snap Layouts: only for our window while it is the one
/// in front (Win+Z acts on whatever window is), only where there are any, and
/// not when the user turned off "Show snap layouts when I hover over a
/// window's maximize button" (`EnableSnapAssistFlyout` is 0; no value is on).
fn should_show_snap_layouts(ours_in_front: bool, build: u32, on_hover: Option<u32>) -> bool {
    ours_in_front && offers_snap_layouts(build) && on_hover != Some(0)
}

/// Brings up Snap Layouts under the Maximize button the page draws, as
/// hovering the system's own Maximize button does. A frameless window has no
/// system button for the pointer to rest on, so the page asks after the
/// same pause and the shell presses Win+Z for it. Does nothing outside
/// Windows 11 or when the window is not in front.
pub fn snap_layouts(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    win::snap_layouts(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// The commands of a window's system menu (`SC_…` in WinUser.h), in the
/// order the menu lists them; Close comes last, after a separator.
const SC_RESTORE: u32 = 0xF120;
const SC_MOVE: u32 = 0xF010;
const SC_SIZE: u32 = 0xF000;
const SC_MINIMIZE: u32 = 0xF020;
const SC_MAXIMIZE: u32 = 0xF030;
const SC_CLOSE: u32 = 0xF060;

/// What a window is and may do, as its system menu needs to know.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Shape {
    maximized: bool,
    minimized: bool,
    resizable: bool,
    minimizable: bool,
    maximizable: bool,
}

/// Which commands of the system menu can be chosen, as the system decides
/// for a window with its own title bar: Restore only for a window maximized
/// or minimized, Move and Size only for one that is neither, Size only when
/// it can be resized, Minimize and Maximize only when it has those buttons
/// (Settings has neither), Maximize not again. Close always can.
fn system_menu_items(shape: Shape) -> [(u32, bool); 6] {
    let normal = !shape.maximized && !shape.minimized;
    [
        (SC_RESTORE, !normal),
        (SC_MOVE, normal),
        (SC_SIZE, normal && shape.resizable),
        (SC_MINIMIZE, shape.minimizable && !shape.minimized),
        (SC_MAXIMIZE, shape.maximizable && !shape.maximized),
        (SC_CLOSE, true),
    ]
}

/// Where on the screen a point of the page is, in physical pixels: the page
/// fills the window, so its origin is that of the window's client area.
fn on_screen(client: (i32, i32), scale: f64, x: f64, y: f64) -> (i32, i32) {
    (
        client.0 + (x * scale).round() as i32,
        client.1 + (y * scale).round() as i32,
    )
}

/// Opens the window's system menu (Restore, Move, Size, Minimize, Maximize,
/// Close) at a point of the page, in CSS pixels, as a right click on the
/// system's title bar or Alt+Space would; the command chosen goes to the
/// window as the system's own would. Not now but on the next turn of the event
/// loop, outside the call from the page: the menu runs a loop of its own
/// until it closes, which WebView2 does not take from inside its handlers.
/// Does nothing outside Windows.
pub fn system_menu(window: &WebviewWindow, x: f64, y: f64) {
    #[cfg(windows)]
    {
        let menu_window = window.clone();
        let _ = window.run_on_main_thread(move || win::system_menu(&menu_window, x, y));
    }
    #[cfg(not(windows))]
    let _ = (window, x, y);
}

#[cfg(windows)]
mod win {
    use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
    };
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging as wm;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    use super::{Shape, WIN_Z, on_screen, should_show_snap_layouts, system_menu_items};

    // The commands are the system's, by its own numbers.
    const _: () = assert!(super::SC_RESTORE == wm::SC_RESTORE);
    const _: () = assert!(super::SC_MOVE == wm::SC_MOVE);
    const _: () = assert!(super::SC_SIZE == wm::SC_SIZE);
    const _: () = assert!(super::SC_MINIMIZE == wm::SC_MINIMIZE);
    const _: () = assert!(super::SC_MAXIMIZE == wm::SC_MAXIMIZE);
    const _: () = assert!(super::SC_CLOSE == wm::SC_CLOSE);

    /// The build number of the running Windows (RtlGetVersion does not
    /// pretend to be an older version, as GetVersionEx may).
    fn build() -> u32 {
        let mut info = OSVERSIONINFOW {
            dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        // SAFETY: `info` is a valid OSVERSIONINFOW with its size filled in.
        let status = unsafe { RtlGetVersion(&mut info) };
        if status == 0 { info.dwBuildNumber } else { 0 }
    }

    /// The setting behind "Show snap layouts when I hover over a window's
    /// maximize button", or `None` where it was never written.
    fn on_hover() -> Option<u32> {
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced");
        let name = wide("EnableSnapAssistFlyout");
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
        (status == 0).then_some(value)
    }

    /// Corners rounded as the system rounds a window's (8 px); Windows 10
    /// does not round and says no, which changes nothing.
    pub fn round_corners<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
        let Ok(hwnd) = window.hwnd() else { return };
        let preference = DWMWCP_ROUND;
        // SAFETY: a live window handle, and a pointer to an i32 of the size given.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                (&raw const preference).cast(),
                std::mem::size_of_val(&preference) as u32,
            );
        }
    }

    pub fn snap_layouts(window: &tauri::WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        // SAFETY: no arguments; a null handle when no window is in front.
        let front = unsafe { GetForegroundWindow() };
        if !should_show_snap_layouts(front == hwnd.0, build(), on_hover()) {
            return;
        }
        let inputs = WIN_Z.map(|(key, up)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                    ..Default::default()
                },
            },
        });
        // All four in one call, so that nothing typed in between lands with
        // the Windows key down, and the key is never left held.
        // SAFETY: a slice of initialised INPUTs, with its length and the struct size.
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }

    pub fn system_menu(window: &tauri::WebviewWindow, x: f64, y: f64) {
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0;
        // SAFETY: a live window handle; FALSE asks for its menu, not a reset.
        let menu = unsafe { wm::GetSystemMenu(hwnd, 0) };
        if menu.is_null() {
            return;
        }
        // SAFETY: a live window handle, and indexes the calls define.
        let (style, maximized, minimized) = unsafe {
            (
                wm::GetWindowLongW(hwnd, wm::GWL_STYLE) as u32,
                wm::IsZoomed(hwnd) != 0,
                wm::IsIconic(hwnd) != 0,
            )
        };
        let shape = Shape {
            maximized,
            minimized,
            resizable: style & wm::WS_THICKFRAME != 0,
            minimizable: style & wm::WS_MINIMIZEBOX != 0,
            maximizable: style & wm::WS_MAXIMIZEBOX != 0,
        };
        for (command, on) in system_menu_items(shape) {
            let state = if on { wm::MF_ENABLED } else { wm::MF_GRAYED };
            // SAFETY: the window's own menu, and one of its commands.
            unsafe { wm::EnableMenuItem(menu, command, wm::MF_BYCOMMAND | state) };
        }
        // Close in bold, as the system has it.
        // SAFETY: the window's own menu, and one of its commands.
        unsafe { wm::SetMenuDefaultItem(menu, super::SC_CLOSE, 0) };

        let client = window
            .inner_position()
            .map(|p| (p.x, p.y))
            .unwrap_or_default();
        let scale = window.scale_factor().unwrap_or(1.0);
        let (left, top) = on_screen(client, scale, x, y);
        // Right to left where menus open that way (Arabic, Hebrew).
        // SAFETY: an index the call defines.
        let align = if unsafe { wm::GetSystemMetrics(wm::SM_MENUDROPALIGNMENT) } != 0 {
            wm::TPM_RIGHTALIGN
        } else {
            wm::TPM_LEFTALIGN
        };
        let flags = wm::TPM_RETURNCMD | wm::TPM_RIGHTBUTTON | wm::TPM_TOPALIGN | align;
        // In front, so that a click anywhere else closes the menu, as the
        // system's own does; it is in front already when asked from its page.
        // SAFETY: a live window handle.
        unsafe { wm::SetForegroundWindow(hwnd) };
        // SAFETY: the window's own menu, owned by it, and no rectangle.
        let command =
            unsafe { wm::TrackPopupMenu(menu, flags, left, top, 0, hwnd, std::ptr::null()) };
        if command != 0 {
            // SAFETY: a live window handle and one of its own menu's commands.
            unsafe { wm::PostMessageW(hwnd, wm::WM_SYSCOMMAND, command as usize, 0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn configured_main() -> WindowConfig {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows: Vec<WindowConfig> =
            serde_json::from_value(config["app"]["windows"].clone()).unwrap();
        windows
            .into_iter()
            .find(|w| w.label == MAIN)
            .expect("a main window in tauri.conf.json")
    }

    #[test]
    fn the_main_window_is_left_to_the_shell_to_make() {
        // Tauri would make it with the system's frame, before setup can say otherwise.
        assert!(!configured_main().create);
    }

    #[test]
    fn on_windows_the_page_draws_the_frame() {
        let config = main_config(configured_main(), true);
        assert!(!config.decorations);
        assert!(config.shadow);
        assert!(config.create);
        // The rest is as tauri.conf.json has it.
        assert_eq!((config.width, config.height), (1280.0, 820.0));
        assert_eq!(
            (config.min_width, config.min_height),
            (Some(760.0), Some(480.0))
        );
    }

    #[test]
    fn elsewhere_the_frame_is_the_systems() {
        let config = main_config(configured_main(), false);
        assert!(config.decorations);
        assert!(config.create);
        assert_eq!(
            config,
            WindowConfig {
                create: true,
                ..configured_main()
            }
        );
    }

    #[test]
    fn only_windows_draws_its_own_title_bar() {
        assert_eq!(OWN_TITLE_BAR, cfg!(target_os = "windows"));
    }

    #[test]
    fn snap_layouts_are_asked_for_only_on_windows_11_with_our_window_in_front() {
        assert!(!offers_snap_layouts(19045)); // Windows 10 22H2
        assert!(offers_snap_layouts(22000));
        assert!(offers_snap_layouts(26100));
        assert!(should_show_snap_layouts(true, 22631, None));
        assert!(should_show_snap_layouts(true, 22631, Some(1)));
        assert!(!should_show_snap_layouts(false, 22631, None));
        assert!(!should_show_snap_layouts(true, 19045, None));
        // Turned off in Settings › System › Multitasking.
        assert!(!should_show_snap_layouts(true, 22631, Some(0)));
        // A build that could not be read is taken for an old one.
        assert!(!should_show_snap_layouts(true, 0, None));
    }

    #[test]
    fn win_z_lets_go_of_every_key_it_presses_in_reverse_order() {
        let downs: Vec<u16> = WIN_Z
            .iter()
            .filter(|(_, up)| !up)
            .map(|(key, _)| *key)
            .collect();
        let ups: Vec<u16> = WIN_Z
            .iter()
            .filter(|(_, up)| *up)
            .map(|(key, _)| *key)
            .collect();
        assert_eq!(downs, [VK_LWIN, VK_Z]);
        assert_eq!(ups, [VK_Z, VK_LWIN]);
        // Each key goes up after it went down.
        for (key, _) in WIN_Z.iter().filter(|(_, up)| !up) {
            let down = WIN_Z.iter().position(|e| e == &(*key, false)).unwrap();
            let up = WIN_Z.iter().position(|e| e == &(*key, true)).unwrap();
            assert!(down < up);
        }
    }

    fn enabled(shape: Shape) -> Vec<u32> {
        system_menu_items(shape)
            .into_iter()
            .filter(|(_, on)| *on)
            .map(|(command, _)| command)
            .collect()
    }

    const MAIN_WINDOW: Shape = Shape {
        maximized: false,
        minimized: false,
        resizable: true,
        minimizable: true,
        maximizable: true,
    };

    #[test]
    fn the_system_menu_lists_its_commands_in_the_systems_order() {
        let commands: Vec<u32> = system_menu_items(MAIN_WINDOW)
            .into_iter()
            .map(|(command, _)| command)
            .collect();
        assert_eq!(
            commands,
            [
                SC_RESTORE,
                SC_MOVE,
                SC_SIZE,
                SC_MINIMIZE,
                SC_MAXIMIZE,
                SC_CLOSE
            ]
        );
    }

    #[test]
    fn a_window_as_it_is_can_be_moved_sized_minimized_and_maximized_not_restored() {
        assert_eq!(
            enabled(MAIN_WINDOW),
            [SC_MOVE, SC_SIZE, SC_MINIMIZE, SC_MAXIMIZE, SC_CLOSE]
        );
    }

    #[test]
    fn a_maximized_window_can_be_restored_or_minimized_not_moved_or_sized() {
        let maximized = Shape {
            maximized: true,
            ..MAIN_WINDOW
        };
        assert_eq!(enabled(maximized), [SC_RESTORE, SC_MINIMIZE, SC_CLOSE]);
    }

    #[test]
    fn a_minimized_window_can_be_restored_or_maximized() {
        let minimized = Shape {
            minimized: true,
            ..MAIN_WINDOW
        };
        assert_eq!(enabled(minimized), [SC_RESTORE, SC_MAXIMIZE, SC_CLOSE]);
    }

    #[test]
    fn settings_can_be_moved_sized_and_closed_only() {
        // minimizable(false), maximizable(false), resizable.
        let settings = Shape {
            minimizable: false,
            maximizable: false,
            ..MAIN_WINDOW
        };
        assert_eq!(enabled(settings), [SC_MOVE, SC_SIZE, SC_CLOSE]);
        let fixed = Shape {
            resizable: false,
            ..settings
        };
        assert_eq!(enabled(fixed), [SC_MOVE, SC_CLOSE]);
    }

    #[test]
    fn a_point_of_the_page_is_put_on_the_screen_at_the_windows_scale() {
        assert_eq!(on_screen((100, 50), 1.0, 0.0, 40.0), (100, 90));
        assert_eq!(on_screen((100, 50), 1.5, 10.0, 40.0), (115, 110));
        // A window on a screen to the left of the main one.
        assert_eq!(on_screen((-1900, 0), 2.0, 12.25, 3.0), (-1875, 6));
    }
}
