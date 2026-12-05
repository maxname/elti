//! What an agent may do with the user's hosts, and the rules it does it under.
//!
//! Both front ends of this binary, the subcommands and the MCP server, go
//! through [`Agent`], so the rules cannot differ between them:
//!
//! - Only hosts the user shared in Elti (`agent_access`) can be listed or
//!   used. The flag of the host being reached decides; the jump hosts it is
//!   reached through are transport and need no flag of their own.
//! - The vault is read afresh before every operation, so sharing a host or
//!   taking it back in the app takes effect at once.
//! - Everything that touches a host, and every attempt that was turned down,
//!   goes into the journal.

use std::collections::{HashMap, HashSet};
use std::future::{Future, pending};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::Serialize;
use sshterm_core::exec::{self, ExecStatus, Stream};
use sshterm_core::files::FileEntry;
use sshterm_core::forward::ForwardStatus;
use sshterm_core::model::{ForwardKind, HostView, Id, PortForward, VaultSnapshot, now_ms};
use sshterm_core::recording::Writer;
use sshterm_core::sftp::{FileContent, RemoteFiles};
use sshterm_core::ssh::{SshClient, SshContext};
use sshterm_core::terminal::TerminalSize;
use sshterm_core::{Core, Error};
use tokio::time::{sleep, sleep_until, timeout};

use crate::journal::Journal;
use crate::store::explain;

/// A connection nobody has used for this long is closed.
const IDLE: Duration = Duration::from_secs(5 * 60);
/// A connection that sat unused for longer than this is checked before it is
/// trusted again. The machine may have slept or changed network meanwhile,
/// and a dead connection would hang the next command until its keep-alives
/// give up.
const PROBE_AFTER: Duration = Duration::from_secs(20);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

