//! Phones and tablets: iOS and Android.
//!
//! What differs from the desktops, all from here:
//!
//! - **The vault's master key.** iOS keeps it in the Keychain as an item
//!   that never leaves the device (`KeychainKeyStore` in the core). Android
//!   seals it with an AES key in the Android Keystore, which never hands the
//!   key out, and keeps the sealed bytes beside the vault (`android.rs`).
//! - **Unlocking.** Face ID, Touch ID or a fingerprint, falling back to the
//!   device's passcode, through the official biometric plugin, where a Mac
//!   asks for Touch ID or the account password. With unlocking by them
//!   turned off in Settings (or none set up), the passcode alone: Android's
//!   prompt for the screen lock, iOS's LocalAuthentication.
//! - **The background.** Leaving the screen locks the vault when Settings ›
//!   Vault says to lock with the device (`lock_on_sleep`). Android keeps
//!   sessions and tunnels alive with a foreground service and its
//!   notification while any are open. iOS suspends the app soon after it
//!   leaves the screen, so its connections may be dropped: when Elti comes
//!   back the page reconnects them as after any dropped connection (the
//!   `app-foreground` event).
//!
//! There is no `elti` command line, MCP server, menu bar or tray here.

#[cfg(target_os = "android")]
pub(crate) mod android;
#[cfg(target_os = "ios")]
mod ios;

#[cfg(target_os = "android")]
use android::passcode;
#[cfg(target_os = "ios")]
use ios::passcode;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use sshterm_core::vault::keystore::KeyStore;
use sshterm_core::vault::lock::LockEvent;
use sshterm_core::{Core, Error};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_biometric::AuthOptions;

use crate::AppState;
#[cfg(target_os = "android")]
use crate::background::Open;
use crate::i18n;

/// How often the sessions and tunnels are counted for Android's notification.
const KEEP_ALIVE_TICK: Duration = Duration::from_secs(2);

/// Elti's own native half: on Android the Kotlin plugin (`EltiPlugin`) that
/// seals the master key, runs the foreground service and tells of the app
/// leaving and coming back to the screen; on iOS the observers of the same.
pub fn plugin() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("elti")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            android::setup(app, api)?;
            #[cfg(target_os = "ios")]
            {
                let _ = api;
                ios::setup(app);
            }
            Ok(())
        })
        .build()
}

/// Where the vault and its master key live on this phone: the app's own data
/// directory, which no other app can read, and the key in the system's store.
/// Debug builds use the same store: a phone build keeps its identity
/// between builds, so there is no reason for a key file.
pub fn storage(app: &AppHandle, app_data: &Path) -> (PathBuf, Box<dyn KeyStore>) {
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::keep_out_of_backups(app_data);
        let keystore = sshterm_core::vault::keystore::KeychainKeyStore::app();
        (app_data.to_path_buf(), Box::new(keystore))
    }
    #[cfg(target_os = "android")]
    {
        let keystore = android::keystore(app, app_data);
        (app_data.to_path_buf(), Box::new(keystore))
    }
}

/// Where sync keeps what it knows of this phone, and its own key: in the
/// same system store as the vault's, under another name.
pub fn sync_storage(app: &AppHandle, app_data: &Path) -> (PathBuf, Box<dyn KeyStore>) {
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        let keystore = sshterm_core::vault::keystore::KeychainKeyStore::sync();
        (app_data.to_path_buf(), Box::new(keystore))
    }
    #[cfg(target_os = "android")]
    {
        let keystore = android::sync_keystore(app, app_data);
        (app_data.to_path_buf(), Box::new(keystore))
    }
}

/// Where a local shell starts (Android) and file pickers begin: the app's
/// own data directory, as a phone has no home folder to offer.
pub fn home(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_default()
}

/// "unlock the vault" as a phone shows it, on a line of its own.
fn sentence(words: String) -> String {
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => words,
    }
}

/// Whether Face ID, Touch ID or a fingerprint is set up and can be used now.
fn biometry_available(app: &AppHandle) -> bool {
    app.try_state::<tauri_plugin_biometric::Biometric<Wry>>()
        .and_then(|biometric| biometric.status().ok())
        .is_some_and(|status| status.is_available)
}

/// What biometry is set up and can be used now: 0 none, 1 a finger (Touch
/// ID, a fingerprint), 2 a face (Face ID, Android's face unlock).
fn biometry_now(app: &AppHandle) -> u8 {
    use tauri_plugin_biometric::BiometryType;
    match app
        .try_state::<tauri_plugin_biometric::Biometric<Wry>>()
        .and_then(|biometric| biometric.status().ok())
    {
        Some(status) if status.is_available => match status.biometry_type {
            BiometryType::FaceID => 2,
            // Available, of a kind the plugin does not name: a finger, the usual one.
            _ => 1,
        },
        _ => 0,
    }
}

/// The answer of [`biometry_now`] as last asked: when Elti started and each
/// time it comes back to the screen (a face or finger may have been set up
/// meanwhile). The lock's state is described often, and asking the system
/// each time would wait on its main thread.
static BIOMETRY: AtomicU8 = AtomicU8::new(0);

