//! The main window's frame.
//!
//! On a Mac the page draws the title bar under the traffic lights
//! (`titleBarStyle: Overlay` in tauri.conf.json). On Windows the page draws
//! all of it, the Minimize, Maximize and Close buttons included
//! (WinHosts.dc.html), so the window goes without the system's frame; the
//! system still gives it its shadow, its edges to resize by and, on
//! Windows 11, corners rounded to 8 px. Elsewhere the system's title bar stays.
//!
//! tauri.conf.json describes the main window but leaves it to `create_main`
//! (`"create": false`), so that the frame is right from the first frame
//! rather than taken off a window already on screen.

// Snap Layouts are a Windows matter; elsewhere only the tests use that half.
#![cfg_attr(not(windows), allow(dead_code))]

use tauri::utils::config::WindowConfig;
use tauri::{AppHandle, WebviewWindowBuilder};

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
    #[cfg(windows)]
    win::round_corners(&window);
    let _ = window;
    Ok(())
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
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    use super::{WIN_Z, should_show_snap_layouts};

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
    pub fn round_corners(window: &tauri::WebviewWindow) {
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
}
