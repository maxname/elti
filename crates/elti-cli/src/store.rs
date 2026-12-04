//! Finding the user's vault and opening it the way a tool without a window
//! has to: read-only, and with nobody there to answer questions.

use std::path::PathBuf;
use std::sync::Arc;

use async_trait::async_trait;
use sshterm_core::interaction::{
    AuthPrompt, HostKeyDecision, HostKeyRequest, Interaction, PromptReply,
};
use sshterm_core::vault::keystore::{self, KeyStore};
use sshterm_core::{Core, CoreConfig, Error};

/// Where the vault is and where its master key comes from: the vault of the
/// Elti app, or the one in `data_dir` if given (which then carries its own
/// key file). Touches neither.
pub fn locate(data_dir: Option<PathBuf>) -> Result<(PathBuf, Box<dyn KeyStore>), String> {
    match data_dir {
        Some(dir) => {
            let keystore = keystore::key_file_in(&dir);
            Ok((dir, Box::new(keystore)))
        }
        None => {
            let base = dirs::data_dir()
                .ok_or("cannot tell where this system keeps application data: pass --data-dir")?;
            // The same rule as the app, so that a debug build of one finds
            // the vault of a debug build of the other.
            Ok(keystore::desktop_storage(
                &base.join(keystore::APP_IDENTIFIER),
                cfg!(debug_assertions),
            ))
        }
    }
}

/// Opens the vault read-only. Returns the core and the vault's directory.
pub fn open(data_dir: Option<PathBuf>) -> Result<(Core, PathBuf), String> {
    let (dir, keystore) = locate(data_dir)?;

    let core = Core::read_only(CoreConfig {
        data_dir: dir.clone(),
        keystore,
        interaction: Arc::new(Headless),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .map_err(|e| e.to_string())?;
    Ok((core, dir))
}

/// Declines everything a person would have to decide. An agent must not be
/// the one to trust a new host key, and it has no business being handed a
/// password; both are settled once in the app, where the user sees them.
struct Headless;

#[async_trait]
impl Interaction for Headless {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        HostKeyDecision::Reject
    }

    async fn prompt(&self, _: AuthPrompt) -> Option<PromptReply> {
        None
    }
}

/// What every command and tool says while the app keeps the vault locked.
pub const LOCKED: &str = "The vault is locked in Elti, so no host can be used. Whoever uses \
     Elti has to unlock it there (with Touch ID or a password); then try again.";

/// Turns a failure to reach `host` into something the reader can act on. The
/// refusals of [`Headless`] come back from the core as generic errors.
pub fn explain(error: &Error, host: &str) -> String {
    match error {
        Error::HostKeyRejected { host, port } => format!(
            "The key of {host}:{port} is not in the vault yet. Connect to it in Elti once to \
             check and save its key, then try again."
        ),
        Error::Cancelled => format!(
            "{host} asks for a password, a code or the passphrase of its key, which the vault \
             does not keep, and there is nobody to ask here. Save the password or the passphrase \
             in Elti, or give the host a key without one."
        ),
        Error::AuthFailed { .. } => {
            format!("{error}. Check the key and the password of this host in Elti.")
        }
        Error::Locked => LOCKED.to_owned(),
        other => other.to_string(),
    }
}
