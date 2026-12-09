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

pub mod agent_access;
pub mod ai;
pub mod authorized_keys;
pub mod client_import;
pub mod containers;
pub mod discovery;
#[cfg(target_vendor = "apple")]
mod enclave;
pub mod entitlements;
pub mod environments;
pub mod error;
pub mod exec;
pub mod files;
pub mod forward;
pub mod git;
pub mod interaction;
pub mod journal;
pub mod known_hosts_import;
pub mod kubernetes;
pub mod model;
pub mod monitor;
pub mod recording;
pub mod settings;
pub mod sftp;
pub mod snippets;
pub mod ssh;
pub mod ssh_config;
pub mod sync;
pub mod team;
pub mod terminal;
#[cfg(test)]
pub(crate) mod test_ports;
pub mod transport;
pub mod vault;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

pub use error::{Error, Result};

use containers::Containers;
use containers::hosts::{self as host_containers, HostContainers};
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
    /// Containers on the saved hosts, looked at over SSH.
    pub hosts: Arc<HostContainers>,
    interaction: Arc<dyn Interaction>,
}

/// Where command journals are kept when their session is not recorded,
/// beside the vault.
pub const JOURNALS_FOLDER: &str = "journals";

/// Where what was found on the hosts is kept between runs, beside the vault.
const HOST_CONTAINERS_FILE: &str = "host-containers.json";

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
        let memory = config.data_dir.join(HOST_CONTAINERS_FILE);
        Ok(Self::with_vault(vault, settings, Some(memory), config))
    }

    /// For a process that works beside the one owning the vault: the vault
    /// in `data_dir` must exist already and is never written. Connections
    /// work as usual, except that nothing they learn (a new host key, a
    /// password to remember) can be saved, so the `interaction` should
    /// decline those questions.
    pub fn read_only(config: CoreConfig) -> Result<Self> {
        let vault = Vault::open_read_only(&config.data_dir, config.keystore.as_ref())?;
        let settings = SettingsStore::open_read_only(&config.data_dir);
        Ok(Self::with_vault(vault, settings, None, config))
    }

    fn with_vault(
        vault: Vault,
        settings: SettingsStore,
        memory: Option<PathBuf>,
        config: CoreConfig,
    ) -> Self {
        let vault = Arc::new(vault);
        let settings = Arc::new(settings);
        let terminals: Arc<TerminalManager> = Arc::default();
        // Command journals of sessions that are not being recorded.
        terminals.set_journal_folder(config.data_dir.join(JOURNALS_FOLDER));
        let hosts = {
            let (vault, settings, interaction) =
                (vault.clone(), settings.clone(), config.interaction.clone());
            HostContainers::new(
                vault.clone(),
                terminals.clone(),
                move || SshContext {
                    vault: vault.clone(),
                    interaction: interaction.clone(),
                    settings: settings.get().connections,
                    progress: None,
                },
                memory,
            )
        };
        // A session to a host is when its containers are looked at.
        let seen = Arc::downgrade(&hosts);
        terminals.on_connected(move |host| {
            if let Some(hosts) = seen.upgrade() {
                hosts.session_opened(host);
            }
        });
        Self {
            vault,
            settings,
            terminals,
            sftp: Arc::default(),
            forwards: Arc::new(ForwardManager::new(config.on_forward_status)),
            environments: Arc::default(),
            containers: Containers::new(containers::local_engines()),
            hosts,
            interaction: config.interaction,
        }
    }

    /// Where the questions of a connection go: the app's prompts.
    pub fn interaction(&self) -> Arc<dyn Interaction> {
        self.interaction.clone()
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

    /// The tmux or screen sessions on a host, as its persistent session is
    /// set (none when it is off, Mosh or ET). Asked over a terminal's open
    /// connection to the host when there is one, over a new one otherwise.
    pub async fn persistent_sessions(
        &self,
        host_id: Id,
    ) -> Result<Vec<terminal::persistent::RemoteSession>> {
        self.vault.ensure_unlocked()?;
        let host = self.vault.host(host_id).ok_or(Error::NotFound("host"))?;
        // Telnet and serial hosts have no SSH to list over (nor to attach by).
        if !terminal::persistent::on_host(host.persistent_session)
            || host.transport != transport::Transport::Ssh
        {
            return Ok(Vec::new());
        }
        if let Some(client) = self.terminals.connection(host_id) {
            return terminal::persistent::list_sessions(&client, host.persistent_session).await;
        }
        let client = SshClient::connect(&self.ssh(), host_id).await?;
        let listed = terminal::persistent::list_sessions(&client, host.persistent_session).await;
        client.disconnect().await;
        listed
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
        // The hosts of the user's own container profiles are listed even
        // before they are looked at.
        let own: Vec<Id> = kept
            .profiles
            .iter()
            .filter_map(|p| match &p.source {
                model::ProfileSource::Container { engine, .. } => {
                    host_containers::host_of_engine(engine).map(|(host, _)| host)
                }
                model::ProfileSource::Found { key } => containers::split_key(key)
                    .and_then(|(engine, _)| host_containers::host_of_engine(engine))
                    .map(|(host, _)| host),
                _ => None,
            })
            .collect();
        let on_hosts = environments::OnHosts {
            hosts: self.hosts.snapshot(&own),
            sweep: self.hosts.sweep(),
        };
        Ok(environments::list(
            &discovery,
            look.as_deref(),
            &on_hosts,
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
            .and_then(|engine| self.engine(engine));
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
        if spec.host.is_some() {
            return self
                .open_host_container(view, &spec, current, size, sink)
                .await;
        }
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
        let user = container_user(container);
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
            sink(no_bash_note(&view.name));
        }
        let check = {
            let containers = self.containers.clone();
            let runtime = tokio::runtime::Handle::current();
            let (id, name) = (current.id.clone(), view.name.clone());
            Box::new(move |code: Option<u32>| {
                let now = runtime.block_on(containers.inspect_ended(&spec, &id, code));
                containers::stopped_under(&name, &spec.name, &now)
            }) as terminal::EndCheck
        };
        self.terminals
            .open_launch_checked(size, launch, sink, Some(check))
    }

    /// A shell in a container on a host: `docker exec -it` in a terminal
    /// over a connection of its own (no socket forwarded), told when the
    /// container stops under it by asking the host over that connection.
    async fn open_host_container(
        &self,
        view: &ProfileView,
        spec: &containers::EngineSpec,
        current: &containers::Container,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        let container = view.container.as_ref().ok_or(Error::NotFound("profile"))?;
        let host = spec.host.ok_or(Error::NotFound("host"))?;
        if containers::is_console(spec) {
            return self.open_console(view, spec, current, size, sink).await;
        }
        let (shell, no_bash) = match &container.shell {
            // Not known yet: sh decides in the container, and says nothing.
            model::ContainerShell::BashThenSh => containers::bash_then_sh(current.has_bash),
            model::ContainerShell::Sh => (vec!["sh".to_owned()], false),
            model::ContainerShell::Other { command } => {
                (environments::split_args(command, false)?, false)
            }
        };
        let command = host_containers::exec_command(
            spec,
            &current.id,
            container_user(container),
            &view.cwd,
            &shell,
        );
        // Told before the shell opens: nothing can be done in a container
        // its engine holds locked, and what `pct` says then is not plain.
        if let Some(lock) = &current.lock {
            sink(terminal::TerminalEvent::Note(
                Error::coded(
                    "containerLockedNote",
                    format!("{} is locked ({lock})", view.name),
                    [("name", view.name.clone()), ("lock", lock.clone())],
                )
                .describe(),
            ));
        }
        if no_bash {
            sink(no_bash_note(&view.name));
        }
        let engine = view
            .group_label
            .clone()
            .unwrap_or_else(|| spec.name.clone());
        let check =
            self.hosts
                .end_check(spec.clone(), current.id.clone(), view.name.clone(), engine);
        self.terminals
            .open_ssh_command(&self.ssh(), host, size, sink, command, Some(check))
            .await
    }

    /// The serial console of a virtual machine on a host (`qm terminal`),
    /// in a terminal over a connection of its own. Refused where the
    /// machine's config has no serial port to attach to, with what adds
    /// one; the tab says first how the console is left.
    async fn open_console(
        &self,
        view: &ProfileView,
        spec: &containers::EngineSpec,
        current: &containers::Container,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        let host = spec.host.ok_or(Error::NotFound("host"))?;
        // Not known (its config could not be read in time): `qm` says so
        // itself if there is none.
        if current
            .vm
            .as_ref()
            .is_some_and(|vm| vm.config_known && !vm.serial)
        {
            return Err(Error::coded(
                "vmNoSerial",
                format!("{} has no serial port to open a console on", view.name),
                [
                    ("name", view.name.clone()),
                    ("id", current.id.clone()),
                    ("command", format!("qm set {} -serial0 socket", current.id)),
                ],
            ));
        }
        let command = host_containers::exec_command(spec, &current.id, "", "", &[]);
        if let Some(lock) = &current.lock {
            sink(terminal::TerminalEvent::Note(
                Error::coded(
                    "containerLockedNote",
                    format!("{} is locked ({lock})", view.name),
                    [("name", view.name.clone()), ("lock", lock.clone())],
                )
                .describe(),
            ));
        }
        sink(terminal::TerminalEvent::Note(
            Error::coded(
                "vmConsoleNote",
                format!(
                    "the serial console of {}: Ctrl+O leaves it, Enter wakes it",
                    view.name
                ),
                [("name", view.name.clone())],
            )
            .describe(),
        ));
        let engine = view
            .group_label
            .clone()
            .unwrap_or_else(|| spec.name.clone());
        let check =
            self.hosts
                .end_check(spec.clone(), current.id.clone(), view.name.clone(), engine);
        self.terminals
            .open_ssh_command(&self.ssh(), host, size, sink, command, Some(check))
            .await
    }

    /// An engine as last looked at: on this computer or on a host.
    fn engine(&self, id: &str) -> Option<containers::EngineSpec> {
        if host_containers::host_of_engine(id).is_some() {
            self.hosts.engine(id)
        } else {
            self.containers.engine(id)
        }
    }

    /// Looks for containers on one saved host, because the user asked.
    pub fn look_on_host(&self, host: Id) -> Result<()> {
        self.vault.ensure_unlocked()?;
        self.vault.host(host).ok_or(Error::NotFound("host"))?;
        self.hosts.look_on(host);
        Ok(())
    }

    /// Look on Hosts: every saved host, a few at a time.
    pub fn look_on_hosts(&self) -> Result<()> {
        self.vault.ensure_unlocked()?;
        self.hosts.sweep_all();
        Ok(())
    }

    /// Stops Look on Hosts.
    pub fn cancel_look_on_hosts(&self) {
        self.hosts.cancel_sweep();
    }

    /// Asks a saved host again for what its engines do not tell by
    /// themselves, while its containers are on the screen: over a
    /// connection open to it anyway, and not at all without one.
    pub fn look_again_on_host(&self, host: Id) -> Result<()> {
        self.vault.ensure_unlocked()?;
        self.hosts.look_again(host);
        Ok(())
    }

    /// Does `action` to the container a profile follows, when the user
    /// asks: Elti never starts, stops or restarts one by itself. Only what
    /// the container's engine offers ([`containers::actions_of`]).
    pub async fn container_action(
        &self,
        profile: Id,
        action: containers::ContainerAction,
    ) -> Result<()> {
        if action == containers::ContainerAction::Start {
            return self.start_container(profile).await;
        }
        let list = self.environments(false).await?;
        let view = list
            .profiles
            .iter()
            .find(|p| p.id == profile)
            .ok_or(Error::NotFound("profile"))?;
        let spec = view
            .engine
            .as_deref()
            .and_then(|engine| self.engine(engine));
        let current = view.container.as_ref().and_then(|c| c.current.as_ref());
        let (Some(spec), Some(current)) = (spec, current) else {
            return Err(Error::coded(
                "containerGone",
                format!("there is no container for {} any more", view.name),
                [("name", view.name.clone())],
            ));
        };
        if !containers::actions_of(&spec).contains(&action) {
            return Err(Error::Unsupported("containers"));
        }
        // Stopped since, by someone else: nothing to stop (and nothing to
        // let go on in one that is not suspended).
        if !action.fits(current.state) {
            return Err(Error::coded(
                "containerNotRunning",
                format!("{} is not running", view.name),
                [
                    ("name", view.name.clone()),
                    ("engine", view.group_label.clone().unwrap_or_default()),
                ],
            ));
        }
        self.hosts.act(&spec, &current.id, &view.name, action).await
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
            .and_then(|engine| self.engine(engine));
        let current = view.container.as_ref().and_then(|c| c.current.as_ref());
        match (spec, current) {
            // Started since, by someone else: nothing to do.
            (Some(_), Some(current)) if current.running() => Ok(()),
            (Some(spec), Some(current)) if spec.host.is_some() => {
                self.hosts
                    .act(
                        &spec,
                        &current.id,
                        &view.name,
                        containers::ContainerAction::Start,
                    )
                    .await
            }
            (Some(spec), Some(current)) => self.containers.start(&spec, &current.id).await,
            _ => Err(Error::coded(
                "containerGone",
                format!("there is no container for {} any more", view.name),
                [("name", view.name.clone())],
            )),
        }
    }
}

/// Who a shell in a container runs as: root (`0`) when the profile says so,
/// else its user (empty: the image's).
fn container_user(container: &environments::ContainerView) -> &str {
    if container.root {
        "0"
    } else {
        container.user.as_str()
    }
}

/// The line a terminal shows first when a container had only sh.
fn no_bash_note(name: &str) -> terminal::TerminalEvent {
    terminal::TerminalEvent::Note(
        Error::coded(
            "noBash",
            format!("bash is not in {name}, so Elti opened sh"),
            [("name", name.to_owned())],
        )
        .describe(),
    )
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
    /// Environments to list: shells here (none on iOS), and containers on
    /// the saved hosts, which every platform has.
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
        environments: true,
        ssh_agent: cfg!(unix) && !mobile,
        ssh_config_import: !mobile,
        cli: !mobile,
        background_sessions: !cfg!(target_os = "ios"),
    }
}
