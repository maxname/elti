//! Containers on saved hosts, asked over SSH: the host's own `docker`,
//! `podman`, `pct` or `qm`, run through `exec` on a connection to it. Nothing is
//! forwarded (no socket, no port): what Elti learns is what the command
//! line prints. What each engine is asked, and how its answer is read, is
//! its description's to say ([`super::host_engines`]).
//!
//! A host is looked at while a session to it is open, over that session's
//! connection, and followed (`events`) until it closes; or when the user
//! asks, for one host or for all of them (at most [`HOSTS_AT_ONCE`] at a
//! time, stopped by Cancel), over a connection of its own if no session is
//! open. Elti never knocks on hosts by itself. An engine that tells of no
//! changes (Proxmox LXC) is asked again while its list is on the screen
//! ([`HostContainers::look_again`]), over a connection that is open to the
//! host anyway and never over one made for it.
//!
//! This is the same on every platform: on iOS and Android, where there is no
//! engine to run, it is all there is of containers.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use super::host_engines::{self, Said};
use super::said::bash_answer;
use super::{
    Container, ContainerAction, Endpoint, EngineAction, EngineKind, EngineReport, EngineSpec,
    Failure, Inspected, Listing, Problem, problem,
};
use crate::error::{Described, Error, Result};
use crate::exec::{self, RunStop, Stream};
use crate::model::{Host, Id, now_ms};
use crate::ssh::{Progress, SshClient, SshContext, StepKind};
use crate::terminal::TerminalManager;
use crate::vault::Vault;

/// How the ids of the engines on hosts begin: `ssh:<host id>:docker`.
pub const HOST_ENGINE_PREFIX: &str = "ssh:";

/// How many hosts Look on Hosts asks at the same time.
pub const HOSTS_AT_ONCE: usize = 4;

/// How long a host may take to list its containers, once connected.
const LOOK_LIMIT: Duration = Duration::from_secs(20);
/// How long one container may take.
const ONE_LIMIT: Duration = Duration::from_secs(10);
/// How long the containers of a host may take to say whether they have bash.
const BASH_LIMIT: Duration = Duration::from_secs(8);
/// How long what is asked after the list may take
/// ([`host_engines::HostEngine::after_script`]).
const AFTER_LIMIT: Duration = Duration::from_secs(25);
/// How long to wait for a burst of events to end before listing again.
const SETTLE: Duration = Duration::from_millis(300);

/// Where the command lines of a host's engines usually are, beside what a
/// session without a terminal has on its `PATH` (Docker Desktop on a Mac,
/// Homebrew, snap), and where a system's own tools are that only root has
/// on its `PATH` (`pct` in `/usr/sbin`).
const MORE_PATH: &str =
    "PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin:/snap/bin:/usr/sbin:/sbin\"; export PATH";

/// The id of `kind` on `host`.
pub fn host_engine_id(host: Id, kind: EngineKind) -> String {
    format!("{HOST_ENGINE_PREFIX}{host}:{}", kind.program())
}

/// The host and kind an engine id names, when it is one on a host.
pub fn host_of_engine(id: &str) -> Option<(Id, EngineKind)> {
    let (host, program) = id.strip_prefix(HOST_ENGINE_PREFIX)?.split_once(':')?;
    let kind = host_engines::ALL
        .iter()
        .map(|engine| engine.kind())
        .find(|kind| kind.program() == program)?;
    Some((host.parse().ok()?, kind))
}

/// An engine on `host`.
pub fn host_engine(host: &Host, kind: EngineKind) -> EngineSpec {
    EngineSpec {
        id: host_engine_id(host.id, kind),
        kind,
        name: kind.product().into(),
        context: None,
        connection: None,
        socket: (kind == EngineKind::Docker).then(|| "/var/run/docker.sock".into()),
        rootless: kind == EngineKind::Podman && !host.containers_sudo,
        machine: false,
        endpoint: Endpoint::Cli,
        cli: None,
        start_with: None,
        desktop: false,
        host: Some(host.id),
        sudo: host.containers_sudo,
    }
}

/// Where a host stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum HostState {
    /// Not looked at since Elti started.
    NotLooked,
    Looking,
    /// Its engines answered, or said why not ([`HostLook::engines`]).
    #[serde(rename_all = "camelCase")]
    Looked {
        checked_at: i64,
    },
    /// None of the engines Elti knows is installed there. Not looked at
    /// again until the user asks.
    #[serde(rename_all = "camelCase")]
    NoEngine {
        checked_at: i64,
    },
    /// It could not be asked: no connection, or no shell to ask with.
    #[serde(rename_all = "camelCase")]
    Failed {
        checked_at: i64,
        problem: Problem,
    },
}

/// One host, as last looked at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostLook {
    pub host: Id,
    /// The host's name, as its group is called.
    pub label: String,
    #[serde(flatten)]
    pub state: HostState,
    /// A session to it is open: it is followed, and looked at again by itself.
    pub session: bool,
    /// What its engines said the last time they were asked (kept while it
    /// is looked at again).
    #[serde(skip)]
    pub engines: Vec<EngineReport>,
}

/// How far Look on Hosts got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sweep {
    pub done: usize,
    pub total: usize,
}

/// What a host is remembered for between runs: the engines found there, or
/// that it has none. A host remembered with engines is listed (not looked at
/// yet) before it is looked at again; one with none is not looked at when a
/// session opens.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Remembered {
    #[serde(default)]
    engines: Vec<String>,
    #[serde(default)]
    none: bool,
    at: i64,
}

/// What [`look_script`] printed, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Answer {
    /// Neither engine is installed.
    NoEngine,
    /// Each engine installed, and what it said.
    Engines(Vec<(EngineKind, std::result::Result<Listing, Failure>)>),
}

type OnChange = Arc<dyn Fn() + Send + Sync>;
type MakeContext = Arc<dyn Fn() -> SshContext + Send + Sync>;

