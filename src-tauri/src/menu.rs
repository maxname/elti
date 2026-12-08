//! The macOS menu bar. It exists mostly for its shortcuts: without an Edit
//! menu the web view gets no Cmd+C / Cmd+V, and Cmd+W would close the window
//! instead of the tab in front.
//!
//! Items the frontend acts on are forwarded as a `menu` event carrying the
//! item's id. View and Help are the frontend's own: it hands over what is in
//! them, with the keys (menu_commands.rs), and until it has the bar goes
//! without the two. Other platforms have no menu bar; there the frontend binds the
//! same actions to keys itself. On Windows only the handler is installed,
//! for the menu of the icon in the system tray (tray.rs).

#[cfg(target_os = "macos")]
use tauri::menu::{MenuBuilder, MenuItemBuilder, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager};

use crate::menu_commands;
#[cfg(target_os = "macos")]
use crate::menu_commands::{Entry, Section};
#[cfg(target_os = "macos")]
use crate::menu_text::app_menu;
use crate::settings_window;
#[cfg(target_os = "macos")]
use crate::{cli_install, i18n};

/// A menu of the frontend's: its commands by their ids, with the keys it gave.
#[cfg(target_os = "macos")]
fn commands_menu(app: &AppHandle, section: &Section) -> tauri::Result<Submenu<tauri::Wry>> {
    let mut menu = SubmenuBuilder::new(app, &section.title);
    for entry in &section.items {
        menu = match entry {
            Entry::Item {
                id,
                label,
                accelerator,
            } => {
                let item = MenuItemBuilder::with_id(id.as_str(), label);
                let item = match accelerator {
                    Some(keys) => item.accelerator(keys),
                    None => item,
                };
                menu.item(&item.build(app)?)
            }
            Entry::Separator => menu.separator(),
            Entry::FullScreen { label } => menu.fullscreen_with_text(label),
        };
    }
    menu.build()
}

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
    // View and Help, once the main window has said what is in them.
    let commands = menu_commands::current();
    let window = SubmenuBuilder::new(app, &text.window)
        .minimize_with_text(&text.minimize)
        .maximize_with_text(&text.zoom);
    // Full screen is in View, as on every Mac, when there is a View menu.
    let window = if commands
        .as_ref()
        .is_some_and(menu_commands::has_full_screen)
    {
        window
    } else {
        window.separator().fullscreen_with_text(&text.full_screen)
    };
    let window = window.build()?;

    let Some(commands) = commands else {
        let menu = MenuBuilder::new(app)
            .items(&[&application, &shell, &edit, &window])
            .build()?;
        app.set_menu(menu)?;
        return Ok(());
    };
    let view = commands_menu(app, &commands.view)?;
    let help = commands_menu(app, &commands.help)?;
    let menu = MenuBuilder::new(app)
        .items(&[&application, &shell, &edit, &view, &window, &help])
        .build()?;
    app.set_menu(menu)?;
    // The system puts its search of the menus in the Help menu.
    if let Err(e) = help.set_as_help_menu_for_nsapp() {
        log::warn!("the Help menu could not be named to the system: {e}");
    }
    Ok(())
}

/// The window a command of the View or Help menu is for: Settings when it is
/// in front (it sizes the interface and shows the shortcuts itself), the
/// main one otherwise, brought back if it was put away.
fn command_window(app: &AppHandle) -> &'static str {
    let in_front = |label: &str| {
        app.get_webview_window(label)
            .is_some_and(|window| window.is_focused().unwrap_or(false))
    };
    if in_front(settings_window::LABEL) {
        return settings_window::LABEL;
    }
    crate::reveal_main(app);
    crate::window_chrome::MAIN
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
        // A command of the frontend's, from View or Help: the window in front does it.
        if menu_commands::is_command(id) {
            let _ = app.emit_to(command_window(app), "menu", id);
            return;
        }
        // Every window hears it; the one in front acts (Close Tab closes the
        // Settings window when that is in front, a tab when the main one is).
        let _ = app.emit("menu", id);
    });
    Ok(())
}
