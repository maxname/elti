//! The macOS menu bar. It exists mostly for its shortcuts: without an Edit
//! menu the web view gets no Cmd+C / Cmd+V, and Cmd+W would close the window
//! instead of the tab in front.
//!
//! Items the frontend acts on are forwarded as a `menu` event carrying the
//! item's id. Other platforms have no menu bar; there the frontend binds the
//! same actions to keys itself. On Windows only the handler is installed,
//! for the menu of the icon in the system tray (tray.rs).

#[cfg(target_os = "macos")]
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "macos")]
use crate::menu_text::app_menu;
use crate::settings_window;
#[cfg(target_os = "macos")]
use crate::{cli_install, i18n};

/// Puts the menu bar up in the language the shell speaks now; called again
/// when the language changes. The handler is set up once, in `install`.
#[cfg(target_os = "macos")]
pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let text = app_menu(i18n::current());
    let new_terminal = MenuItemBuilder::with_id("new-local-terminal", &text.new_local_terminal)
        .accelerator("CmdOrCtrl+T")
        .build(app)?;
    let show_environments = MenuItemBuilder::with_id("show-environments", &text.show_environments)
        .accelerator("CmdOrCtrl+Shift+E")
        .build(app)?;
    let close_tab = MenuItemBuilder::with_id("close-tab", &text.close_tab)
        .accelerator("CmdOrCtrl+W")
        .build(app)?;

    let settings = MenuItemBuilder::with_id("settings", &text.settings)
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    // Not the system's own Quit: with sessions open, Elti may ask first.
    let quit = MenuItemBuilder::with_id("quit", &text.quit)
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let lock_vault = MenuItemBuilder::with_id("lock-vault", &text.lock_vault)
        .accelerator("Cmd+Ctrl+L")
        .build(app)?;

    let mut application = SubmenuBuilder::new(app, "Elti")
        .about_with_text(&text.about, None)
        .separator()
        .item(&settings)
        .item(&lock_vault)
        .separator();
    // Offered only by a copy of the app that carries the `elti` command; the
    // frontend does the asking and shows where the command went.
    if cli_install::available() {
        let install_cli = MenuItemBuilder::with_id("install-cli", &text.install_cli).build(app)?;
        application = application.item(&install_cli).separator();
    }
    let application = application
        .services_with_text(&text.services)
        .separator()
        .hide_with_text(&text.hide)
        .hide_others_with_text(&text.hide_others)
        .show_all_with_text(&text.show_all)
        .separator()
        .item(&quit)
        .build()?;
    let shell = SubmenuBuilder::new(app, &text.shell)
        .item(&new_terminal)
        .item(&show_environments)
        .separator()
        .item(&close_tab)
        .build()?;
    let edit = SubmenuBuilder::new(app, &text.edit)
        .undo_with_text(&text.undo)
        .redo_with_text(&text.redo)
        .separator()
        .cut_with_text(&text.cut)
        .copy_with_text(&text.copy)
        .paste_with_text(&text.paste)
        .select_all_with_text(&text.select_all)
        .build()?;
    let window = SubmenuBuilder::new(app, &text.window)
        .minimize_with_text(&text.minimize)
        .maximize_with_text(&text.zoom)
        .separator()
        .fullscreen_with_text(&text.full_screen)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&application, &shell, &edit, &window])
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    build(app)?;
    app.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        // The menu bar item's own menu.
        if crate::tray::handle(app, id) {
            return;
        }
        if id == "quit" {
            crate::quit::request(app, crate::quit::Path::Menu);
            return;
        }
        // Lock Vault is in the menu bar, a Mac's.
        #[cfg(target_os = "macos")]
        if id == "lock-vault" {
            crate::lock::lock_now(app);
            return;
        }
        if id == "settings" {
            if let Err(e) = settings_window::open(app) {
                log::error!("the Settings window could not be opened: {e}");
            }
            return;
        }
        // Every window hears it; the one in front acts (Close Tab closes the
        // Settings window when that is in front, a tab when the main one is).
        let _ = app.emit("menu", id);
    });
    Ok(())
}