/// The containers of the saved hosts.
pub struct HostContainers {
    vault: Arc<Vault>,
    terminals: Arc<TerminalManager>,
    ssh: MakeContext,
    /// Where what is remembered between runs is kept; `None`: nowhere.
    memory_file: Option<PathBuf>,
    state: Mutex<State>,
    on_change: Mutex<Option<OnChange>>,
    /// Look on Hosts under way, and what stops it.
    sweep: Mutex<Option<(Sweep, Arc<RunStop>)>>,
    me: Weak<HostContainers>,
}

#[derive(Default)]
struct State {
    looks: HashMap<Id, HostLook>,
    remembered: HashMap<Id, Remembered>,
    /// Hosts the user asked about this run: one with no engine is looked at
    /// again when asked, never by itself.
    asked: HashSet<Id>,
    /// Whether a container has bash, by engine and container ID.
    bash: HashMap<(String, String), bool>,
    /// The engines followed over an open session, by engine id.
    following: HashMap<String, tokio::task::JoinHandle<()>>,
    /// Hosts asked about while being looked at: to look at again after,
    /// over a connection of their own if one asking wanted that.
    again: HashMap<Id, bool>,
    /// Hosts being asked what is asked after the list: one at a time each.
    asking_after: HashSet<Id>,
}

impl HostContainers {
    pub fn new(
        vault: Arc<Vault>,
        terminals: Arc<TerminalManager>,
        ssh: impl Fn() -> SshContext + Send + Sync + 'static,
        memory_file: Option<PathBuf>,
    ) -> Arc<Self> {
        let remembered = memory_file
            .as_ref()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Arc::new_cyclic(|me| Self {
            vault,
            terminals,
            ssh: Arc::new(ssh),
            memory_file,
            state: Mutex::new(State {
                remembered,
                ..State::default()
            }),
            on_change: Mutex::new(None),
            sweep: Mutex::new(None),
            me: me.clone(),
        })
    }

    /// Called whenever what is known of the hosts changes by itself.
    pub fn on_change(&self, notify: impl Fn() + Send + Sync + 'static) {
        *lock(&self.on_change) = Some(Arc::new(notify));
    }

    fn changed(&self) {
        let notify = lock(&self.on_change).clone();
        if let Some(notify) = notify {
            notify();
        }
    }

    /// The hosts to list, in the vault's order: those looked at, being
    /// looked at, with a session open, remembered with engines, and `also`
    /// (the hosts of the user's own container profiles). Hosts no longer
    /// saved are left out.
    pub fn snapshot(&self, also: &[Id]) -> Vec<HostLook> {
        let open: HashSet<Id> = self.terminals.hosts_open().into_iter().collect();
        let state = lock(&self.state);
        self.vault
            .hosts()
            .into_iter()
            .filter_map(|host| {
                let id = host.id;
                let session = open.contains(&id);
                if let Some(look) = state.looks.get(&id) {
                    return Some(HostLook {
                        session,
                        label: host.label.clone(),
                        ..look.clone()
                    });
                }
                let remembered = state.remembered.get(&id);
                let listed = session
                    || also.contains(&id)
                    || remembered.is_some_and(|r| !r.engines.is_empty());
                listed.then(|| HostLook {
                    host: id,
                    label: host.label.clone(),
                    state: HostState::NotLooked,
                    session,
                    engines: Vec::new(),
                })
            })
            .collect()
    }

    /// The reports of every engine on the hosts, as last looked at.
    pub fn reports(&self) -> Vec<EngineReport> {
        lock(&self.state)
            .looks
            .values()
            .flat_map(|look| look.engines.iter().cloned())
            .collect()
    }

    /// An engine on a host, as last looked at.
    pub fn engine(&self, id: &str) -> Option<EngineSpec> {
        let (host, _) = host_of_engine(id)?;
        lock(&self.state)
            .looks
            .get(&host)?
            .engines
            .iter()
            .find(|e| e.spec.id == id)
            .map(|e| e.spec.clone())
    }

    /// Look on Hosts, as far as it got; `None` when it is not under way.
    pub fn sweep(&self) -> Option<Sweep> {
        lock(&self.sweep).as_ref().map(|(sweep, _)| *sweep)
    }

    /// A session to `host` opened: it is looked at over that session,
    /// unless it was found to have no engine and the user has not asked
    /// since.
    pub fn session_opened(&self, host: Id) {
        let skip = {
            let state = lock(&self.state);
            let none = state.remembered.get(&host).is_some_and(|r| r.none)
                || matches!(
                    state.looks.get(&host).map(|l| &l.state),
                    Some(HostState::NoEngine { .. })
                );
            none && !state.asked.contains(&host)
        };
        if skip {
            return;
        }
        let Some(this) = self.me.upgrade() else {
            return;
        };
        tokio::spawn(async move { this.look(host, false, None).await });
    }

    /// Asks `host` again, for what its engines do not tell by themselves
    /// (Proxmox LXC has no events): called now and then while its list is
    /// on the screen. Over a connection that is open to it anyway, a
    /// session's or a container tab's; with none, nothing is asked, as
    /// nothing is made for this. What costs much and seldom changes is
    /// kept from the listing before.
    pub fn look_again(&self, host: Id) {
        // One that refused the last time (sudo wants a password) is not
        // asked over and over: every refusal is noted on the host.
        let known = lock(&self.state).looks.get(&host).is_some_and(|look| {
            matches!(look.state, HostState::Looked { .. })
                && look
                    .engines
                    .iter()
                    .any(|e| e.problem.is_none() && super::asked_again(&e.spec))
        });
        if !known || self.terminals.any_connection(host).is_none() {
            return;
        }
        let Some(this) = self.me.upgrade() else {
            return;
        };
        tokio::spawn(async move { this.look(host, false, None).await });
    }

    /// Looks at one host because the user asked: over an open session, or
    /// a connection of its own.
    pub fn look_on(&self, host: Id) {
        lock(&self.state).asked.insert(host);
        let Some(this) = self.me.upgrade() else {
            return;
        };
        tokio::spawn(async move { this.look(host, true, None).await });
    }

