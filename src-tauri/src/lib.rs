//! The Tauri shell around `sshterm-core`: it wires the core to a window and
//! contains no SSH logic of its own.
//!
//! The same crate is the entry point on desktop and, through
//! `mobile_entry_point`, on iOS and Android. What differs per platform is
//! decided in the core (`sshterm_core::capabilities`), in the choice of key
//! store below, and for phones in `mobile`.

mod account;
mod ai;
mod background;
mod cli_install;
mod commands;
mod discovery;
mod file_tools;
mod i18n;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod local_auth;
mod lock;
mod login_item;
#[cfg(target_os = "macos")]
mod mac_auth;
#[cfg(target_os = "macos")]
mod mac_panel;
#[cfg(target_os = "macos")]
mod mac_quit;
// The menus' handler everywhere there is a tray; the menu bar only on a Mac.
#[cfg(desktop)]
mod menu;
// The View and Help menus, as the frontend says them.
#[cfg(desktop)]
mod menu_commands;
// The interface drawn larger or smaller, and a window on the whole screen.
mod menu_text;
#[cfg(mobile)]
mod mobile;
mod phone_back;
mod phone_files;
mod prompts;
mod quit;
mod settings_window;
mod sync;
#[cfg(desktop)]
mod ui_scale;
// The menu bar item on a Mac, the icon in the system tray on Windows.
#[cfg(desktop)]
mod tray;
mod tray_glyph;
// The menu bar item's panel, and where it goes.
#[cfg(any(target_os = "macos", windows))]
mod tray_panel;
mod tray_place;
mod window_chrome;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::json;
use sshterm_core::error::Described;
use sshterm_core::settings::{Appearance, Language};
#[cfg(desktop)]
use sshterm_core::vault::keystore;
use sshterm_core::vault::keystore::KeyStore;
use sshterm_core::{Core, CoreConfig};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

use prompts::UiPrompts;

pub struct AppState {
    /// The core, or why it could not start (shown by the frontend).
    core: Result<Arc<Core>, Described>,
    prompts: Arc<UiPrompts>,
    home: PathBuf,
    /// Locking by itself, and the unlock under way.
    lock: lock::Keeper,
}

/// Where the vault and its master key live. On a desktop the core decides,
/// so that the `elti` command line finds the same vault: release builds use
/// the OS credential store, debug builds a key file and a separate vault.
/// A phone keeps both to the app (`mobile::storage`).
#[cfg(desktop)]
fn storage(_app: &AppHandle, app_data: &Path) -> (PathBuf, Box<dyn KeyStore>) {
    keystore::desktop_storage(app_data, cfg!(debug_assertions))
}

#[cfg(mobile)]
fn storage(app: &AppHandle, app_data: &Path) -> (PathBuf, Box<dyn KeyStore>) {
    mobile::storage(app, app_data)
}

/// Where sync keeps what it knows of this device (beside the vault), and
/// the key store of its own key: the same store as the vault's master key,
/// under another name.
#[cfg(desktop)]
fn sync_storage(_app: &AppHandle, app_data: &Path) -> (PathBuf, Box<dyn KeyStore>) {
    let dev = cfg!(debug_assertions);
    let (dir, _) = keystore::desktop_storage(app_data, dev);
    (dir, keystore::desktop_sync_keystore(app_data, dev))
}

#[cfg(mobile)]
fn sync_storage(app: &AppHandle, app_data: &Path) -> (PathBuf, Box<dyn KeyStore>) {
    mobile::sync_storage(app, app_data)
}

/// The folder a local shell starts in: the user's home on a desktop, the
/// app's own folder on a phone.
fn home(app: &AppHandle) -> PathBuf {
    #[cfg(mobile)]
    return mobile::home(app);
    #[cfg(desktop)]
    app.path().home_dir().unwrap_or_default()
}

/// Brings the main window back: from the Dock, the menu bar, the system
/// tray, Elti opened again, or for a question the core asks while it is hidden.
pub(crate) fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(window_chrome::MAIN) {
        #[cfg(desktop)]
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Brings the main window back for a question, if it is hidden or in the
/// Dock; one in sight is left where it is, so that a question does not pull
/// Elti in front of the app being worked in.
pub(crate) fn reveal_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(window_chrome::MAIN)
        && (!window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false))
    {
        show_main(app);
    }
}

