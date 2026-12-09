//! Containers on this computer: Docker (every context) and Podman.
//!
//! Elti finds the engines without asking them ([`Engines::find`]): the
//! contexts of the Docker CLI and the socket each points at, the default
//! socket, Podman's rootless socket, a Podman machine. Each is then asked for
//! its containers, running and stopped: over the Engine API where it can be
//! reached (a Unix socket, a Windows named pipe, plain HTTP; Podman answers
//! the same API), with the command line where only that works (a Podman
//! machine, a context over SSH or TLS). What an engine says when it cannot
//! answer becomes a note with what helps ([`Problem`]).
//!
//! The list is kept ([`Containers::look`]) and follows the engines by
//! itself: a running engine tells of every container that starts, stops or
//! goes ([`Engines::watch`]), and one that is not running is asked again
//! now and then, so that it is noticed when it starts.
//!
//! A saved host is asked over SSH ([`hosts`]) for the engines described in
//! [`host_engines`]: Docker and Podman there too, Proxmox LXC ([`pct`]) and
//! the virtual machines of Proxmox ([`qm`]).
//!
//! A container becomes an environment profile ([`crate::environments`]) by
//! its compose service, or by its name when it has none ([`Container::target`]):
//! a container made anew for the same service opens the same way. A shell in
//! it runs through the engine's command line (`docker exec -it`) in a
//! pseudo-terminal, like any local shell ([`exec_launch`]).

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod api;
#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod cli;
#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod find;
pub(crate) mod host_engines;
pub mod hosts;
mod inspect;
pub(crate) mod pct;
pub(crate) mod qm;
pub(crate) mod said;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde::Serialize;
use tokio::sync::{mpsc, watch};

use crate::environments::Launch;
use crate::error::{Described, Error, Result};
use crate::model::now_ms;

pub use inspect::{from_inspect, parse_time};

/// How the keys of found containers begin: `container:docker:desktop-linux/compose:acme-api/api`.
pub const KEY_PREFIX: &str = "container:";

/// How long an engine may take to list its containers.
const LIST_LIMIT: Duration = Duration::from_secs(8);
/// How long finding out whether a container has bash may take.
const BASH_LIMIT: Duration = Duration::from_secs(3);
/// How often an engine that is not running is asked again.
const RECHECK: Duration = Duration::from_secs(10);
/// How long to wait for a burst of events to end before listing again.
const SETTLE: Duration = Duration::from_millis(300);
/// How many containers are asked about bash at once.
const PROBES_AT_ONCE: usize = 4;
/// What a shell in a container ends with when the container stops under
/// it: when a container's first process ends, every other one in it is
/// killed (SIGKILL, 128 + 9).
pub(crate) const KILLED_WITH_ITS_CONTAINER: u32 = 137;
/// How long a container whose shell was killed may still say it runs: the
/// engine tells the end of an `exec` before it has put down the end of
/// its container. Waited out only when the container did not stop at all
/// (the shell alone was killed).
pub(crate) const STOP_TOLD_WITHIN: Duration = Duration::from_secs(2);
/// How long before a listing began an engine's events are asked from (see
/// [`Engines::watch`]): its clock (a VM's, a remote one's) may be a little
/// behind this computer's. What it then tells that the listing already
/// had costs one more listing, no more.
const EVENTS_BEFORE: i64 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineKind {
    Docker,
    Podman,
    /// The LXC containers of a Proxmox VE node (`pct`). Only on hosts.
    ProxmoxLxc,
    /// The virtual machines of a Proxmox VE node (`qm`). Only on hosts.
    ProxmoxVm,
}

impl EngineKind {
    /// The engine's command-line program.
    pub fn program(self) -> &'static str {
        match self {
            Self::Docker => "docker",
            Self::Podman => "podman",
            Self::ProxmoxLxc => "pct",
            Self::ProxmoxVm => "qm",
        }
    }

    /// The kind whose command-line program is `program`.
    pub fn of_program(program: &str) -> Option<Self> {
        [
            Self::Docker,
            Self::Podman,
            Self::ProxmoxLxc,
            Self::ProxmoxVm,
        ]
        .into_iter()
        .find(|kind| kind.program() == program)
    }

    /// As the engine is called where its host names the group: "Docker",
    /// "Podman", "Proxmox LXC" (never the program's name).
    pub fn product(self) -> &'static str {
        match self {
            Self::Docker => "Docker",
            Self::Podman => "Podman",
            Self::ProxmoxLxc => "Proxmox LXC",
            Self::ProxmoxVm => "Proxmox VM",
        }
    }
}

/// Something the user can do to a container from its list. Which of them
/// an engine offers is its own to say ([`actions_of`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ContainerAction {
    Start,
    /// Asks it to stop, and waits: its own shutdown.
    Shutdown,
    /// Shuts it down and starts it again.
    Restart,
    /// Stops it at once, without asking it: what it was doing is lost.
    ForceStop,
    /// Freezes it where it is (a virtual machine: its processor stops, its
    /// memory stays).
    Suspend,
    /// Lets a suspended one go on.
    Resume,
}

