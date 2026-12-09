//! Terminal sessions: a remote shell over SSH or a local shell in a PTY.
//!
//! Both kinds look the same from outside: bytes come out through a
//! [`TerminalSink`], input and resizes go in through the [`TerminalManager`].

#[cfg(not(target_os = "ios"))]
mod foreground;
pub mod integration;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod kubernetes;
#[cfg(not(target_os = "ios"))]
mod local;
pub mod persistent;
mod remote;
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
mod serial;
mod telnet;
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub use serial::ports as serial_ports;

#[cfg(not(target_os = "ios"))]
pub use foreground::program_name;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::error::{Described, Error, Result};
use crate::model::{Id, PersistentSession};

use crate::ssh::{SshClient, SshContext};

pub type TerminalId = Uuid;

#[derive(Debug, Clone)]
pub enum TerminalEvent {
    /// Raw bytes for the terminal emulator.
    Output(Vec<u8>),
    /// The session is over. `error` is set when it did not end by the shell
    /// exiting or the user closing it.
    Closed {
        exit_code: Option<u32>,
        error: Option<Described>,
        /// The server closed the session without saying how the shell ended
        /// (no exit status), while the connection itself is still up: the
        /// session is over, but nothing was lost.
        without_status: bool,
        /// The signal the shell was ended by, when the server said
        /// (`exit-signal`): `KILL`, `HUP`, and so on.
        signal: Option<String>,
    },
    /// A line of Elti's own to show before the output, worded by the app
    /// from its code: `noBash` when a container had only sh.
    Note(Described),
    /// What runs in a local terminal changed: the program in its
    /// foreground (`None` while the shell waits at its prompt), and the
    /// folder it is in, where that can be known.
    Process {
        program: Option<String>,
        cwd: Option<PathBuf>,
    },
    /// A command in the session's journal started or ended
    /// ([`crate::journal`]): the entry as it is now.
    Journal(crate::journal::Entry),
}

pub type TerminalSink = Arc<dyn Fn(TerminalEvent) + Send + Sync>;

/// Asked when a local session ends by itself, with its exit code: an error
/// to tell instead of the plain end (the container it ran in stopped), or
/// `None`.
pub type EndCheck = Box<dyn FnOnce(Option<u32>) -> Option<Described> + Send>;

/// The same for a command in a terminal on a host, asked over the
/// session's own connection before it closes.
pub type RemoteEndCheck = Box<
    dyn FnOnce(
            Arc<SshClient>,
            Option<u32>,
        ) -> futures_util::future::BoxFuture<'static, Option<Described>>
        + Send,
>;

/// Told of every new shell session on a host, by the host's id.
pub type OnConnected = Arc<dyn Fn(Id) + Send + Sync>;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

pub(crate) enum Command {
    Input(Vec<u8>),
    Break,
    Resize(TerminalSize),
    Close,
}

/// The connection of a session on a host: the host, the client, and
/// whether it runs the user's shell there, as far as Elti knows: other
/// commands for the host go over it only then.
type Connection = (Id, Arc<SshClient>, bool);

#[derive(Default)]
pub struct TerminalManager {
    sessions: Mutex<HashMap<TerminalId, mpsc::UnboundedSender<Command>>>,
    /// The connections of the sessions on hosts, while they are open: what
    /// else is asked of a host meanwhile (its containers) goes over a
    /// shell's. `false`: a tab running one command (a container's shell),
    /// which may end any moment and is not the user's session to the host.
    connections: Mutex<HashMap<TerminalId, Connection>>,
    recordings: Mutex<HashMap<TerminalId, crate::recording::Writer>>,
    /// The command journals of the sessions that keep one.
    journals: Mutex<HashMap<TerminalId, crate::journal::Journal>>,
    /// Where a journal goes when its session is not being recorded.
    journal_folder: Mutex<Option<PathBuf>>,
    on_connected: Mutex<Option<OnConnected>>,
    /// Hosts whose session ran something else in place of Elti's launcher
    /// (a command of the server's own): plain shells there while the app
    /// runs.
    plain_shell: Mutex<std::collections::HashSet<Id>>,
}

impl TerminalManager {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub async fn open_kubernetes(
        self: &Arc<Self>,
        target: &crate::kubernetes::PodTarget,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        kubernetes::open(self, target, size, sink).await
    }

