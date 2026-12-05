//! UI-independent core of Elti.
//!
//! Nothing in this crate knows about Tauri, windows or widgets. A shell
//! (desktop today, iOS and Windows later) supplies a data directory, a
//! [`vault::keystore::KeyStore`] and an [`interaction::Interaction`] for the
//! questions only a person can answer, and gets hosts, terminals, SFTP and
//! port forwarding back.
//!
//! Platform differences are confined to three places: the key store, the
//! local terminal (`terminal::local`, absent on iOS; on Android only the
//! system's `sh`) and the SSH agent lookup in `ssh::auth`. [`Capabilities`]
//! tells the UI what is available.

pub mod authorized_keys;
pub mod containers;
pub mod environments;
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
#[cfg(test)]
pub(crate) mod test_ports;
pub mod vault;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

pub use error::{Error, Result};

use containers::Containers;
use environments::{EnvironmentList, Environments, Group, ProfileView};
use forward::{ForwardManager, ForwardSink};
use interaction::Interaction;
use model::Id;
use settings::SettingsStore;
use sftp::SftpManager;
use ssh::{SshClient, SshContext};
use terminal::{TerminalId, TerminalManager, TerminalSink, TerminalSize};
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
    /// What a local terminal tab can run, as last looked for.
    pub environments: Arc<Environments>,
    /// Containers of Docker and Podman on this computer, kept up to date.
    pub containers: Arc<Containers>,
    interaction: Arc<dyn Interaction>,
}

/// How long the list waits for the engines before it shows what it has; a
/// slow one is listed when it answers.
const CONTAINERS_WAIT: std::time::Duration = std::time::Duration::from_millis(1500);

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
            environments: Arc::default(),
            containers: Containers::new(containers::local_engines()),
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

impl Core {
    /// Every environment profile: what is found on this computer (looked for
    /// again when `again`) with what the user changed about it, and the
    /// user's own. The first time, the shell chosen in Settings › General
    /// before there were profiles becomes the default profile.
    pub async fn environments(&self, again: bool) -> Result<EnvironmentList> {
        self.vault.ensure_unlocked()?;
        let (discovery, look) = tokio::join!(
            self.environments.discover(again),
            self.containers.look(again, CONTAINERS_WAIT)
        );
        self.carry_over_local_shell(&discovery);
        let kept = self.vault.profiles();
        Ok(environments::list(
            &discovery,
            look.as_deref(),
            &kept.profiles,
            kept.default_profile,
        ))
    }

    fn carry_over_local_shell(&self, discovery: &environments::Discovery) {
        if self.vault.is_read_only() || self.vault.profiles().local_shell_migrated {
            return;
        }
        let shell = self.settings.get().general.local_shell;
        match self.vault.carry_over_local_shell(&shell, discovery) {
            Ok(true) => {
                // The profile has it now; the setting is not read again.
                let mut settings = self.settings.get();
                settings.general.local_shell.clear();
                if let Err(e) = self.settings.set(settings) {
                    log::warn!("the old shell setting could not be cleared: {e}");
                }
            }
            Ok(false) => {}
            Err(e) => log::warn!("the shell of Settings could not be carried over: {e}"),
        }
    }

    /// Opens a terminal with a profile (`None`: the default one), in
    /// `home` unless the profile says where.
    pub async fn open_environment(
        &self,
        profile: Option<Id>,
        home: &Path,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        let list = self.environments(false).await?;
        let id = profile
            .or(list.default_profile)
            .ok_or_else(|| Error::coded("noEnvironment", "there is no local shell to open", []))?;
        let view = list
            .profiles
            .iter()
            .find(|p| p.id == id)
            .ok_or(Error::NotFound("profile"))?;
        let terminal = if view.group == Group::Container {
            self.open_container(view, home, size, sink).await?
        } else {
            let launch = environments::launch_for(view, home, &|name| std::env::var(name).ok())?;
            self.terminals.open_launch(size, launch, sink)?
        };
        if let Err(e) = self
            .vault
            .record_profile_opened(view.id, view.found_key.clone())
        {
            log::warn!("when {} was opened could not be noted: {e}", view.name);
        }
        Ok(terminal)
    }