impl ContainerAction {
    /// As error messages name it (`args.action`).
    pub fn word(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Shutdown => "shutdown",
            Self::Restart => "restart",
            Self::ForceStop => "forceStop",
            Self::Suspend => "suspend",
            Self::Resume => "resume",
        }
    }

    /// Whether it can be done to a container in `state`: nothing to start
    /// in one that runs, nothing to stop in one that does not.
    pub fn fits(self, state: ContainerState) -> bool {
        let running = state == ContainerState::Running;
        let paused = state == ContainerState::Paused;
        match self {
            Self::Start => !running && !paused,
            Self::Shutdown | Self::Restart | Self::Suspend => running,
            Self::ForceStop => running || paused,
            Self::Resume => paused,
        }
    }
}

/// What can be done to the containers of `engine`: on this computer and
/// for Docker and Podman anywhere, a stopped one can be started; an engine
/// on a host says more of itself ([`host_engines::HostEngine::actions`]).
pub fn actions_of(engine: &EngineSpec) -> &'static [ContainerAction] {
    match engine.host {
        Some(_) => host_engines::of(engine.kind).actions(),
        None => &[ContainerAction::Start],
    }
}

/// Whether a shell in a container of `engine` can run as a user the
/// profile names.
pub fn takes_user(engine: &EngineSpec) -> bool {
    engine.host.is_none() || host_engines::of(engine.kind).takes_user()
}

/// Whether what opens in a container of `engine` is its console and not a
/// shell run in it (a Proxmox VM's serial console): there is no shell, user
/// or folder to choose.
pub fn is_console(engine: &EngineSpec) -> bool {
    engine.host.is_some() && host_engines::of(engine.kind).console()
}

/// Whether the list of `engine` is kept up by asking it again now and then
/// (it tells of no changes itself), while its list is on the screen.
pub fn asked_again(engine: &EngineSpec) -> bool {
    engine.host.is_some() && !host_engines::of(engine.kind).tells_changes()
}

/// How Elti reaches an engine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Endpoint {
    /// The Engine API: `unix:///var/run/docker.sock`,
    /// `npipe:////./pipe/docker_engine`, `tcp://127.0.0.1:2375`.
    Api { address: String },
    /// Only through the command line: a Podman machine, a context over SSH
    /// or TLS.
    Cli,
}

/// An engine on this computer, as found without asking it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSpec {
    /// The same every time it is found: `docker:desktop-linux`,
    /// `docker:default`, `podman:rootless`, `podman:machine`.
    pub id: String,
    pub kind: EngineKind,
    /// As the list names it: "Docker Desktop", "colima", "Docker", "Podman".
    pub name: String,
    /// The Docker context it is (`--context`).
    pub context: Option<String>,
    /// The Podman connection it is (`--connection`), where not the default.
    pub connection: Option<String>,
    /// The socket it listens on, where it is a file here.
    pub socket: Option<String>,
    pub rootless: bool,
    /// A Podman machine: a virtual machine of Podman's own.
    pub machine: bool,
    #[serde(skip)]
    pub endpoint: Endpoint,
    /// The command-line program, for `exec` and for what the API cannot reach.
    #[serde(skip)]
    pub cli: Option<PathBuf>,
    /// What starts it, where Elti knows: `colima start`, `podman machine start`.
    pub start_with: Option<String>,
    /// It is Docker Desktop, which Elti can open.
    pub desktop: bool,
    /// The saved host it runs on, reached over SSH; `None` on this computer.
    pub host: Option<crate::model::Id>,
    /// On a host: its command line runs with `sudo -n`, as the user allowed
    /// for that host.
    pub sudo: bool,
}