    /// Look on Hosts: every saved host, [`HOSTS_AT_ONCE`] at a time, until
    /// all have answered or [`HostContainers::cancel_sweep`]. Does nothing
    /// while one is under way.
    pub fn sweep_all(&self) {
        let hosts: Vec<Id> = self.vault.hosts().iter().map(|h| h.id).collect();
        let stop = Arc::new(RunStop::default());
        {
            let mut sweep = lock(&self.sweep);
            if sweep.is_some() {
                return;
            }
            *sweep = Some((
                Sweep {
                    done: 0,
                    total: hosts.len(),
                },
                stop.clone(),
            ));
        }
        lock(&self.state).asked.extend(hosts.iter().copied());
        self.changed();
        let Some(this) = self.me.upgrade() else {
            return;
        };
        tokio::spawn(async move {
            use futures_util::StreamExt;
            let all =
                futures_util::stream::iter(hosts).for_each_concurrent(HOSTS_AT_ONCE, |host| {
                    let this = this.clone();
                    let stop = stop.clone();
                    async move {
                        this.clone().look(host, true, Some(&stop)).await;
                        if let Some((sweep, _)) = lock(&this.sweep).as_mut() {
                            sweep.done += 1;
                        }
                        this.changed();
                    }
                });
            tokio::select! {
                () = all => {}
                () = stop.stopped() => {}
            }
            *lock(&this.sweep) = None;
            this.changed();
        });
    }

    /// Stops Look on Hosts: connections still being made are given up on
    /// (their questions withdrawn), hosts being asked are left as they were.
    pub fn cancel_sweep(&self) {
        let stop = lock(&self.sweep).as_ref().map(|(_, stop)| stop.clone());
        if let Some(stop) = stop {
            stop.stop();
        }
    }

    /// Looks at `host`: over an open session's connection, or when
    /// `connect`, over one of its own made for it (and closed after). Asked
    /// while a look at it is under way (an event came, the user asked), it
    /// looks again once that one is done: what changed meanwhile may have
    /// come too late for it.
    async fn look(self: Arc<Self>, host: Id, connect: bool, stop: Option<&Arc<RunStop>>) {
        let mut connect = connect;
        loop {
            if !self.clone().look_once(host, connect, stop).await {
                // Left for the look under way to take up, while it still is
                // under way: it checks only once it is done. One done
                // meanwhile has checked already, or will find nothing left
                // for it; then this one looks itself.
                let mut state = lock(&self.state);
                let under_way = state
                    .looks
                    .get(&host)
                    .is_some_and(|l| l.state == HostState::Looking);
                if under_way {
                    *state.again.entry(host).or_insert(false) |= connect;
                    return;
                }
                continue;
            }
            match lock(&self.state).again.remove(&host) {
                Some(asked) => connect = asked,
                None => return,
            }
        }
    }

    /// One look at `host`; `false` when one was under way already.
    async fn look_once(
        self: Arc<Self>,
        host: Id,
        connect: bool,
        stop: Option<&Arc<RunStop>>,
    ) -> bool {
        let Some(saved) = self.vault.host(host) else {
            return true;
        };
        let Some(looking) = Looking::begin(&self, host) else {
            return false;
        };
        self.changed();
        // What was listed before, when this look only asks again (nobody
        // asked for it: a session opened, a change was told, the list is
        // on the screen): the engines say less then, and keep the rest.
        let before: Vec<EngineReport> = match &looking.before {
            Some(look) if !connect && matches!(look.state, HostState::Looked { .. }) => {
                look.engines.clone()
            }
            _ => Vec::new(),
        };
        let session = self.terminals.connection(host);
        let followed = session.is_some();
        // A look nobody asked for may borrow a container tab's connection.
        let open = session.or_else(|| {
            (!connect)
                .then(|| self.terminals.any_connection(host))
                .flatten()
        });
        let (client, own) = match open {
            Some(client) => (client, false),
            None if connect => match self.connect(host, stop).await {
                Ok(client) => (Arc::new(client), true),
                Err(Error::Cancelled) => return true,
                Err(error) => {
                    let problem = Problem {
                        reason: error.describe(),
                        actions: vec![EngineAction::TryAgain],
                    };
                    self.settle(
                        host,
                        HostState::Failed {
                            checked_at: now_ms(),
                            problem,
                        },
                        Vec::new(),
                    );
                    return true;
                }
            },
            // The session closed meanwhile.
            None => return true,
        };
        let answer = ask(&client, saved.containers_sudo, &before).await;
        // The host's own time when it began to list: its engines' events
        // are followed from then, so a change made while it listed is not
        // lost before they are.
        let since = answer.as_ref().ok().and_then(|(_, since)| *since);
        let (state, engines) = match answer.map(|(answer, _)| answer) {
            Ok(Answer::NoEngine) => (
                HostState::NoEngine {
                    checked_at: now_ms(),
                },
                Vec::new(),
            ),
            Ok(Answer::Engines(found)) => {
                let mut engines = self.reports_of(&saved, found);
                keep_from(&mut engines, &before);
                (
                    HostState::Looked {
                        checked_at: now_ms(),
                    },
                    engines,
                )
            }
            Err(reason) => (
                HostState::Failed {
                    checked_at: now_ms(),
                    problem: Problem {
                        reason,
                        actions: vec![EngineAction::TryAgain],
                    },
                },
                Vec::new(),
            ),
        };
        let engines = self.with_bash(engines);
        self.settle(host, state, engines.clone());
        if own {
            // The connection goes once bash is known: it was made for this.
            self.probe_bash(&client, &engines).await;
            self.ask_after(&client, &engines, connect).await;
            client.disconnect().await;
        } else {
            let this = self.clone();
            let probe_client = client.clone();
            let probe_engines = engines.clone();
            tokio::spawn(async move {
                this.probe_bash(&probe_client, &probe_engines).await;
                this.ask_after(&probe_client, &probe_engines, connect).await;
            });
            // Followed over a session only: a container's tab ends with
            // its container.
            if followed {
                self.follow(host, &client, &engines, since);
            }
        }
        true
    }