pub fn biometry() -> bool {
    BIOMETRY.load(Ordering::Relaxed) != 0
}

/// Which biometry, in the words the page uses (`VaultLock.biometry`):
/// "faceId" or "touchId" on an iPhone, "face" or "fingerprint" on Android.
pub fn biometry_kind() -> Option<&'static str> {
    let ios = cfg!(target_os = "ios");
    match BIOMETRY.load(Ordering::Relaxed) {
        2 => Some(if ios { "faceId" } else { "face" }),
        1 => Some(if ios { "touchId" } else { "fingerprint" }),
        _ => None,
    }
}

/// Asks again whether Face ID, Touch ID or a fingerprint is there, off the
/// main thread.
pub fn refresh_biometry(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || BIOMETRY.store(biometry_now(&app), Ordering::Relaxed));
}

/// Asks the person holding the phone to prove it is them, saying why
/// (`reason` is a key under `native.unlock`): Face ID, Touch ID or a
/// fingerprint when the settings and the phone allow, the device's passcode
/// when they choose it; the passcode alone otherwise, as a Mac with Touch ID
/// turned off asks for the account password alone. Blocks until it is
/// answered: call it off the main thread.
pub fn ask_owner(app: &AppHandle, core: &Core, reason: &str) -> Result<LockEvent, Error> {
    let words = sentence(i18n::t(&format!("native.unlock.{reason}"), &[]));
    if !(core.settings.get().vault.touch_id && biometry_available(app)) {
        passcode(&words)?;
        return Ok(LockEvent::Password);
    }
    let biometric = app
        .try_state::<tauri_plugin_biometric::Biometric<Wry>>()
        .ok_or_else(|| failed("the biometric plugin is not loaded".into(), None))?;
    let options = AuthOptions {
        // The passcode stays a way in from the prompt too: a face not
        // recognised, a finger too wet to read.
        allow_device_credential: true,
        title: Some("Elti".into()),
        subtitle: Some(words.clone()),
        fallback_title: Some(i18n::t("native.unlock.usePasscode", &[])),
        confirmation_required: Some(false),
        ..AuthOptions::default()
    };
    match biometric.authenticate(words, options) {
        // Perhaps the passcode, chosen in the prompt: the plugin does not say.
        Ok(()) => Ok(LockEvent::TouchId),
        Err(tauri_plugin_biometric::Error::PluginInvoke(
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(rejected),
        )) => Err(refusal(rejected.code.as_deref(), rejected.message)),
        Err(e) => Err(failed(e.to_string(), None)),
    }
}

/// The plugin's refusal as one of the vault's errors: closed by the person
/// or the system is a cancel; no passcode on the phone has its own words.
fn refusal(code: Option<&str>, message: Option<String>) -> Error {
    match code {
        Some("userCancel" | "appCancel" | "systemCancel") => Error::Cancelled,
        Some("passcodeNotSet") => Error::coded(
            "unlockNoPasscode",
            "this phone has no passcode, so the vault cannot ask for one",
            [],
        ),
        _ => failed(message.unwrap_or_default(), code),
    }
}

fn failed(words: String, code: Option<&str>) -> Error {
    let code = code.unwrap_or("unknown").to_owned();
    Error::coded(
        "unlockFailed",
        format!("the vault could not be unlocked: {words} ({code})"),
        [("reason", words), ("code", code)],
    )
}

fn running_core(app: &AppHandle) -> Option<Arc<Core>> {
    app.try_state::<AppState>()?.core.as_ref().ok().cloned()
}

/// Elti left the screen (another app, the home screen, the phone locking).
/// Called off the main thread.
pub fn on_background(app: &AppHandle) {
    let _ = app.emit("app-background", ());
    if let Some(core) = running_core(app) {
        crate::lock::on_sleep(app, &core);
    }
}

/// Elti is on the screen again: the page looks for sessions the system
/// dropped meanwhile and reconnects them.
pub fn on_foreground(app: &AppHandle) {
    BIOMETRY.store(biometry_now(app), Ordering::Relaxed);
    let _ = app.emit("app-foreground", ());
}

/// Counts the sessions and tunnels and, while there are any, keeps Android's
/// foreground service (and its notification) going, so that the system does
/// not end them when Elti leaves the screen. iOS has no such service.
pub fn keep_alive(app: &AppHandle) {
    refresh_biometry(app);
    #[cfg(target_os = "ios")]
    let _ = (app, KEEP_ALIVE_TICK);
    #[cfg(target_os = "android")]
    {
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("keep-alive".into())
            .spawn(move || {
                let mut last = Open::default();
                let mut language = i18n::current();
                loop {
                    std::thread::sleep(KEEP_ALIVE_TICK);
                    let Some(core) = running_core(&app) else {
                        continue;
                    };
                    let now = Open::count(&core);
                    // A new language says the same thing in other words.
                    if now != last || i18n::current() != language {
                        android::keep_alive(&app, now.notice(i18n::current()));
                        last = now;
                        language = i18n::current();
                    }
                }
            });
        if let Err(e) = spawned {
            log::error!("sessions will not be kept in the background: {e}");
        }
    }
}