impl EngineSpec {
    /// The arguments that make the command line speak to this engine.
    pub fn cli_args(&self) -> Vec<String> {
        match (self.kind, &self.context, &self.connection) {
            (EngineKind::Docker, Some(context), _) => vec!["--context".into(), context.clone()],
            (EngineKind::Podman, _, Some(connection)) => {
                vec!["--connection".into(), connection.clone()]
            }
            _ => Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ContainerState {
    Created,
    Running,
    Paused,
    Restarting,
    Removing,
    Exited,
    Dead,
}

impl ContainerState {
    /// As Docker and Podman say it (`State.Status`).
    pub fn parse(text: &str) -> Self {
        match text.to_ascii_lowercase().as_str() {
            "running" => Self::Running,
            "paused" => Self::Paused,
            "restarting" => Self::Restarting,
            "removing" => Self::Removing,
            "created" | "configured" | "initialized" => Self::Created,
            "dead" => Self::Dead,
            _ => Self::Exited,
        }
    }
}

/// The compose project and service a container was made for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Compose {
    pub project: String,
    pub service: String,
    /// Which of the service's containers it is, from 1.
    pub number: u32,
}

/// A container, running or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: ContainerState,
    pub exit_code: Option<i64>,
    /// Stopped because it ran out of memory.
    pub oom_killed: bool,
    pub restarts: u32,
    /// In milliseconds since the Unix epoch.
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// `3000→3000`, or the container's port alone where it is not published.
    pub ports: Vec<String>,
    pub compose: Option<Compose>,
    /// The image's user and folder, where it sets them.
    pub user: String,
    pub workdir: String,
    /// Whether it has bash, once asked; only running ones are asked.
    pub has_bash: Option<bool>,
    /// The addresses it is reached at, where the engine says them (Proxmox
    /// LXC: those of its network devices), without the prefix length.
    #[serde(default)]
    pub addresses: Vec<String>,
    /// What holds it locked, where the engine locks containers (Proxmox:
    /// `backup`, `migrate`, `snapshot`, …): nothing can be done to it until
    /// that is over.
    #[serde(default)]
    pub lock: Option<String>,
    /// Its profile follows its ID, not its name: the engine numbers its
    /// containers itself and the number outlives a rename, while two may
    /// have the same name (a Proxmox VMID).
    #[serde(skip)]
    pub by_id: bool,
    /// What only a virtual machine has; `None` for a container.
    #[serde(default)]
    pub vm: Option<Machine>,
}

/// What is known of a virtual machine besides what any container has: how
/// it can be entered, and how big it is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    /// Its config was read: `serial`, `agent` and `template` are as it
    /// says. Not read (no time left for it), they say nothing.
    pub config_known: bool,
    /// It has a serial port that is a socket (`serial0: socket`): its
    /// console can be opened in a terminal.
    pub serial: bool,
    /// The guest agent is turned on in its config.
    pub agent: bool,
    /// Whether the agent answered when it was last asked for the
    /// addresses; `None`: not asked (stopped, turned off, or not yet).
    pub agent_answers: Option<bool>,
    /// A template: it cannot be started.
    pub template: bool,
    /// Its memory and its boot disk, in MiB.
    pub memory_mb: Option<u64>,
    pub disk_mb: Option<u64>,
    /// The MAC addresses of its network devices, `net0` first, in lower
    /// case: the agent's answer is read by them.
    #[serde(skip)]
    pub macs: Vec<String>,
    /// When the agent was last asked, in milliseconds since the Unix epoch.
    #[serde(skip)]
    pub agent_asked_at: Option<i64>,
}

impl Container {
    /// What its profile follows: its compose service, or its name.
    pub fn target(&self) -> String {
        match &self.compose {
            Some(compose) if compose.number > 1 => {
                format!(
                    "compose:{}/{}#{}",
                    compose.project, compose.service, compose.number
                )
            }
            Some(compose) => format!("compose:{}/{}", compose.project, compose.service),
            None if self.by_id => format!("id:{}", self.id),
            None => format!("name:{}", self.name),
        }
    }

    pub fn running(&self) -> bool {
        matches!(self.state, ContainerState::Running)
    }
}

/// The key of a found container: its engine and what it follows.
pub fn container_key(engine: &str, target: &str) -> String {
    format!("{KEY_PREFIX}{engine}/{target}")
}

/// The engine and the target of a found container's key.
pub fn split_key(key: &str) -> Option<(&str, &str)> {
    key.strip_prefix(KEY_PREFIX)?.split_once('/')
}

/// The compose project and service a target names.
pub fn compose_of_target(target: &str) -> Option<(String, String)> {
    let rest = target.strip_prefix("compose:")?;
    let rest = rest.split('#').next().unwrap_or(rest);
    let (project, service) = rest.split_once('/')?;
    Some((project.to_owned(), service.to_owned()))
}

/// The name a target shows when there is no container for it.
pub fn name_of_target(target: &str) -> String {
    if let Some((_, service)) = compose_of_target(target) {
        return service;
    }
    target
        .strip_prefix("name:")
        .or_else(|| target.strip_prefix("id:"))
        .unwrap_or(target)
        .to_owned()
}

/// One container asked for by its ID: there (`Some`), not there any more
/// (`None`: the engine answered that it has no such container), or the
/// engine did not answer, which says nothing about the container.
pub type Inspected = std::result::Result<Option<Container>, Failure>;

/// Why an engine did not list its containers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// Its socket is not there, or nothing listens on it.
    NotRunning,
    /// The socket is there, and the user may not use it.
    NoAccess,
    /// It did not answer in time.
    NotAnswering,
    /// On a host: `sudo -n` was refused (it wants a password, or the user
    /// may not use it).
    SudoRefused,
    /// The container is locked by something the engine is doing to it
    /// (Proxmox: a backup, a migration, a snapshot), named here.
    Locked(String),
    /// Anything else, in the engine's words.
    Failed(String),
}

impl Failure {
    /// In a few words, for a message.
    pub fn reason(&self) -> String {
        match self {
            Self::Failed(reason) => reason.clone(),
            Self::NoAccess => "no access to the engine".into(),
            Self::NotRunning => "the engine is not running".into(),
            Self::NotAnswering => "the engine did not answer".into(),
            Self::SudoRefused => "sudo asked for a password".into(),
            Self::Locked(lock) => format!("it is locked ({lock})"),
        }
    }
}

/// Something the user can do about an engine that did not answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EngineAction {
    OpenDockerDesktop,
    TryAgain,
    /// A command to copy and run in a terminal.
    CopyCommand {
        command: String,
    },
}

/// An engine that did not answer: why, said with a code the UI words, and
/// what helps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub reason: Described,
    pub actions: Vec<EngineAction>,
}

/// What usermod line gives the user the Docker socket on Linux.
pub const DOCKER_GROUP_COMMAND: &str = "sudo usermod -aG docker $USER";