    /// A shell in the container a profile follows: `exec -it` of the
    /// engine's command line in a PTY. Refused when the container is not
    /// running; told, when it stops under the shell, as `containerStopped`.
    async fn open_container(
        &self,
        view: &ProfileView,
        home: &Path,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        let container = view.container.as_ref().ok_or(Error::NotFound("profile"))?;
        let spec = view
            .engine
            .as_deref()
            .and_then(|engine| self.containers.engine(engine));
        let current = container.current.as_ref().filter(|c| c.running());
        let (Some(spec), Some(current)) = (spec, current) else {
            return Err(Error::coded(
                "containerNotRunning",
                format!("{} is not running", view.name),
                [
                    ("name", view.name.clone()),
                    ("engine", view.group_label.clone().unwrap_or_default()),
                ],
            ));
        };
        let (shell, no_bash) = match &container.shell {
            model::ContainerShell::BashThenSh => {
                let has = match current.has_bash {
                    Some(known) => Some(known),
                    None => self.containers.has_bash(&spec, &current.id).await,
                };
                containers::bash_then_sh(has)
            }
            model::ContainerShell::Sh => (vec!["sh".to_owned()], false),
            model::ContainerShell::Other { command } => {
                (environments::split_args(command, false)?, false)
            }
        };
        let user = if container.root {
            "0"
        } else {
            container.user.as_str()
        };
        let launch = containers::exec_launch(
            &spec,
            &current.id,
            &view.name,
            user,
            &view.cwd,
            &shell,
            home,
        )?;
        if no_bash {
            sink(terminal::TerminalEvent::Note(
                Error::coded(
                    "noBash",
                    format!("bash is not in {}, so Elti opened sh", view.name),
                    [("name", view.name.clone())],
                )
                .describe(),
            ));
        }
        let check = {
            let containers = self.containers.clone();
            let runtime = tokio::runtime::Handle::current();
            let (id, name) = (current.id.clone(), view.name.clone());
            Box::new(move |_code: Option<u32>| {
                let now = runtime.block_on(containers.inspect(&spec, &id));
                containers::stopped_under(&name, &spec.name, &now)
            }) as terminal::EndCheck
        };
        self.terminals
            .open_launch_checked(size, launch, sink, Some(check))
    }

    /// Starts the stopped container a profile follows, when the user asks
    /// (Start and Reopen): Elti never starts one by itself.
    pub async fn start_container(&self, profile: Id) -> Result<()> {
        let list = self.environments(false).await?;
        let view = list
            .profiles
            .iter()
            .find(|p| p.id == profile)
            .ok_or(Error::NotFound("profile"))?;
        let spec = view
            .engine
            .as_deref()
            .and_then(|engine| self.containers.engine(engine));
        let current = view.container.as_ref().and_then(|c| c.current.as_ref());
        match (spec, current) {
            // Started since, by someone else: nothing to do.
            (Some(_), Some(current)) if current.running() => Ok(()),
            (Some(spec), Some(current)) => self.containers.start(&spec, &current.id).await,
            _ => Err(Error::coded(
                "containerGone",
                format!("there is no container for {} any more", view.name),
                [("name", view.name.clone())],
            )),
        }
    }
}

/// Features that depend on the platform the core was built for.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub os: &'static str,
    /// A phone or tablet: iOS or Android.
    pub mobile: bool,
    /// A shell on this device: not on iOS, which has none to run; on
    /// Android, the system's `/system/bin/sh`.
    pub local_terminal: bool,
    /// Environments to list: shells here (not on iOS, which has none).
    pub environments: bool,
    /// Keys from a running SSH agent are tried when connecting.
    pub ssh_agent: bool,
    /// There is a `~/.ssh/config` to import from.
    pub ssh_config_import: bool,
    /// The `elti` command line and its MCP server come with the app (not on
    /// phones, which have no terminal of their own to run them in).
    pub cli: bool,
    /// Sessions and tunnels go on while Elti is in the background. Android
    /// keeps them with a foreground service and its notification; iOS
    /// suspends the app soon after it leaves the screen, so a session may be
    /// gone when it comes back, and reconnects as after any dropped
    /// connection. The desktops have no such thing as the background.
    pub background_sessions: bool,
}

pub const fn capabilities() -> Capabilities {
    let mobile = cfg!(any(target_os = "ios", target_os = "android"));
    Capabilities {
        os: std::env::consts::OS,
        mobile,
        local_terminal: !cfg!(target_os = "ios"),
        environments: !cfg!(target_os = "ios"),
        ssh_agent: cfg!(unix) && !mobile,
        ssh_config_import: !mobile,
        cli: !mobile,
        background_sessions: !cfg!(target_os = "ios"),
    }
}