    async fn connect(&self, host: Id, stop: Option<&Arc<RunStop>>) -> Result<SshClient> {
        // Nobody watches the steps; the progress is there so that a stop
        // can cancel the attempt and withdraw its questions.
        let progress = Progress::new(StepKind::Command, Arc::new(|_| {}));
        if let Some(stop) = stop {
            stop.connecting(&progress);
        }
        let ctx = (self.ssh)().with_progress(progress.clone());
        progress.watch(SshClient::connect(&ctx, host)).await
    }

    /// The reports of what the engines of `host` said.
    fn reports_of(
        &self,
        host: &Host,
        found: Vec<(EngineKind, std::result::Result<Listing, Failure>)>,
    ) -> Vec<EngineReport> {
        found
            .into_iter()
            .map(|(kind, listed)| {
                let spec = host_engine(host, kind);
                match listed {
                    Ok(listing) => EngineReport {
                        spec,
                        version: listing.version,
                        problem: None,
                        containers: listing.containers,
                    },
                    Err(failure) => EngineReport {
                        problem: Some(host_problem(&spec, &failure, host)),
                        spec,
                        version: None,
                        containers: Vec::new(),
                    },
                }
            })
            .collect()
    }

    /// The containers with what is known of their bash.
    fn with_bash(&self, mut engines: Vec<EngineReport>) -> Vec<EngineReport> {
        let state = lock(&self.state);
        for report in &mut engines {
            for c in &mut report.containers {
                c.has_bash = c.has_bash.or_else(|| {
                    state
                        .bash
                        .get(&(report.spec.id.clone(), c.id.clone()))
                        .copied()
                });
            }
        }
        engines
    }

    /// Puts what a look found in place, and remembers it.
    fn settle(&self, host: Id, state: HostState, engines: Vec<EngineReport>) {
        let remember = match &state {
            HostState::Looked { checked_at } => Some(Remembered {
                engines: engines.iter().map(|e| e.spec.id.clone()).collect(),
                none: false,
                at: *checked_at,
            }),
            HostState::NoEngine { checked_at } => Some(Remembered {
                engines: Vec::new(),
                none: true,
                at: *checked_at,
            }),
            _ => None,
        };
        {
            let mut current = lock(&self.state);
            current.looks.insert(
                host,
                HostLook {
                    host,
                    label: String::new(),
                    state,
                    session: false,
                    engines,
                },
            );
            if let Some(remember) = remember {
                current.remembered.insert(host, remember);
                self.save(&current.remembered);
            }
        }
        self.changed();
    }