/// Words and actions for `failure` of `engine`.
pub fn problem(engine: &EngineSpec, failure: &Failure) -> Problem {
    let name = engine.name.clone();
    let socket = engine.socket.clone().unwrap_or_default();
    let coded = |code: &str, args: Vec<(&'static str, String)>, message: String| Described {
        code: code.to_owned(),
        args: args
            .into_iter()
            .chain([("name", name.clone())])
            .map(|(k, v)| (k.to_owned(), v))
            .collect(),
        message,
        cause: None,
    };
    match failure {
        Failure::NotRunning if engine.desktop => Problem {
            reason: coded(
                "dockerDesktopNotRunning",
                vec![],
                format!("{name} is not running"),
            ),
            actions: vec![EngineAction::OpenDockerDesktop],
        },
        Failure::NotRunning => Problem {
            reason: match &engine.start_with {
                Some(start) => coded(
                    "engineNotRunningStart",
                    vec![("start", start.clone())],
                    format!("{name} is not running: start it with {start}"),
                ),
                None => coded("engineNotRunning", vec![], format!("{name} is not running")),
            },
            actions: vec![EngineAction::TryAgain],
        },
        // The docker group is how Linux gives the socket out.
        Failure::NoAccess if engine.kind == EngineKind::Docker && cfg!(target_os = "linux") => {
            Problem {
                reason: coded(
                    "engineNoAccessGroup",
                    vec![
                        ("path", socket.clone()),
                        ("command", DOCKER_GROUP_COMMAND.into()),
                    ],
                    format!("no access to {socket}: add yourself to the docker group"),
                ),
                actions: vec![
                    EngineAction::CopyCommand {
                        command: DOCKER_GROUP_COMMAND.into(),
                    },
                    EngineAction::TryAgain,
                ],
            }
        }
        Failure::NoAccess => Problem {
            reason: coded(
                "engineNoAccess",
                vec![("path", socket.clone())],
                format!("no access to {socket}"),
            ),
            actions: vec![EngineAction::TryAgain],
        },
        Failure::NotAnswering => Problem {
            reason: coded(
                "engineNotAnswering",
                vec![],
                format!("{name} did not answer in time"),
            ),
            actions: vec![EngineAction::TryAgain],
        },
        Failure::SudoRefused => Problem {
            reason: coded(
                "engineSudoRefused",
                vec![],
                format!("sudo -n was refused, so {name} could not be asked"),
            ),
            actions: vec![EngineAction::TryAgain],
        },
        Failure::Failed(_) | Failure::Locked(_) => {
            let reason = failure.reason();
            Problem {
                reason: coded(
                    "engineFailed",
                    vec![("reason", reason.clone())],
                    format!("{name} did not list its containers: {reason}"),
                ),
                actions: vec![EngineAction::TryAgain],
            }
        }
    }
}

/// What an engine said when asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listing {
    /// "Docker Desktop 4.37.1", "27.3.1", "5.2.0".
    pub version: Option<String>,
    pub containers: Vec<Container>,
}

/// One engine, asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineReport {
    #[serde(flatten)]
    pub spec: EngineSpec,
    pub version: Option<String>,
    /// Set when it did not list its containers.
    pub problem: Option<Problem>,
    pub containers: Vec<Container>,
}

/// One look at every engine.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub engines: Vec<EngineReport>,
    /// When, in milliseconds since the Unix epoch.
    pub checked_at: i64,
    /// Which request for a look it answers: a look asked for after it began
    /// needs another.
    #[serde(skip)]
    pub(crate) ticket: u64,
}

impl Look {
    pub fn engine(&self, id: &str) -> Option<&EngineReport> {
        self.engines.iter().find(|e| e.spec.id == id)
    }

    /// The container a profile follows: a running one first, as there may
    /// be a stopped one of the same name or service beside it.
    pub fn container(&self, engine: &str, target: &str) -> Option<&Container> {
        let containers = &self.engine(engine)?.containers;
        let mut matching = containers.iter().filter(|c| c.target() == target);
        let first = matching.next()?;
        Some(
            std::iter::once(first)
                .chain(matching)
                .find(|c| c.running())
                .unwrap_or(first),
        )
    }
}

/// Reaching the engines: the real ones on this computer, or a fake one in
/// tests.
#[async_trait]
pub trait Engines: Send + Sync {
    /// The engines on this computer, as far as can be told without asking
    /// them: files and programs only. May block.
    fn find(&self) -> Vec<EngineSpec>;
    async fn list(&self, engine: &EngineSpec) -> std::result::Result<Listing, Failure>;
    /// Whether a running container has bash; `None` when that could not be
    /// told (no answer, no `sh` to ask with).
    async fn has_bash(&self, engine: &EngineSpec, container: &str) -> Option<bool>;
    /// One container as it is now; `Ok(None)` when the engine says it is gone.
    async fn inspect(&self, engine: &EngineSpec, container: &str) -> Inspected;
    async fn start(&self, engine: &EngineSpec, container: &str) -> Result<()>;
    /// A message for each change to the engine's containers, until it stops
    /// telling (it went away). `None` when it cannot tell at all. The
    /// changes from `since` (seconds since the Unix epoch) on are told
    /// first: those made after a listing began and before the engine was
    /// asked for its events would otherwise go untold.
    async fn watch(&self, engine: &EngineSpec, since: i64) -> Option<mpsc::Receiver<()>>;
    /// Returns once the engine says the container is not running (at once
    /// when it is not), or cannot tell; the caller bounds how long.
    async fn stopped(&self, _engine: &EngineSpec, _container: &str) {}
}

