//! UI-independent core of Elti.
//!
//! Nothing in this crate knows about Tauri, windows or widgets. A shell
//! (desktop today, iOS and Windows later) supplies a data directory, a
//! [`vault::keystore::KeyStore`] and an [`interaction::Interaction`] for the
//! questions only a person can answer, and gets hosts, terminals, SFTP and
//! port forwarding back.
//!
//! Platform differences are confined to three places: the key store, the
//! local terminal (`terminal::local`, absent on mobile) and the SSH agent
//! lookup in `ssh::auth`. [`Capabilities`] tells the UI what is available.

pub mod authorized_keys;
pub mod error;
pub mod exec;
pub mod files;
pub mod forward;
pub mod interaction;
pub mod known_hosts_import;
pub mod model;
pub mod settings;
pub mod sftp;
pub mod ssh;
pub mod ssh_config;
pub mod terminal;
pub mod vault;

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;

pub use error::{Error, Result};

use forward::{ForwardManager, ForwardSink};
use interaction::Interaction;
use model::Id;
use settings::SettingsStore;
use sftp::SftpManager;
use ssh::{SshClient, SshContext};
use terminal::TerminalManager;
use vault::Vault;
use vault::keystore::KeyStore;

/// What the shell has to provide.
pub struct CoreConfig {
    /// Where the vault file is kept. Created if missing, unless the core is
    /// started with [`Core::read_only`].
    pub data_dir: PathBuf,
    pub keystore: Box<dyn KeyStore>,
    pub interaction: Arc<dyn Interaction>,
    /// Receives state changes of port forwarding rules.
    pub on_forward_status: ForwardSink,
}

/// Everything the application can do, minus the UI.
pub struct Core {
    pub vault: Arc<Vault>,
    /// Kept beside the vault, in the same directory.
    pub settings: Arc<SettingsStore>,
    pub terminals: Arc<TerminalManager>,
    pub sftp: Arc<SftpManager>,
    pub forwards: Arc<ForwardManager>,
    interaction: Arc<dyn Interaction>,
}

impl Core {
    /// Ends every session before Elti goes: tunnels stop, file sessions and
    /// shells close, each saying goodbye to its server, all at once. Waits
    /// at most `within`, so that a server that does not answer cannot hold
    /// up a computer shutting down. True when everything closed in time.
    pub async fn end_sessions(&self, within: std::time::Duration) -> bool {
        self.forwards.stop_all();
        self.terminals.close_all();
        // One deadline for all three, waited on side by side.
        let all = async {
            let ((), shells, tunnels) = tokio::join!(
                self.sftp.close_all(),
                self.terminals.wait_closed(within),
                self.forwards.wait_stopped(within),
            );
            shells && tunnels
        };
        tokio::time::timeout(within, all).await.unwrap_or(false)
    }

    pub fn new(config: CoreConfig) -> Result<Self> {
        let vault = Vault::open(&config.data_dir, config.keystore.as_ref())?;
        let settings = SettingsStore::open(&config.data_dir);
        Ok(Self::with_vault(vault, settings, config))
    }

    /// For a process that works beside the one owning the vault: the vault
    /// in `data_dir` must exist already and is never written. Connections
    /// work as usual, except that nothing they learn (a new host key, a
    /// password to remember) can be saved, so the `interaction` should
    /// decline those questions.
    pub fn read_only(config: CoreConfig) -> Result<Self> {
        let vault = Vault::open_read_only(&config.data_dir, config.keystore.as_ref())?;
        let settings = SettingsStore::open_read_only(&config.data_dir);
        Ok(Self::with_vault(vault, settings, config))
    }

    fn with_vault(vault: Vault, settings: SettingsStore, config: CoreConfig) -> Self {
        Self {
            vault: Arc::new(vault),
            settings: Arc::new(settings),
            terminals: Arc::default(),
            sftp: Arc::default(),
            forwards: Arc::new(ForwardManager::new(config.on_forward_status)),
            interaction: config.interaction,
        }
    }

    /// What a new SSH connection needs: the vault, a way to ask the user and
    /// the connection settings as they are now.
    pub fn ssh(&self) -> SshContext {
        SshContext {
            vault: self.vault.clone(),
            interaction: self.interaction.clone(),
            settings: self.settings.get().connections,
            progress: None,
        }
    }

    /// Signs in to a host the way a session would and adds the public half
    /// of a vault key to the user's `authorized_keys` there.
    pub async fn install_key(&self, key_id: Id, host_id: Id) -> Result<authorized_keys::Installed> {
        self.vault.ensure_unlocked()?;
        let key = self.vault.key(key_id).ok_or(Error::NotFound("key"))?;
        let client = SshClient::connect(&self.ssh(), host_id).await?;
        let installed =
            authorized_keys::install(&client, &key.public_key, authorized_keys::DEFAULT_SSH_DIR)
                .await;
        client.disconnect().await;
        installed
    }
}

/// Features that depend on the platform the core was built for.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub os: &'static str,
    /// A shell on this device (not on iOS/Android).
    pub local_terminal: bool,
    /// Keys from a running SSH agent are tried when connecting.
    pub ssh_agent: bool,
    /// There is a `~/.ssh/config` to import from.
    pub ssh_config_import: bool,
}

pub const fn capabilities() -> Capabilities {
    let mobile = cfg!(any(target_os = "ios", target_os = "android"));
    Capabilities {
        os: std::env::consts::OS,
        local_terminal: !mobile,
        ssh_agent: cfg!(unix) && !mobile,
        ssh_config_import: !mobile,
    }
}