    fn save(&self, remembered: &HashMap<Id, Remembered>) {
        let Some(path) = &self.memory_file else {
            return;
        };
        let written = serde_json::to_vec_pretty(remembered)
            .map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(path, bytes));
        if let Err(e) = written {
            log::warn!("what was found on the hosts could not be kept: {e}");
        }
    }

    /// Asks the running containers not yet asked whether they have bash,
    /// all in one go, and puts what they say in the look.
    async fn probe_bash(&self, client: &SshClient, engines: &[EngineReport]) {
        let Some(host) = engines.first().and_then(|e| e.spec.host) else {
            return;
        };
        let asking: Vec<(&EngineSpec, Vec<String>)> = engines
            .iter()
            .map(|e| {
                let ids: Vec<String> = e
                    .containers
                    .iter()
                    .filter(|c| c.running() && c.has_bash.is_none())
                    .map(|c| c.id.clone())
                    .collect();
                (&e.spec, ids)
            })
            .filter(|(_, ids)| !ids.is_empty())
            .collect();
        if asking.is_empty() {
            return;
        }
        let script = asking
            .iter()
            .filter_map(|(spec, ids)| {
                host_engines::of(spec.kind).bash_script(&run_of(spec), &spec.id, ids)
            })
            .collect::<Vec<_>>()
            .join("; ");
        if script.is_empty() {
            return;
        }
        let mut printed = Vec::new();
        let _ = exec::run(
            client,
            &in_sh(&script),
            Some(BASH_LIMIT),
            |stream, bytes| {
                if stream == Stream::Stdout {
                    printed.extend_from_slice(bytes);
                }
            },
        )
        .await;
        let found = parse_bash(&String::from_utf8_lossy(&printed));
        if found.is_empty() {
            return;
        }
        let modified = {
            let mut state = lock(&self.state);
            let mut any = false;
            for (engine, id, has) in &found {
                state.bash.insert((engine.clone(), id.clone()), *has);
            }
            if let Some(look) = state.looks.get_mut(&host) {
                for report in &mut look.engines {
                    for c in &mut report.containers {
                        if let Some((_, _, has)) = found
                            .iter()
                            .find(|(engine, id, _)| *engine == report.spec.id && *id == c.id)
                            && c.has_bash != Some(*has)
                        {
                            c.has_bash = Some(*has);
                            any = true;
                        }
                    }
                }
            }
            any
        };
        if modified {
            self.changed();
        }
    }

    /// Asks the engines what they are asked only once their list is on the
    /// screen ([`host_engines::HostEngine::after_script`]: the addresses of
    /// virtual machines, from their guest agents), all in one go, and puts
    /// what they say in the look. `asked`: the user asked for the look.
    async fn ask_after(&self, client: &SshClient, engines: &[EngineReport], asked: bool) {
        let Some(host) = engines.first().and_then(|e| e.spec.host) else {
            return;
        };
        let script = engines
            .iter()
            .filter(|e| e.problem.is_none())
            .filter_map(|e| {
                let engine = host_engines::of(e.spec.kind);
                let script = engine.after_script(&run_of(&e.spec), &e.containers, asked)?;
                Some(format!(
                    "echo \"@elti engine {}\"; {script}; echo \"@elti end\"",
                    e.spec.kind.program()
                ))
            })
            .collect::<Vec<_>>()
            .join("; ");
        if script.is_empty() || !lock(&self.state).asking_after.insert(host) {
            return;
        }
        let mut printed = Vec::new();
        // What it printed before its time ran out is read all the same.
        let _ = exec::run(
            client,
            &in_sh(&script),
            Some(AFTER_LIMIT),
            |stream, bytes| {
                if stream == Stream::Stdout {
                    printed.extend_from_slice(bytes);
                }
            },
        )
        .await;
        let said = by_engine(&String::from_utf8_lossy(&printed));
        let modified = {
            let mut state = lock(&self.state);
            state.asking_after.remove(&host);
            let mut any = false;
            if let Some(look) = state.looks.get_mut(&host) {
                for report in &mut look.engines {
                    let engine = host_engines::of(report.spec.kind);
                    for (_, said) in said.iter().filter(|(kind, _)| *kind == report.spec.kind) {
                        any |= engine.read_after(said, &mut report.containers);
                    }
                }
            }
            any
        };
        if modified {
            self.changed();
        }
    }

    /// Follows the engines that answered over the open session `client`
    /// until it closes: every change to their containers lists the host
    /// again. `since` (the host's time, in seconds, when the look that
    /// found them began) has the engine tell first what changed from then
    /// on: a change while the look listed, before the events are asked
    /// for, would otherwise go untold.
    fn follow(
        &self,
        host: Id,
        client: &Arc<SshClient>,
        engines: &[EngineReport],
        since: Option<u64>,
    ) {
        let mut state = lock(&self.state);
        for report in engines.iter().filter(|e| e.problem.is_none()) {
            let id = report.spec.id.clone();
            if state.following.get(&id).is_some_and(|f| !f.is_finished()) {
                continue;
            }
            let Some(this) = self.me.upgrade() else {
                return;
            };
            let engine = host_engines::of(report.spec.kind);
            // One that tells of nothing is asked again instead
            // ([`HostContainers::look_again`]).
            let Some(events) = engine.events_script(&run_of(&report.spec), since) else {
                continue;
            };
            let client = client.clone();
            let task = tokio::spawn(async move {
                let (tx, mut rx) = mpsc::unbounded_channel();
                let command = in_sh(&events);
                let watching = async {
                    let mut line = Vec::new();
                    let _ = exec::run(&client, &command, None, |stream, bytes| {
                        if stream != Stream::Stdout {
                            return;
                        }
                        for byte in bytes {
                            if *byte == b'\n' {
                                if engine.event_changes_list(&String::from_utf8_lossy(&line)) {
                                    let _ = tx.send(());
                                }
                                line.clear();
                            } else {
                                line.push(*byte);
                            }
                        }
                    })
                    .await;
                };
                let relisting = async {
                    while rx.recv().await.is_some() {
                        // A compose up is a burst of events: one list for all.
                        tokio::time::sleep(SETTLE).await;
                        while rx.try_recv().is_ok() {}
                        this.clone().look(host, false, None).await;
                    }
                };
                tokio::select! {
                    () = watching => {}
                    () = relisting => {}
                }
            });
            state.following.insert(id, task);
        }
    }

    /// A connection to the host of `spec`: an open session's, or a new one
    /// (`true`: to be closed after).
    async fn reach(&self, spec: &EngineSpec) -> Result<(Arc<SshClient>, bool)> {
        let host = spec.host.ok_or(Error::NotFound("host"))?;
        if let Some(client) = self.terminals.connection(host) {
            return Ok((client, false));
        }
        Ok((Arc::new(self.connect(host, None).await?), true))
    }

    /// A container on a host as it is now.
    pub async fn inspect(&self, spec: &EngineSpec, container: &str) -> Inspected {
        let Ok((client, own)) = self.reach(spec).await else {
            return Err(Failure::NotAnswering);
        };
        let now = inspect_over(&client, spec, container).await;
        if own {
            client.disconnect().await;
        }
        now
    }

    /// What the host said of a container it no longer runs, as the stopped
    /// banner says it; asked over the terminal's own connection. The list
    /// says it at once too: with no session open, the host's engine is not
    /// followed.
    pub fn end_check(
        &self,
        spec: EngineSpec,
        container: String,
        name: String,
        engine: String,
    ) -> crate::terminal::RemoteEndCheck {
        use futures_util::FutureExt;
        let me = self.me.clone();
        Box::new(move |client: Arc<SshClient>, code: Option<u32>| {
            async move {
                let described = host_engines::of(spec.kind);
                if let Some(refused) = described.shell_refused(code, &name, &container) {
                    return Some(refused);
                }
                let mut now = inspect_over(&client, &spec, &container).await;
                // Killed with it, the shell may end before the engine has
                // put down the container's own end: asked again once it has.
                let running = matches!(&now, Ok(Some(c)) if c.running());
                if running && host_engines::of(spec.kind).may_have_stopped(code) {
                    stopped_over(&client, &spec, &container).await;
                    now = inspect_over(&client, &spec, &container).await;
                }
                if let (Ok(seen), Some(this)) = (&now, me.upgrade()) {
                    this.seen(&spec.id, &container, seen.as_ref());
                }
                super::stopped_under(&name, &engine, &now).map(|ended| described.told(ended))
            }
            .boxed()
        })
    }

    /// A container of `engine` as it was just found to be (`None`: gone),
    /// into the list; what is known of its bash is kept.
    fn seen(&self, engine: &str, container: &str, now: Option<&Container>) {
        let mut changed = false;
        {
            let mut state = lock(&self.state);
            for look in state.looks.values_mut() {
                for report in look.engines.iter_mut().filter(|r| r.spec.id == engine) {
                    let Some(at) = report.containers.iter().position(|c| c.id == container) else {
                        continue;
                    };
                    match now {
                        Some(now) => {
                            let has_bash = report.containers[at].has_bash;
                            let mut now = Container {
                                has_bash: now.has_bash.or(has_bash),
                                ..now.clone()
                            };
                            host_engines::of(report.spec.kind)
                                .keep(&mut now, &report.containers[at]);
                            report.containers[at] = now;
                        }
                        None => {
                            report.containers.remove(at);
                        }
                    }
                    changed = true;
                }
            }
        }
        if changed {
            self.changed();
        }
    }

    /// Starts a stopped container on a host (the user asked).
    pub async fn start(&self, spec: &EngineSpec, container: &str) -> Result<()> {
        self.act(spec, container, container, ContainerAction::Start)
            .await
    }

    /// Does `action` to a container on a host, because the user asked:
    /// the engine's own command for it, with the time that may take
    /// ([`host_engines::HostEngine::action`]). `name` is what the
    /// container is called in what is said of it. The list is right at
    /// once after, over the same connection.
    pub async fn act(
        &self,
        spec: &EngineSpec,
        container: &str,
        name: &str,
        action: ContainerAction,
    ) -> Result<()> {
        let engine = host_engines::of(spec.kind);
        let Some((words, limit)) = engine.action(action, container) else {
            return Err(Error::Unsupported("containers"));
        };
        let (client, own) = self.reach(spec).await?;
        let command = in_sh(&format!("{} {words}", run_of(spec)));
        let mut said = Vec::new();
        let began = std::time::Instant::now();
        let ran = exec::run(&client, &command, Some(limit), |_, bytes| {
            said.extend_from_slice(bytes);
        })
        .await;
        let took = began.elapsed();
        // Whatever came of it, the list says how the container is now: its
        // events would tell only where a session follows them, and an
        // engine without events tells nothing.
        let now = match &ran {
            Ok(_) => inspect_over(&client, spec, container).await.ok(),
            Err(_) => None,
        };
        if let Some(now) = &now {
            self.seen(&spec.id, container, now.as_ref());
        }
        if own {
            client.disconnect().await;
        }
        let said = String::from_utf8_lossy(&said);
        let args = |reason: Option<String>| {
            [
                ("name", name.to_owned()),
                ("action", action.word().to_owned()),
                ("reason", reason.unwrap_or_default()),
            ]
        };
        let failure = match ran {
            Ok(status) if status.exit_code == Some(0) => return Ok(()),
            Ok(status) if status.timed_out => {
                let code = match action {
                    ContainerAction::Start => "containerStartTimeout",
                    ContainerAction::Shutdown => "containerShutdownTimeout",
                    ContainerAction::Restart => "containerRestartTimeout",
                    ContainerAction::ForceStop => "containerStopTimeout",
                    ContainerAction::Suspend => "containerSuspendTimeout",
                    ContainerAction::Resume => "containerResumeTimeout",
                };
                return Err(Error::coded(
                    code,
                    format!("{name} did not {} in time", action.word()),
                    args(None),
                ));
            }
            Ok(_) => engine.classify(&said),
            Err(e) => Failure::Failed(e.to_string()),
        };
        if let Failure::Locked(lock) = &failure {
            return Err(Error::coded(
                "containerLocked",
                format!("{name} is locked ({lock}), so nothing can be done to it now"),
                [("name", name.to_owned()), ("lock", lock.clone())],
            ));
        }
        // Asked to shut down, it still runs after the time it was given:
        // only stopping it by force would end it. Not what a refusal that
        // came at once is (sudo, no access, an engine that is down, any
        // error of the command itself): nothing was waited for then, and
        // why is said as it is for any other action.
        let runs = matches!(&now, Some(Some(c)) if c.running());
        let waited = took >= engine.shutdown_waited() && matches!(failure, Failure::Failed(_));
        if action == ContainerAction::Shutdown && runs && waited {
            let seconds = engine.shutdown_seconds().to_string();
            return Err(Error::coded(
                engine.still_running(),
                format!("{name} did not shut down within {seconds} seconds"),
                [("name", name.to_owned()), ("seconds", seconds)],
            ));
        }
        let reason = failure.reason();
        let code = match action {
            ContainerAction::Start => "containerStartFailed",
            ContainerAction::Shutdown => "containerShutdownFailed",
            ContainerAction::Restart => "containerRestartFailed",
            ContainerAction::ForceStop => "containerStopFailed",
            ContainerAction::Suspend => "containerSuspendFailed",
            ContainerAction::Resume => "containerResumeFailed",
        };
        Err(Error::coded(
            code,
            format!("{name} did not {}: {reason}", action.word()),
            args(Some(reason.clone())),
        ))
    }
}