/// The engines of this computer. On iOS and Android there are none.
pub fn local_engines() -> Arc<dyn Engines> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        Arc::new(Local)
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        Arc::new(NoEngines)
    }
}

#[cfg(any(target_os = "ios", target_os = "android", test))]
pub struct NoEngines;

#[cfg(any(target_os = "ios", target_os = "android", test))]
#[async_trait]
impl Engines for NoEngines {
    fn find(&self) -> Vec<EngineSpec> {
        Vec::new()
    }
    async fn list(&self, _: &EngineSpec) -> std::result::Result<Listing, Failure> {
        Err(Failure::NotRunning)
    }
    async fn has_bash(&self, _: &EngineSpec, _: &str) -> Option<bool> {
        None
    }
    async fn inspect(&self, _: &EngineSpec, _: &str) -> Inspected {
        Err(Failure::NotRunning)
    }
    async fn start(&self, _: &EngineSpec, _: &str) -> Result<()> {
        Err(Error::Unsupported("containers"))
    }
    async fn watch(&self, _: &EngineSpec, _: i64) -> Option<mpsc::Receiver<()>> {
        None
    }
}

/// The engines of this computer: the API where it can be reached, the
/// command line where not.
#[cfg(not(any(target_os = "ios", target_os = "android")))]
struct Local;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[async_trait]
impl Engines for Local {
    fn find(&self) -> Vec<EngineSpec> {
        find::engines()
    }

    async fn list(&self, engine: &EngineSpec) -> std::result::Result<Listing, Failure> {
        match &engine.endpoint {
            Endpoint::Api { address } => api::list(address).await,
            Endpoint::Cli => cli::list(engine).await,
        }
    }

    async fn has_bash(&self, engine: &EngineSpec, container: &str) -> Option<bool> {
        match &engine.endpoint {
            Endpoint::Api { address } => api::has_bash(address, container).await,
            Endpoint::Cli => cli::has_bash(engine, container).await,
        }
    }

    async fn inspect(&self, engine: &EngineSpec, container: &str) -> Inspected {
        match &engine.endpoint {
            Endpoint::Api { address } => api::inspect(address, container).await,
            Endpoint::Cli => cli::inspect(engine, container).await,
        }
    }

    async fn start(&self, engine: &EngineSpec, container: &str) -> Result<()> {
        match &engine.endpoint {
            Endpoint::Api { address } => api::start(address, container).await,
            Endpoint::Cli => cli::start(engine, container).await,
        }
    }

    async fn watch(&self, engine: &EngineSpec, since: i64) -> Option<mpsc::Receiver<()>> {
        match &engine.endpoint {
            Endpoint::Api { address } => api::watch(address, since).await,
            Endpoint::Cli => cli::watch(engine, since).await,
        }
    }

    async fn stopped(&self, engine: &EngineSpec, container: &str) {
        match &engine.endpoint {
            Endpoint::Api { address } => api::stopped(address, container).await,
            Endpoint::Cli => cli::stopped(engine, container).await,
        }
    }
}

type OnChange = Arc<dyn Fn() + Send + Sync>;

/// The containers of this computer, as last looked at, kept up to date.
pub struct Containers {
    engines: Arc<dyn Engines>,
    /// The last look; `None` until the first is done.
    look: watch::Sender<Option<Arc<Look>>>,
    /// One look at a time.
    looking: tokio::sync::Mutex<()>,
    /// Whether a container has bash, by engine and container ID: it does
    /// not change while the container lives.
    bash: Mutex<HashMap<(String, String), bool>>,
    on_change: Mutex<Option<OnChange>>,
    /// Watching the engines of the last look; replaced on the next.
    watching: Mutex<Vec<tokio::task::JoinHandle<()>>>,
    /// Looks asked for so far.
    tickets: std::sync::atomic::AtomicU64,
}

impl Containers {
    pub fn new(engines: Arc<dyn Engines>) -> Arc<Self> {
        Arc::new(Self {
            engines,
            look: watch::channel(None).0,
            looking: tokio::sync::Mutex::new(()),
            bash: Mutex::new(HashMap::new()),
            on_change: Mutex::new(None),
            watching: Mutex::new(Vec::new()),
            tickets: std::sync::atomic::AtomicU64::new(0),
        })
    }

    /// Called whenever the list changes by itself: an engine told of a
    /// container, one started, bash was found.
    pub fn on_change(&self, notify: impl Fn() + Send + Sync + 'static) {
        *lock(&self.on_change) = Some(Arc::new(notify));
    }

    fn changed(&self) {
        let notify = lock(&self.on_change).clone();
        if let Some(notify) = notify {
            notify();
        }
    }

    /// The last look, without looking.
    pub fn cached(&self) -> Option<Arc<Look>> {
        self.look.borrow().clone()
    }