/// Speaks the language the settings ask for: the menus and the menu bar item
/// follow at once.
pub(crate) fn apply_language(app: &AppHandle, setting: Language) {
    let before = i18n::current();
    if i18n::apply(setting) == before {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = menu::build(&handle) {
                log::error!("the menu bar could not be rebuilt: {e}");
            }
        });
    }
    #[cfg(desktop)]
    tray::refresh(app);
    // The Settings window names itself, from the page, in the new language.
    #[cfg(mobile)]
    let _ = app;
}

/// The windows' own appearance for the setting: `None` follows the system.
#[cfg_attr(mobile, allow(dead_code))]
fn theme_for(setting: Appearance) -> Option<tauri::Theme> {
    match setting {
        Appearance::System => None,
        Appearance::Dark => Some(tauri::Theme::Dark),
        Appearance::Light => Some(tauri::Theme::Light),
    }
}

/// Dark or light as the settings ask, for what the pages do not draw: the
/// title bar and its buttons, the system's menus and dialogs. The pages
/// follow the same setting themselves (src/lib/theme.ts); for "system" they
/// ask the web view, which then answers with the system's preference.
pub(crate) fn apply_appearance(app: &AppHandle, setting: Appearance) {
    #[cfg(desktop)]
    app.set_theme(theme_for(setting));
    #[cfg(mobile)]
    let _ = (app, setting);
}