/// What a listing that left things out keeps from the one `before`, for
/// the containers that are in both.
fn keep_from(engines: &mut [EngineReport], before: &[EngineReport]) {
    for report in engines {
        let Some(was) = before.iter().find(|b| b.spec.id == report.spec.id) else {
            continue;
        };
        let engine = host_engines::of(report.spec.kind);
        for now in &mut report.containers {
            if let Some(before) = was.containers.iter().find(|c| c.id == now.id) {
                engine.keep(now, before);
            }
        }
    }
}

/// Marks a host as being looked at while a look runs, and puts it back as
/// it was if the look is given up on (cancelled, or its session closed).
struct Looking<'a> {
    hosts: &'a HostContainers,
    host: Id,
    before: Option<HostLook>,
}

impl<'a> Looking<'a> {
    fn begin(hosts: &'a HostContainers, host: Id) -> Option<Self> {
        let mut state = lock(&hosts.state);
        let before = state.looks.get(&host).cloned();
        if before
            .as_ref()
            .is_some_and(|l| l.state == HostState::Looking)
        {
            return None;
        }
        state.looks.insert(
            host,
            HostLook {
                host,
                label: String::new(),
                state: HostState::Looking,
                session: false,
                engines: before
                    .as_ref()
                    .map(|l| l.engines.clone())
                    .unwrap_or_default(),
            },
        );
        Some(Self {
            hosts,
            host,
            before,
        })
    }
}