    /// The containers: as last looked at, or looked at anew when `again`
    /// or never yet. Waits at most `wait` for a new look; one that takes
    /// longer goes on, and is announced ([`Containers::on_change`]) when
    /// done. `None` while the first look is still going.
    pub async fn look(self: &Arc<Self>, again: bool, wait: Duration) -> Option<Arc<Look>> {
        let cached = self.cached();
        if !again && cached.is_some() {
            return cached;
        }
        let ticket = self
            .tickets
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        let mut seen = self.look.subscribe();
        seen.mark_unchanged();
        let this = self.clone();
        tokio::spawn(async move { this.look_now(ticket).await });
        let fresh = |look: &Option<Arc<Look>>| look.as_ref().is_some_and(|l| l.ticket >= ticket);
        match tokio::time::timeout(wait, seen.wait_for(fresh)).await {
            Ok(Ok(look)) => look.clone(),
            _ => self.cached(),
        }
    }

    async fn look_now(self: &Arc<Self>, ticket: u64) {
        let _one = self.looking.lock().await;
        if self.cached().is_some_and(|l| l.ticket >= ticket) {
            return;
        }
        // Whoever asked while this waited is answered by this look too.
        let listed_from = now_ms();
        let ticket = self
            .tickets
            .load(std::sync::atomic::Ordering::SeqCst)
            .max(ticket);
        let engines = self.engines.clone();
        let specs = tokio::task::spawn_blocking(move || engines.find())
            .await
            .unwrap_or_default();
        let reports =
            futures_util::future::join_all(specs.into_iter().map(|spec| self.report(spec))).await;
        let look = Arc::new(Look {
            engines: reports,
            checked_at: now_ms(),
            ticket,
        });
        self.look.send_replace(Some(look.clone()));
        self.changed();
        self.watch_all(&look, listed_from);
        self.probe_bash(&look);
    }

    /// Asks one engine for its containers.
    async fn report(&self, spec: EngineSpec) -> EngineReport {
        let listed = match tokio::time::timeout(LIST_LIMIT, self.engines.list(&spec)).await {
            Ok(listed) => listed,
            Err(_) => Err(Failure::NotAnswering),
        };
        match listed {
            Ok(listing) => {
                let known = lock(&self.bash).clone();
                let containers = listing
                    .containers
                    .into_iter()
                    .map(|mut c| {
                        c.has_bash = c
                            .has_bash
                            .or_else(|| known.get(&(spec.id.clone(), c.id.clone())).copied());
                        c
                    })
                    .collect();
                EngineReport {
                    spec,
                    version: listing.version,
                    problem: None,
                    containers,
                }
            }
            Err(failure) => EngineReport {
                problem: Some(problem(&spec, &failure)),
                spec,
                version: None,
                containers: Vec::new(),
            },
        }
    }

    /// Lists one engine again and puts what it says in the look. True when
    /// that changed anything.
    async fn relist(&self, engine: &str) -> bool {
        let Some(spec) = self
            .cached()
            .and_then(|l| l.engine(engine).map(|e| e.spec.clone()))
        else {
            return false;
        };
        let report = self.report(spec).await;
        let mut changed = false;
        self.look.send_if_modified(|look| {
            let Some(current) = look else { return false };
            let Some(at) = current.engines.iter().position(|e| e.spec.id == engine) else {
                return false;
            };
            if current.engines[at] == report {
                return false;
            }
            let mut next = (**current).clone();
            next.engines[at] = report.clone();
            next.checked_at = now_ms();
            *look = Some(Arc::new(next));
            changed = true;
            true
        });
        changed
    }

    /// Follows every engine of `look` until the next look: the events of
    /// one that runs, a question now and then to one that does not. The
    /// events are asked from `listed_from` (when the look began, in
    /// milliseconds): what changed while it listed is told too.
    fn watch_all(self: &Arc<Self>, look: &Look, listed_from: i64) {
        let mut watching = lock(&self.watching);
        for task in watching.drain(..) {
            task.abort();
        }
        for report in &look.engines {
            let this = self.clone();
            let engine = report.spec.id.clone();
            watching.push(tokio::spawn(async move {
                this.follow(engine, listed_from).await
            }));
        }
    }

    /// Follows one engine; `listed_from`: when what is known of it was
    /// listed (in milliseconds), which its events are asked from.
    async fn follow(self: Arc<Self>, engine: String, mut listed_from: i64) {
        loop {
            let Some(report) = self.cached().and_then(|l| l.engine(&engine).cloned()) else {
                return;
            };
            if report.problem.is_some() {
                tokio::time::sleep(RECHECK).await;
            } else if let Some(mut events) = self
                .engines
                .watch(&report.spec, listed_from / 1000 - EVENTS_BEFORE)
                .await
            {
                while events.recv().await.is_some() {
                    // A compose up is a burst of events: one list for all.
                    tokio::time::sleep(SETTLE).await;
                    while events.try_recv().is_ok() {}
                    if self.relist(&engine).await {
                        self.changed();
                        if let Some(look) = self.cached() {
                            self.probe_bash(&look);
                        }
                    }
                }
                // It stopped telling: gone away, most likely.
            } else {
                tokio::time::sleep(RECHECK).await;
            }
            // Followed again from this listing on.
            listed_from = now_ms();
            if self.relist(&engine).await {
                self.changed();
                if let Some(look) = self.cached() {
                    self.probe_bash(&look);
                }
            }
        }
    }