const HOW_TO_SHARE: &str =
    "To share a host, open it in Elti's host editor and turn on agent access.";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedHost {
    pub id: Id,
    pub label: String,
    pub username: String,
    pub address: String,
    pub port: u16,
    pub group: Option<String>,
    pub tags: Vec<String>,
    /// Label of the jump host the connection runs through.
    pub through: Option<String>,
    pub expires_at: Option<i64>,
    pub recording_required: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostList {
    pub hosts: Vec<SharedHost>,
    /// How many more hosts the vault holds that agents may not use.
    pub not_shared: usize,
}

/// A command that was run, however it ended.
#[derive(Debug)]
pub struct Ran {
    pub host: String,
    pub status: ExecStatus,
    pub took: Duration,
}

impl Ran {
    fn outcome(&self) -> String {
        match (&self.status.exit_code, &self.status.signal) {
            _ if self.status.timed_out => "timed out".into(),
            (Some(code), _) => format!("exit {code}"),
            (None, Some(signal)) => format!("signal {signal}"),
            (None, None) => "no exit status".into(),
        }
    }
}

#[derive(Debug)]
pub struct Listing {
    pub host: String,
    /// The directory that was listed, with `~` resolved.
    pub path: String,
    pub entries: Vec<FileEntry>,
}

#[derive(Debug)]
pub struct ReadFile {
    pub host: String,
    pub path: String,
    pub content: FileContent,
}

#[derive(Debug)]
pub struct WrittenFile {
    pub host: String,
    pub path: String,
    pub bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRow {
    pub id: Id,
    pub label: String,
    pub host: String,
    /// The rule in words: what listens where and where it leads.
    pub route: String,
    pub status: ForwardStatus,
}

/// Why something did not happen. The journal tells a refusal (the rules said
/// no) from a failure (it was tried and did not work).
struct Stop {
    refused: bool,
    message: String,
}

impl Stop {
    fn refused(message: impl Into<String>) -> Self {
        Self {
            refused: true,
            message: message.into(),
        }
    }

    fn failed(message: impl Into<String>) -> Self {
        Self {
            refused: false,
            message: message.into(),
        }
    }

    fn outcome(&self) -> String {
        let kind = if self.refused { "refused" } else { "failed" };
        format!("{kind}: {}", self.message)
    }
}

pub struct Agent {
    core: Core,
    pool: Pool,
    journal: Journal,
    forward_grants: Mutex<HashMap<Id, Id>>,
    forward_start: tokio::sync::Mutex<()>,
}

impl Agent {
    pub fn new(core: Core, journal: Journal) -> Self {
        Self {
            core,
            pool: Pool::default(),
            journal,
            forward_grants: Mutex::default(),
            forward_start: tokio::sync::Mutex::default(),
        }
    }

    /// The vault as its owner last saved it.
    fn snapshot(&self) -> Result<VaultSnapshot, Stop> {
        self.core.vault.refresh().map_err(|e| match e {
            // Not a failure: the user has put the vault away for now.
            Error::Locked => Stop::refused(crate::store::LOCKED),
            e => Stop::failed(format!("cannot read the vault: {e}")),
        })?;
        Ok(self.core.vault.snapshot())
    }

    /// Writes the journal entry of an operation and unwraps its result.
    fn finish<T>(
        &self,
        tool: &str,
        host: &str,
        detail: &str,
        started: Instant,
        result: Result<T, Stop>,
        outcome: impl FnOnce(&T) -> String,
    ) -> Result<T, String> {
        let text = match &result {
            Ok(value) => outcome(value),
            Err(stop) => stop.outcome(),
        };
        self.journal
            .record(tool, host, detail, &text, started.elapsed());
        result.map_err(|stop| stop.message)
    }

    // ---- hosts ------------------------------------------------------------

    pub fn hosts(&self) -> Result<HostList, String> {
        let vault = self.snapshot().map_err(|stop| stop.message)?;
        let mut hosts: Vec<SharedHost> = vault
            .hosts
            .iter()
            .filter(|host| shared_now(host))
            .map(|host| SharedHost {
                id: host.id,
                expires_at: host.agent_grant.as_ref().map(|grant| grant.expires_at),
                recording_required: recording_required(host),
                label: host.label.clone(),
                username: host.username.clone(),
                address: host.address.clone(),
                port: host.port,
                group: host
                    .group_id
                    .and_then(|id| vault.groups.iter().find(|group| group.id == id))
                    .map(|group| group.name.clone()),
                tags: host.tags.clone(),
                through: host
                    .jump_host_id
                    .and_then(|id| vault.hosts.iter().find(|other| other.id == id))
                    .map(|jump| jump.label.clone()),
            })
            .collect();
        hosts.sort_by_key(|host| host.label.to_lowercase());
        Ok(HostList {
            not_shared: vault.hosts.len() - hosts.len(),
            hosts,
        })
    }

    /// Finds the host a caller named, by label or id, if agents may use it.
    fn shared_host(&self, name: &str) -> Result<HostView, Stop> {
        let wanted = name.trim();
        let id = Id::parse_str(wanted).ok();
        let folded = wanted.to_lowercase();
        let (shared, kept): (Vec<HostView>, Vec<HostView>) = self
            .snapshot()?
            .hosts
            .into_iter()
            .filter(|host| Some(host.id) == id || host.label.to_lowercase() == folded)
            .partition(shared_now);

        match shared.as_slice() {
            [host] => Ok(host.clone()),
            [] if kept.is_empty() => Err(Stop::refused(format!(
                "There is no host called \"{wanted}\" in Elti. List the shared hosts to see \
                 their names."
            ))),
            [] => {
                // Access may have just been taken back: let go of the host.
                for host in &kept {
                    self.pool.forget(host.id);
                }
                Err(Stop::refused(format!(
                    "\"{wanted}\" is not shared with agents. {HOW_TO_SHARE}"
                )))
            }
            several => {
                let choices: Vec<String> = several
                    .iter()
                    .map(|host| format!("{} ({}@{})", host.id, host.username, host.address))
                    .collect();
                Err(Stop::refused(format!(
                    "Several shared hosts are called \"{wanted}\". Name the one you mean by its \
                     id: {}.",
                    choices.join(", ")
                )))
            }
        }
    }

    async fn client(&self, host: &HostView) -> Result<Arc<SshClient>, Stop> {
        self.pool
            .get(&self.core.ssh(), host)
            .await
            .map_err(|e| Stop::failed(explain(&e, &host.label)))
    }

    async fn wait_for_grant_end(&self, host: &HostView) {
        let Some(grant) = &host.agent_grant else {
            return pending().await;
        };
        let remaining = grant.expires_at.saturating_sub(now_ms()).max(0) as u64;
        let deadline = tokio::time::Instant::now() + Duration::from_millis(remaining);
        loop {
            let still_allowed = self.snapshot().is_ok_and(|vault| {
                shared(&vault, host.id)
                    .and_then(|current| current.agent_grant.as_ref())
                    .is_some_and(|current| current.id == grant.id)
            });
            if !still_allowed {
                break;
            }
            tokio::select! {
                _ = sleep_until(deadline) => break,
                _ = sleep(Duration::from_secs(1)) => {},
            }
        }
    }

    async fn while_shared<T>(
        &self,
        host: &HostView,
        operation: impl Future<Output = Result<T, Stop>>,
    ) -> Result<T, Stop> {
        tokio::select! {
            biased;
            _ = self.wait_for_grant_end(host) => {
                if let Some(client) = self.pool.forget_grant(host) {
                    client.disconnect().await;
                }
                Err(Stop::refused("Temporary access to this host ended."))
            },
            result = operation => result,
        }
    }

    // ---- commands ---------------------------------------------------------

    /// Runs a command on a shared host. Output goes to `sink` as it arrives.
    pub async fn run(
        &self,
        name: &str,
        command: &str,
        limit: Option<Duration>,
        sink: impl FnMut(Stream, &[u8]) + Send,
    ) -> Result<Ran, String> {
        let started = Instant::now();
        let result = async {
            let host = self.shared_host(name)?;
            if command.trim().is_empty() {
                return Err(Stop::refused("There is no command to run."));
            }
            self.while_shared(&host, async {
                let folder = host
                    .agent_grant
                    .as_ref()
                    .and_then(|grant| grant.recording_folder.as_deref());
                let mut recording = folder
                    .map(|folder| Writer::new(folder, TerminalSize { cols: 80, rows: 24 }, false))
                    .transpose()
                    .map_err(|error| Stop::failed(explain(&error, &host.label)))?;
                let client = self.client(&host).await?;
                let mut sink = sink;
                let status = exec::run_checked(&client, command, limit, move |stream, bytes| {
                    if let Some(writer) = &mut recording {
                        writer.output(bytes)?;
                    }
                    sink(stream, bytes);
                    Ok(())
                })
                .await
                .map_err(|error| Stop::failed(explain(&error, &host.label)))?;
                Ok(Ran {
                    host: host.label.clone(),
                    status,
                    took: started.elapsed(),
                })
            })
            .await
        }
        .await;
        self.finish("run_command", name, command, started, result, Ran::outcome)
    }

    // ---- files ------------------------------------------------------------

    pub async fn list_directory(&self, name: &str, path: &str) -> Result<Listing, String> {
        let started = Instant::now();
        let result = async {
            let host = self.shared_host(name)?;
            unrecorded_allowed(&host)?;
            self.while_shared(&host, async {
                let client = self.client(&host).await?;
                let failed = |e: Error| Stop::failed(explain(&e, &host.label));
                let files = RemoteFiles::open(&client).await.map_err(failed)?;
                let path = resolve(&files, path).await;
                let entries = files.list(&path).await;
                files.close().await;
                Ok(Listing {
                    entries: entries.map_err(failed)?,
                    host: host.label.clone(),
                    path,
                })
            })
            .await
        }
        .await;
        self.finish("list_directory", name, path, started, result, |listing| {
            format!("{} entries", listing.entries.len())
        })
    }

    /// Reads a file, or its first `max_bytes`.
    pub async fn read_file(
        &self,
        name: &str,
        path: &str,
        max_bytes: usize,
    ) -> Result<ReadFile, String> {
        let started = Instant::now();
        let result = async {
            let host = self.shared_host(name)?;
            unrecorded_allowed(&host)?;
            self.while_shared(&host, async {
                let client = self.client(&host).await?;
                let failed = |e: Error| Stop::failed(explain(&e, &host.label));
                let files = RemoteFiles::open(&client).await.map_err(failed)?;
                let path = resolve(&files, path).await;
                let content = files.read(&path, max_bytes).await;
                files.close().await;
                Ok(ReadFile {
                    content: content.map_err(failed)?,
                    host: host.label.clone(),
                    path,
                })
            })
            .await
        }
        .await;
        self.finish("read_file", name, path, started, result, |read| {
            format!(
                "read {} of {} bytes",
                read.content.bytes.len(),
                read.content.size
            )
        })
    }

    /// Writes a file, replacing what it held.
    pub async fn write_file(
        &self,
        name: &str,
        path: &str,
        bytes: &[u8],
    ) -> Result<WrittenFile, String> {
        let started = Instant::now();
        let result = async {
            let host = self.shared_host(name)?;
            unrecorded_allowed(&host)?;
            self.while_shared(&host, async {
                let client = self.client(&host).await?;
                let failed = |e: Error| Stop::failed(explain(&e, &host.label));
                let files = RemoteFiles::open(&client).await.map_err(failed)?;
                let path = resolve(&files, path).await;
                let written = files.write(&path, bytes).await;
                files.close().await;
                written.map_err(failed)?;
                Ok(WrittenFile {
                    host: host.label.clone(),
                    path,
                    bytes: bytes.len(),
                })
            })
            .await
        }
        .await;
        self.finish("write_file", name, path, started, result, |written| {
            format!("wrote {} bytes", written.bytes)
        })
    }

    // ---- port forwarding ----------------------------------------------------

    /// The port forwarding rules of shared hosts, with their state in this
    /// process. Rules running inside the Elti app are its own and not seen
    /// here.
    pub fn forwards(&self) -> Result<Vec<ForwardRow>, String> {
        let vault = self.snapshot().map_err(|stop| stop.message)?;
        let statuses = self.core.forwards.statuses();
        let mut rows: Vec<ForwardRow> = vault
            .forwards
            .iter()
            .filter_map(|rule| {
                let host = shared(&vault, rule.host_id)?;
                Some(row(rule, host, &statuses))
            })
            .collect();
        rows.sort_by_key(|row| row.label.to_lowercase());
        Ok(rows)
    }

    /// Finds the rule a caller named, by label or id, if its host is shared.
    fn shared_forward(&self, name: &str) -> Result<(PortForward, HostView), Stop> {
        let vault = self.snapshot()?;
        let wanted = name.trim();
        let id = Id::parse_str(wanted).ok();
        let folded = wanted.to_lowercase();
        let mut found: Vec<(&PortForward, &HostView)> = vault
            .forwards
            .iter()
            .filter(|rule| Some(rule.id) == id || rule.label.to_lowercase() == folded)
            .filter_map(|rule| Some((rule, shared(&vault, rule.host_id)?)))
            .collect();

        match (found.pop(), found.is_empty()) {
            (Some((rule, host)), true) => Ok((rule.clone(), host.clone())),
            (None, _) => Err(Stop::refused(format!(
                "There is no port forwarding rule called \"{wanted}\" on a shared host. List \
                 the rules to see their names."
            ))),
            (Some(_), false) => Err(Stop::refused(format!(
                "Several port forwarding rules are called \"{wanted}\". Name the one you mean \
                 by its id."
            ))),
        }
    }

    /// Starts a rule. It runs inside this process and ends with it.
    pub async fn start_forward(self: &Arc<Self>, name: &str) -> Result<ForwardRow, String> {
        let started = Instant::now();
        let mut host_label = String::new();
        let result = async {
            let _starting = self.forward_start.lock().await;
            let (rule, host) = self.shared_forward(name)?;
            host_label = host.label.clone();
            unrecorded_allowed(&host)?;
            let grant = host.agent_grant.as_ref().map(|grant| grant.id);
            let previous = {
                let mut grants = self
                    .forward_grants
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let previous = grants.get(&rule.id).copied();
                if previous != grant {
                    self.core.forwards.stop(rule.id);
                    if let Some(grant) = grant {
                        grants.insert(rule.id, grant);
                    } else {
                        grants.remove(&rule.id);
                    }
                }
                previous
            };
            let started = self
                .while_shared(&host, async {
                    self.core
                        .forwards
                        .start(&self.core.ssh(), rule.id)
                        .await
                        .map_err(|error| Stop::failed(explain(&error, &host.label)))
                })
                .await;
            if started.is_err() && grant.is_some() {
                self.forward_grants
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&rule.id);
                self.core.forwards.stop(rule.id);
            }
            started?;
            if let Some(grant) = grant
                && previous != Some(grant)
            {
                let agent = self.clone();
                let host = host.clone();
                let rule_id = rule.id;
                let rule_label = rule.label.clone();
                tokio::spawn(async move {
                    agent.wait_for_grant_end(&host).await;
                    let mut grants = agent
                        .forward_grants
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if grants.get(&rule_id) == Some(&grant) {
                        agent.core.forwards.stop(rule_id);
                        grants.remove(&rule_id);
                        agent.journal.record(
                            "stop_port_forward",
                            &host.label,
                            &rule_label,
                            "stopped: temporary access ended",
                            Duration::ZERO,
                        );
                    }
                });
            }
            Ok(row(&rule, &host, &self.core.forwards.statuses()))
        }
        .await;
        self.finish(
            "start_port_forward",
            &host_label,
            name,
            started,
            result,
            |_| "started".into(),
        )
    }

    pub fn stop_forward(&self, name: &str) -> Result<ForwardRow, String> {
        let started = Instant::now();
        let mut host_label = String::new();
        let result = self.shared_forward(name).map(|(rule, host)| {
            host_label = host.label.clone();
            self.core.forwards.stop(rule.id);
            let mut row = row(&rule, &host, &HashMap::new());
            row.status = ForwardStatus::Stopped;
            row
        });
        self.finish(
            "stop_port_forward",
            &host_label,
            name,
            started,
            result,
            |_| "stopped".into(),
        )
    }

    // ---- housekeeping -----------------------------------------------------

    /// Called now and then by a long-running front end: closes connections
    /// that went idle, and lets go of every host that is no longer shared,
    /// including port forwarding that runs through it.
    pub async fn tend(&self) {
        let Ok(vault) = self.snapshot() else {
            return;
        };
        let allowed: HashSet<Id> = vault
            .hosts
            .iter()
            .filter(|host| shared_now(host))
            .map(|host| host.id)
            .collect();
        self.pool.sweep(&allowed).await;

        for (rule_id, status) in self.core.forwards.statuses() {
            if !matches!(
                status,
                ForwardStatus::Starting | ForwardStatus::Active { .. }
            ) {
                continue;
            }
            let rule = vault.forwards.iter().find(|rule| rule.id == rule_id);
            if !rule.is_some_and(|rule| allowed.contains(&rule.host_id)) {
                self.core.forwards.stop(rule_id);
                self.journal.record(
                    "stop_port_forward",
                    "",
                    rule.map_or("(deleted rule)", |rule| rule.label.as_str()),
                    "stopped: its host is no longer shared",
                    Duration::ZERO,
                );
            }
        }
    }

    /// Stops port forwarding and closes every connection.
    pub async fn shutdown(&self) {
        for rule_id in self.core.forwards.statuses().into_keys() {
            self.core.forwards.stop(rule_id);
        }
        self.pool.sweep(&HashSet::new()).await;
    }
}

fn shared_now(host: &HostView) -> bool {
    host.agent_grant
        .as_ref()
        .map_or(host.agent_access, |grant| grant.valid_at(now_ms()))
}

pub fn expiry_label(epoch_ms: i64) -> String {
    humantime::format_rfc3339_seconds(UNIX_EPOCH + Duration::from_millis(epoch_ms.max(0) as u64))
        .to_string()
}

fn recording_required(host: &HostView) -> bool {
    host.agent_grant
        .as_ref()
        .is_some_and(|grant| grant.recording_folder.is_some())
}

fn unrecorded_allowed(host: &HostView) -> Result<(), Stop> {
    if recording_required(host) {
        return Err(Stop::refused(
            "This grant requires recording. Only shell commands with recorded output can use it.",
        ));
    }
    Ok(())
}

fn shared(vault: &VaultSnapshot, host_id: Id) -> Option<&HostView> {
    vault
        .hosts
        .iter()
        .find(|host| host.id == host_id && shared_now(host))
}

fn row(rule: &PortForward, host: &HostView, statuses: &HashMap<Id, ForwardStatus>) -> ForwardRow {
    let listen = format!("{}:{}", rule.bind_address, rule.bind_port);
    let destination = format!("{}:{}", rule.dest_host, rule.dest_port);
    let route = match rule.kind {
        ForwardKind::Local => format!(
            "this machine listens on {listen}; connections come out of {} to {destination}",
            host.label
        ),
        ForwardKind::Remote => format!(
            "{} listens on {listen}; connections come out of this machine to {destination}",
            host.label
        ),
        ForwardKind::Dynamic => format!(
            "SOCKS5 proxy on {listen} on this machine; connections come out of {}",
            host.label
        ),
        ForwardKind::Kubernetes => format!("Kubernetes port forward {listen} to {destination}"),
    };
    ForwardRow {
        id: rule.id,
        label: rule.label.clone(),
        host: host.label.clone(),
        route,
        status: statuses
            .get(&rule.id)
            .cloned()
            .unwrap_or(ForwardStatus::Stopped),
    }
}

/// SFTP knows nothing of `~`, which is how people and agents write paths in
/// the home directory.
async fn resolve(files: &RemoteFiles, path: &str) -> String {
    let path = path.trim();
    match below_home(path) {
        Some(rest) => join(&files.home().await, rest),
        None => path.to_string(),
    }
}

/// The part of `path` below the home directory, if that is where it starts.
/// `~user` is left alone: SFTP cannot say where another user lives.
fn below_home(path: &str) -> Option<&str> {
    match path {
        "" | "." | "~" => Some(""),
        _ => path.strip_prefix("~/"),
    }
}

fn join(home: &str, rest: &str) -> String {
    let rest = rest.trim_start_matches('/');
    match rest {
        "" => home.to_string(),
        rest => format!("{}/{rest}", home.trim_end_matches('/')),
    }
}

// ---- connections ------------------------------------------------------------

struct Pooled {
    client: Arc<SshClient>,
    /// `updated_at` of the host record the connection was made from: an edit
    /// in the app (another address, another key) makes it stale.
    made_from: i64,
    grant: Option<Id>,
    last_used: Instant,
}

/// One connection per host, kept between operations: an agent runs many
/// small commands, and a handshake for each would dominate.
#[derive(Default)]
struct Pool {
    clients: Mutex<HashMap<Id, Pooled>>,
}

impl Pool {
    fn lock(&self) -> MutexGuard<'_, HashMap<Id, Pooled>> {
        self.clients.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn get(&self, ctx: &SshContext, host: &HostView) -> Result<Arc<SshClient>, Error> {
        let grant = host.agent_grant.as_ref().map(|grant| grant.id);
        let kept = {
            let mut clients = self.lock();
            let usable = clients.get(&host.id).is_some_and(|pooled| {
                pooled.made_from == host.updated_at
                    && pooled.grant == grant
                    && !pooled.client.is_closed()
            });
            if usable {
                clients.get_mut(&host.id).map(|pooled| {
                    let idle = pooled.last_used.elapsed();
                    pooled.last_used = Instant::now();
                    (pooled.client.clone(), idle)
                })
            } else {
                clients.remove(&host.id);
                None
            }
        };
        if let Some((client, idle)) = kept {
            if idle < PROBE_AFTER || alive(&client).await {
                return Ok(client);
            }
            self.forget(host.id);
        }

        let client = Arc::new(SshClient::connect(ctx, host.id).await?);
        self.lock().insert(
            host.id,
            Pooled {
                client: client.clone(),
                made_from: host.updated_at,
                grant,
                last_used: Instant::now(),
            },
        );
        Ok(client)
    }

    /// Drops the connection to a host. Whoever is still using it keeps it
    /// until they are done.
    fn forget(&self, host_id: Id) {
        self.lock().remove(&host_id);
    }

    fn forget_grant(&self, host: &HostView) -> Option<Arc<SshClient>> {
        let grant = host.agent_grant.as_ref().map(|grant| grant.id);
        let mut clients = self.lock();
        if clients
            .get(&host.id)
            .is_some_and(|client| client.grant == grant)
        {
            return clients.remove(&host.id).map(|client| client.client);
        }
        None
    }

    /// Closes connections that were lost or sat idle, and cuts those to
    /// hosts outside `allowed`, in use or not.
    async fn sweep(&self, allowed: &HashSet<Id>) {
        let closing: Vec<Arc<SshClient>> = {
            let mut clients = self.lock();
            let gone: Vec<Id> = clients
                .iter()
                .filter(|(id, pooled)| {
                    // More than one holder means a command is running on it.
                    let unused = Arc::strong_count(&pooled.client) == 1;
                    !allowed.contains(*id)
                        || pooled.client.is_closed()
                        || (unused && pooled.last_used.elapsed() > IDLE)
                })
                .map(|(id, _)| *id)
                .collect();
            gone.into_iter()
                .filter_map(|id| clients.remove(&id))
                .map(|pooled| pooled.client)
                .collect()
        };
        for client in closing {
            client.disconnect().await;
        }
    }
}

/// Whether a connection still answers: opens a channel and closes it again.
async fn alive(client: &SshClient) -> bool {
    match timeout(PROBE_TIMEOUT, client.handle.channel_open_session()).await {
        Ok(Ok(channel)) => {
            let _ = channel.close().await;
            true
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_in_the_home_directory_are_spelled_out() {
        assert_eq!(below_home("~"), Some(""));
        assert_eq!(below_home(""), Some(""));
        assert_eq!(below_home("~/notes/a.txt"), Some("notes/a.txt"));
        assert_eq!(below_home("/etc/hosts"), None);
        assert_eq!(below_home("~other/file"), None);
        assert_eq!(below_home("relative/file"), None);

        assert_eq!(join("/home/ann", ""), "/home/ann");
        assert_eq!(join("/home/ann", "notes/a.txt"), "/home/ann/notes/a.txt");
        assert_eq!(join("/home/ann/", "/a.txt"), "/home/ann/a.txt");
        assert_eq!(join("/", "a.txt"), "/a.txt");
    }
}