    /// Connects to a host and starts its login shell. Returns once the shell
    /// is running; connection problems are returned, later ones arrive as
    /// [`TerminalEvent::Closed`]. `integrate`: the settings let the shell
    /// start with Elti's hooks ([`integration`]), where the host allows it.
    pub async fn open_ssh(
        self: &Arc<Self>,
        ctx: &SshContext,
        host_id: Id,
        size: TerminalSize,
        sink: TerminalSink,
        integrate: bool,
    ) -> Result<TerminalId> {
        self.open_ssh_session(ctx, host_id, size, sink, integrate, None, None)
            .await
    }

    /// Opens a direct SSH session without a host record or per-host hooks.
    pub async fn open_quick_ssh(
        self: &Arc<Self>,
        ctx: &SshContext,
        target: &crate::model::QuickSshTarget,
        key_id: Option<Id>,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        let run = remote::Run {
            command: None,
            integrate: false,
            record_folder: None,
            check: None,
            login: true,
            needs: None,
        };
        remote::spawn_target(
            self,
            ctx,
            remote::Target::Quick(target, key_id),
            size,
            sink,
            run,
        )
        .await
    }

    /// As [`Self::open_ssh`], recorded to an asciinema file in
    /// `record_folder` from the first byte.
    pub async fn open_ssh_recorded(
        self: &Arc<Self>,
        ctx: &SshContext,
        host_id: Id,
        size: TerminalSize,
        sink: TerminalSink,
        integrate: bool,
        record_folder: Option<PathBuf>,
    ) -> Result<TerminalId> {
        self.open_ssh_session(ctx, host_id, size, sink, integrate, None, record_folder)
            .await
    }

    /// As [`Self::open_ssh_recorded`], through the host's persistent
    /// session when it has one (Host › Persistent session): attached to the
    /// tmux or screen session `session` there (the default one when
    /// `None`), created when it is not there; or through Mosh or Eternal
    /// Terminal, run on this computer. Opened again after a drop with the
    /// same `session`, the terminal comes back to what ran in it.
    /// `integrate` is for the login shell only: tmux and screen start
    /// their own shells.
    #[allow(clippy::too_many_arguments)]
    pub async fn open_ssh_session(
        self: &Arc<Self>,
        ctx: &SshContext,
        host_id: Id,
        size: TerminalSize,
        sink: TerminalSink,
        integrate: bool,
        session: Option<String>,
        record_folder: Option<PathBuf>,
    ) -> Result<TerminalId> {
        let host = ctx.vault.host(host_id);
        let kind = host
            .as_ref()
            .map(|host| host.persistent_session)
            .unwrap_or_default();
        match (kind, host) {
            (PersistentSession::Tmux | PersistentSession::Screen, _) => {
                let name = session.unwrap_or_else(|| persistent::DEFAULT_NAME.to_owned());
                persistent::check_name(kind, &name)?;
                let run = remote::Run {
                    command: persistent::attach_command(kind, &name),
                    integrate: false,
                    record_folder,
                    check: None,
                    login: true,
                    needs: persistent::tool(kind),
                };
                remote::spawn(self, ctx, host_id, size, sink, run).await
            }
            (PersistentSession::Mosh | PersistentSession::EternalTerminal, Some(host)) => {
                let id = self.open_roaming(ctx, &host, kind, size, sink).await?;
                if let Some(folder) = record_folder
                    && let Err(e) = self.start_recording(id, &folder, size, false)
                {
                    self.close(id);
                    return Err(e);
                }
                Ok(id)
            }
            _ => {
                let run = remote::Run {
                    command: None,
                    integrate,
                    record_folder,
                    check: None,
                    login: true,
                    needs: None,
                };
                remote::spawn(self, ctx, host_id, size, sink, run).await
            }
        }
    }

    /// Mosh or Eternal Terminal: neither has a client Elti could run on a
    /// phone.
    #[cfg(any(target_os = "ios", target_os = "android"))]
    async fn open_roaming(
        self: &Arc<Self>,
        _ctx: &SshContext,
        host: &crate::model::Host,
        kind: PersistentSession,
        _size: TerminalSize,
        _sink: TerminalSink,
    ) -> Result<TerminalId> {
        let _ = host;
        let tool = match kind {
            PersistentSession::Mosh => "Mosh",
            _ => "Eternal Terminal",
        };
        Err(Error::coded(
            "persistentNotHere",
            format!("{tool} does not run on this device"),
            [("tool", tool.to_owned())],
        ))
    }