impl Drop for Looking<'_> {
    fn drop(&mut self) {
        let put_back = {
            let mut state = lock(&self.hosts.state);
            let still = state
                .looks
                .get(&self.host)
                .is_some_and(|l| l.state == HostState::Looking);
            if still {
                match self.before.take() {
                    Some(before) => state.looks.insert(self.host, before),
                    None => state.looks.remove(&self.host),
                };
            }
            still
        };
        if put_back {
            self.hosts.changed();
        }
    }
}

/// Words and actions for `failure` of an engine on `host`: the usermod line
/// for that host's user, how to start Docker there, what `sudo -n` needs.
pub fn host_problem(spec: &EngineSpec, failure: &Failure, host: &Host) -> Problem {
    if let Some(own) = host_engines::of(spec.kind).problem(spec, failure, host) {
        return own;
    }
    let coded = |code: &str, args: Vec<(&'static str, String)>, message: String| Described {
        code: code.to_owned(),
        args: args
            .into_iter()
            .chain([("name", spec.name.clone()), ("host", host.label.clone())])
            .map(|(k, v)| (k.to_owned(), v))
            .collect(),
        message,
        cause: None,
    };
    match failure {
        Failure::NoAccess if spec.kind == EngineKind::Docker => {
            let command = format!("sudo usermod -aG docker {}", host.username);
            Problem {
                reason: coded(
                    "hostNoAccessGroup",
                    vec![
                        ("user", host.username.clone()),
                        ("command", command.clone()),
                    ],
                    format!(
                        "{} may not use Docker on {}: add the user to the docker group",
                        host.username, host.label
                    ),
                ),
                actions: vec![
                    EngineAction::CopyCommand { command },
                    EngineAction::TryAgain,
                ],
            }
        }
        Failure::NotRunning if spec.kind == EngineKind::Docker => {
            let start = "sudo systemctl start docker".to_owned();
            Problem {
                reason: coded(
                    "hostEngineNotRunning",
                    vec![("start", start.clone())],
                    format!(
                        "Docker is not running on {}: start it with {start}",
                        host.label
                    ),
                ),
                actions: vec![
                    EngineAction::CopyCommand { command: start },
                    EngineAction::TryAgain,
                ],
            }
        }
        Failure::SudoRefused => Problem {
            reason: coded(
                "hostSudoRefused",
                vec![("user", host.username.clone())],
                format!(
                    "sudo -n on {} asks {} for a password",
                    host.label, host.username
                ),
            ),
            actions: vec![EngineAction::TryAgain],
        },
        other => problem(spec, other),
    }
}

/// The program of `spec`, with `sudo -n` where the host has it.
fn run_of(spec: &EngineSpec) -> String {
    let sudo = if spec.sudo { "sudo -n " } else { "" };
    format!("{sudo}{}", spec.kind.program())
}

/// `script` run by `sh`, whatever the user's login shell is (fish, csh):
/// one line, in single quotes.
pub(crate) fn in_sh(script: &str) -> String {
    format!("sh -c {}", quote(&format!("{MORE_PATH}; {script}")))
}

pub(crate) use host_engines::quote;

/// What asks a host for the containers of each engine installed there, in
/// one go. Prints a line `@elti engine <program>` for each, then what its
/// description has it print ([`host_engines::HostEngine::list_script`]:
/// `@elti failed` and why, or its parts), `@elti end`; and last
/// `@elti found yes|no`. One line, without single quotes or backslashes,
/// so that it can go in single quotes. `before`: what the host's engines
/// listed the last time, when they are only asked again.
pub(crate) fn look_script(sudo: bool, before: &[EngineReport]) -> String {
    let s = if sudo { "sudo -n " } else { "" };
    let mut script = vec![
        // The host's clock, before anything is listed: what its engines
        // tell from then on is followed (see [`host_clock`]).
        "echo \"@elti now $(date +%s 2>/dev/null)\"".to_owned(),
        "found=no".to_owned(),
    ];
    for engine in host_engines::ALL {
        let p = engine.kind().program();
        let known: Vec<&Container> = before
            .iter()
            .filter(|report| report.spec.kind == engine.kind())
            .flat_map(|report| &report.containers)
            .collect();
        script.push(format!(
            "if command -v {p} >/dev/null 2>&1; then found=yes; echo \"@elti engine {p}\"; {}; echo \"@elti end\"; fi",
            engine.list_script(s, &known)
        ));
    }
    script.push("echo \"@elti found $found\"".to_owned());
    script.join("; ")
}

