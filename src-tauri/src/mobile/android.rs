//! Android's half, through Elti's Kotlin plugin
//! (src-tauri/gen/android/app/src/main/java/sh/elti/app/EltiPlugin.kt):
//! sealing the master key with the Android Keystore, the foreground service
//! that keeps connections in the background, and the activity leaving and
//! coming back to the screen.
//!
//! The plugin's commands run on Android's main thread. Nothing here may be
//! called from that thread while it waits for an answer, so the lifecycle
//! messages, which arrive on it, are handled on a thread of their own.

use std::path::Path;
use std::sync::OnceLock;

use data_encoding::BASE64;
use serde::{Deserialize, Serialize};
use sshterm_core::Error;
use sshterm_core::vault::keystore::{SealedKeyStore, Sealer};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Wry};

use crate::background::Notice;

/// Where the Kotlin class is.
const PACKAGE: &str = "sh.elti.app";
const CLASS: &str = "EltiPlugin";

/// The plugin, once it is loaded: the key store needs it before the core
/// starts.
static NATIVE: OnceLock<PluginHandle<Wry>> = OnceLock::new();

pub fn setup(app: &AppHandle, api: PluginApi<Wry, ()>) -> Result<(), Box<dyn std::error::Error>> {
    let handle = api.register_android_plugin(PACKAGE, CLASS)?;
    let _ = NATIVE.set(handle);
    watch_lifecycle(app);
    Ok(())
}

fn native() -> Result<&'static PluginHandle<Wry>, String> {
    NATIVE
        .get()
        .ok_or_else(|| "Elti's Android plugin is not loaded".to_owned())
}

pub fn document_name(uri: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    struct DocumentName {
        name: String,
    }
    let response: DocumentName = native()?
        .run_mobile_plugin("documentName", serde_json::json!({"uri": uri}))
        .map_err(|error| error.to_string())?;
    Ok(response.name)
}

/// The activity's task to the back, the app still running: what Android's
/// Back does from an app's first screen since Android 12.
pub fn to_background() -> Result<(), String> {
    native()?
        .run_mobile_plugin::<serde_json::Value>("toBackground", serde_json::json!({}))
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Bytes {
    data: String,
}

/// Seals with an AES-256-GCM key that the Android Keystore makes once and
/// never hands out, usable only while the device is unlocked.
pub struct KeystoreSealer;

impl KeystoreSealer {
    fn run(command: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
        let reply: Bytes = native()?
            .run_mobile_plugin(
                command,
                Bytes {
                    data: BASE64.encode(bytes),
                },
            )
            .map_err(|e| e.to_string())?;
        BASE64
            .decode(reply.data.as_bytes())
            .map_err(|e| e.to_string())
    }
}

impl Sealer for KeystoreSealer {
    fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        Self::run("seal", plain)
    }

    fn open(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        Self::run("open", sealed)
    }
}

/// The vault's key store on Android: the master key sealed by the Keystore,
/// in a file beside the vault.
pub fn keystore(_app: &AppHandle, app_data: &Path) -> SealedKeyStore<KeystoreSealer> {
    SealedKeyStore::in_dir(app_data, KeystoreSealer)
}

/// Sync's own key on Android: sealed the same way, in a file of its own.
pub fn sync_keystore(_app: &AppHandle, app_data: &Path) -> SealedKeyStore<KeystoreSealer> {
    SealedKeyStore::new(
        app_data.join(sshterm_core::vault::keystore::SEALED_SYNC_KEY_FILE),
        KeystoreSealer,
    )
}

#[derive(Serialize)]
struct Ask<'a> {
    title: &'a str,
    reason: &'a str,
}

/// The phone's screen lock alone (its PIN, pattern or password), without the
/// fingerprint: for when the person turned unlocking with it off. Blocks
/// until it is answered: call it off the main thread.
pub fn passcode(words: &str) -> Result<(), Error> {
    let native = native().map_err(|e| super::failed(e, None))?;
    let ask = Ask {
        title: "Elti",
        reason: words,
    };
    match native.run_mobile_plugin::<serde_json::Value>("askPasscode", ask) {
        Ok(_) => Ok(()),
        Err(PluginInvokeError::InvokeRejected(rejected)) => {
            Err(super::refusal(rejected.code.as_deref(), rejected.message))
        }
        Err(e) => Err(super::failed(e.to_string(), None)),
    }
}

#[derive(Serialize)]
struct KeepAlive {
    notice: Option<Notice>,
}

/// Starts, updates or (with `None`) stops the foreground service.
pub fn keep_alive(_app: &AppHandle, notice: Option<Notice>) {
    let result = native().and_then(|native| {
        native
            .run_mobile_plugin::<serde_json::Value>("keepAlive", KeepAlive { notice })
            .map_err(|e| e.to_string())
    });
    if let Err(e) = result {
        log::warn!("the background service could not be told: {e}");
    }
}

#[derive(Serialize)]
struct Watch {
    channel: Channel<serde_json::Value>,
}

#[derive(Deserialize)]
struct Lifecycle {
    /// "background" or "foreground".
    state: String,
}

/// Hears from the activity when it leaves the screen (`onStop`) and comes
/// back (`onStart` after a stop).
fn watch_lifecycle(app: &AppHandle) {
    let handle = app.clone();
    let channel = Channel::new(move |body| {
        let InvokeResponseBody::Json(json) = body else {
            return Ok(());
        };
        let Ok(message) = serde_json::from_str::<Lifecycle>(&json) else {
            return Ok(());
        };
        // Off Android's main thread, where this arrives: locking may ask the
        // plugin for things, and that waits on the main thread.
        let app = handle.clone();
        std::thread::spawn(move || match message.state.as_str() {
            "background" => super::on_background(&app),
            "foreground" => super::on_foreground(&app),
            _ => {}
        });
        Ok(())
    });
    // The answer comes from the main thread, which is busy starting the app
    // now: asked from a thread of its own.
    std::thread::spawn(move || {
        let watching = native().and_then(|native| {
            native
                .run_mobile_plugin::<serde_json::Value>("watchLifecycle", Watch { channel })
                .map_err(|e| e.to_string())
        });
        if let Err(e) = watching {
            log::warn!("Elti will not hear when it leaves the screen: {e}");
        }
    });
}