    /// Mosh or Eternal Terminal, with its client on this computer in a
    /// PTY. Mosh's server is started over Elti's own SSH connection, which
    /// is closed once it answers; ET signs in with this computer's `ssh`.
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    async fn open_roaming(
        self: &Arc<Self>,
        ctx: &SshContext,
        host: &crate::model::Host,
        kind: PersistentSession,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        persistent::refuse_jump(host, kind)?;
        let tool = persistent::tool(kind).unwrap_or_default();
        let program = persistent::find_local(tool, std::env::var_os("PATH"))
            .ok_or_else(|| persistent::missing_here(tool))?;
        let mut env = Vec::new();
        let args = if kind == PersistentSession::Mosh {
            let client = SshClient::connect(ctx, host.id).await?;
            let started = persistent::start_mosh_server(&client).await;
            client.disconnect().await;
            let (port, key) = started?;
            let ip = persistent::resolve(host).await?;
            env.push(("MOSH_KEY".to_owned(), key));
            vec![ip.to_string(), port.to_string()]
        } else {
            persistent::et_args(host)?
        };
        // Both clients refuse to start without a UTF-8 locale.
        let utf8 = |name: &str| {
            std::env::var(name).is_ok_and(|v| {
                let v = v.to_ascii_lowercase();
                v.contains("utf-8") || v.contains("utf8")
            })
        };
        if !utf8("LC_ALL") && !utf8("LC_CTYPE") && !utf8("LANG") {
            let locale = if cfg!(target_os = "macos") {
                "en_US.UTF-8"
            } else {
                "C.UTF-8"
            };
            env.push(("LC_ALL".to_owned(), locale.to_owned()));
        }
        let launch = crate::environments::Launch {
            name: tool.to_owned(),
            program,
            args,
            cwd: std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(PathBuf::from)
                .filter(|dir| dir.is_dir())
                .unwrap_or_else(std::env::temp_dir),
            env,
        };
        let begun = std::time::Instant::now();
        let check: EndCheck = Box::new(move |code| {
            code.filter(|code| *code != 0 && begun.elapsed() < persistent::ENDED_AT_ONCE)
                .map(|code| persistent::client_failed(tool, code))
        });
        let goodbye = (kind == PersistentSession::Mosh).then_some(persistent::MOSH_QUIT);
        local::spawn_with_goodbye(self, size, launch, sink, Some(check), goodbye)
    }

    /// Connects to a host and runs `command` there in a terminal, with
    /// `check` asked when it ends by itself.
    pub async fn open_ssh_command(
        self: &Arc<Self>,
        ctx: &SshContext,
        host_id: Id,
        size: TerminalSize,
        sink: TerminalSink,
        command: String,
        check: Option<RemoteEndCheck>,
    ) -> Result<TerminalId> {
        let run = remote::Run {
            command: Some(command),
            integrate: false,
            record_folder: None,
            check,
            login: false,
            needs: None,
        };
        remote::spawn(self, ctx, host_id, size, sink, run).await
    }

    /// Called with the host of every shell session opened from now on.
    pub fn on_connected(&self, notify: impl Fn(Id) + Send + Sync + 'static) {
        *lock(&self.on_connected) = Some(Arc::new(notify));
    }

    /// An open connection of a shell session on `host`, if there is one.
    pub fn connection(&self, host: Id) -> Option<Arc<SshClient>> {
        lock(&self.connections)
            .values()
            .find(|(on, client, shell)| *shell && *on == host && !client.is_closed())
            .map(|(_, client, _)| client.clone())
    }

    /// Any open connection of a terminal on `host`: a shell session's
    /// first, else one that runs a command there (a shell in a container).
    pub fn any_connection(&self, host: Id) -> Option<Arc<SshClient>> {
        self.connection(host).or_else(|| {
            lock(&self.connections)
                .values()
                .find(|(on, client, _)| *on == host && !client.is_closed())
                .map(|(_, client, _)| client.clone())
        })
    }

    /// The hosts with a shell session open.
    pub fn hosts_open(&self) -> Vec<Id> {
        let mut hosts: Vec<Id> = lock(&self.connections)
            .values()
            .filter(|(_, client, shell)| *shell && !client.is_closed())
            .map(|(host, _, _)| *host)
            .collect();
        hosts.sort();
        hosts.dedup();
        hosts
    }

    /// Whether sessions to `host` open the plain shell, without the hooks.
    fn plain_on(&self, host: Id) -> bool {
        lock(&self.plain_shell).contains(&host)
    }

    fn mark_plain(&self, host: Id) {
        lock(&self.plain_shell).insert(host);
    }