fn start_core(app: &AppHandle, prompts: Arc<UiPrompts>) -> Result<Arc<Core>, Described> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| Described::plain(e.to_string()))?;
    let (data_dir, keystore) = storage(app, &app_data);
    let events = app.clone();
    let core = Core::new(CoreConfig {
        data_dir,
        keystore,
        interaction: prompts,
        on_forward_status: Arc::new(move |id, status| {
            let _ = events.emit("forward-status", json!({ "id": id, "status": status }));
            #[cfg(desktop)]
            tray::refresh(&events);
        }),
    })
    .map_err(|e| e.describe())?;
    // A key trusted, checked, replaced or imported shows in an open Known
    // Hosts list at once, wherever the change came from.
    let events = app.clone();
    core.vault.watch_known_hosts(move || {
        let _ = events.emit("known-hosts-changed", ());
    });
    // A container started, stopped or removed, an engine that came up: the
    // Environments list asks again.
    let events = app.clone();
    core.containers.on_change(move || {
        let _ = events.emit("environments-changed", ());
    });
    // The same for a host: looked at, its containers changed, Look on Hosts
    // got further.
    let events = app.clone();
    core.hosts.on_change(move || {
        let _ = events.emit("environments-changed", ());
    });
    Ok(Arc::new(core))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Elti opened again on Windows, while it runs with its window hidden in
    // the system tray: the window comes back, and no second Elti starts on
    // the same vault and ports. A Mac opens an app once by itself. First, so
    // that a second copy goes before anything else starts.
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        show_main(app)
    }));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // The clipboard's text, read and written for the terminal (src/lib/clipboard.ts).
        .plugin(tauri_plugin_clipboard_manager::init());
    #[cfg(desktop)]
    let builder = builder.plugin(login_item::plugin());
    // Elti's own native half first: Android's key store is in it, and the
    // vault is opened with that in `setup`.
    #[cfg(mobile)]
    let builder = builder
        .plugin(mobile::plugin())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_biometric::init());
    builder
        .on_window_event(|window, event| {
            // Closing the main window hides it (Keep Running on a Mac), asks
            // first with sessions open, or quits Elti, Settings and all.
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == window_chrome::MAIN
            {
                api.prevent_close();
                let app = window.app_handle();
                if quit::handle(app, quit::Path::MainWindowClosed) == quit::Verdict::Quit {
                    app.exit(0);
                }
            }
            // The menu bar item's panel goes when it loses the keyboard (a
            // click elsewhere, another app), and is kept, hidden, rather
            // than closed (Alt+F4 on Windows).
            #[cfg(any(target_os = "macos", windows))]
            if window.label() == tray_panel::LABEL {
                match event {
                    WindowEvent::Focused(false) => tray_panel::blurred(window.app_handle()),
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        tray_panel::hide(window.app_handle());
                    }
                    _ => {}
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            // Updates are looked for and installed from the pages
            // (src/lib/updates.ts); the restart after one is the process plugin's.
            #[cfg(desktop)]
            {
                handle.plugin(tauri_plugin_updater::Builder::new().build())?;
                handle.plugin(tauri_plugin_process::init())?;
            }
            window_chrome::create_main(&handle)?;
            let prompts = Arc::new(UiPrompts::new(handle.clone()));
            let core = start_core(&handle, prompts.clone());
            // The language is known before anything is put up: the settings
            // are read with the core.
            let language = match &core {
                Ok(core) => core.settings.get().general.language,
                Err(e) => {
                    log::error!("the vault could not be opened: {e}");
                    Language::System
                }
            };
            i18n::apply(language);
            // A chosen appearance from the start; "system" is what the windows do anyway.
            if let Ok(core) = &core {
                let appearance = core.settings.get().general.appearance;
                if appearance != Appearance::System {
                    apply_appearance(&handle, appearance);
                }
            }
            #[cfg(desktop)]
            menu::install(&handle)?;
            app.manage(account::AccountState::default());
            app.manage(ai::AssistantState::default());
            account::refresh_after_launch(handle.clone());
            app.manage(AppState {
                core,
                prompts,
                home: home(&handle),
                lock: lock::Keeper::default(),
            });
            if let Ok(app_data) = handle.path().app_data_dir() {
                let (dir, keystore) = sync_storage(&handle, &app_data);
                sync::install(&handle, dir, keystore);
            }
            #[cfg(any(target_os = "macos", windows))]
            tray::install(&handle)?;
            #[cfg(target_os = "linux")]
            if let Err(error) = tray::install(&handle) {
                log::warn!("The system tray is unavailable: {error}");
            }
            // The ways to quit that do not come through a menu of ours: the
            // Dock and the system ending the session on a Mac, and on every
            // Unix the process being told to end.
            #[cfg(target_os = "macos")]
            {
                let app = handle.clone();
                mac_quit::install(move |system_ending| {
                    let path = if system_ending {
                        quit::Path::SystemEnding
                    } else {
                        quit::Path::Dock
                    };
                    quit::handle(&app, path) == quit::Verdict::Quit
                });
            }
            #[cfg(unix)]
            quit::watch_signals(&handle);
            // Taken out of the login items in the system's settings: the setting says so too.
            if let Some(core) = app.state::<AppState>().core.as_ref().ok().cloned() {
                let kept = core.settings.get();
                if let Some(changed) = login_item::reconcile(&handle, &kept)
                    && let Err(e) = core.settings.set(changed)
                {
                    log::warn!("the login item setting could not be brought in line: {e}");
                }
            }
            lock::watch(&handle);
            #[cfg(mobile)]
            mobile::keep_alive(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(elti_account)]
            account::team::team_request,
            #[cfg(elti_account)]
            account::team::team_oauth,
            account::account_status,
            account::account_email,
            account::account_verify,
            account::account_oauth,
            account::account_exchange,
            account::account_cancel,
            account::account_logout,
            account::account_portal,
            ai::ai_status,
            ai::ai_settings,
            ai::ai_host,
            ai::ai_prepare,
            ai::ai_send,
            ai::ai_cancel,
            commands::app_info,
            commands::prompt_answer,
            commands::cli_install,
            commands::settings_get,
            commands::settings_set,
            commands::theme_pick,
            commands::theme_export,
            commands::settings_open,
            commands::app_quit,
            commands::environments_list,
            commands::profile_save,
            commands::profile_hide,
            commands::profile_delete,
            commands::profile_set_default,
            commands::container_start,
            commands::container_action,
            commands::container_look_again,
            commands::container_look_host,
            commands::container_look_hosts,
            commands::container_look_cancel,
            commands::kube_contexts,
            commands::kube_watch,
            commands::kube_logs,
            commands::terminal_open_kube,
            commands::docker_desktop_open,
            commands::tray_update,
            #[cfg(desktop)]
            menu_commands::menu_commands,
            #[cfg(desktop)]
            ui_scale::window_scale,
            #[cfg(desktop)]
            ui_scale::window_full_screen,
            commands::tray_sessions,
            commands::tray_panel_act,
            commands::tray_panel_hide,
            commands::tray_panel_resize,
            commands::vault_location,
            commands::vault_snapshot,
            commands::host_save,
            discovery::sources,
            discovery::source_save,
            discovery::source_forget,
            discovery::source_periodic,
            discovery::source_preview,
            discovery::source_apply,
            discovery::source_update,
            discovery::source_check,
            discovery::source_check_cancel,
            discovery::source_preview_draft,
            discovery::aws_profiles,
            commands::host_monitor,
            commands::host_delete,
            commands::agent_access_get,
            commands::agent_access_grant,
            commands::agent_access_revoke,
            commands::group_save,
            commands::group_delete,
            commands::key_import,
            commands::key_import_file,
            commands::key_generate,
            commands::key_rename,
            commands::key_certificate,
            commands::read_certificate,
            commands::known_agent_sockets,
            commands::key_delete,
            commands::key_install,
            commands::key_export,
            commands::snippet_save,
            commands::snippet_delete,
            commands::snippet_ran,
            commands::snippet_ran_with_parameters,
            commands::forward_save,
            commands::forward_delete,
            commands::known_host_delete,
            commands::ssh_config_import,
            commands::ssh_config_preview,
            commands::client_import_preview,
            commands::client_import_apply,
            commands::known_hosts_preview,
            commands::known_hosts_import,
            commands::terminal_open_ssh,
            commands::terminal_open_quick_ssh,
            commands::persistent_sessions,
            commands::persistent_tools,
            commands::terminal_open_local,
            commands::terminal_write,
            commands::terminal_break,
            commands::serial_ports,
            commands::cast_start,
            commands::cast_stop,
            commands::cast_active,
            commands::cast_read,
            commands::cast_export,
            commands::journal_export,
            commands::terminal_resize,
            commands::terminal_close,
            commands::git_head,
            commands::local_list,
            commands::local_clashes,
            phone_files::phone_files_root,
            phone_files::phone_files_import,
            phone_files::phone_files_export,
            phone_files::phone_files_cleanup,
            phone_files::phone_journal_export,
            phone_back::phone_to_background,
            commands::sftp_open,
            file_tools::file_tools_available,
            file_tools::file_edit_open,
            file_tools::file_edit_action,
            file_tools::file_edit_stop,
            file_tools::file_compare,
            commands::connect_cancel,
            commands::sftp_close,
            commands::sftp_list,
            commands::sftp_mkdir,
            commands::sftp_rename,
            commands::sftp_chmod,
            commands::sftp_remove,
            commands::sftp_upload,
            commands::sftp_download,
            commands::sftp_cancel,
            commands::sftp_discard,
            commands::sftp_space,
            commands::sftp_download_clashes,
            commands::forward_start,
            commands::forward_stop,
            commands::forward_statuses,
            commands::exec_run,
            commands::recipe_run,
            commands::exec_stop,
            commands::vault_lock_status,
            commands::vault_lock,
            commands::vault_unlock,
            commands::vault_touch,
            commands::vault_unlock_password,
            commands::vault_export,
            commands::vault_import,
            commands::vault_erase,
            commands::window_snap_layouts,
            commands::window_system_menu,
            commands::sync_status,
            commands::sync_cloud_folders,
            commands::sync_inspect,
            commands::sync_start,
            commands::sync_join_phrase,
            commands::sync_pair_begin,
            commands::sync_pair_wait,
            commands::sync_pair_cancel,
            commands::sync_pair_lookup,
            commands::sync_pair_approve,
            commands::sync_now,
            commands::sync_rename,
            commands::sync_remove_device,
            commands::sync_new_phrase,
            commands::sync_clear_conflicts,
            commands::sync_turn_off,
        ])
        .build(tauri::generate_context!())
        .expect("Elti could not start")
        .run(|app, event| match event {
            // A click on the Dock icon with the window hidden brings it back.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => show_main(app),
            // The last window went without a quit of ours (an exit of ours
            // has a code, and has been decided already).
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                if quit::handle(app, quit::Path::AllWindowsClosed) != quit::Verdict::Quit {
                    api.prevent_exit();
                }
            }
            // Going, however it was decided (a quit, the Dock, the computer
            // logging out or shutting down): every session closes first.
            tauri::RunEvent::Exit => quit::end_sessions(app),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_windows_follow_the_system_unless_an_appearance_is_chosen() {
        assert_eq!(theme_for(Appearance::System), None);
        assert_eq!(theme_for(Appearance::Dark), Some(tauri::Theme::Dark));
        assert_eq!(theme_for(Appearance::Light), Some(tauri::Theme::Light));
    }
}