    /// Asks the running containers not yet asked whether they have bash,
    /// a few at a time, and puts what they say in the look.
    fn probe_bash(self: &Arc<Self>, look: &Look) {
        let asked = lock(&self.bash).clone();
        let todo: Vec<(EngineSpec, String)> = look
            .engines
            .iter()
            .flat_map(|e| {
                e.containers
                    .iter()
                    .filter(|c| c.running() && c.has_bash.is_none())
                    .filter(|c| !asked.contains_key(&(e.spec.id.clone(), c.id.clone())))
                    .map(|c| (e.spec.clone(), c.id.clone()))
            })
            .collect();
        if todo.is_empty() {
            return;
        }
        let this = self.clone();
        tokio::spawn(async move {
            use futures_util::StreamExt;
            let answers: Vec<_> = futures_util::stream::iter(todo)
                .map(|(spec, id)| {
                    let this = this.clone();
                    async move {
                        let found = this.ask_bash(&spec, &id).await;
                        (spec.id, id, found)
                    }
                })
                .buffer_unordered(PROBES_AT_ONCE)
                .collect()
                .await;
            let found: Vec<_> = answers
                .into_iter()
                .filter_map(|(engine, id, found)| found.map(|f| (engine, id, f)))
                .collect();
            if found.is_empty() {
                return;
            }
            let modified = this.look.send_if_modified(|look| {
                let Some(current) = look else { return false };
                let mut next = (**current).clone();
                let mut any = false;
                for (engine, id, has) in &found {
                    for report in next.engines.iter_mut().filter(|e| &e.spec.id == engine) {
                        for c in report.containers.iter_mut().filter(|c| &c.id == id) {
                            if c.has_bash != Some(*has) {
                                c.has_bash = Some(*has);
                                any = true;
                            }
                        }
                    }
                }
                if any {
                    *look = Some(Arc::new(next));
                }
                any
            });
            if modified {
                this.changed();
            }
        });
    }

    async fn ask_bash(&self, spec: &EngineSpec, container: &str) -> Option<bool> {
        let key = (spec.id.clone(), container.to_owned());
        if let Some(known) = lock(&self.bash).get(&key) {
            return Some(*known);
        }
        let found = tokio::time::timeout(BASH_LIMIT, self.engines.has_bash(spec, container))
            .await
            .ok()
            .flatten();
        if let Some(found) = found {
            lock(&self.bash).insert(key, found);
        }
        found
    }

    /// The engine of a profile, as last looked at.
    pub fn engine(&self, id: &str) -> Option<EngineSpec> {
        self.cached()
            .and_then(|l| l.engine(id).map(|e| e.spec.clone()))
    }

    /// Whether a running container has bash: as found out before, or asked now.
    pub async fn has_bash(&self, engine: &EngineSpec, container: &str) -> Option<bool> {
        self.ask_bash(engine, container).await
    }

    /// A container as it is now; `Ok(None)` when the engine says it is
    /// gone, an error when the engine does not answer (in time).
    pub async fn inspect(&self, engine: &EngineSpec, container: &str) -> Inspected {
        tokio::time::timeout(LIST_LIMIT, self.engines.inspect(engine, container))
            .await
            .unwrap_or(Err(Failure::NotAnswering))
    }

    /// The container a shell in it ended in, as it is once the engine has
    /// caught up with that end. A shell killed as its container stopped
    /// (`exit_code` [`KILLED_WITH_ITS_CONTAINER`], or not known) can end
    /// before the engine has put down the container's own end: the engine
    /// tells the end of an `exec` first. Still said to run then, the
    /// container is asked again once the engine says it stopped, or after
    /// [`STOP_TOLD_WITHIN`] if it does not (the shell alone was killed).
    pub async fn inspect_ended(
        &self,
        engine: &EngineSpec,
        container: &str,
        exit_code: Option<u32>,
    ) -> Inspected {
        let now = self.inspect(engine, container).await;
        if !may_still_be_stopping(exit_code, &now) {
            return now;
        }
        match tokio::time::timeout(STOP_TOLD_WITHIN, self.engines.stopped(engine, container)).await
        {
            Ok(()) => self.inspect(engine, container).await,
            Err(_) => now,
        }
    }