    /// `known`: the session is known to run the user's shell. Else it may
    /// run a command the server put in its place, which would run again
    /// for every command sent over the connection (its containers looked
    /// at, the host monitored): the connection is offered for those only
    /// once the session shows it runs Elti's ([`Self::known_shell`]).
    fn connected(
        &self,
        id: TerminalId,
        host: Id,
        client: Arc<SshClient>,
        shell: bool,
        known: bool,
    ) {
        lock(&self.connections).insert(id, (host, client, shell && known));
        if shell && known {
            self.announce(host);
        }
    }

    /// The session `id` on `host` showed it runs the user's shell.
    fn known_shell(&self, id: TerminalId, host: Id) {
        if let Some(connection) = lock(&self.connections).get_mut(&id) {
            connection.2 = true;
        }
        self.announce(host);
    }

    /// A shell session to `host` is open.
    fn announce(&self, host: Id) {
        let notify = lock(&self.on_connected).clone();
        if let Some(notify) = notify {
            notify(host);
        }
    }

    /// Starts the user's login shell on this machine, in `cwd`.
    pub fn open_local(
        self: &Arc<Self>,
        size: TerminalSize,
        cwd: Option<PathBuf>,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        #[cfg(not(target_os = "ios"))]
        {
            local::spawn(self, size, local::login_launch(cwd), sink, None)
        }
        #[cfg(target_os = "ios")]
        {
            let _ = (size, cwd, sink);
            Err(Error::Unsupported("a local terminal"))
        }
    }

    /// Starts what a profile runs ([`crate::environments::launch_for`]).
    pub fn open_launch(
        self: &Arc<Self>,
        size: TerminalSize,
        launch: crate::environments::Launch,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        self.open_launch_checked(size, launch, sink, None)
    }

    /// Starts what a profile runs, with `check` asked when it ends by
    /// itself ([`EndCheck`]).
    pub fn open_launch_checked(
        self: &Arc<Self>,
        size: TerminalSize,
        launch: crate::environments::Launch,
        sink: TerminalSink,
        check: Option<EndCheck>,
    ) -> Result<TerminalId> {
        #[cfg(not(target_os = "ios"))]
        {
            local::spawn(self, size, launch, sink, check)
        }
        #[cfg(target_os = "ios")]
        {
            let _ = (size, launch, sink, check);
            Err(Error::Unsupported("a local terminal"))
        }
    }

    pub fn write(&self, id: TerminalId, data: Vec<u8>) -> Result<()> {
        self.send(id, Command::Input(data))
    }

    pub fn send_break(&self, id: TerminalId) -> Result<()> {
        self.send(id, Command::Break)
    }

    fn received(&self, id: TerminalId, bytes: &[u8], sink: &TerminalSink) {
        self.record(id, |writer| writer.output(bytes));
        sink(TerminalEvent::Output(bytes.to_vec()));
    }
    fn ended(&self, id: TerminalId, result: Result<()>, sink: &TerminalSink) {
        self.forget(id);
        sink(TerminalEvent::Closed {
            exit_code: None,
            error: result.err().map(|e| e.describe()),
            without_status: true,
            signal: None,
        });
    }
    pub async fn open_plain(
        self: &Arc<Self>,
        host: &crate::model::Host,
        size: TerminalSize,
        sink: TerminalSink,
        folder: Option<PathBuf>,
    ) -> Result<TerminalId> {
        match &host.transport {
            crate::transport::Transport::Telnet => {
                telnet::open(self, &host.address, host.port, size, sink, folder).await
            }
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            crate::transport::Transport::Serial(settings) => {
                serial::open(
                    self,
                    host.address.clone(),
                    settings.clone(),
                    size,
                    sink,
                    folder,
                )
                .await
            }
            _ => Err(Error::coded(
                "transportUnavailable",
                "transport unavailable on this platform",
                [],
            )),
        }
    }
    fn register_plain(
        &self,
        folder: Option<PathBuf>,
        size: TerminalSize,
    ) -> Result<(TerminalId, mpsc::UnboundedReceiver<Command>)> {
        let (id, rx) = self.register();
        if let Some(folder) = folder
            && let Err(error) = self.start_recording(id, &folder, size, false)
        {
            self.forget(id);
            return Err(error);
        }
        Ok((id, rx))
    }
    pub fn resize(&self, id: TerminalId, size: TerminalSize) -> Result<()> {
        self.record(id, |w| w.resize(size));
        self.send(id, Command::Resize(size))
    }

    /// Asks a session to end. Closing one that is already gone is not an error.
    pub fn close(&self, id: TerminalId) {
        let _ = self.send(id, Command::Close);
    }

    /// How many sessions are open: shells on hosts and on this machine.
    pub fn count(&self) -> usize {
        self.lock().len()
    }