/// What [`look_script`] printed, read; `None` when it did not run to the
/// end (no `sh` to run it: a Windows host).
pub(crate) fn parse_look(printed: &str) -> Option<Answer> {
    let mut found = Vec::new();
    let mut current: Option<(&'static dyn host_engines::HostEngine, Said)> = None;
    let mut finished = None;
    let close =
        |current: &mut Option<(&'static dyn host_engines::HostEngine, Said)>,
         found: &mut Vec<(EngineKind, std::result::Result<Listing, Failure>)>| {
            if let Some((engine, said)) = current.take() {
                let listed = match said.part("failed") {
                    Some(why) => Err(engine.classify(why)),
                    None => Ok(engine.read_list(&said)),
                };
                found.push((engine.kind(), listed));
            }
        };
    for line in printed.lines() {
        let Some(rest) = line.strip_prefix("@elti ") else {
            if let Some((_, said)) = current.as_mut() {
                said.line(line);
            }
            continue;
        };
        let rest = rest.trim();
        match rest {
            "end" => close(&mut current, &mut found),
            "found yes" => finished = Some(true),
            "found no" => finished = Some(false),
            _ => match rest.strip_prefix("engine ") {
                Some(program) => {
                    close(&mut current, &mut found);
                    current = host_engines::ALL
                        .iter()
                        .copied()
                        .find(|engine| engine.kind().program() == program.trim())
                        .map(|engine| (engine, Said::default()));
                }
                None => {
                    if let Some((_, said)) = current.as_mut() {
                        said.begin(rest);
                    }
                }
            },
        }
    }
    close(&mut current, &mut found);
    match finished? {
        false => Some(Answer::NoEngine),
        true => Some(Answer::Engines(found)),
    }
}

/// What a script printed for each engine, between its `@elti engine
/// <program>` and `@elti end`: the engine, and its parts.
fn by_engine(printed: &str) -> Vec<(EngineKind, Said)> {
    let mut out: Vec<(EngineKind, Said)> = Vec::new();
    let mut open = false;
    for line in printed.lines() {
        let Some(rest) = line.strip_prefix("@elti ") else {
            if let (true, Some((_, said))) = (open, out.last_mut()) {
                said.line(line);
            }
            continue;
        };
        let rest = rest.trim();
        if rest == "end" {
            open = false;
        } else if let Some(program) = rest.strip_prefix("engine ") {
            open = false;
            if let Some(kind) = EngineKind::of_program(program.trim()) {
                out.push((kind, Said::default()));
                open = true;
            }
        } else if let (true, Some((_, said))) = (open, out.last_mut()) {
            said.begin(rest);
        }
    }
    out
}

/// The host's time, in seconds, when [`look_script`] began; `None` where
/// its `date` could not say.
pub(crate) fn host_clock(printed: &str) -> Option<u64> {
    printed
        .lines()
        .find_map(|line| line.strip_prefix("@elti now "))
        .and_then(|now| now.trim().parse().ok())
}

/// Asks the host on `client` for its containers, and its time when it
/// began to list them.
async fn ask(
    client: &SshClient,
    sudo: bool,
    before: &[EngineReport],
) -> std::result::Result<(Answer, Option<u64>), Described> {
    let mut printed = Vec::new();
    let mut said = Vec::new();
    let ran = exec::run(
        client,
        &in_sh(&look_script(sudo, before)),
        Some(LOOK_LIMIT),
        |stream, bytes| match stream {
            Stream::Stdout => printed.extend_from_slice(bytes),
            Stream::Stderr => said.extend_from_slice(bytes),
        },
    )
    .await;
    let status = ran.map_err(|e| e.describe())?;
    let target = client.target.clone();
    if status.timed_out {
        return Err(Error::coded(
            "hostLookTimeout",
            format!("{target} did not list its containers in time"),
            [("target", target)],
        )
        .describe());
    }
    let printed = String::from_utf8_lossy(&printed);
    let since = host_clock(&printed);
    let answer = parse_look(&printed).ok_or_else(|| {
        let said = String::from_utf8_lossy(&said);
        let reason = said
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("it did not say why")
            .to_owned();
        Error::coded(
            "hostLookFailed",
            format!("{target} could not be asked for its containers: {reason}"),
            [("target", target), ("reason", reason)],
        )
        .describe()
    })?;
    Ok((answer, since))
}

/// Returns once the engine on the host says `container` is not running,
/// or after the time its description gives it
/// ([`host_engines::HostEngine::stopped_script`]): the host ends the wait
/// itself then, so that nothing is left running there when the shell
/// alone was killed and the container runs on.
async fn stopped_over(client: &SshClient, spec: &EngineSpec, container: &str) {
    let engine = host_engines::of(spec.kind);
    let _ = exec::run(
        client,
        &in_sh(&engine.stopped_script(&run_of(spec), container)),
        Some(engine.stop_told_within() + Duration::from_secs(2)),
        |_, _| {},
    )
    .await;
}

/// One container over `client`, as its engine says it is now.
pub async fn inspect_over(client: &SshClient, spec: &EngineSpec, container: &str) -> Inspected {
    let engine = host_engines::of(spec.kind);
    let command = in_sh(&engine.inspect_script(&run_of(spec), container));
    let mut printed = Vec::new();
    let mut said = Vec::new();
    let status = exec::run(
        client,
        &command,
        Some(ONE_LIMIT),
        |stream, bytes| match stream {
            Stream::Stdout => printed.extend_from_slice(bytes),
            Stream::Stderr => said.extend_from_slice(bytes),
        },
    )
    .await
    .map_err(|_| Failure::NotAnswering)?;
    if status.timed_out {
        return Err(Failure::NotAnswering);
    }
    engine.read_inspect(
        status.exit_code == Some(0),
        &String::from_utf8_lossy(&printed),
        &String::from_utf8_lossy(&said),
    )
}

/// What the engines' bash scripts printed
/// ([`host_engines::HostEngine::bash_script`]): engine id, container id,
/// and the answer.
fn parse_bash(printed: &str) -> Vec<(String, String, bool)> {
    printed
        .lines()
        .filter_map(|line| {
            let mut words = line.strip_prefix("@elti bash ")?.split_whitespace();
            let engine = words.next()?.to_owned();
            let id = words.next()?.to_owned();
            let has = bash_answer(&words.collect::<Vec<_>>().join(" "))?;
            Some((engine, id, has))
        })
        .collect()
}

/// The command a terminal on the host runs for a shell in `container`:
/// the engine's own (`docker exec -it`, `pct exec`; with `sudo -n` where
/// the host has it), in `sh` so that the user's login shell does not
/// matter.
pub fn exec_command(
    spec: &EngineSpec,
    container: &str,
    user: &str,
    cwd: &str,
    shell: &[String],
) -> String {
    let engine = host_engines::of(spec.kind);
    in_sh(&engine.shell_script(&run_of(spec), container, user, cwd, shell))
}

/// The container a profile follows on a host, from `engines`: a running one
/// first.
pub fn find_container<'a>(
    engines: &'a [EngineReport],
    engine: &str,
    target: &str,
) -> Option<&'a Container> {
    let containers = &engines.iter().find(|e| e.spec.id == engine)?.containers;
    let mut matching = containers.iter().filter(|c| c.target() == target);
    let first = matching.next()?;
    Some(
        std::iter::once(first)
            .chain(matching)
            .find(|c| c.running())
            .unwrap_or(first),
    )
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
#[path = "hosts_tests.rs"]
mod tests;