    /// Starts a stopped container (the user asked: Elti never does by itself).
    pub async fn start(&self, engine: &EngineSpec, container: &str) -> Result<()> {
        match tokio::time::timeout(
            Duration::from_secs(30),
            self.engines.start(engine, container),
        )
        .await
        {
            Ok(done) => done?,
            Err(_) => {
                return Err(Error::coded(
                    "containerStartTimeout",
                    format!("{container} did not start in time"),
                    [("name", container.to_owned())],
                ));
            }
        }
        // Its events would tell soon; the list is right at once.
        if self.relist(&engine.id).await {
            self.changed();
        }
        Ok(())
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// What runs a shell in a container: the engine's command line, `exec -it`,
/// in a pseudo-terminal like any local shell. `user` and `cwd` empty leave
/// the image's.
pub fn exec_launch(
    engine: &EngineSpec,
    container: &str,
    name: &str,
    user: &str,
    cwd: &str,
    shell: &[String],
    home: &std::path::Path,
) -> Result<Launch> {
    let program = engine.cli.clone().ok_or_else(|| {
        let program = engine.kind.program().to_owned();
        Error::coded(
            "containerCliMissing",
            format!("{program} is not installed: Elti opens a shell in a container with it"),
            [("program", program), ("engine", engine.name.clone())],
        )
    })?;
    let mut args = engine.cli_args();
    args.extend(
        [
            "exec",
            "-it",
            "-e",
            "TERM=xterm-256color",
            "-e",
            "COLORTERM=truecolor",
        ]
        .map(String::from),
    );
    if !user.trim().is_empty() {
        args.extend(["-u".to_owned(), user.trim().to_owned()]);
    }
    if !cwd.trim().is_empty() {
        args.extend(["-w".to_owned(), cwd.trim().to_owned()]);
    }
    args.push(container.to_owned());
    args.extend(shell.iter().cloned());
    Ok(Launch {
        name: name.to_owned(),
        program,
        args,
        cwd: if home.is_dir() {
            home.to_path_buf()
        } else {
            std::env::temp_dir()
        },
        env: Vec::new(),
    })
}

/// The shell to run where the profile says "bash, then sh": bash where the
/// container has it, sh where not (the terminal says so first), and where
/// that is not known, sh deciding for itself.
pub fn bash_then_sh(has_bash: Option<bool>) -> (Vec<String>, bool) {
    match has_bash {
        Some(true) => (vec!["bash".into()], false),
        Some(false) => (vec!["sh".into()], true),
        None => (
            vec![
                "sh".into(),
                "-c".into(),
                "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi".into(),
            ],
            false,
        ),
    }
}

/// Whether a container a shell in it just ended in may yet be found
/// stopped: the shell was killed as a container's shells are when it
/// stops ([`KILLED_WITH_ITS_CONTAINER`], or its exit not known), and the
/// engine still says the container runs. It tells the end of an `exec`
/// before it has put down the end of its container.
pub(crate) fn may_still_be_stopping(exit_code: Option<u32>, now: &Inspected) -> bool {
    let killed = exit_code.is_none_or(|code| code == KILLED_WITH_ITS_CONTAINER);
    killed && matches!(now, Ok(Some(c)) if c.running())
}

/// Why a shell in container `name` of engine `engine` ended by itself, from
/// what the engine says of the container now: `None` while it still runs
/// (the shell alone ended), stopped with its exit code, removed only when
/// the engine answered that it is gone, and the engine's own going away
/// when it did not answer.
pub fn stopped_under(name: &str, engine: &str, now: &Inspected) -> Option<Described> {
    match now {
        Ok(Some(container))
            if container.running() || matches!(container.state, ContainerState::Restarting) =>
        {
            None
        }
        Ok(Some(container)) => {
            let code = container.exit_code;
            let at = container.finished_at.unwrap_or_else(now_ms);
            Some(
                Error::coded(
                    "containerStopped",
                    format!(
                        "the container {name} stopped (exit code {})",
                        code.map_or("unknown".into(), |c| c.to_string())
                    ),
                    [
                        ("name", name.to_owned()),
                        ("at", at.to_string()),
                        ("code", code.map(|c| c.to_string()).unwrap_or_default()),
                        ("why", stop_reason(code, container.oom_killed).to_owned()),
                    ],
                )
                .describe(),
            )
        }
        Ok(None) => Some(
            Error::coded(
                "containerRemoved",
                format!("the container {name} was removed"),
                [("name", name.to_owned())],
            )
            .describe(),
        ),
        // Docker Desktop or colima stopped: every exec ends, and nothing is
        // known of the container itself.
        Err(_) => Some(
            Error::coded(
                "containerEngineLost",
                format!("{engine} stopped answering, and the shell in {name} ended"),
                [("name", name.to_owned()), ("engine", engine.to_owned())],
            )
            .describe(),
        ),
    }
}

/// Opens Docker Desktop, for a note that says it is not running.
#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub fn open_docker_desktop() -> Result<()> {
    let mut command = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        c.args(["-a", "Docker"]);
        c
    } else if cfg!(windows) {
        std::process::Command::new(r"C:\Program Files\Docker\Docker\Docker Desktop.exe")
    } else {
        let mut c = std::process::Command::new("systemctl");
        c.args(["--user", "start", "docker-desktop"]);
        c
    };
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    command.spawn().map(|_| ()).map_err(|e| {
        Error::coded(
            "dockerDesktopNotOpened",
            format!("Docker Desktop could not be opened: {e}"),
            [("reason", e.to_string())],
        )
    })
}

/// Why a container stopped, said by its exit code: the code and what it
/// usually means (`oom`, `killed`, `terminated`, `done`, `failed`).
pub fn stop_reason(code: Option<i64>, oom_killed: bool) -> &'static str {
    match code {
        _ if oom_killed => "oom",
        Some(137) => "killed",
        Some(143) => "terminated",
        Some(0) => "done",
        _ => "failed",
    }
}

#[cfg(test)]
pub(crate) mod tests;