    /// Asks every session to end, as Close does one by one: a remote shell
    /// says goodbye to its server, a local one is ended.
    pub fn close_all(&self) {
        let senders: Vec<_> = self.lock().values().cloned().collect();
        for sender in senders {
            let _ = sender.send(Command::Close);
        }
    }

    /// Waits until no session is left, for at most `within`. True when none is.
    pub async fn wait_closed(&self, within: std::time::Duration) -> bool {
        let deadline = tokio::time::Instant::now() + within;
        while self.count() > 0 {
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        true
    }

    fn send(&self, id: TerminalId, command: Command) -> Result<()> {
        self.lock()
            .get(&id)
            .ok_or(Error::NotFound("terminal session"))?
            .send(command)
            .map_err(|_| Error::NotFound("terminal session"))
    }

    pub fn start_recording(
        &self,
        id: TerminalId,
        folder: &std::path::Path,
        size: TerminalSize,
        input: bool,
    ) -> Result<()> {
        let sessions = self.lock();
        if !sessions.contains_key(&id) {
            return Err(Error::NotFound("terminal session"));
        }
        lock(&self.recordings).insert(id, crate::recording::Writer::new(folder, size, input)?);
        Ok(())
    }
    pub fn stop_recording(&self, id: TerminalId) {
        lock(&self.recordings).remove(&id);
    }
    pub fn is_recording(&self, id: TerminalId) -> bool {
        lock(&self.recordings).contains_key(&id)
    }
    fn record(&self, id: TerminalId, f: impl FnOnce(&mut crate::recording::Writer) -> Result<()>) {
        let mut all = lock(&self.recordings);
        if let Some(w) = all.get_mut(&id)
            && let Err(e) = f(w)
        {
            log::warn!("recording stopped: {e}");
            all.remove(&id);
        }
    }
    /// Where command journals go when their session is not being
    /// recorded: Elti's own folder for them.
    pub fn set_journal_folder(&self, folder: PathBuf) {
        *lock(&self.journal_folder) = Some(folder);
    }

    /// Session `id` keeps a journal of its commands, marked by its hooks
    /// with `token`, on the host named `host`.
    fn start_journal(&self, id: TerminalId, token: &str, host: &str) {
        let folder = lock(&self.journal_folder).clone();
        lock(&self.journals).insert(id, crate::journal::Journal::new(token, host, folder));
    }

    /// The session's output, for its journal: the commands that started or
    /// ended in it.
    fn journal(&self, id: TerminalId, bytes: &[u8]) -> Vec<crate::journal::Entry> {
        let mut journals = lock(&self.journals);
        let Some(journal) = journals.get_mut(&id) else {
            return Vec::new();
        };
        let recording = || {
            lock(&self.recordings)
                .get(&id)
                .map(|writer| crate::journal::Recording {
                    journal_path: writer.journal_path(),
                    moment: writer.moment(),
                })
        };
        journal.feed(bytes, crate::model::now_ms(), recording)
    }

    /// The session is over: its journal ends, with a command still running.
    fn end_journal(&self, id: TerminalId) -> Option<crate::journal::Entry> {
        let mut journal = lock(&self.journals).remove(&id)?;
        journal.finish(crate::model::now_ms())
    }

    fn register(&self) -> (TerminalId, mpsc::UnboundedReceiver<Command>) {
        let id = TerminalId::new_v4();
        let (tx, rx) = mpsc::unbounded_channel();
        self.lock().insert(id, tx);
        (id, rx)
    }

    fn forget(&self, id: TerminalId) {
        self.lock().remove(&id);
        let _ = self.end_journal(id);
        self.stop_recording(id);
        lock(&self.connections).remove(&id);
    }

    fn lock(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<TerminalId, mpsc::UnboundedSender<Command>>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::*;

    #[tokio::test]
    async fn waiting_for_sessions_to_close_ends_at_its_deadline() {
        let manager = TerminalManager::default();
        assert!(
            manager.wait_closed(Duration::from_secs(5)).await,
            "none open"
        );

        // A session that never ends, as one whose server does not answer.
        let (id, mut commands) = manager.register();
        assert_eq!(manager.count(), 1);
        manager.close_all();
        assert!(matches!(commands.recv().await, Some(Command::Close)));
        let started = Instant::now();
        assert!(!manager.wait_closed(Duration::from_millis(100)).await);
        assert!(started.elapsed() < Duration::from_secs(1));

        // Once it is gone, the wait ends.
        manager.forget(id);
        assert!(manager.wait_closed(Duration::from_secs(5)).await);
        assert_eq!(manager.count(), 0);
    }
}
