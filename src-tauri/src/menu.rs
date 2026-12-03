//! The macOS menu bar. It exists mostly for its shortcuts: without an Edit
//! menu the web view gets no Cmd+C / Cmd+V, and Cmd+W would close the window
//! instead of the tab in front.
//!
//! Items the frontend acts on are forwarded as a `menu` event carrying the
//! item's id. Other platforms have no menu bar; there the frontend binds the
//! same actions to keys itself.

use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter};

use crate::{cli_install, settings_window};

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let new_terminal = MenuItemBuilder::with_id("new-local-terminal", "New Local Terminal")
        .accelerator("CmdOrCtrl+T")
        .build(app)?;
    let close_tab = MenuItemBuilder::with_id("close-tab", "Close Tab")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;

    let settings = MenuItemBuilder::with_id("settings", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let mut application = SubmenuBuilder::new(app, "Elti")
        .about(None)
        .separator()
        .item(&settings)
        .separator();
    // Offered only by a copy of the app that carries the `elti` command; the
    // frontend does the asking and shows where the command went.
    if cli_install::available() {
        let install_cli =
            MenuItemBuilder::with_id("install-cli", "Install Command-Line Tool…").build(app)?;
        application = application.item(&install_cli).separator();
    }
    let application = application
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let shell = SubmenuBuilder::new(app, "Shell")
        .item(&new_terminal)
        .separator()
        .item(&close_tab)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .fullscreen()
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&application, &shell, &edit, &window])
        .build()?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        // The menu bar item's own menu.
        if crate::tray::handle(app, id) {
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
