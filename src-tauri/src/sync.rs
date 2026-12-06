//! Sync (Settings › Sync): the core's engine and its background loop; the
//! commands of the Settings window are in `commands.rs`. Changes that come
//! in reach every window as the same events as changes made here:
//! `vault-changed`, `settings-changed`, and `sync-status` for the state of
//! sync itself.

use std::path::PathBuf;
use std::sync::Arc;

use sshterm_core::error::Described;
use sshterm_core::sync::{SyncConfig, SyncEngine, SyncEvent};
use sshterm_core::vault::keystore::KeyStore;
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

/// The engine, or why there is none (the vault did not open).
pub struct SyncHandle(Result<Arc<SyncEngine>, Described>);

impl SyncHandle {
    pub fn engine(&self) -> Result<Arc<SyncEngine>, Described> {
        self.0.clone()
    }
}

/// Starts sync beside the core: the engine, told where to say what
/// happened, and its loop.
pub fn install(app: &AppHandle, data_dir: PathBuf, keystore: Box<dyn KeyStore>) {
    let engine = app.state::<AppState>().core.clone().map(|core| {
        SyncEngine::new(SyncConfig {
            data_dir,
            keystore,
            vault: core.vault.clone(),
            settings: core.settings.clone(),
            default_name: sshterm_core::sync::default_device_name(),
            // A Git repository on a host asks what a session to it would.
            interaction: Some(core.interaction()),
        })
    });
    if let Ok(engine) = &engine {
        let events = app.clone();
        engine.on_event(move |event| match event {
            SyncEvent::Status(status) => {
                let _ = events.emit("sync-status", status);
            }
            SyncEvent::VaultChanged => {
                let _ = events.emit("vault-changed", ());
                #[cfg(any(target_os = "macos", windows))]
                crate::tray::refresh(&events);
            }
            SyncEvent::SettingsChanged(settings) => {
                let _ = events.emit("settings-changed", settings);
            }
        });
        tauri::async_runtime::spawn(engine.clone().run());
    }
    app.manage(SyncHandle(engine));
}

/// The vault was erased: sync stops on this device, so that the erasing
/// does not reach the others.
pub fn vault_erased(app: &AppHandle) {
    if let Some(handle) = app.try_state::<SyncHandle>()
        && let Ok(engine) = &handle.0
    {
        engine.vault_erased();
    }
}
