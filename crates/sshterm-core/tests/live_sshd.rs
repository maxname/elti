//! End-to-end tests against a real OpenSSH server.
//!
//! Each test starts its own `sshd` as the current user on a random loopback
//! port, with a throwaway host key and a single authorized key, and removes it
//! afterwards. Where no `sshd` binary is installed the tests are skipped with
//! a message, or fail when `ELTI_REQUIRE_SSHD` is set (CI sets it).

#![cfg(unix)]

use std::io::Write;
use std::net::TcpListener as StdListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use sha2::{Digest, Sha256};
use sshterm_core::authorized_keys::{self, Installed};
use sshterm_core::exec::{self, Stream};
use sshterm_core::forward::ForwardStatus;
use sshterm_core::interaction::{
    AuthPrompt, AuthPromptKind, HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision,
    HostKeyRequest, Interaction, PromptReply,
};
use sshterm_core::known_hosts_import::{self, KnownHostPick, KnownHostState};
use sshterm_core::model::{
    EnvVar, ForwardInput, ForwardKind, HostInput, Id, KeyGenerate, KeyImport, KeyKind,
    ProfileInput, ProfileSource, SecretChange, now_ms,
};
use sshterm_core::sftp::{
    Collision, OnExisting, RemoteFiles, SftpManager, TransferProgress, TransferState,
};
use sshterm_core::ssh::progress::{Attempts, Outcome, ProgressEvent, Step, StepKind, StepState};
use sshterm_core::ssh::{Progress, SshClient};
use sshterm_core::terminal::{TerminalEvent, TerminalSink, TerminalSize};
use sshterm_core::vault::keystore::MemoryKeyStore;
use sshterm_core::vault::lock::LockEvent;
use sshterm_core::{Core, CoreConfig, Error};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::time::timeout;
use uuid::Uuid;

// Parameterised recipes and per-host step dependencies.
#[path = "live_sshd/recipes.rs"]
mod recipes;

#[path = "live_sshd/editor.rs"]
mod editor;

// Signing in with a password and the server's questions: sshd as root.
#[path = "live_sshd/password.rs"]
mod password;

// How a shell ends: with a code, or without one on a connection still up.
#[path = "live_sshd/shell_end.rs"]
mod shell_end;

// Containers on a saved host: this computer's Docker, over SSH.
#[path = "live_sshd/containers.rs"]
mod containers;

// Proxmox LXC on a saved host: a stand-in `pct` on the server's PATH.
#[path = "live_sshd/proxmox.rs"]
mod proxmox;

// What a terminal tells its tab: folder, branch and command over SSH with
// the shell's hooks, the program in the foreground on this computer.
#[path = "live_sshd/integration.rs"]
mod integration;
// Persistent sessions: tmux and screen through a dropped connection, Mosh.
#[path = "live_sshd/persistent.rs"]
mod persistent;

// The command journal: each command from the hooks of a real bash.
#[path = "live_sshd/journal.rs"]
mod journal;

// Sync through a Git repository on a host of the vault, over Elti's SSH.
#[path = "live_sshd/sync_git.rs"]
mod sync_git;

const SSHD: &str = "/usr/sbin/sshd";
const WAIT: Duration = Duration::from_secs(20);
const SIZE: TerminalSize = TerminalSize { cols: 80, rows: 24 };

/// Whether there is an sshd to test against. Without one the tests skip and
/// say so, or fail when `ELTI_REQUIRE_SSHD` is set (CI sets it).
fn sshd_available() -> bool {
    if Path::new(SSHD).exists() {
        return true;
    }
    let required = std::env::var_os("ELTI_REQUIRE_SSHD").is_some_and(|v| !v.is_empty() && v != "0");
    assert!(
        !required,
        "{SSHD} not found, and ELTI_REQUIRE_SSHD says these tests must not be skipped"
    );
    // `eprintln!` is captured for tests that pass; a direct write to stderr is
    // not, so the skip shows in `cargo test` output.
    let _ = writeln!(
        std::io::stderr(),
        "skipped: {SSHD} not found; install OpenSSH server, or set ELTI_REQUIRE_SSHD=1 to make this a failure"
    );
    false
}

/// A port for a server these tests start later (sshd, a forward), that no
/// other test, here or in another run going on at the same time, is handed,
/// and nothing listens on now.
///
/// It is not one from `bind(…:0)`: such a port is free again once the probe
/// lets go of it, and until the server binds it the kernel may hand the very
/// same port to any other `bind(…:0)` here (echo servers, relays, listeners
/// that never answer) or to an outgoing connection. Under load that happened:
/// sshd then refused to listen on it for a remote forward, or lost its own
/// port. These ports come from below the range the kernel hands out by
/// itself (Linux 32768–60999, macOS 49152–65535). Each run of the tests
/// takes a block of them for itself by holding its first port while it runs,
/// hands out each of the rest once, and skips any that another program holds.
///
/// The unit tests take blocks the same way in `src/test_ports.rs`, from the
/// same pool (they cannot share code: that module is test-only): a change to
/// the scheme here belongs there too. They open each port themselves and hold
/// it; here sshd has to be given a port it opens, so it is probed.
fn free_port() -> u16 {
    use std::sync::OnceLock;
    use std::sync::atomic::AtomicU16;
    const FIRST: u16 = 20_000;
    const BLOCK: u16 = 200;
    const BLOCKS: u16 = 60;
    static OURS: OnceLock<(u16, StdListener)> = OnceLock::new();
    static NEXT: AtomicU16 = AtomicU16::new(1);
    let (base, _held) = OURS.get_or_init(|| {
        (0..BLOCKS)
            .map(|block| FIRST + block * BLOCK)
            .find_map(|base| Some((base, StdListener::bind(("127.0.0.1", base)).ok()?)))
            .expect("every block of test ports is taken")
    });
    loop {
        let n = NEXT.fetch_add(1, Ordering::SeqCst);
        assert!(n < BLOCK, "this run used up its block of test ports");
        if StdListener::bind(("127.0.0.1", base + n)).is_ok() {
            return base + n;
        }
    }
}

/// Answers host key prompts and counts them; never has a password to offer.
struct Auto {
    accept: AtomicBool,
    /// With `accept`: trust for this connection only ("Connect Once").
    once: AtomicBool,
    host_key_prompts: AtomicUsize,
    /// Never answer a host key question, as a person who walked away.
    stall: AtomicBool,
    /// Host key questions given up on before they were answered.
    withdrawn: Arc<AtomicUsize>,
    /// What a changed host key is answered with: replace it, or disconnect.
    replace: AtomicBool,
    /// The questions about a changed host key, as they were asked.
    changed: std::sync::Mutex<Vec<HostKeyChangedRequest>>,
    /// What sign-in questions are answered with, in order; once none are
    /// left, they are cancelled.
    replies: std::sync::Mutex<std::collections::VecDeque<PromptReply>>,
    /// The sign-in questions, as they were asked.
    asked: std::sync::Mutex<Vec<AuthPrompt>>,
    /// How long a sign-in question takes to answer, in milliseconds.
    answer_after: AtomicU64,
}

/// Counts a question as withdrawn when its wait is dropped unanswered.
struct Withdrawn(Arc<AtomicUsize>);

impl Drop for Withdrawn {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

#[async_trait]
impl Interaction for Auto {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        self.host_key_prompts.fetch_add(1, Ordering::SeqCst);
        if self.stall.load(Ordering::SeqCst) {
            let _withdrawn = Withdrawn(self.withdrawn.clone());
            return std::future::pending().await;
        }
        match (
            self.accept.load(Ordering::SeqCst),
            self.once.load(Ordering::SeqCst),
        ) {
            (false, _) => HostKeyDecision::Reject,
            (true, true) => HostKeyDecision::Once,
            (true, false) => HostKeyDecision::Trust,
        }
    }

    async fn host_key_changed(&self, request: HostKeyChangedRequest) -> HostKeyChangedDecision {
        self.changed.lock().unwrap().push(request);
        if self.replace.load(Ordering::SeqCst) {
            HostKeyChangedDecision::Replace
        } else {
            HostKeyChangedDecision::Disconnect
        }
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        self.asked.lock().unwrap().push(prompt);
        let after = self.answer_after.load(Ordering::SeqCst);
        if after > 0 {
            tokio::time::sleep(Duration::from_millis(after)).await;
        }
        self.replies.lock().unwrap().pop_front()
    }
}

struct Env {
    core: Core,
    interaction: Arc<Auto>,
    host: Id,
    dir: PathBuf,
    port: u16,
    authorized_key: String,
    sshd: Child,
}

impl Env {
    /// `None` when there is no sshd to test against.
    async fn start() -> Option<Self> {
        if !sshd_available() {
            return None;
        }
        let dir = std::env::temp_dir().join(format!("sshterm-live-{}", Id::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let interaction = Arc::new(Auto {
            accept: AtomicBool::new(true),
            once: AtomicBool::new(false),
            host_key_prompts: AtomicUsize::new(0),
            stall: AtomicBool::new(false),
            withdrawn: Arc::default(),
            replace: AtomicBool::new(false),
            changed: std::sync::Mutex::default(),
            replies: std::sync::Mutex::default(),
            asked: std::sync::Mutex::default(),
            answer_after: AtomicU64::new(0),
        });
        let core = Core::new(CoreConfig {
            data_dir: dir.join("data"),
            keystore: Box::new(MemoryKeyStore::default()),
            interaction: interaction.clone(),
            on_forward_status: Arc::new(|_, _| {}),
        })
        .unwrap();

        let key = core.vault.generate_key("test".into()).unwrap();
        let (port, sshd) = start_sshd(&dir, &key.public_key).await;

        let host = core
            .vault
            .save_host(HostInput {
                id: None,
                label: "local".into(),
                address: "127.0.0.1".into(),
                port,
                username: std::env::var("USER").expect("USER is set"),
                password: SecretChange::Keep,
                key_id: Some(key.id),
                group_id: None,
                jump_host_id: None,
                tags: vec![],
                color: None,
                agent_access: false,
                forward_agent: None,
                agent_socket: None,
                containers_sudo: None,
                shell_integration: None,
                journal: None,
                monitor_off: None,
                transport: None,
                persistent_session: None,
            })
            .unwrap()
            .id;

        Some(Self {
            core,
            interaction,
            host,
            dir,
            port,
            authorized_key: key.public_key,
            sshd,
        })
    }

    fn prompts(&self) -> usize {
        self.interaction.host_key_prompts.load(Ordering::SeqCst)
    }

    /// Starts the server again with `extra` lines of configuration.
    async fn restart_with(&mut self, extra: &str) {
        let _ = self.sshd.kill();
        let _ = self.sshd.wait();
        self.sshd = spawn_sshd_with(&self.dir, self.port, &self.authorized_key, extra)
            .await
            .unwrap_or_else(|log| panic!("sshd did not start again:\n{log}"));
    }

    /// Replaces the server with one that has a different host key.
    async fn swap_host_key(&mut self) {
        let _ = self.sshd.kill();
        let _ = self.sshd.wait();
        std::fs::remove_file(self.dir.join("host_key")).unwrap();
        self.sshd = spawn_sshd(&self.dir, self.port, &self.authorized_key)
            .await
            .unwrap_or_else(|log| panic!("sshd did not start again:\n{log}"));
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        // A test that failed says what the server saw.
        if std::thread::panicking() {
            let log = std::fs::read_to_string(self.dir.join("sshd.log")).unwrap_or_default();
            let _ = writeln!(
                std::io::stderr(),
                "sshd.log of {}:\n{log}",
                self.dir.display()
            );
        }
        let _ = self.sshd.kill();
        let _ = self.sshd.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Starts sshd on a port of its own; returns the port and the server.
async fn start_sshd(dir: &Path, authorized_key: &str) -> (u16, Child) {
    // A port some other program took after `free_port` found it free is
    // given up for the next.
    for _ in 0..5 {
        let port = free_port();
        match spawn_sshd(dir, port, authorized_key).await {
            Ok(sshd) => return (port, sshd),
            Err(log) if log.contains("Address already in use") => continue,
            Err(log) => panic!("sshd did not start:\n{log}"),
        }
    }
    panic!("sshd found every port it was given taken");
}

/// Starts sshd on `port`; on failure, returns what it logged.
async fn spawn_sshd(dir: &Path, port: u16, authorized_key: &str) -> Result<Child, String> {
    spawn_sshd_with(dir, port, authorized_key, "").await
}

/// An sshd as `spawn_sshd` starts it, with `extra` lines of configuration.
async fn spawn_sshd_with(
    dir: &Path,
    port: u16,
    authorized_key: &str,
    extra: &str,
) -> Result<Child, String> {
    let host_key = dir.join("host_key");
    if !host_key.exists() {
        let status = Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-f"])
            .arg(&host_key)
            .status()
            .unwrap();
        assert!(status.success(), "ssh-keygen failed");
    }
    std::fs::write(dir.join("authorized_keys"), format!("{authorized_key}\n")).unwrap();

    let config = dir.join("sshd_config");
    std::fs::write(
        &config,
        format!(
            "Port {port}\n\
             ListenAddress 127.0.0.1\n\
             HostKey {host_key}\n\
             PidFile {pid}\n\
             AuthorizedKeysFile {keys}\n\
             StrictModes no\n\
             UsePAM no\n\
             PasswordAuthentication no\n\
             KbdInteractiveAuthentication no\n\
             AllowTcpForwarding yes\n\
             Subsystem sftp internal-sftp\n\
             {extra}",
            host_key = host_key.display(),
            pid = dir.join("sshd.pid").display(),
            keys = dir.join("authorized_keys").display(),
        ),
    )
    .unwrap();

    let _ = std::fs::remove_file(dir.join("sshd.pid"));
    let mut child = Command::new(SSHD)
        .arg("-D")
        .arg("-e")
        .arg("-f")
        .arg(&config)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::from(
            std::fs::File::create(dir.join("sshd.log")).unwrap(),
        ))
        .spawn()
        .unwrap();

    // Up once this sshd has the port: it writes its pid file only once it
    // listens, and one that cannot have the port exits without writing it.
    // What answers on the port must then greet as SSH.
    let log = || std::fs::read_to_string(dir.join("sshd.log")).unwrap_or_default();
    let pid_file = dir.join("sshd.pid");
    for _ in 0..200 {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("sshd exited ({status}):\n{}", log()));
        }
        let listening = std::fs::read_to_string(&pid_file)
            .is_ok_and(|pid| pid.trim() == child.id().to_string());
        if listening {
            let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let mut greeting = [0u8; 8];
            let read = timeout(WAIT, socket.read_exact(&mut greeting)).await;
            assert!(
                matches!(read, Ok(Ok(_))) && greeting.starts_with(b"SSH-2.0-"),
                "something other than this sshd answers on {port}: {:?}",
                String::from_utf8_lossy(&greeting)
            );
            return Ok(child);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(format!("sshd did not start:\n{}", log()))
}

fn collector() -> (TerminalSink, mpsc::UnboundedReceiver<TerminalEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let sink: TerminalSink = Arc::new(move |event| {
        let _ = tx.send(event);
    });
    (sink, rx)
}

/// Reads terminal output until `needle` shows up.
async fn expect_output(events: &mut mpsc::UnboundedReceiver<TerminalEvent>, needle: &str) {
    let mut seen = String::new();
    let found = timeout(WAIT, async {
        while let Some(event) = events.recv().await {
            match event {
                TerminalEvent::Output(bytes) => {
                    seen.push_str(&String::from_utf8_lossy(&bytes));
                    if seen.contains(needle) {
                        return true;
                    }
                }
                TerminalEvent::Closed { .. } => return false,
                TerminalEvent::Note(_)
                | TerminalEvent::Process { .. }
                | TerminalEvent::Journal(_) => {}
            }
        }
        false
    })
    .await;
    assert!(
        matches!(found, Ok(true)),
        "no {needle:?} in terminal output: {seen:?}"
    );
}

async fn expect_closed(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) -> (Option<u32>, Option<String>) {
    timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed {
                    exit_code, error, ..
                }) => {
                    return (exit_code, error.map(|e| e.message));
                }
                Some(
                    TerminalEvent::Output(_)
                    | TerminalEvent::Note(_)
                    | TerminalEvent::Process { .. }
                    | TerminalEvent::Journal(_),
                ) => {}
                None => panic!("terminal vanished without a Closed event"),
            }
        }
    })
    .await
    .expect("terminal did not close")
}

#[tokio::test(flavor = "multi_thread")]
async fn shell_runs_commands_resizes_and_reports_exit() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;

    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    assert_eq!(env.prompts(), 1, "an unknown host key must be confirmed");

    // The expansion only appears in the command's output, never in its echo.
    terminals
        .write(id, b"echo marker-$((40+2))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "marker-42").await;

    terminals
        .resize(
            id,
            TerminalSize {
                cols: 100,
                rows: 30,
            },
        )
        .unwrap();
    terminals.write(id, b"stty size\n".to_vec()).unwrap();
    expect_output(&mut events, "30 100").await;

    terminals.write(id, b"exit 7\n".to_vec()).unwrap();
    assert_eq!(expect_closed(&mut events).await, (Some(7), None));
    assert!(
        terminals.write(id, b"x".to_vec()).is_err(),
        "closed session still accepts input"
    );

    // The key is remembered: a second connection asks nothing.
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    assert_eq!(env.prompts(), 1);
    assert_eq!(env.core.vault.snapshot().known_hosts.len(), 1);
    assert!(
        env.core.vault.snapshot().hosts[0]
            .last_connected_at
            .is_some()
    );

    terminals.close(id);
    assert_eq!(expect_closed(&mut events).await, (None, None));
}

/// The panes of a split terminal: several shells on one host at once, each a
/// session of its own. What is typed in one never shows in another, and one
/// that is closed or left takes nothing else with it.
#[tokio::test(flavor = "multi_thread")]
async fn shells_side_by_side_on_one_host_keep_to_themselves() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;

    let (sink, mut first_events) = collector();
    let first = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    // Split: two more on the same host, opened together.
    let (sink, mut second_events) = collector();
    let (third_sink, mut third_events) = collector();
    let (second, third) = tokio::join!(
        terminals.open_ssh(&ctx, env.host, SIZE, sink, false),
        terminals.open_ssh(&ctx, env.host, SIZE, third_sink, false),
    );
    let (second, third) = (second.unwrap(), third.unwrap());
    assert_eq!(env.prompts(), 1, "the host key is asked about once");
    assert!(first != second && second != third && first != third);

    // The same keystrokes sent to two of them, as typing sent to several panes is.
    for id in [first, second] {
        terminals
            .write(id, b"echo pane-$$-$((6*7))\n".to_vec())
            .unwrap();
    }
    expect_output(&mut first_events, "-42").await;
    expect_output(&mut second_events, "-42").await;
    terminals
        .write(third, b"echo third-$((1+1))\n".to_vec())
        .unwrap();
    expect_output(&mut third_events, "third-2").await;

    // Leaving one shell ends that session alone.
    terminals.write(second, b"exit\n".to_vec()).unwrap();
    assert_eq!(expect_closed(&mut second_events).await, (Some(0), None));
    terminals
        .write(first, b"echo still-$((2+3))\n".to_vec())
        .unwrap();
    expect_output(&mut first_events, "still-5").await;

    // Closing one (its pane's close button) ends that session alone.
    terminals.close(first);
    assert_eq!(expect_closed(&mut first_events).await, (None, None));
    terminals
        .write(third, b"echo last-$((3+4))\n".to_vec())
        .unwrap();
    expect_output(&mut third_events, "last-7").await;
    assert!(terminals.write(first, b"x".to_vec()).is_err());

    terminals.close(third);
    assert_eq!(expect_closed(&mut third_events).await, (None, None));
}

#[tokio::test(flavor = "multi_thread")]
async fn host_key_must_be_accepted_and_a_changed_one_is_asked_about() {
    let Some(mut env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = env.core.terminals.clone();
    // What an open Known Hosts list is told: every change to the saved keys.
    let told = Arc::new(AtomicUsize::new(0));
    let counter = told.clone();
    env.core.vault.watch_known_hosts(move || {
        counter.fetch_add(1, Ordering::SeqCst);
    });
    let told = move || told.load(Ordering::SeqCst);

    env.interaction.accept.store(false, Ordering::SeqCst);
    let (sink, _events) = collector();
    let refused = terminals.open_ssh(&ctx, env.host, SIZE, sink, false).await;
    assert!(
        matches!(refused, Err(Error::HostKeyRejected { .. })),
        "{refused:?}"
    );
    assert!(env.core.vault.snapshot().known_hosts.is_empty());

    // Connect Once: in, but nothing written down, so the next time asks again.
    env.interaction.accept.store(true, Ordering::SeqCst);
    env.interaction.once.store(true, Ordering::SeqCst);
    let asked = env.prompts();
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals.close(id);
    expect_closed(&mut events).await;
    assert!(env.core.vault.snapshot().known_hosts.is_empty());
    assert_eq!(env.prompts(), asked + 1);
    assert_eq!(told(), 0, "a key refused or trusted once changes nothing");

    env.interaction.once.store(false, Ordering::SeqCst);
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals.close(id);
    expect_closed(&mut events).await;
    assert_eq!(
        env.prompts(),
        asked + 2,
        "a key trusted once is asked about again"
    );
    assert_eq!(env.core.vault.snapshot().known_hosts.len(), 1);

    let saved = env.core.vault.snapshot().known_hosts.remove(0);
    assert_eq!(saved.matched, 0, "the key was only just trusted");
    assert_eq!(told(), 1, "a key trusted");

    // The key changes. Disconnect: no connection, the saved key stays, and
    // the change is on record.
    env.swap_host_key().await;
    let prompts = env.prompts();
    let (sink, _events) = collector();
    let changed = terminals.open_ssh(&ctx, env.host, SIZE, sink, false).await;
    assert!(
        matches!(changed, Err(Error::HostKeyChanged { .. })),
        "{changed:?}"
    );
    assert_eq!(
        env.prompts(),
        prompts,
        "a changed key is not asked about as a new one"
    );
    let asked = env.interaction.changed.lock().unwrap().clone();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].known_host_id, saved.id);
    assert_eq!(asked[0].saved_fingerprint, saved.fingerprint);
    assert_eq!(asked[0].saved_at, saved.added_at);
    assert_eq!(asked[0].label, "local");
    assert_ne!(asked[0].offered_fingerprint, saved.fingerprint);
    let kept = env.core.vault.snapshot().known_hosts;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].fingerprint, saved.fingerprint);
    assert!(kept[0].changed_at.is_some());
    assert_eq!(told(), 2, "a key found changed");

    // Replace: the presented key takes the saved one's place and the
    // connection goes ahead; the next one finds it without asking.
    env.interaction.replace.store(true, Ordering::SeqCst);
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals.close(id);
    expect_closed(&mut events).await;
    let replaced = env.core.vault.snapshot().known_hosts;
    assert_eq!(replaced.len(), 1);
    assert_eq!(replaced[0].id, saved.id);
    assert_eq!(replaced[0].fingerprint, asked[0].offered_fingerprint);
    assert!(replaced[0].replaced_at.is_some());
    assert_eq!(replaced[0].changed_at, None);
    assert_eq!(told(), 4, "found changed again, then replaced");

    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals.close(id);
    expect_closed(&mut events).await;
    assert_eq!(env.interaction.changed.lock().unwrap().len(), 2);
    assert_eq!(env.prompts(), prompts);
    assert_eq!(env.core.vault.snapshot().known_hosts[0].matched, 1);
    assert_eq!(told(), 5, "a key checked");
}

#[tokio::test(flavor = "multi_thread")]
async fn connects_through_a_jump_host() {
    let Some(env) = Env::start().await else {
        return;
    };
    let target = env.core.vault.host(env.host).unwrap();
    let behind_jump = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "behind".into(),
            // "localhost" rather than 127.0.0.1, so the second hop is a
            // distinct known host and proves the handshake ran twice.
            address: "localhost".into(),
            port: target.port,
            username: target.username,
            password: SecretChange::Keep,
            key_id: target.key_id,
            group_id: None,
            jump_host_id: Some(env.host),
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id;

    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), behind_jump, SIZE, sink, false)
        .await
        .unwrap();
    assert_eq!(env.prompts(), 2, "both hops verify their host key");

    env.core
        .terminals
        .write(id, b"echo jumped-$((1+1))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "jumped-2").await;
    env.core.terminals.close(id);
    expect_closed(&mut events).await;
}

/// A progress that sends everything it reports down a channel.
fn watched(last: StepKind) -> (Arc<Progress>, mpsc::UnboundedReceiver<ProgressEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let progress = Progress::new(
        last,
        Arc::new(move |event| {
            let _ = tx.send(event);
        }),
    );
    (progress, rx)
}

/// The log codes reported so far, in order; the rest is left in the channel.
fn log_codes(events: &mut mpsc::UnboundedReceiver<ProgressEvent>) -> Vec<String> {
    let mut codes = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let ProgressEvent::Log { line } = event {
            codes.push(line.code);
        }
    }
    codes
}

fn kinds_and_states(steps: &[Step]) -> Vec<(StepKind, StepState)> {
    steps.iter().map(|s| (s.kind, s.state)).collect()
}

/// A host behind the test server, reached through it at `address:port`.
fn host_behind(env: &Env, label: &str, address: &str, port: u16) -> Id {
    let target = env.core.vault.host(env.host).unwrap();
    env.core
        .vault
        .save_host(HostInput {
            id: None,
            label: label.into(),
            address: address.into(),
            port,
            username: target.username,
            password: SecretChange::Keep,
            key_id: target.key_id,
            group_id: None,
            jump_host_id: Some(env.host),
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_every_step_through_a_jump_host_then_the_latency() {
    use StepKind::*;
    use StepState::*;
    let Some(env) = Env::start().await else {
        return;
    };
    let behind = host_behind(&env, "behind", "localhost", env.port);

    let (progress, mut events) = watched(Shell);
    let ctx = env.core.ssh().with_progress(progress.clone());
    let (sink, mut output) = collector();
    let id = progress
        .watch(env.core.terminals.open_ssh(&ctx, behind, SIZE, sink, false))
        .await
        .unwrap();

    let steps = progress.steps();
    assert_eq!(
        kinds_and_states(&steps),
        [
            (Reach, Done),
            (HostKey, Done),
            (SignIn, Done),
            (Reach, Done),
            (HostKey, Done),
            (SignIn, Done),
            (Shell, Done),
        ]
    );
    assert_eq!(steps[0].host, "local");
    assert!(!steps[0].target && steps[3].target);
    assert_eq!(steps[3].via.as_deref(), Some("local"));
    assert!(steps[0].ms.is_some() && steps[3].ms.is_some());
    assert_eq!(steps[1].outcome, Some(Outcome::Trusted));
    assert_eq!(
        steps[2].outcome,
        Some(Outcome::Key {
            name: "test".into()
        })
    );
    assert_eq!(
        log_codes(&mut events),
        [
            "connecting",
            "hostKeyNew",
            "hostKeyTrusted",
            "signedInKey",
            "connectingVia",
            "hostKeyNew",
            "hostKeyTrusted",
            "signedInKey",
            "openingShell",
            "ready",
        ]
    );

    // Once the shell is up, the server's answers to keep-alives are timed.
    let latency = timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(ProgressEvent::Latency { ms }) => return ms,
                Some(_) => {}
                None => panic!("the progress went away"),
            }
        }
    })
    .await
    .expect("no latency reported");
    assert!(latency < WAIT.as_millis() as u64);

    // A second time the keys are known.
    env.core.terminals.close(id);
    expect_closed(&mut output).await;
    let (progress, mut events) = watched(Shell);
    let ctx = env.core.ssh().with_progress(progress.clone());
    let (sink, mut output) = collector();
    let id = progress
        .watch(env.core.terminals.open_ssh(&ctx, behind, SIZE, sink, false))
        .await
        .unwrap();
    assert_eq!(progress.steps()[4].outcome, Some(Outcome::Matched));
    assert!(log_codes(&mut events).contains(&"hostKeyMatches".to_string()));
    env.core.terminals.close(id);
    expect_closed(&mut output).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_the_step_a_connection_stopped_at() {
    use StepKind::*;
    use StepState::*;
    let Some(env) = Env::start().await else {
        return;
    };

    // Behind the jump host nothing listens: the fourth step fails, and the
    // three before it are done.
    let nowhere = host_behind(&env, "nowhere", "127.0.0.1", free_port());
    let (progress, mut events) = watched(Shell);
    let ctx = env.core.ssh().with_progress(progress.clone());
    let (sink, _output) = collector();
    let failed = progress
        .watch(
            env.core
                .terminals
                .open_ssh(&ctx, nowhere, SIZE, sink, false),
        )
        .await;
    assert!(failed.is_err());
    let steps = progress.steps();
    assert_eq!(
        kinds_and_states(&steps),
        [
            (Reach, Done),
            (HostKey, Done),
            (SignIn, Done),
            (Reach, Failed),
            (HostKey, Pending),
            (SignIn, Pending),
            (Shell, Pending),
        ]
    );
    // The jump host's reason has a code of its own ("refused"); the
    // library's words stay beside it for the log.
    let error = steps[3].error.as_ref().unwrap();
    assert_eq!(error.code, "ssh.channelRefused");
    assert!(error.message.contains("ConnectFailed"), "{}", error.message);
    assert_eq!(log_codes(&mut events).last().unwrap(), "failed");

    // Straight to a port nobody listens on: the first step.
    let closed = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "closed".into(),
            address: "127.0.0.1".into(),
            port: free_port(),
            username: "nobody".into(),
            password: SecretChange::Keep,
            key_id: None,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id;
    let (progress, _events) = watched(Files);
    let ctx = env.core.ssh().with_progress(progress.clone());
    assert!(
        progress
            .watch(env.core.sftp.open(&ctx, closed))
            .await
            .is_err()
    );
    let steps = progress.steps();
    assert_eq!(steps[0].state, Failed);
    assert_eq!(
        steps[0].error.as_ref().unwrap().code,
        "io.connectionRefused"
    );
    assert_eq!(steps.last().unwrap().kind, Files);

    // A host key turned down stops at the second step, before signing in.
    // The server's key under 127.0.0.1 is trusted by now; under "localhost"
    // it is new.
    let mut fresh = env.core.vault.host(env.host).unwrap();
    fresh.address = "localhost".into();
    let fresh = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "fresh".into(),
            address: fresh.address,
            port: fresh.port,
            username: fresh.username,
            password: SecretChange::Keep,
            key_id: fresh.key_id,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id;
    env.interaction.accept.store(false, Ordering::SeqCst);
    let (progress, _events) = watched(Shell);
    let ctx = env.core.ssh().with_progress(progress.clone());
    let (sink, _output) = collector();
    let refused = progress
        .watch(env.core.terminals.open_ssh(&ctx, fresh, SIZE, sink, false))
        .await;
    assert!(
        matches!(refused, Err(Error::HostKeyRejected { .. })),
        "{refused:?}"
    );
    let steps = progress.steps();
    assert_eq!(
        kinds_and_states(&steps),
        [
            (Reach, Done),
            (HostKey, Failed),
            (SignIn, Pending),
            (Shell, Pending)
        ]
    );
    assert_eq!(steps[1].error.as_ref().unwrap().code, "hostKeyRejected");
}

/// A host in the vault at 127.0.0.1:`port`, signing in with the test key.
fn local_host(env: &Env, label: &str, port: u16) -> Id {
    let target = env.core.vault.host(env.host).unwrap();
    env.core
        .vault
        .save_host(HostInput {
            id: None,
            label: label.into(),
            address: "127.0.0.1".into(),
            port,
            username: target.username,
            password: SecretChange::Keep,
            key_id: target.key_id,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id
}

/// Starts opening a terminal on `host` as the app does, under `id` in
/// `attempts`; returns its progress and the running attempt.
fn open_cancellable(
    env: &Env,
    attempts: &Arc<Attempts>,
    host: Id,
) -> (
    Arc<Progress>,
    tokio::task::JoinHandle<Result<sshterm_core::terminal::TerminalId, Error>>,
    Uuid,
) {
    let (progress, _events) = watched(StepKind::Shell);
    let id = Uuid::new_v4();
    let ctx = env.core.ssh().with_progress(progress.clone());
    let terminals = env.core.terminals.clone();
    let (sink, _output) = collector();
    let attempt = {
        let progress = progress.clone();
        let attempts = attempts.clone();
        tokio::spawn(async move {
            let _guard = attempts.begin(id, &progress);
            progress
                .watch(terminals.open_ssh(&ctx, host, SIZE, sink, false))
                .await
        })
    };
    (progress, attempt, id)
}

/// Cancels attempt `id` and checks that it ends within a second, cancelled.
async fn cancel_and_expect_the_end(
    attempts: &Arc<Attempts>,
    id: Uuid,
    attempt: tokio::task::JoinHandle<Result<sshterm_core::terminal::TerminalId, Error>>,
) {
    let started = Instant::now();
    attempts.cancel(id);
    let ended = timeout(Duration::from_secs(1), attempt)
        .await
        .expect("the attempt did not end within a second of Cancel")
        .unwrap();
    assert!(matches!(ended, Err(Error::Cancelled)), "{ended:?}");
    assert!(started.elapsed() < Duration::from_secs(1));
    assert_eq!(attempts.running(), 0, "the attempt is still registered");
}

/// Waits for the far end of an accepted socket to be closed by us.
async fn expect_closed_by_us(socket: &mut TcpStream) {
    let mut buf = [0u8; 4096];
    timeout(Duration::from_secs(1), async {
        loop {
            match socket.read(&mut buf).await {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
        }
    })
    .await
    .expect("the socket was left open after Cancel");
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_stops_an_attempt_to_a_host_that_never_answers() {
    let Some(env) = Env::start().await else {
        return;
    };
    let attempts = Arc::new(Attempts::default());

    // A host that takes the connection and never says a word.
    let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = local_host(&env, "silent", silent.local_addr().unwrap().port());
    let (progress, attempt, id) = open_cancellable(&env, &attempts, host);
    let (mut socket, _) = timeout(WAIT, silent.accept()).await.unwrap().unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    cancel_and_expect_the_end(&attempts, id, attempt).await;
    expect_closed_by_us(&mut socket).await;
    let step = progress
        .steps()
        .into_iter()
        .find(|s| s.state == StepState::Failed)
        .unwrap();
    assert_eq!(step.kind, StepKind::HostKey);
    assert_eq!(step.error.unwrap().code, "cancelled");

    // One that greets like SSH and then stalls in the key exchange: that part
    // runs in a task of its own, which must stop as well.
    let stalling = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = local_host(&env, "stalling", stalling.local_addr().unwrap().port());
    let (_progress, attempt, id) = open_cancellable(&env, &attempts, host);
    let (mut socket, _) = timeout(WAIT, stalling.accept()).await.unwrap().unwrap();
    socket.write_all(b"SSH-2.0-Stall\r\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    cancel_and_expect_the_end(&attempts, id, attempt).await;
    expect_closed_by_us(&mut socket).await;

    // A cancel that overtakes its attempt still stops it.
    let late = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = local_host(&env, "late", late.local_addr().unwrap().port());
    let early = Uuid::new_v4();
    attempts.cancel(early);
    let (progress, _events) = watched(StepKind::Shell);
    let ctx = env.core.ssh().with_progress(progress.clone());
    let (sink, _output) = collector();
    let _guard = attempts.begin(early, &progress);
    let ended = timeout(
        Duration::from_secs(1),
        progress.watch(env.core.terminals.open_ssh(&ctx, host, SIZE, sink, false)),
    )
    .await
    .expect("an attempt cancelled in advance ran");
    assert!(matches!(ended, Err(Error::Cancelled)), "{ended:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_withdraws_a_host_key_question_nobody_answers() {
    let Some(env) = Env::start().await else {
        return;
    };
    let attempts = Arc::new(Attempts::default());
    env.interaction.stall.store(true, Ordering::SeqCst);

    let (progress, attempt, id) = open_cancellable(&env, &attempts, env.host);
    timeout(WAIT, async {
        while env.prompts() == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the host key was never asked about");
    cancel_and_expect_the_end(&attempts, id, attempt).await;

    // The question was given up on (its sheet closes), nothing was trusted,
    // and the connection is gone: the same host, asked again, is a new attempt.
    timeout(Duration::from_secs(1), async {
        while env.interaction.withdrawn.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the host key question was left waiting");
    assert!(env.core.vault.snapshot().known_hosts.is_empty());
    assert_eq!(
        progress
            .steps()
            .iter()
            .find(|s| s.state == StepState::Failed)
            .map(|s| s.kind),
        Some(StepKind::HostKey)
    );

    env.interaction.stall.store(false, Ordering::SeqCst);
    let (sink, mut output) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, false)
        .await
        .unwrap();
    env.core.terminals.close(id);
    expect_closed(&mut output).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn refusals_carry_codes_the_app_has_words_for() {
    let Some(env) = Env::start().await else {
        return;
    };

    // A key the server does not know: the sign-in is refused by name, so the
    // app can say so and offer Edit Host….
    let stranger = env.core.vault.generate_key("stranger".into()).unwrap();
    let refused = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "stranger".into(),
            address: "127.0.0.1".into(),
            port: env.port,
            username: std::env::var("USER").expect("USER is set"),
            password: SecretChange::Keep,
            key_id: Some(stranger.id),
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id;
    let (sink, _output) = collector();
    let mut ctx = env.core.ssh();
    ctx.settings.use_agent = false;
    let error = env
        .core
        .terminals
        .open_ssh(&ctx, refused, SIZE, sink, false)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(error.code, "authFailed", "{error:?}");
    assert_eq!(error.args["host"], "127.0.0.1");

    // Files the server turns down: the reason is coded, not the server's words.
    let opened = env.core.sftp.open(&env.core.ssh(), env.host).await.unwrap();
    let missing = env.dir.join("not-there").to_string_lossy().into_owned();
    let error = env
        .core
        .sftp
        .list(opened.id, &missing)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(error.code, "sftp.noSuchFile", "{error:?}");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let shut = env.dir.join("shut");
        std::fs::create_dir_all(&shut).unwrap();
        std::fs::set_permissions(&shut, std::fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads any folder: then there is no refusal to see.
        if std::fs::read_dir(&shut).is_err() {
            let error = env
                .core
                .sftp
                .list(opened.id, &shut.to_string_lossy())
                .await
                .unwrap_err()
                .describe();
            assert_eq!(error.code, "sftp.permissionDenied", "{error:?}");
        }
        std::fs::set_permissions(&shut, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn opening_files_reports_its_steps() {
    let Some(env) = Env::start().await else {
        return;
    };
    let (progress, mut events) = watched(StepKind::Files);
    let ctx = env.core.ssh().with_progress(progress.clone());
    let opened = progress
        .watch(env.core.sftp.open(&ctx, env.host))
        .await
        .unwrap();
    assert!(progress.steps().iter().all(|s| s.state == StepState::Done));
    assert_eq!(progress.steps().last().unwrap().kind, StepKind::Files);
    let codes = log_codes(&mut events);
    assert_eq!(&codes[codes.len() - 2..], ["openingFiles", "ready"]);
    env.core.sftp.close(opened.id).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_transfers_trees_and_manages_files() {
    let Some(env) = Env::start().await else {
        return;
    };
    let sftp = &env.core.sftp;
    let opened = sftp.open(&env.core.ssh(), env.host).await.unwrap();
    assert!(opened.home.starts_with('/'), "home is {:?}", opened.home);
    let session = opened.id;

    // local/tree/{a.txt, sub/b.bin}; the server side is this machine too.
    let tree = env.dir.join("local/tree");
    std::fs::create_dir_all(tree.join("sub")).unwrap();
    std::fs::write(tree.join("a.txt"), b"hello").unwrap();
    let big: Vec<u8> = (0..1_500_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(tree.join("sub/b.bin"), &big).unwrap();
    let remote = env.dir.join("remote");
    std::fs::create_dir_all(&remote).unwrap();
    let remote_dir = remote.to_string_lossy().into_owned();

    let (progress, mut reports) = mpsc::unbounded_channel::<TransferProgress>();
    let sink = Arc::new(move |p: TransferProgress| {
        let _ = progress.send(p);
    });

    sftp.upload(
        session,
        Id::new_v4(),
        tree.clone(),
        remote_dir.clone(),
        None,
        sink.clone(),
    )
    .await
    .unwrap();
    let mut last = None;
    while let Ok(report) = reports.try_recv() {
        last = Some(report);
    }
    let last = last.expect("no progress reported");
    assert_eq!(last.state, TransferState::Done);
    assert_eq!((last.transferred, last.total), (1_500_005, 1_500_005));
    assert_eq!(std::fs::read(remote.join("tree/sub/b.bin")).unwrap(), big);

    let listing = sftp
        .list(session, &format!("{remote_dir}/tree"))
        .await
        .unwrap();
    let names: Vec<_> = listing.iter().map(|e| (e.name.as_str(), e.size)).collect();
    assert_eq!(
        names,
        [("sub", listing[0].size), ("a.txt", 5)],
        "directories come first"
    );

    let out = env.dir.join("out");
    std::fs::create_dir_all(&out).unwrap();
    sftp.download(
        session,
        Id::new_v4(),
        format!("{remote_dir}/tree"),
        out.clone(),
        None,
        sink.clone(),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(out.join("tree/a.txt")).unwrap(), b"hello");
    assert_eq!(std::fs::read(out.join("tree/sub/b.bin")).unwrap(), big);

    sftp.create_dir(session, &format!("{remote_dir}/made"))
        .await
        .unwrap();
    sftp.rename(
        session,
        &format!("{remote_dir}/tree/a.txt"),
        &format!("{remote_dir}/made/c.txt"),
    )
    .await
    .unwrap();
    assert!(remote.join("made/c.txt").is_file());

    // Permissions: the nine bits change, set-user-id stays.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = remote.join("made/c.txt");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o4755)).unwrap();
        sftp.set_permissions(session, &format!("{remote_dir}/made/c.txt"), 0o640)
            .await
            .unwrap();
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode, 0o4640, "{mode:o}");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    }

    sftp.remove(session, &format!("{remote_dir}/tree"))
        .await
        .unwrap();
    assert!(
        !remote.join("tree").exists(),
        "recursive remove left files behind"
    );
    sftp.remove(session, &format!("{remote_dir}/made/c.txt"))
        .await
        .unwrap();
    assert!(!remote.join("made/c.txt").exists());

    // A cancelled transfer stops and says so.
    let cancelled = Id::new_v4();
    sftp.cancel(cancelled); // unknown id: no effect
    let flagging = sftp.clone();
    let cancel_sink = Arc::new(move |p: TransferProgress| {
        if p.state == TransferState::Running {
            flagging.cancel(p.id);
        }
    });
    let result = sftp
        .upload(
            session,
            cancelled,
            tree.join("sub/b.bin"),
            remote_dir.clone(),
            None,
            cancel_sink,
        )
        .await;
    assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");

    sftp.close(session).await;
    assert!(sftp.list(session, &remote_dir).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_keeps_both_copies_and_reports_free_space() {
    let Some(env) = Env::start().await else {
        return;
    };
    let sftp = &env.core.sftp;
    let session = sftp.open(&env.core.ssh(), env.host).await.unwrap().id;

    let local = env.dir.join("keep/local");
    let remote = env.dir.join("keep/remote");
    std::fs::create_dir_all(local.join("assets")).unwrap();
    std::fs::create_dir_all(remote.join("assets")).unwrap();
    let remote_dir = remote.to_string_lossy().into_owned();
    std::fs::write(local.join("config.toml"), b"new").unwrap();
    std::fs::write(local.join("assets/app.js"), b"js").unwrap();
    std::fs::write(local.join("notes.txt"), b"notes").unwrap();
    std::fs::write(remote.join("config.toml"), b"old").unwrap();
    std::fs::write(remote.join("config 2.toml"), b"older").unwrap();
    std::fs::write(remote.join("assets/app.js"), b"old js").unwrap();
    std::fs::write(remote.join("notes.txt"), b"old notes").unwrap();
    // A `.part` another transfer left takes its name as well.
    std::fs::write(remote.join("notes 2.txt.part"), b"half").unwrap();

    let (progress, mut reports) = mpsc::unbounded_channel::<TransferProgress>();
    let sink = Arc::new(move |p: TransferProgress| {
        let _ = progress.send(p);
    });
    let upload = |name: &str, on_existing| {
        sftp.upload_with(
            session,
            Id::new_v4(),
            local.join(name),
            remote_dir.clone(),
            None,
            on_existing,
            sink.clone(),
        )
    };

    // Keep Both takes the first free name and leaves everything else as it was.
    upload("config.toml", OnExisting::KeepBoth).await.unwrap();
    let last = last_report(&mut reports);
    assert_eq!(last.state, TransferState::Done);
    assert_eq!(last.saved_as.as_deref(), Some("config 3.toml"));
    assert_eq!(std::fs::read(remote.join("config 3.toml")).unwrap(), b"new");
    assert_eq!(std::fs::read(remote.join("config.toml")).unwrap(), b"old");
    assert_eq!(
        std::fs::read(remote.join("config 2.toml")).unwrap(),
        b"older"
    );

    upload("notes.txt", OnExisting::KeepBoth).await.unwrap();
    assert_eq!(
        last_report(&mut reports).saved_as.as_deref(),
        Some("notes 3.txt")
    );
    assert_eq!(
        std::fs::read(remote.join("notes 2.txt.part")).unwrap(),
        b"half"
    );
    assert_eq!(
        std::fs::read(remote.join("notes.txt")).unwrap(),
        b"old notes"
    );

    // A folder goes in whole under a new name; its numbering ignores dots.
    upload("assets", OnExisting::KeepBoth).await.unwrap();
    assert_eq!(
        std::fs::read(remote.join("assets 2/app.js")).unwrap(),
        b"js"
    );
    assert_eq!(
        std::fs::read(remote.join("assets/app.js")).unwrap(),
        b"old js"
    );

    // A free name is the source's own: nothing is renamed for nothing.
    std::fs::write(local.join("fresh.txt"), b"fresh").unwrap();
    upload("fresh.txt", OnExisting::KeepBoth).await.unwrap();
    assert_eq!(last_report(&mut reports).saved_as, None);
    assert!(remote.join("fresh.txt").is_file());

    // Replace writes over the file, as before.
    upload("config.toml", OnExisting::Replace).await.unwrap();
    assert_eq!(last_report(&mut reports).saved_as, None);
    assert_eq!(std::fs::read(remote.join("config.toml")).unwrap(), b"new");

    // Downloads keep both the same way.
    let out = env.dir.join("keep/out");
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(out.join("config 2.toml"), b"mine").unwrap();
    std::fs::write(out.join("config.toml"), b"mine too").unwrap();
    sftp.download_with(
        session,
        Id::new_v4(),
        format!("{remote_dir}/config 2.toml"),
        out.clone(),
        None,
        OnExisting::KeepBoth,
        sink.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        last_report(&mut reports).saved_as.as_deref(),
        Some("config 2 2.toml")
    );
    assert_eq!(
        std::fs::read(out.join("config 2 2.toml")).unwrap(),
        b"older"
    );
    assert_eq!(std::fs::read(out.join("config 2.toml")).unwrap(), b"mine");

    // Another attempt at a stopped transfer that kept both goes on under the
    // name the first attempt picked, though its `.part` now takes it.
    let big = noise(300_000, 7);
    std::fs::write(local.join("big.bin"), &big).unwrap();
    std::fs::write(remote.join("big.bin"), b"there first").unwrap();
    let stopped = Id::new_v4();
    let flagging = sftp.clone();
    let cancel_sink = Arc::new(move |p: TransferProgress| {
        if p.state == TransferState::Running {
            flagging.cancel(p.id);
        }
    });
    let result = sftp
        .upload_with(
            session,
            stopped,
            local.join("big.bin"),
            remote_dir.clone(),
            None,
            OnExisting::KeepBoth,
            cancel_sink,
        )
        .await;
    assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
    assert!(remote.join("big 2.bin.part").exists());
    sftp.upload_with(
        session,
        Id::new_v4(),
        local.join("big.bin"),
        remote_dir.clone(),
        Some(stopped),
        OnExisting::KeepBoth,
        sink.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        last_report(&mut reports).saved_as.as_deref(),
        Some("big 2.bin")
    );
    assert_eq!(std::fs::read(remote.join("big 2.bin")).unwrap(), big);
    assert_eq!(
        std::fs::read(remote.join("big.bin")).unwrap(),
        b"there first"
    );
    assert!(!remote.join("big 2.bin.part").exists());
    assert!(!remote.join("big 3.bin").exists());

    // When a file takes the name the first attempt picked, the next one
    // picks another, and the `.part` of the old name goes.
    let stopped = Id::new_v4();
    std::fs::write(local.join("data.bin"), &big).unwrap();
    std::fs::write(remote.join("data.bin"), b"there first").unwrap();
    let flagging = sftp.clone();
    let cancel_sink = Arc::new(move |p: TransferProgress| {
        if p.state == TransferState::Running {
            flagging.cancel(p.id);
        }
    });
    let result = sftp
        .upload_with(
            session,
            stopped,
            local.join("data.bin"),
            remote_dir.clone(),
            None,
            OnExisting::KeepBoth,
            cancel_sink,
        )
        .await;
    assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
    assert!(remote.join("data 2.bin.part").exists());
    std::fs::write(remote.join("data 2.bin"), b"someone else").unwrap();
    sftp.upload_with(
        session,
        Id::new_v4(),
        local.join("data.bin"),
        remote_dir.clone(),
        Some(stopped),
        OnExisting::KeepBoth,
        sink.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        last_report(&mut reports).saved_as.as_deref(),
        Some("data 3.bin")
    );
    assert_eq!(std::fs::read(remote.join("data 3.bin")).unwrap(), big);
    assert_eq!(
        std::fs::read(remote.join("data 2.bin")).unwrap(),
        b"someone else"
    );
    assert!(
        !remote.join("data 2.bin.part").exists(),
        "the old .part stays"
    );

    // A folder kept as a copy is its own: another attempt copies a file in it
    // again when its source changed, over what the first attempt put there.
    let site = local.join("site");
    std::fs::create_dir_all(&site).unwrap();
    std::fs::create_dir_all(remote.join("site")).unwrap();
    std::fs::write(site.join("a.txt"), b"a1").unwrap();
    std::fs::write(site.join("b.txt"), b"b1").unwrap();
    let stopped = Id::new_v4();
    let flagging = sftp.clone();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let names = seen.clone();
    let second_file_sink = Arc::new(move |p: TransferProgress| {
        let mut names = names.lock().unwrap();
        if p.state == TransferState::Running && names.last() != Some(&p.current) {
            names.push(p.current.clone());
            if names.len() == 2 {
                flagging.cancel(p.id);
            }
        }
    });
    let result = sftp
        .upload_with(
            session,
            stopped,
            site.clone(),
            remote_dir.clone(),
            None,
            OnExisting::KeepBoth,
            second_file_sink,
        )
        .await;
    assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
    let first = seen.lock().unwrap()[0].clone();
    assert!(remote.join("site 2").join(&first).is_file());
    std::thread::sleep(Duration::from_millis(1100));
    std::fs::write(site.join("a.txt"), b"a2, longer").unwrap();
    std::fs::write(site.join("b.txt"), b"b2, longer").unwrap();
    sftp.upload_with(
        session,
        Id::new_v4(),
        site.clone(),
        remote_dir.clone(),
        Some(stopped),
        OnExisting::KeepBoth,
        sink.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read(remote.join("site 2/a.txt")).unwrap(),
        b"a2, longer"
    );
    assert_eq!(
        std::fs::read(remote.join("site 2/b.txt")).unwrap(),
        b"b2, longer"
    );
    assert!(!remote.join("site 3").exists());

    // OpenSSH answers statvfs@openssh.com; a path it cannot look at has no answer.
    let free = sftp.available_space(session, &remote_dir).await.unwrap();
    assert!(free.is_some_and(|bytes| bytes > 0), "{free:?}");
    let missing = sftp
        .available_space(session, &format!("{remote_dir}/no such folder"))
        .await
        .unwrap();
    assert_eq!(missing, None);

    sftp.close(session).await;
    assert!(sftp.available_space(session, &remote_dir).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_downloads_settle_files_that_land_on_one_name() {
    let Some(env) = Env::start().await else {
        return;
    };
    let sftp = &env.core.sftp;
    let session = sftp.open(&env.core.ssh(), env.host).await.unwrap().id;

    // A server that tells case apart holds README and Readme side by side.
    let docs = env.dir.join("batch/remote/docs");
    std::fs::create_dir_all(&docs).unwrap();
    std::fs::write(docs.join("README"), b"upper").unwrap();
    std::fs::write(docs.join("Readme"), b"mixed").unwrap();
    std::fs::write(docs.join("notes"), b"notes").unwrap();
    let remote = docs.to_string_lossy().into_owned();

    // This disk tells them apart too: nothing to ask, and the folder is not written to.
    let out = env.dir.join("batch/out");
    std::fs::create_dir_all(&out).unwrap();
    let found = sftp
        .download_clashes(session, std::slice::from_ref(&remote), &out)
        .await
        .unwrap();
    assert!(found.is_empty(), "{found:?}");
    assert_eq!(std::fs::read_dir(&out).unwrap().count(), 0);

    let (progress, mut reports) = mpsc::unbounded_channel::<TransferProgress>();
    let sink = Arc::new(move |p: TransferProgress| {
        let _ = progress.send(p);
    });
    let settled = |path: &str, collision| {
        std::collections::HashMap::from([(format!("{remote}/{path}"), collision)])
    };

    // What was decided reaches the copy: a file left out, a file kept under a new name.
    let skip_dir = env.dir.join("batch/skip");
    std::fs::create_dir_all(&skip_dir).unwrap();
    sftp.download_settled(
        session,
        Id::new_v4(),
        remote.clone(),
        skip_dir.clone(),
        None,
        OnExisting::Replace,
        settled("Readme", Collision::Skip),
        sink.clone(),
    )
    .await
    .unwrap();
    let last = last_report(&mut reports);
    assert_eq!(
        (last.transferred, last.total),
        (10, 10),
        "the skipped file is not counted"
    );
    assert!(skip_dir.join("docs/README").is_file());
    assert!(!skip_dir.join("docs/Readme").exists());

    let keep_dir = env.dir.join("batch/keep");
    std::fs::create_dir_all(&keep_dir).unwrap();
    sftp.download_settled(
        session,
        Id::new_v4(),
        remote.clone(),
        keep_dir.clone(),
        None,
        OnExisting::Replace,
        settled("Readme", Collision::KeepBoth),
        sink.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read(keep_dir.join("docs/README")).unwrap(),
        b"upper"
    );
    assert_eq!(
        std::fs::read(keep_dir.join("docs/Readme 2")).unwrap(),
        b"mixed"
    );
    assert!(!keep_dir.join("docs/Readme").exists());

    sftp.close(session).await;
}

/// A TCP relay in front of `sshd` that drops every connection through it
/// once a set number of bytes has gone one way, as a network that goes away
/// in the middle of a transfer would. It also counts what crosses it.
///
/// It can also let an exact number of bytes through one way and then hold
/// the connections ([`Relay::stall_after`]) until told to drop them
/// ([`Relay::drop_stalled`]): what reaches the other side before the drop
/// is then exactly what crossed, however fast either side runs.
struct Relay {
    port: u16,
    /// Bytes relayed so far: client to server, and back.
    up: Arc<AtomicU64>,
    down: Arc<AtomicU64>,
    /// The total of `up` at which connections are dropped.
    cut_up: Arc<AtomicU64>,
    /// Totals of `up` and `down` past which nothing is passed on.
    stall_up: Arc<AtomicU64>,
    stall_down: Arc<AtomicU64>,
    /// Raised to drop the stalled connections.
    drops: Arc<tokio::sync::watch::Sender<u64>>,
    /// What `drops` was when the stall was set: a stall waits for more.
    armed: Arc<AtomicU64>,
}

/// One way through the relay.
#[derive(Clone, Copy)]
enum Way {
    /// Client to server: uploads.
    Up,
    /// Server to client: downloads.
    Down,
}

impl Relay {
    async fn start(target: u16) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay = Self {
            port: listener.local_addr().unwrap().port(),
            up: Arc::default(),
            down: Arc::default(),
            cut_up: Arc::new(AtomicU64::new(u64::MAX)),
            stall_up: Arc::new(AtomicU64::new(u64::MAX)),
            stall_down: Arc::new(AtomicU64::new(u64::MAX)),
            drops: Arc::new(tokio::sync::watch::channel(0).0),
            armed: Arc::default(),
        };
        let up = Limits {
            count: relay.up.clone(),
            cut: relay.cut_up.clone(),
            stall: relay.stall_up.clone(),
            drops: relay.drops.subscribe(),
            armed: relay.armed.clone(),
        };
        let down = Limits {
            count: relay.down.clone(),
            cut: Arc::new(AtomicU64::new(u64::MAX)),
            stall: relay.stall_down.clone(),
            drops: relay.drops.subscribe(),
            armed: relay.armed.clone(),
        };
        tokio::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                let Ok(server) = TcpStream::connect(("127.0.0.1", target)).await else {
                    continue;
                };
                let (client_in, client_out) = client.into_split();
                let (server_in, server_out) = server.into_split();
                let there = pass(client_in, server_out, up.clone());
                let back = pass(server_in, client_out, down.clone());
                // When either way ends, both sockets are dropped and closed.
                tokio::spawn(async move {
                    tokio::select! {
                        () = there => {}
                        () = back => {}
                    }
                });
            }
        });
        relay
    }

    fn up(&self) -> u64 {
        self.up.load(Ordering::SeqCst)
    }

    fn down(&self) -> u64 {
        self.down.load(Ordering::SeqCst)
    }

    /// Drops the connections once `bytes` more have gone to the server.
    fn cut_up_after(&self, bytes: u64) {
        self.cut_up.store(self.up() + bytes, Ordering::SeqCst);
    }

    /// Passes exactly `bytes` more on `way`, then holds the connections.
    fn stall_after(&self, way: Way, bytes: u64) {
        self.armed.store(*self.drops.borrow(), Ordering::SeqCst);
        match way {
            Way::Up => self.stall_up.store(self.up() + bytes, Ordering::SeqCst),
            Way::Down => self.stall_down.store(self.down() + bytes, Ordering::SeqCst),
        }
    }

    /// Drops the connections held by a stall.
    fn drop_stalled(&self) {
        self.drops.send_modify(|drops| *drops += 1);
    }

    /// Lets new connections through again.
    fn heal(&self) {
        for limit in [&self.cut_up, &self.stall_up, &self.stall_down] {
            limit.store(u64::MAX, Ordering::SeqCst);
        }
    }

    /// Runs `transfer` while exactly `bytes` more cross on `way`, then the
    /// network goes away. It goes away only once `part` holds all of the file
    /// those bytes carried but for `framing` (SSH and SFTP framing, the last
    /// request cut in two), so what the `.part` keeps does not depend on how
    /// fast either side writes. Returns what `transfer` came to.
    async fn interrupt<T>(
        &self,
        way: Way,
        bytes: u64,
        framing: u64,
        part: &Path,
        transfer: impl std::future::Future<Output = T>,
    ) -> T {
        self.stall_after(way, bytes);
        let drop_once_written = async {
            let written = async {
                while std::fs::metadata(part).map_or(0, |m| m.len()) < bytes - framing {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            };
            timeout(WAIT, written).await.unwrap_or_else(|_| {
                panic!(
                    "{} never held {} bytes (holds {:?}; up {}, down {})",
                    part.display(),
                    bytes - framing,
                    std::fs::metadata(part).map(|m| m.len()),
                    self.up(),
                    self.down(),
                )
            });
            self.drop_stalled();
        };
        // Longer than the wait for the .part, which says more when it fails.
        let (result, ()) = tokio::join!(timeout(2 * WAIT, transfer), drop_once_written);
        result.expect("the transfer hung when the connection dropped")
    }
}

/// What one way through the relay counts and where it stops.
#[derive(Clone)]
struct Limits {
    count: Arc<AtomicU64>,
    cut: Arc<AtomicU64>,
    stall: Arc<AtomicU64>,
    drops: tokio::sync::watch::Receiver<u64>,
    armed: Arc<AtomicU64>,
}

async fn pass(
    mut from: tokio::net::tcp::OwnedReadHalf,
    mut to: tokio::net::tcp::OwnedWriteHalf,
    mut limits: Limits,
) {
    let mut buffer = vec![0u8; 16 * 1024];
    loop {
        let n = match from.read(&mut buffer).await {
            Ok(0) | Err(_) => return,
            Ok(n) => n,
        };
        let before = limits.count.fetch_add(n as u64, Ordering::SeqCst);
        let total = before + n as u64;
        if total >= limits.cut.load(Ordering::SeqCst) {
            return;
        }
        let stall = limits.stall.load(Ordering::SeqCst);
        if total > stall {
            // Exactly up to the stall, then nothing until the drop.
            let pass_on = stall.saturating_sub(before) as usize;
            let dropped = limits.armed.load(Ordering::SeqCst);
            if to.write_all(&buffer[..pass_on]).await.is_ok() {
                let _ = limits.drops.wait_for(|drops| *drops > dropped).await;
            }
            return;
        }
        if to.write_all(&buffer[..n]).await.is_err() {
            return;
        }
    }
}

/// Bytes that do not repeat, so that a copy resumed at the wrong offset
/// cannot come out right by chance.
fn noise(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 24) as u8
        })
        .collect()
}

fn sha256(path: &Path) -> String {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn last_report(reports: &mut mpsc::UnboundedReceiver<TransferProgress>) -> TransferProgress {
    let mut last = None;
    while let Ok(report) = reports.try_recv() {
        last = Some(report);
    }
    last.expect("no progress reported")
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_transfers_resume_after_the_connection_drops() {
    let Some(env) = Env::start().await else {
        return;
    };
    let relay = Relay::start(env.port).await;
    let direct = env.core.vault.host(env.host).unwrap();
    let host = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "relayed".into(),
            address: "127.0.0.1".into(),
            port: relay.port,
            username: direct.username,
            password: SecretChange::Keep,
            key_id: direct.key_id,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id;
    let sftp: &SftpManager = &env.core.sftp;
    let connect = || async { sftp.open(&env.core.ssh(), host).await.unwrap().id };

    // Many chunks; the connection drops after a few dozen of them.
    const SIZE: u64 = 8 * 1024 * 1024;
    const CUT: u64 = 3 * 1024 * 1024;
    // Of the bytes that cross before the drop, what does not reach the
    // .part: SSH and SFTP framing (well under 1 %) and the one read or write
    // cut in two, which is lost whole (at most 255 KiB, OpenSSH's limit).
    const FRAMING: u64 = 512 * 1024;
    // Handshake, SSH and SFTP framing and the like, on top of the file.
    const SLACK: u64 = 1024 * 1024;

    // Spaces, accents, Cyrillic and an emoji, on both sides.
    let here = env.dir.join("on this Mac ü");
    let there = env.dir.join("on the server — данные");
    std::fs::create_dir_all(&here).unwrap();
    std::fs::create_dir_all(&there).unwrap();
    let there_dir = there.to_string_lossy().into_owned();
    let name = "big file ü 🙂.bin";
    let part_name = format!("{name}.part");
    let source = here.join(name);
    std::fs::write(&source, noise(SIZE as usize, 1)).unwrap();
    let uploaded = there.join(name);
    let uploaded_part = there.join(&part_name);

    let (progress, mut reports) = mpsc::unbounded_channel::<TransferProgress>();
    let sink = Arc::new(move |p: TransferProgress| {
        let _ = progress.send(p);
    });

    // The connection drops in the middle of an upload: what arrived stays in
    // the .part, and nothing takes the file's own name.
    let session = connect().await;
    let first = Id::new_v4();
    let result = relay
        .interrupt(
            Way::Up,
            CUT,
            FRAMING,
            &uploaded_part,
            sftp.upload(
                session,
                first,
                source.clone(),
                there_dir.clone(),
                None,
                sink.clone(),
            ),
        )
        .await;
    assert!(result.is_err(), "{result:?}");
    let stopped = last_report(&mut reports);
    assert_eq!(stopped.state, TransferState::Failed, "{stopped:?}");
    assert!(
        stopped
            .error
            .as_ref()
            .is_some_and(|e| e.code == "connectionLost" && e.message.ends_with("was lost")),
        "{stopped:?}"
    );
    assert_eq!(stopped.partial.as_deref(), Some(part_name.as_str()));
    // Read once the transfer has failed: all that crossed, but no more.
    let held = std::fs::metadata(&uploaded_part).unwrap().len();
    assert!(
        (CUT - FRAMING..=CUT).contains(&held),
        "the .part holds {held} bytes"
    );
    assert!(!uploaded.exists());

    // Trying again on the lost connection fails at once, and hands the .part
    // on to the attempt after.
    let early = Id::new_v4();
    let result = sftp
        .upload(
            session,
            early,
            source.clone(),
            there_dir.clone(),
            Some(first),
            sink.clone(),
        )
        .await;
    assert!(result.is_err(), "{result:?}");
    let stopped = last_report(&mut reports);
    assert_eq!(stopped.state, TransferState::Failed, "{stopped:?}");
    assert_eq!(stopped.partial.as_deref(), Some(part_name.as_str()));

    // Try Again carries on from the .part: the file arrives whole, and only
    // what was missing crosses the network.
    relay.heal();
    let session = connect().await;
    let before = relay.up();
    sftp.upload(
        session,
        Id::new_v4(),
        source.clone(),
        there_dir.clone(),
        Some(early),
        sink.clone(),
    )
    .await
    .unwrap();
    let sent = relay.up() - before;
    eprintln!("upload: {held} of {SIZE} bytes kept, {sent} sent to finish");
    assert_eq!(sha256(&uploaded), sha256(&source));
    assert!(!uploaded_part.exists(), "the .part was not renamed");
    assert!(
        sent < SIZE - held + SLACK,
        "sent {sent} bytes to finish the {} that were missing",
        SIZE - held
    );
    let done = last_report(&mut reports);
    assert_eq!(done.state, TransferState::Done);
    assert_eq!((done.transferred, done.total), (SIZE, SIZE));

    // A source that changed in between is copied from the start, and the
    // finished copy replaces the file already there.
    let third = Id::new_v4();
    let result = relay
        .interrupt(
            Way::Up,
            CUT,
            FRAMING,
            &uploaded_part,
            sftp.upload(
                session,
                third,
                source.clone(),
                there_dir.clone(),
                None,
                sink.clone(),
            ),
        )
        .await;
    assert!(result.is_err(), "{result:?}");
    assert!(uploaded_part.exists());
    std::fs::write(&source, noise(SIZE as usize, 2)).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&source)
        .unwrap()
        .set_modified(std::time::SystemTime::now() + Duration::from_secs(3600))
        .unwrap();
    relay.heal();
    let session = connect().await;
    let before = relay.up();
    sftp.upload(
        session,
        Id::new_v4(),
        source.clone(),
        there_dir.clone(),
        Some(third),
        sink.clone(),
    )
    .await
    .unwrap();
    let sent = relay.up() - before;
    assert!(sent >= SIZE, "only {sent} bytes sent for a changed file");
    assert_eq!(sha256(&uploaded), sha256(&source));
    assert!(!uploaded_part.exists());

    // Remove deletes the .part an upload left, over the next connection.
    let fourth = Id::new_v4();
    let result = relay
        .interrupt(
            Way::Up,
            CUT,
            FRAMING,
            &uploaded_part,
            sftp.upload(
                session,
                fourth,
                source.clone(),
                there_dir.clone(),
                None,
                sink.clone(),
            ),
        )
        .await;
    assert!(result.is_err(), "{result:?}");
    assert!(uploaded_part.exists());
    relay.heal();
    let session = connect().await;
    sftp.discard(fourth).await.unwrap();
    assert!(!uploaded_part.exists(), "Remove left the .part");
    assert_eq!(
        sha256(&uploaded),
        sha256(&source),
        "the finished file stays"
    );

    // A second upload to where one is still copying is turned down rather
    // than let the two write the same .part; the first is not disturbed.
    let (running, second) = tokio::join!(
        sftp.upload(
            session,
            Id::new_v4(),
            source.clone(),
            there_dir.clone(),
            None,
            sink.clone()
        ),
        sftp.upload(
            session,
            Id::new_v4(),
            source.clone(),
            there_dir.clone(),
            None,
            sink.clone()
        ),
    );
    running.unwrap();
    let refused = second.expect_err("two uploads to one place").to_string();
    assert!(
        refused.contains("another transfer is still copying"),
        "{refused}"
    );
    assert_eq!(sha256(&uploaded), sha256(&source));
    assert!(!uploaded_part.exists());
    // Once it is done, the place is free again.
    sftp.upload(
        session,
        Id::new_v4(),
        source.clone(),
        there_dir.clone(),
        None,
        sink.clone(),
    )
    .await
    .unwrap();

    // Downloads do the same, with the .part on this side.
    let out = env.dir.join("downloads ü");
    std::fs::create_dir_all(&out).unwrap();
    let downloaded = out.join(name);
    let downloaded_part = out.join(&part_name);
    let remote_file = uploaded.to_string_lossy().into_owned();

    let fifth = Id::new_v4();
    let result = relay
        .interrupt(
            Way::Down,
            CUT,
            FRAMING,
            &downloaded_part,
            sftp.download(
                session,
                fifth,
                remote_file.clone(),
                out.clone(),
                None,
                sink.clone(),
            ),
        )
        .await;
    assert!(result.is_err(), "{result:?}");
    let stopped = last_report(&mut reports);
    assert_eq!(stopped.state, TransferState::Failed, "{stopped:?}");
    assert!(
        stopped
            .error
            .as_ref()
            .is_some_and(|e| e.code == "connectionLost" && e.message.ends_with("was lost")),
        "{stopped:?}"
    );
    assert_eq!(stopped.partial.as_deref(), Some(part_name.as_str()));
    let held = std::fs::metadata(&downloaded_part).unwrap().len();
    assert!(
        (CUT - FRAMING..=CUT).contains(&held),
        "the .part holds {held} bytes"
    );
    assert!(!downloaded.exists());

    relay.heal();
    let session = connect().await;
    let before = relay.down();
    sftp.download(
        session,
        Id::new_v4(),
        remote_file.clone(),
        out.clone(),
        Some(fifth),
        sink.clone(),
    )
    .await
    .unwrap();
    let received = relay.down() - before;
    eprintln!("download: {held} of {SIZE} bytes kept, {received} received to finish");
    assert_eq!(sha256(&downloaded), sha256(&uploaded));
    assert!(!downloaded_part.exists(), "the .part was not renamed");
    assert!(
        received < SIZE - held + SLACK,
        "received {received} bytes to finish the {} that were missing",
        SIZE - held
    );

    let (running, second) = tokio::join!(
        sftp.download(
            session,
            Id::new_v4(),
            remote_file.clone(),
            out.clone(),
            None,
            sink.clone()
        ),
        sftp.download(
            session,
            Id::new_v4(),
            remote_file.clone(),
            out.clone(),
            None,
            sink.clone()
        ),
    );
    running.unwrap();
    let refused = second.expect_err("two downloads to one place").to_string();
    assert!(
        refused.contains("another transfer is still copying"),
        "{refused}"
    );
    assert_eq!(sha256(&downloaded), sha256(&uploaded));
    assert!(!downloaded_part.exists());

    let sixth = Id::new_v4();
    let result = relay
        .interrupt(
            Way::Down,
            CUT,
            FRAMING,
            &downloaded_part,
            sftp.download(
                session,
                sixth,
                remote_file.clone(),
                out.clone(),
                None,
                sink.clone(),
            ),
        )
        .await;
    assert!(result.is_err(), "{result:?}");
    assert!(downloaded_part.exists());
    sftp.discard(sixth).await.unwrap();
    assert!(!downloaded_part.exists(), "Remove left the .part");
    assert_eq!(
        sha256(&downloaded),
        sha256(&uploaded),
        "the finished file stays"
    );
}

/// A TCP server that sends back what it receives, prefixed with "echo:".
async fn echo_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buffer = [0u8; 256];
                while let Ok(n) = socket.read(&mut buffer).await {
                    if n == 0 {
                        break;
                    }
                    let mut reply = b"echo:".to_vec();
                    reply.extend_from_slice(&buffer[..n]);
                    if socket.write_all(&reply).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    port
}

async fn round_trip(mut socket: TcpStream, message: &str) {
    socket.write_all(message.as_bytes()).await.unwrap();
    let expected = format!("echo:{message}");
    let mut reply = vec![0u8; expected.len()];
    timeout(WAIT, socket.read_exact(&mut reply))
        .await
        .expect("no reply through the tunnel")
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&reply), expected);
}

/// Waits until nothing answers on `port` any more. A listener the app has
/// closed can still take connections for a moment: a process this test binary
/// spawns at that instant (another test's sshd, ssh-keygen, a shell) got a copy
/// of every descriptor, and the socket is released only once that child has
/// run on past its exec, which under load can be milliseconds later.
async fn wait_until_refused(port: u16, what: &str) {
    let deadline = Instant::now() + WAIT;
    while TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
        assert!(
            Instant::now() < deadline,
            "{what}: 127.0.0.1:{port} still answers after {WAIT:?}"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn wait_for_status(core: &Core, rule: Id, wanted: ForwardStatus) {
    for _ in 0..200 {
        if core.forwards.statuses().get(&rule) == Some(&wanted) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!(
        "rule never became {wanted:?}: {:?}",
        core.forwards.statuses().get(&rule)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn forwards_local_remote_and_dynamic_ports() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let echo = echo_server().await;

    let rule = |kind, bind_port| {
        env.core
            .vault
            .save_forward(ForwardInput {
                id: None,
                label: String::new(),
                host_id: env.host,
                kind,
                kubernetes: None,
                bind_address: "127.0.0.1".into(),
                bind_port,
                dest_host: "127.0.0.1".into(),
                dest_port: echo,
                start_on_launch: false,
            })
            .unwrap()
            .id
    };

    // -L: a local port that comes out on the server side.
    let local_port = free_port();
    let local = rule(ForwardKind::Local, local_port);
    let started = now_ms();
    env.core.forwards.start(&ctx, local).await.unwrap();
    assert!(matches!(
        env.core.forwards.statuses()[&local],
        ForwardStatus::Active { since } if since >= started && since <= now_ms()
    ));
    round_trip(
        TcpStream::connect(("127.0.0.1", local_port)).await.unwrap(),
        "local",
    )
    .await;

    // -R: a port on the server that comes out here.
    let remote_port = free_port();
    let remote = rule(ForwardKind::Remote, remote_port);
    env.core.forwards.start(&ctx, remote).await.unwrap();
    round_trip(
        TcpStream::connect(("127.0.0.1", remote_port))
            .await
            .unwrap(),
        "remote",
    )
    .await;

    // -D: SOCKS5, with the destination named by the client.
    let socks_port = free_port();
    let dynamic = rule(ForwardKind::Dynamic, socks_port);
    env.core.forwards.start(&ctx, dynamic).await.unwrap();
    let mut socks = TcpStream::connect(("127.0.0.1", socks_port)).await.unwrap();
    socks.write_all(&[5, 1, 0]).await.unwrap();
    let mut greeting = [0u8; 2];
    socks.read_exact(&mut greeting).await.unwrap();
    assert_eq!(greeting, [5, 0]);
    let mut request = vec![5, 1, 0, 3, 9];
    request.extend_from_slice(b"localhost");
    request.extend_from_slice(&echo.to_be_bytes());
    socks.write_all(&request).await.unwrap();
    let mut reply = [0u8; 10];
    socks.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0, "SOCKS connect was refused");
    round_trip(socks, "dynamic").await;

    // Stopping frees the port.
    env.core.forwards.stop(local);
    wait_for_status(&env.core, local, ForwardStatus::Stopped).await;
    wait_until_refused(local_port, "a stopped rule lets go of its port").await;

    // A port that is taken is reported, not silently ignored.
    let taken = rule(ForwardKind::Local, socks_port);
    let error = env.core.forwards.start(&ctx, taken).await.unwrap_err();
    let in_use = format!("127.0.0.1:{socks_port} is already in use on this ");
    assert!(error.to_string().starts_with(&in_use), "{error}");
    assert!(
        error
            .to_string()
            .ends_with("Stop what is listening there or change the port."),
        "{error}"
    );
    assert!(matches!(
        &env.core.forwards.statuses()[&taken],
        ForwardStatus::Failed { error } if error.code.starts_with("portInUse")
            && error.args["address"] == format!("127.0.0.1:{socks_port}")
    ));
    // The rule that holds the port keeps running.
    assert!(matches!(
        env.core.forwards.statuses()[&dynamic],
        ForwardStatus::Active { .. }
    ));

    env.core.forwards.stop(remote);
    env.core.forwards.stop(dynamic);
    wait_for_status(&env.core, remote, ForwardStatus::Stopped).await;
    wait_for_status(&env.core, dynamic, ForwardStatus::Stopped).await;
}

/// Waits until a rule is in a state that `wanted` accepts; returns it.
async fn wait_for(
    core: &Core,
    rule: Id,
    what: &str,
    wanted: impl Fn(&ForwardStatus) -> bool,
) -> ForwardStatus {
    for _ in 0..400 {
        if let Some(status) = core.forwards.statuses().get(&rule)
            && wanted(status)
        {
            return status.clone();
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!(
        "rule never became {what}: {:?}",
        core.forwards.statuses().get(&rule)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tunnel_that_loses_its_connection_fails_and_starts_again() {
    let Some(env) = Env::start().await else {
        return;
    };
    let relay = Relay::start(env.port).await;
    let direct = env.core.vault.host(env.host).unwrap();
    let host = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "relayed".into(),
            address: "127.0.0.1".into(),
            port: relay.port,
            username: direct.username,
            password: SecretChange::Keep,
            key_id: direct.key_id,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id;
    let echo = echo_server().await;
    let port = free_port();
    let rule = env
        .core
        .vault
        .save_forward(ForwardInput {
            id: None,
            label: "through the relay".into(),
            host_id: host,
            kind: ForwardKind::Local,
            kubernetes: None,
            bind_address: "127.0.0.1".into(),
            bind_port: port,
            dest_host: "127.0.0.1".into(),
            dest_port: echo,
            start_on_launch: false,
        })
        .unwrap()
        .id;
    let ctx = env.core.ssh();

    env.core.forwards.start(&ctx, rule).await.unwrap();
    let ForwardStatus::Active { since: first } = env.core.forwards.statuses()[&rule] else {
        panic!("not running: {:?}", env.core.forwards.statuses()[&rule]);
    };
    round_trip(
        TcpStream::connect(("127.0.0.1", port)).await.unwrap(),
        "before",
    )
    .await;

    // The network goes away under a running tunnel: the next bytes cut it.
    relay.cut_up_after(1);
    let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let _ = socket.write_all(b"lost").await;
    let failed = wait_for(&env.core, rule, "failed", |status| {
        matches!(status, ForwardStatus::Failed { .. })
    })
    .await;
    let ForwardStatus::Failed { error } = failed else {
        unreachable!()
    };
    assert_eq!(error.code, "connectionLost", "{error:?}");
    wait_until_refused(port, "a failed tunnel lets go of its port").await;

    // Try Again once the network is back: running again, since the new start.
    relay.heal();
    tokio::time::sleep(Duration::from_millis(5)).await;
    env.core.forwards.start(&ctx, rule).await.unwrap();
    let ForwardStatus::Active { since: second } = env.core.forwards.statuses()[&rule] else {
        panic!(
            "not running again: {:?}",
            env.core.forwards.statuses()[&rule]
        );
    };
    assert!(second > first, "{second} is not after {first}");
    round_trip(
        TcpStream::connect(("127.0.0.1", port)).await.unwrap(),
        "after",
    )
    .await;

    // Stopped on request it is stopped, not failed.
    env.core.forwards.stop(rule);
    wait_for_status(&env.core, rule, ForwardStatus::Stopped).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_locked_vault_keeps_open_sessions_and_refuses_new_ones() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;
    let echo = echo_server().await;

    let (sink, mut events) = collector();
    let shell = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    let tunnel_port = free_port();
    let tunnel = env
        .core
        .vault
        .save_forward(ForwardInput {
            id: None,
            label: String::new(),
            host_id: env.host,
            kind: ForwardKind::Local,
            kubernetes: None,
            bind_address: "127.0.0.1".into(),
            bind_port: tunnel_port,
            dest_host: "127.0.0.1".into(),
            dest_port: echo,
            start_on_launch: false,
        })
        .unwrap()
        .id;
    env.core.forwards.start(&ctx, tunnel).await.unwrap();

    env.core.vault.lock(LockEvent::Manual).unwrap();

    // What was open goes on: the shell answers, the tunnel carries.
    terminals
        .write(shell, b"echo still-$((6*7))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "still-42").await;
    round_trip(
        TcpStream::connect(("127.0.0.1", tunnel_port))
            .await
            .unwrap(),
        "through the lock",
    )
    .await;

    // Nothing new starts, and each refusal says why.
    let (sink, _events) = collector();
    let refused = terminals.open_ssh(&ctx, env.host, SIZE, sink, false).await;
    assert!(matches!(refused, Err(Error::Locked)), "{refused:?}");
    let refused = env.core.sftp.open(&ctx, env.host).await;
    assert!(matches!(refused, Err(Error::Locked)), "{:?}", refused.err());
    let refused = SshClient::connect(&ctx, env.host).await;
    assert!(matches!(refused, Err(Error::Locked)), "{:?}", refused.err());
    env.core.forwards.stop(tunnel);
    wait_for_status(&env.core, tunnel, ForwardStatus::Stopped).await;
    let refused = env.core.forwards.start(&ctx, tunnel).await;
    assert!(matches!(refused, Err(Error::Locked)), "{refused:?}");

    // Unlocked, the same calls work again.
    env.core.vault.unlock(LockEvent::Password).unwrap();
    env.core.forwards.start(&ctx, tunnel).await.unwrap();
    let (sink, mut events) = collector();
    let again = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals
        .write(again, b"echo back-$((2*21))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "back-42").await;
    terminals.close(again);
    terminals.close(shell);
    env.core.forwards.stop(tunnel);
}

/// A core of its own in a new folder, for what needs no server.
fn local_core() -> (Core, PathBuf) {
    let data_dir = std::env::temp_dir().join(format!("sshterm-local-{}", Id::new_v4()));
    let core = Core::new(CoreConfig {
        data_dir: data_dir.clone(),
        keystore: Box::new(MemoryKeyStore::default()),
        interaction: Arc::new(Auto {
            accept: AtomicBool::new(false),
            once: AtomicBool::new(false),
            host_key_prompts: AtomicUsize::new(0),
            stall: AtomicBool::new(false),
            withdrawn: Arc::default(),
            replace: AtomicBool::new(false),
            changed: std::sync::Mutex::default(),
            replies: std::sync::Mutex::default(),
            asked: std::sync::Mutex::default(),
            answer_after: AtomicU64::new(0),
        }),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .unwrap();
    (core, data_dir)
}

#[tokio::test(flavor = "multi_thread")]
async fn local_shell_runs_in_a_pty() {
    let (core, data_dir) = local_core();
    let (sink, mut events) = collector();
    let id = core
        .terminals
        .open_local(SIZE, Some(std::env::temp_dir()), sink)
        .unwrap();
    core.terminals
        .write(id, b"echo local-$((2*21))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "local-42").await;
    core.terminals.write(id, b"exit 3\n".to_vec()).unwrap();
    assert_eq!(expect_closed(&mut events).await, (Some(3), None));
    let _ = std::fs::remove_dir_all(data_dir);
}

/// How a terminal ended: its exit code and the code of what went wrong.
async fn closed_with(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) -> (Option<u32>, Option<String>) {
    timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed {
                    exit_code, error, ..
                }) => {
                    return (exit_code, error.map(|e| e.code));
                }
                Some(
                    TerminalEvent::Output(_)
                    | TerminalEvent::Note(_)
                    | TerminalEvent::Process { .. }
                    | TerminalEvent::Journal(_),
                ) => {}
                None => panic!("terminal vanished without a Closed event"),
            }
        }
    })
    .await
    .expect("terminal did not close")
}

fn command_profile(
    name: &str,
    program: &str,
    args: &str,
    cwd: &str,
    env: &[(&str, &str)],
) -> ProfileInput {
    ProfileInput {
        id: None,
        name: name.into(),
        source: Some(ProfileSource::Command {
            program: program.into(),
            args: args.into(),
            cwd: cwd.into(),
            env: env
                .iter()
                .map(|(name, value)| EnvVar {
                    name: (*name).into(),
                    value: (*value).into(),
                })
                .collect(),
        }),
        hidden: None,
        in_menu: true,
        make_default: false,
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_profile_starts_with_its_arguments_folder_and_variables() {
    let (core, data_dir) = local_core();
    let home = data_dir.join("home");
    // A folder with a space and letters beyond ASCII in its name.
    let folder = home.join("проект x");
    std::fs::create_dir_all(&folder).unwrap();

    // Found shells are listed; the default is the login shell or the first found.
    let list = core.environments(false).await.unwrap();
    assert!(list.default_profile.is_some() || list.profiles.is_empty());

    let id = core
        .vault
        .save_profile(command_profile(
            "printer",
            "sh",
            r#"-c 'printf "[%s|%s|%s|%s]\n" "$PWD" "$GREETING" "$1" "$NESTED"; sleep 5' elti 'two words'"#,
            "~/проект x",
            &[("GREETING", "a=b, привет"), ("NESTED", "${GREETING}!"), ("", "")],
        ))
        .unwrap();
    let (sink, mut events) = collector();
    let terminal = core
        .open_environment(Some(id), &home, SIZE, sink)
        .await
        .unwrap();
    let want = format!("[{}|a=b, привет|two words|a=b, привет!]", folder.display());
    expect_output(&mut events, &want).await;
    core.terminals.close(terminal);

    // Opened just now, as the list says.
    let list = core.environments(false).await.unwrap();
    let printer = list.profiles.iter().find(|p| p.id == id).unwrap();
    assert!(printer.last_opened_at.is_some());
    assert_eq!(printer.env.len(), 2, "the empty row is not kept");

    // One that ends at once says so, with its code.
    let quick = core
        .vault
        .save_profile(command_profile("quick", "/bin/sh", "-c 'exit 7'", "", &[]))
        .unwrap();
    let (sink, mut events) = collector();
    core.open_environment(Some(quick), &home, SIZE, sink)
        .await
        .unwrap();
    assert_eq!(
        closed_with(&mut events).await,
        (Some(7), Some("exitedAtOnce".into()))
    );

    // What cannot start does not open, and says why.
    let refused = |error: Error| error.describe().code;
    let gone = core
        .vault
        .save_profile(command_profile("gone", "sh", "", "~/not-here", &[]))
        .unwrap();
    let (sink, _events) = collector();
    let error = core.open_environment(Some(gone), &home, SIZE, sink).await;
    assert_eq!(refused(error.unwrap_err()), "folderMissing");
    let nowhere = core
        .vault
        .save_profile(command_profile(
            "nowhere",
            "elti-no-such-program",
            "",
            "",
            &[],
        ))
        .unwrap();
    let (sink, _events) = collector();
    let error = core
        .open_environment(Some(nowhere), &home, SIZE, sink)
        .await;
    assert_eq!(refused(error.unwrap_err()), "commandNotFound");
    let empty = core
        .vault
        .save_profile(command_profile("empty", "  ", "", "", &[]));
    assert_eq!(refused(empty.unwrap_err()), "required.command");

    let _ = std::fs::remove_dir_all(data_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_single_commands_without_a_terminal() {
    let Some(env) = Env::start().await else {
        return;
    };
    let client = SshClient::connect(&env.core.ssh(), env.host).await.unwrap();

    // Output and errors arrive apart, and the exit code comes back.
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let status = exec::run(
        &client,
        "echo to-out; echo to-err >&2; exit 7",
        Some(WAIT),
        |stream, bytes| match stream {
            Stream::Stdout => out.extend_from_slice(bytes),
            Stream::Stderr => err.extend_from_slice(bytes),
        },
    )
    .await
    .unwrap();
    assert_eq!(status.exit_code, Some(7));
    assert!(!status.timed_out);
    assert_eq!(String::from_utf8_lossy(&out), "to-out\n");
    assert_eq!(String::from_utf8_lossy(&err), "to-err\n");

    let failed = exec::run_checked(&client, "echo output; sleep 20", Some(WAIT), |_, _| {
        Err(Error::invalid("recording failed"))
    })
    .await;
    assert!(failed.unwrap_err().to_string().contains("recording failed"));

    // There is no input: something that reads it ends at once.
    let status = exec::run(&client, "cat", Some(WAIT), |_, _| {})
        .await
        .unwrap();
    assert_eq!(status.exit_code, Some(0));

    // A command that outlives its limit is cut off without an exit code...
    let started = Instant::now();
    let status = exec::run(
        &client,
        "sleep 5",
        Some(Duration::from_millis(400)),
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(status.timed_out);
    assert_eq!(status.exit_code, None);
    assert!(started.elapsed() < Duration::from_secs(4));

    // ...and the connection is good for the next one.
    let status = exec::run(&client, "true", Some(WAIT), |_, _| {})
        .await
        .unwrap();
    assert_eq!(status.exit_code, Some(0));

    let status = exec::run(&client, "kill -TERM $$", Some(WAIT), |_, _| {})
        .await
        .unwrap();
    assert_eq!(status.signal.as_deref(), Some("TERM"));
    assert_eq!(status.exit_code, None);

    client.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reads_and_writes_single_files_on_an_open_connection() {
    let Some(env) = Env::start().await else {
        return;
    };
    let client = SshClient::connect(&env.core.ssh(), env.host).await.unwrap();
    let files = RemoteFiles::open(&client).await.unwrap();

    let dir = env.dir.join("remote");
    std::fs::create_dir_all(&dir).unwrap();
    let dir_path = dir.to_string_lossy().into_owned();
    let path = dir.join("note.txt").to_string_lossy().into_owned();

    files.write(&path, b"hello world").await.unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"hello world");
    // Writing replaces the file, it does not overlay it.
    files.write(&path, b"short").await.unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"short");

    let whole = files.read(&path, 1024).await.unwrap();
    assert_eq!(whole.bytes, b"short");
    assert_eq!((whole.size, whole.truncated), (5, false));
    let exact = files.read(&path, 5).await.unwrap();
    assert_eq!((exact.bytes.len(), exact.truncated), (5, false));
    let part = files.read(&path, 3).await.unwrap();
    assert_eq!(part.bytes, b"sho");
    assert_eq!((part.size, part.truncated), (5, true));

    let listing = files.list(&dir_path).await.unwrap();
    let names: Vec<_> = listing.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["note.txt"]);
    assert!(files.read(&dir_path, 16).await.is_err());
    assert!(files.home().await.starts_with('/'));

    // The connection was only borrowed: it outlives the file channel.
    files.close().await;
    let status = exec::run(&client, "true", Some(WAIT), |_, _| {})
        .await
        .unwrap();
    assert_eq!(status.exit_code, Some(0));
    client.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn installs_a_public_key_once() {
    let Some(env) = Env::start().await else {
        return;
    };
    let client = SshClient::connect(&env.core.ssh(), env.host).await.unwrap();
    // The server runs as the current user: a folder of the test's own stands
    // in for ~/.ssh, so the user's real one is never touched.
    let ssh_dir = env.dir.join("home").join(".ssh");
    let dir = ssh_dir.to_str().unwrap();
    let file = ssh_dir.join("authorized_keys");
    let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPk4Wm7QxT2cVb9LzN1sRy5HdGa8JoUe3XiC6tYkB0Mf";

    // Into a folder that does not exist yet: both are made private.
    let first = authorized_keys::install(&client, &format!("{key} laptop"), dir)
        .await
        .unwrap();
    assert_eq!(first, Installed::Added);
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        format!("{key} laptop\n")
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&ssh_dir).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    // The same key under another comment is there already.
    let again = authorized_keys::install(&client, &format!("{key} desktop"), dir)
        .await
        .unwrap();
    assert_eq!(again, Installed::AlreadyThere);

    // A file whose last line has no line break keeps that line whole.
    std::fs::write(&file, "ssh-rsa AAAAB3NzaC1yc2E other").unwrap();
    let after = authorized_keys::install(&client, key, dir).await.unwrap();
    assert_eq!(after, Installed::Added);
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        format!("ssh-rsa AAAAB3NzaC1yc2E other\n{key}\n")
    );
    client.disconnect().await;
}

/// What the New Key sheet does: make an RSA 4096 key locked with a passphrase
/// the vault keeps, put it on a host through the key the host signs in with
/// today, and from then on sign in with the new key.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_rsa_key_with_a_passphrase_is_installed_and_signs_in() {
    let Some(env) = Env::start().await else {
        return;
    };
    let key = env
        .core
        .vault
        .new_key(KeyGenerate {
            name: "deploy-2026".into(),
            kind: KeyKind::Rsa4096,
            passphrase: Some("correct horse".into()),
            save_passphrase: true,
        })
        .unwrap();
    assert_eq!(key.bits, Some(4096));
    assert!(key.encrypted && key.has_passphrase);

    // The sshd of this test reads its keys from the test folder, so the key
    // goes there rather than into the user's ~/.ssh.
    let client = SshClient::connect(&env.core.ssh(), env.host).await.unwrap();
    let installed = authorized_keys::install(&client, &key.public_key, env.dir.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(installed, Installed::Added);
    client.disconnect().await;
    let keys = std::fs::read_to_string(env.dir.join("authorized_keys")).unwrap();
    assert!(keys.starts_with(&env.authorized_key));
    assert!(keys.contains(&key.public_key));

    let host = env.core.vault.host(env.host).unwrap();
    let with_new_key = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "local, new key".into(),
            address: host.address,
            port: host.port,
            username: host.username,
            password: SecretChange::Keep,
            key_id: Some(key.id),
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap();
    let client = SshClient::connect(&env.core.ssh(), with_new_key.id)
        .await
        .unwrap();
    let mut out = Vec::new();
    let status = exec::run(&client, "echo signed-in", Some(WAIT), |_, bytes| {
        out.extend_from_slice(bytes)
    })
    .await
    .unwrap();
    assert_eq!(status.exit_code, Some(0));
    assert_eq!(String::from_utf8_lossy(&out), "signed-in\n");
    client.disconnect().await;
}

/// A key the server's host key was trusted with in OpenSSH, hashed the way
/// `HashKnownHosts yes` writes it, comes into the vault through the import;
/// the first connection from Elti then goes through without asking, and
/// the file is left exactly as it was.
#[tokio::test(flavor = "multi_thread")]
async fn imported_known_hosts_key_connects_without_asking() {
    let Some(env) = Env::start().await else {
        return;
    };
    let public = std::fs::read_to_string(env.dir.join("host_key.pub")).unwrap();
    let mut fields = public.split_whitespace();
    let (algorithm, key) = (fields.next().unwrap(), fields.next().unwrap());
    let file = env.dir.join("known_hosts");
    std::fs::write(
        &file,
        format!("[127.0.0.1]:{} {algorithm} {key}\n", env.port),
    )
    .unwrap();
    let hashed = Command::new("ssh-keygen")
        .arg("-H")
        .arg("-f")
        .arg(&file)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(hashed.success(), "ssh-keygen -H failed");
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.starts_with("|1|"), "not hashed: {text}");

    let found = known_hosts_import::preview(&env.core.vault, &file).unwrap();
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].state, KnownHostState::Ready);
    assert_eq!(
        (found[0].host.as_str(), found[0].port),
        ("127.0.0.1", env.port)
    );
    assert!(found[0].hashed);

    let picks = [KnownHostPick {
        host: found[0].host.clone(),
        port: found[0].port,
        fingerprint: found[0].fingerprint.clone(),
    }];
    let report = known_hosts_import::import(&env.core.vault, &file, &picks).unwrap();
    assert_eq!((report.imported, report.skipped), (1, 0));
    // Twice is still once.
    let again = known_hosts_import::import(&env.core.vault, &file, &picks).unwrap();
    assert_eq!(again.imported, 0);
    assert_eq!(env.core.vault.snapshot().known_hosts.len(), 1);
    assert_eq!(
        known_hosts_import::preview(&env.core.vault, &file).unwrap()[0].state,
        KnownHostState::Known
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);

    let terminals = env.core.terminals.clone();
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals.close(id);
    expect_closed(&mut events).await;
    assert_eq!(env.prompts(), 0, "an imported key must not be asked about");
    let known = env.core.vault.snapshot().known_hosts;
    assert_eq!(known.len(), 1);
    // The first connection is the first check of the imported key.
    assert_eq!(known[0].matched, 1);
    assert!(known[0].last_checked_at.is_some());
}

/// A key that stays in its file, made by `ssh-keygen` with the passphrase
/// "correct horse", which the vault does not keep, and authorized on the
/// test's sshd.
fn locked_key_in_a_file(env: &Env) -> Id {
    let file = env.dir.join("id_locked");
    let status = Command::new("ssh-keygen")
        .args([
            "-q",
            "-t",
            "ed25519",
            "-N",
            "correct horse",
            "-C",
            "locked",
            "-f",
        ])
        .arg(&file)
        .status()
        .unwrap();
    assert!(status.success(), "ssh-keygen failed");
    let key = env
        .core
        .vault
        .import_key(KeyImport {
            name: "homelab".into(),
            private_key: std::fs::read_to_string(&file).unwrap(),
            passphrase: None,
            save_passphrase: true,
            file: Some(file.display().to_string()),
        })
        .unwrap();
    assert!(key.encrypted && !key.has_passphrase);
    let mut keys = std::fs::OpenOptions::new()
        .append(true)
        .open(env.dir.join("authorized_keys"))
        .unwrap();
    writeln!(keys, "{}", key.public_key).unwrap();

    key.id
}

/// A host of the test's sshd, under another name, that signs in with `key`.
fn host_signing_in_with(env: &Env, label: &str, key: Id) -> Id {
    let host = env.core.vault.host(env.host).unwrap();
    env.core
        .vault
        .save_host(HostInput {
            id: None,
            label: label.into(),
            address: host.address,
            port: host.port,
            username: host.username,
            password: SecretChange::Keep,
            key_id: Some(key),
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })
        .unwrap()
        .id
}

/// A key that stays in its file, locked with a passphrase the vault does not
/// keep: signing in asks for it (again after a wrong one), uses it once, and
/// asks again next time; kept unlocked "until Elti quits", the next sign-in
/// does not ask, until the vault is locked.
#[tokio::test(flavor = "multi_thread")]
async fn a_key_from_a_file_signs_in_with_a_passphrase_asked_for() {
    let Some(env) = Env::start().await else {
        return;
    };
    let key = locked_key_in_a_file(&env);
    let host = host_signing_in_with(&env, "pi-hole", key);
    let answer = |passphrase: &str, keep: bool| PromptReply {
        values: vec![passphrase.into()],
        remember: false,
        keep,
    };
    let sign_in = || async {
        let client = SshClient::connect(&env.core.ssh(), host).await?;
        let mut out = Vec::new();
        exec::run(&client, "echo signed-in", Some(WAIT), |_, bytes| {
            out.extend_from_slice(bytes)
        })
        .await?;
        client.disconnect().await;
        assert_eq!(String::from_utf8_lossy(&out), "signed-in\n");
        Ok::<_, Error>(())
    };
    let kinds = || {
        env.interaction
            .asked
            .lock()
            .unwrap()
            .drain(..)
            .map(|p| p.kind)
            .collect::<Vec<_>>()
    };

    env.interaction
        .replies
        .lock()
        .unwrap()
        .extend([answer("wrong", true), answer("correct horse", false)]);
    sign_in().await.unwrap();
    assert_eq!(
        kinds(),
        [AuthPromptKind::Passphrase, AuthPromptKind::PassphraseAgain]
    );

    // Neither saved nor kept: asked again, and cancelling ends the attempt.
    let refused = sign_in().await.unwrap_err();
    assert!(matches!(refused, Error::Cancelled), "{refused:?}");
    assert_eq!(kinds(), [AuthPromptKind::Passphrase]);

    env.interaction
        .replies
        .lock()
        .unwrap()
        .push_back(answer("correct horse", true));
    sign_in().await.unwrap();
    assert_eq!(kinds(), [AuthPromptKind::Passphrase]);
    sign_in().await.unwrap();
    assert!(
        kinds().is_empty(),
        "kept unlocked, the key is not asked for"
    );
    assert!(env.core.vault.key(key).unwrap().passphrase.is_none());

    env.core.vault.lock(LockEvent::Manual).unwrap();
    env.core.vault.unlock(LockEvent::Password).unwrap();
    assert!(sign_in().await.is_err());
    assert_eq!(kinds(), [AuthPromptKind::Passphrase]);
}

/// A snippet run on three hosts at once, all signing in with one locked key:
/// the passphrase is asked for once, and all three sign in with the answer,
/// though the key was not kept unlocked. A Cancel stops all three.
#[tokio::test(flavor = "multi_thread")]
async fn three_connections_with_one_locked_key_ask_once() {
    let Some(env) = Env::start().await else {
        return;
    };
    let key = locked_key_in_a_file(&env);
    let hosts = ["web-01", "web-02", "web-03"].map(|label| host_signing_in_with(&env, label, key));
    // Slow enough an answer that all three come to the question first.
    env.interaction.answer_after.store(1500, Ordering::SeqCst);
    let run_on_all = || async {
        let ctx = env.core.ssh();
        let connect = |host| {
            let ctx = ctx.clone();
            async move {
                let client = SshClient::connect(&ctx, host).await?;
                let mut out = Vec::new();
                exec::run(&client, "echo signed-in", Some(WAIT), |_, bytes| {
                    out.extend_from_slice(bytes)
                })
                .await?;
                client.disconnect().await;
                Ok::<_, Error>(String::from_utf8_lossy(&out).into_owned())
            }
        };
        let (a, b, c) = tokio::join!(connect(hosts[0]), connect(hosts[1]), connect(hosts[2]));
        [a, b, c]
    };
    let asked = || std::mem::take(&mut *env.interaction.asked.lock().unwrap());

    env.interaction
        .replies
        .lock()
        .unwrap()
        .push_back(PromptReply {
            values: vec!["correct horse".into()],
            remember: false,
            keep: false,
        });
    for result in run_on_all().await {
        assert_eq!(result.unwrap(), "signed-in\n");
    }
    let questions = asked();
    assert_eq!(questions.len(), 1, "one question for three sign-ins");
    assert_eq!(questions[0].kind, AuthPromptKind::Passphrase);
    assert!(env.core.vault.unlocked_key(key).is_none(), "used, not kept");

    // Nobody answers: Cancel, and none of the three goes on.
    for result in run_on_all().await {
        assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
    }
    assert_eq!(asked().len(), 1);
}

// ---- a snippet run on several hosts ------------------------------------------

/// Starts a run of `command` on `hosts` as the app does; its events arrive
/// on the receiver, and the run ends with the task.
fn start_run(
    env: &Env,
    hosts: Vec<Id>,
    command: &str,
) -> (
    Arc<exec::RunStop>,
    mpsc::UnboundedReceiver<exec::RunEvent>,
    tokio::task::JoinHandle<()>,
) {
    let (tx, rx) = mpsc::unbounded_channel();
    let stop = Arc::new(exec::RunStop::default());
    let ctx = env.core.ssh();
    let command = command.to_owned();
    let task = tokio::spawn({
        let stop = stop.clone();
        async move {
            let sink: exec::RunSink = Arc::new(move |event| {
                let _ = tx.send(event);
            });
            exec::run_on_hosts(&ctx, &hosts, &command, &stop, sink).await;
        }
    });
    (stop, rx, task)
}

/// What a host's output reads as, put together as the app does: a reset
/// replaces what came before.
#[derive(Default, Debug)]
struct Heard {
    output: std::collections::HashMap<Id, String>,
    running: Vec<Id>,
    waiting: Vec<Id>,
    finished: std::collections::HashMap<Id, exec::HostOutcome>,
    /// The most output any one event carried, in bytes.
    largest: usize,
    done: bool,
}

impl Heard {
    fn take(&mut self, event: exec::RunEvent) {
        assert!(!self.done, "an event came after Done: {event:?}");
        match event {
            exec::RunEvent::Running { host } => self.running.push(host),
            exec::RunEvent::Waiting { host } => self.waiting.push(host),
            exec::RunEvent::Output { host, text, reset } => {
                self.largest = self.largest.max(text.len());
                let output = self.output.entry(host).or_default();
                if reset {
                    output.clear();
                }
                output.push_str(&text);
            }
            exec::RunEvent::Finished { host, outcome, .. } => {
                assert!(
                    self.finished.insert(host, outcome).is_none(),
                    "a host finished twice"
                );
            }
            exec::RunEvent::Done { .. } => self.done = true,
        }
    }

    fn output(&self, host: Id) -> &str {
        self.output
            .get(&host)
            .map(String::as_str)
            .unwrap_or_default()
    }
}

/// Takes events until `until` holds.
async fn hear_until(
    events: &mut mpsc::UnboundedReceiver<exec::RunEvent>,
    heard: &mut Heard,
    until: impl Fn(&Heard) -> bool,
) {
    timeout(WAIT, async {
        while !until(heard) {
            heard.take(events.recv().await.expect("the run ended early"));
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the run never got there: {heard:?}"));
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_a_command_on_several_hosts_at_once() {
    let Some(env) = Env::start().await else {
        return;
    };
    let second = local_host(&env, "second", env.port);
    let closed = local_host(&env, "closed", free_port());

    let (_stop, mut events, task) = start_run(
        &env,
        vec![env.host, second, closed],
        "echo out-$((6*7)); echo to-err >&2; exit 3",
    );
    let mut heard = Heard::default();
    hear_until(&mut events, &mut heard, |h| h.done).await;
    task.await.unwrap();

    for host in [env.host, second] {
        assert!(heard.running.contains(&host));
        assert!(heard.output(host).contains("out-42\n"), "{heard:?}");
        assert!(heard.output(host).contains("to-err\n"), "{heard:?}");
        assert_eq!(
            heard.finished[&host],
            exec::HostOutcome::Exited {
                exit_code: Some(3),
                signal: None,
                wanted_input: None
            }
        );
    }
    // A host out of reach says why, and the command never went there.
    assert!(!heard.running.contains(&closed));
    match &heard.finished[&closed] {
        exec::HostOutcome::NotReached { error } => {
            assert_eq!(error.code, "io.connectionRefused")
        }
        other => panic!("{other:?}"),
    }

    // Long output keeps its end, and the run's connections are gone after it.
    // How it is cut into events depends on how fast it comes; what holds
    // however it is cut: no event carries more than the run keeps, and what a
    // listener has, put in place at each reset, is the very end of the output
    // with nothing of its last OUTPUT_KEPT bytes missing. (That the run drops
    // the rest and says so is OutputTail's own test.)
    let (_stop, mut events, task) = start_run(
        &env,
        vec![env.host],
        "head -c 700000 /dev/zero | tr '\\0' a; echo; printf 'последняя строка\\n'",
    );
    let mut heard = Heard::default();
    hear_until(&mut events, &mut heard, |h| h.done).await;
    task.await.unwrap();
    assert!(heard.largest <= exec::OUTPUT_KEPT, "{}", heard.largest);
    let output = heard.output(env.host);
    let last = "\nпоследняя строка\n";
    let before = output.strip_suffix(last).expect("the output lost its end");
    assert!(
        before.bytes().all(|b| b == b'a'),
        "the output is not the end of what came"
    );
    assert!(
        output.len() >= exec::OUTPUT_KEPT,
        "{} bytes kept",
        output.len()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_a_run_cuts_off_its_command_and_withdraws_its_questions() {
    let Some(env) = Env::start().await else {
        return;
    };
    // A command under way is cut off.
    let (stop, mut events, task) = start_run(&env, vec![env.host], "echo started; sleep 30");
    let mut heard = Heard::default();
    hear_until(&mut events, &mut heard, |h| {
        h.output(env.host).contains("started")
    })
    .await;
    let started = Instant::now();
    stop.stop();
    hear_until(&mut events, &mut heard, |h| h.done).await;
    assert!(started.elapsed() < Duration::from_secs(2));
    task.await.unwrap();
    assert_eq!(
        heard.finished[&env.host],
        exec::HostOutcome::Stopped { sent: true }
    );

    // A host key question nobody answers is withdrawn, and nothing is sent.
    let other = local_host(&env, "other", env.port);
    env.core
        .vault
        .delete_known_host(env.core.vault.snapshot().known_hosts[0].id)
        .unwrap();
    env.interaction.stall.store(true, Ordering::SeqCst);
    let asked = env.prompts();
    let (stop, mut events, task) = start_run(&env, vec![other], "touch never");
    timeout(WAIT, async {
        while env.prompts() == asked {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the host key was never asked about");
    stop.stop();
    let mut heard = Heard::default();
    timeout(
        Duration::from_secs(1),
        hear_until(&mut events, &mut heard, |h| h.done),
    )
    .await
    .expect("the run did not end within a second of Stop");
    task.await.unwrap();
    assert_eq!(
        heard.finished[&other],
        exec::HostOutcome::Stopped { sent: false }
    );
    assert!(heard.running.is_empty());
    // The question is dropped in the SSH library's own task, a moment later.
    timeout(Duration::from_secs(1), async {
        while env.interaction.withdrawn.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the host key question was left waiting");
    assert!(env.core.vault.snapshot().known_hosts.is_empty());
}

/// Runs `command` on the test host and hears the run to its end, which must
/// come within `within`.
async fn run_to_the_end(env: &Env, command: &str, within: Duration) -> (Heard, Duration) {
    let started = Instant::now();
    let (_stop, mut events, task) = start_run(env, vec![env.host], command);
    let mut heard = Heard::default();
    timeout(within, hear_until(&mut events, &mut heard, |h| h.done))
        .await
        .unwrap_or_else(|_| panic!("`{command}` was still running after {within:?}: {heard:?}"));
    task.await.unwrap();
    (heard, started.elapsed())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_never_waits_for_input_and_says_what_was_wanted() {
    let Some(env) = Env::start().await else {
        return;
    };
    let quickly = Duration::from_secs(8);

    // Input is closed at once: what reads it gets nothing and goes on.
    let (heard, _) = run_to_the_end(
        &env,
        "read answer; echo \"read: $? [$answer]\"; cat; head -c 10; echo after-cat",
        quickly,
    )
    .await;
    assert!(heard.output(env.host).contains("read: 1 []\n"), "{heard:?}");
    assert!(heard.output(env.host).contains("after-cat\n"), "{heard:?}");
    assert_eq!(
        heard.finished[&env.host],
        exec::HostOutcome::Exited {
            exit_code: Some(0),
            signal: None,
            wanted_input: None
        }
    );

    // sudo -S with no password. Where sudo asks for one (not on a machine
    // that lets this user in without, as CI runners do), the run says so.
    let sudo_asks = Command::new("sudo")
        .args(["-n", "true"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| !status.success());
    if Path::new("/usr/bin/sudo").exists() {
        let (heard, _) = run_to_the_end(&env, "sudo -k -S true", quickly).await;
        let outcome = &heard.finished[&env.host];
        if sudo_asks {
            assert!(
                matches!(
                    outcome,
                    exec::HostOutcome::Exited {
                        wanted_input: Some(exec::WantedInput::Password),
                        ..
                    }
                ),
                "{heard:?}"
            );
        } else {
            let _ = writeln!(
                std::io::stderr(),
                "sudo lets this user in without a password: the stand-in below plays its part"
            );
            assert!(
                matches!(
                    outcome,
                    exec::HostOutcome::Exited {
                        exit_code: Some(0),
                        ..
                    }
                ),
                "{heard:?}"
            );
        }
    }

    // A stand-in for sudo that asks for a password on stdin as sudo -S does,
    // and says what sudo 1.9 says when none comes: it runs everywhere.
    let bin = env.dir.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let stand_in = bin.join("sudo");
    std::fs::write(
        &stand_in,
        "#!/bin/sh\n\
         printf '[sudo] password for %s: ' \"$USER\" >&2\n\
         if ! IFS= read -r password; then\n\
           echo >&2\n\
           echo 'sudo: no password was provided' >&2\n\
           echo 'sudo: a password is required' >&2\n\
           exit 1\n\
         fi\n\
         exit 0\n",
    )
    .unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&stand_in, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let (heard, _) = run_to_the_end(
        &env,
        &format!("PATH={}:$PATH sudo -S true", bin.display()),
        quickly,
    )
    .await;
    assert!(
        heard.output(env.host).contains("[sudo] password for"),
        "{heard:?}"
    );
    assert_eq!(
        heard.finished[&env.host],
        exec::HostOutcome::Exited {
            exit_code: Some(1),
            signal: None,
            wanted_input: Some(exec::WantedInput::Password)
        }
    );

    // A question with nothing behind it: the run says the command may be
    // waiting, and Stop ends it.
    let (stop, mut events, task) =
        start_run(&env, vec![env.host], "printf 'Continue? [y/N] '; sleep 30");
    let mut heard = Heard::default();
    let asked = Instant::now();
    hear_until(&mut events, &mut heard, |h| h.waiting.contains(&env.host)).await;
    assert!(asked.elapsed() >= exec::WAITING_AFTER);
    assert_eq!(heard.output(env.host), "Continue? [y/N] ");
    stop.stop();
    hear_until(&mut events, &mut heard, |h| h.done).await;
    task.await.unwrap();
    assert_eq!(
        heard.finished[&env.host],
        exec::HostOutcome::Stopped { sent: true }
    );
}

/// The host's fields as a form would send them back, with agent forwarding
/// as given.
fn forwarding(core: &Core, host: Id, on: bool) -> HostInput {
    let host = core.vault.host(host).unwrap();
    HostInput {
        id: Some(host.id),
        label: host.label,
        address: host.address,
        port: host.port,
        username: host.username,
        password: SecretChange::Keep,
        key_id: host.key_id,
        group_id: host.group_id,
        jump_host_id: host.jump_host_id,
        tags: host.tags,
        color: host.color,
        agent_access: host.agent_access,
        forward_agent: Some(on),
        agent_socket: None,
        containers_sudo: None,
        shell_integration: None,
        journal: None,
        monitor_off: None,
        transport: None,
        persistent_session: None,
    }
}

/// Opens a shell and returns what it said after running `command`, once
/// `needle` showed up.
async fn shell_says(
    core: &Core,
    ctx: &sshterm_core::ssh::SshContext,
    host: Id,
    command: &str,
    needle: &str,
) {
    let (sink, mut events) = collector();
    let id = core
        .terminals
        .open_ssh(ctx, host, SIZE, sink, false)
        .await
        .unwrap();
    core.terminals
        .write(id, format!("{command}\n").into_bytes())
        .unwrap();
    expect_output(&mut events, needle).await;
    core.terminals.close(id);
    let _ = expect_closed(&mut events).await;
}

/// The agent of this computer reaches a host only where the host turned
/// forwarding on and the settings allow it, only in a terminal (never for a
/// command run without one, as the `elti` command line does), and there
/// `ssh-add -l` sees the keys it holds.
#[tokio::test(flavor = "multi_thread")]
async fn forwards_the_agent_only_to_a_host_that_turned_it_on() {
    let Some(env) = Env::start().await else {
        return;
    };
    // An agent of the test's own, holding a key of its own.
    let socket = env.dir.join("agent.sock");
    let mut agent = Command::new("ssh-agent")
        .arg("-D")
        .arg("-a")
        .arg(&socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("ssh-agent runs");
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let key = env.dir.join("agent_key");
    let made = Command::new("ssh-keygen")
        .args([
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-C",
            "elti-forwarded",
            "-f",
        ])
        .arg(&key)
        .status()
        .unwrap();
    assert!(made.success());
    let added = Command::new("ssh-add")
        .arg(&key)
        .env("SSH_AUTH_SOCK", &socket)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(added.success(), "ssh-add failed");
    let listed = Command::new("ssh-keygen")
        .arg("-lf")
        .arg(key.with_extension("pub"))
        .output()
        .unwrap();
    let fingerprint = String::from_utf8_lossy(&listed.stdout)
        .split_whitespace()
        .nth(1)
        .unwrap()
        .to_owned();
    sshterm_core::ssh::forward_agent_at(Some(socket.to_string_lossy().into_owned()));

    let ctx = env.core.ssh();
    let probe = "echo agent=${SSH_AUTH_SOCK:-none}";
    // Off for the host, as every host starts.
    shell_says(&env.core, &ctx, env.host, probe, "agent=none").await;

    // Turned on for the host: the shell has an agent, and it holds the key.
    env.core
        .vault
        .save_host(forwarding(&env.core, env.host, true))
        .unwrap();
    assert!(env.core.vault.host(env.host).unwrap().forward_agent);
    shell_says(&env.core, &ctx, env.host, probe, "agent=/").await;
    shell_says(&env.core, &ctx, env.host, "ssh-add -l", &fingerprint).await;

    // A form that does not show the setting leaves it as it was.
    let mut untouched = forwarding(&env.core, env.host, true);
    untouched.forward_agent = None;
    env.core.vault.save_host(untouched).unwrap();
    assert!(env.core.vault.host(env.host).unwrap().forward_agent);

    // The settings turn it off for every host, whatever the host says.
    let mut never = env.core.ssh();
    never.settings.agent_forwarding = sshterm_core::settings::AgentForwarding::Never;
    shell_says(&env.core, &never, env.host, probe, "agent=none").await;

    // A command without a terminal never gets the agent.
    let client = SshClient::connect(&ctx, env.host).await.unwrap();
    assert!(client.forward_agent);
    let mut out = Vec::new();
    let status = exec::run(&client, probe, Some(WAIT), |_, bytes| {
        out.extend_from_slice(bytes)
    })
    .await
    .unwrap();
    assert_eq!(status.exit_code, Some(0));
    assert_eq!(String::from_utf8_lossy(&out), "agent=none\n");
    client.disconnect().await;

    // The server is asked, and says yes or no; a no is said in the log,
    // and the session goes on without the agent.
    let codes = Arc::new(Mutex::new(Vec::<String>::new()));
    let heard = codes.clone();
    let progress = Progress::new(
        StepKind::Shell,
        Arc::new(move |event| {
            if let ProgressEvent::Log { line } = event {
                heard.lock().unwrap().push(line.code);
            }
        }),
    );
    let client = SshClient::connect(&ctx, env.host).await.unwrap();
    let mut channel = client.handle.channel_open_session().await.unwrap();
    assert_eq!(
        client
            .forward_agent_to(&mut channel, Some(&progress))
            .await
            .unwrap(),
        sshterm_core::ssh::AgentForwarded::Asked
    );
    client.disconnect().await;

    let strict_dir = env.dir.join("strict");
    std::fs::create_dir_all(&strict_dir).unwrap();
    let strict_port = free_port();
    let mut strict = spawn_sshd_with(
        &strict_dir,
        strict_port,
        &env.authorized_key,
        "AllowAgentForwarding no\n",
    )
    .await
    .unwrap_or_else(|log| panic!("the strict sshd did not start:\n{log}"));
    let mut input = forwarding(&env.core, env.host, true);
    input.id = None;
    input.label = "strict".into();
    input.port = strict_port;
    let strict_host = env.core.vault.save_host(input).unwrap().id;
    let client = SshClient::connect(&ctx, strict_host).await.unwrap();
    let mut channel = client.handle.channel_open_session().await.unwrap();
    assert_eq!(
        client
            .forward_agent_to(&mut channel, Some(&progress))
            .await
            .unwrap(),
        sshterm_core::ssh::AgentForwarded::Refused
    );
    client.disconnect().await;
    assert_eq!(*codes.lock().unwrap(), ["agentForwarded", "agentRefused"]);
    shell_says(&env.core, &ctx, strict_host, probe, "agent=none").await;
    let _ = strict.kill();
    let _ = strict.wait();

    // With no agent running here there is nothing to forward, and the
    // session opens all the same.
    sshterm_core::ssh::forward_agent_at(Some(
        env.dir.join("gone.sock").to_string_lossy().into_owned(),
    ));
    shell_says(&env.core, &ctx, env.host, probe, "agent=none").await;

    sshterm_core::ssh::forward_agent_at(None);
    let _ = agent.kill();
    let _ = agent.wait();
}

/// A host seen for the first time is asked about, saved without a word, or
/// refused, as the settings say; a key that changed is asked about whatever
/// they say, and a vault that cannot be written does not trust by itself.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_host_key_is_asked_about_trusted_or_refused_as_set() {
    use sshterm_core::settings::NewHostKey;
    let Some(mut env) = Env::start().await else {
        return;
    };

    // Refused: no question, nothing saved, and a code the app has words for.
    let mut ctx = env.core.ssh();
    ctx.settings.new_host_key = NewHostKey::Refuse;
    let (sink, _output) = collector();
    let error = env
        .core
        .terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(error.code, "hostKeyNewRefused", "{error:?}");
    assert_eq!(error.args["host"], "127.0.0.1");
    assert!(error.args["fingerprint"].starts_with("SHA256:"));
    assert_eq!(env.prompts(), 0);
    assert!(env.core.vault.snapshot().known_hosts.is_empty());

    // A vault opened read-only (the `elti` command line) cannot save the
    // key: it asks, and whoever is asked there says no.
    let shared = env.dir.join("shared");
    let writer = Core::new(CoreConfig {
        data_dir: shared.clone(),
        keystore: Box::new(sshterm_core::vault::keystore::key_file_in(&shared)),
        interaction: env.interaction.clone(),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .unwrap();
    let mut same = forwarding(&env.core, env.host, false);
    same.id = None;
    same.key_id = None;
    let shared_host = writer.vault.save_host(same).unwrap().id;
    let reader = Core::read_only(CoreConfig {
        data_dir: shared.clone(),
        keystore: Box::new(sshterm_core::vault::keystore::key_file_in(&shared)),
        interaction: env.interaction.clone(),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .unwrap();
    let mut ctx = reader.ssh();
    ctx.settings.new_host_key = NewHostKey::Trust;
    env.interaction.accept.store(false, Ordering::SeqCst);
    assert!(matches!(
        SshClient::connect(&ctx, shared_host).await,
        Err(Error::HostKeyRejected { .. })
    ));
    assert_eq!(env.prompts(), 1, "asked, not trusted by itself");
    assert!(reader.vault.snapshot().known_hosts.is_empty());
    env.interaction.accept.store(true, Ordering::SeqCst);

    // Trusted: no question, the key is saved, and the step says so.
    let mut ctx = env.core.ssh();
    ctx.settings.new_host_key = NewHostKey::Trust;
    let progress = Progress::new(StepKind::Shell, Arc::new(|_| {}));
    let ctx_watched = ctx.clone().with_progress(progress.clone());
    let client = SshClient::connect(&ctx_watched, env.host).await.unwrap();
    client.disconnect().await;
    let before = env.prompts();
    assert_eq!(before, 1, "the trusted key was not asked about");
    assert_eq!(env.core.vault.snapshot().known_hosts.len(), 1);
    let key_step = progress
        .steps()
        .into_iter()
        .find(|step| step.kind == StepKind::HostKey)
        .unwrap();
    assert_eq!(key_step.outcome, Some(Outcome::Trusted));

    // A key that changed is always put to the person, and Disconnect stops it.
    env.swap_host_key().await;
    assert!(SshClient::connect(&ctx, env.host).await.is_err());
    assert_eq!(env.interaction.changed.lock().unwrap().len(), 1);
    assert_eq!(env.prompts(), before);
}

/// What Elti does before it goes, however it was told to (a quit, the
/// computer logging out or shutting down): every shell, file session and
/// tunnel closes, saying goodbye to its server, within the time allowed.
#[tokio::test(flavor = "multi_thread")]
async fn ending_every_session_says_goodbye_to_each_server_in_time() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;

    let mut shells = Vec::new();
    for _ in 0..2 {
        let (sink, events) = collector();
        terminals
            .open_ssh(&ctx, env.host, SIZE, sink, false)
            .await
            .unwrap();
        shells.push(events);
    }
    let (sink, local_events) = collector();
    terminals
        .open_local(SIZE, Some(std::env::temp_dir()), sink)
        .unwrap();
    shells.push(local_events);
    let files = env.core.sftp.open(&ctx, env.host).await.unwrap();
    let tunnel_port = free_port();
    let rule = env
        .core
        .vault
        .save_forward(ForwardInput {
            id: None,
            label: String::new(),
            host_id: env.host,
            kind: ForwardKind::Local,
            kubernetes: None,
            bind_address: "127.0.0.1".into(),
            bind_port: tunnel_port,
            dest_host: "127.0.0.1".into(),
            dest_port: 9,
            start_on_launch: false,
        })
        .unwrap()
        .id;
    env.core.forwards.start(&ctx, rule).await.unwrap();
    assert_eq!(terminals.count(), 3);

    let started = Instant::now();
    assert!(env.core.end_sessions(Duration::from_secs(5)).await);
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(terminals.count(), 0);
    for events in &mut shells {
        // Closed by us: no error, as when the user closes a tab.
        assert_eq!(expect_closed(events).await.1, None);
    }
    assert!(env.core.sftp.list(files.id, "/").await.is_err());
    wait_for_status(&env.core, rule, ForwardStatus::Stopped).await;
    assert!(
        TcpStream::connect(("127.0.0.1", tunnel_port))
            .await
            .is_err()
    );

    // The connections with a session said goodbye: the server logs a
    // disconnect for each (two shells and the files), not a dropped
    // connection. (One without a session, the tunnel's, is logged by sshd
    // without the words.)
    let goodbyes = || {
        std::fs::read_to_string(env.dir.join("sshd.log"))
            .unwrap_or_default()
            .matches("Received disconnect")
            .count()
    };
    for _ in 0..100 {
        if goodbyes() >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        goodbyes() >= 3,
        "{}",
        std::fs::read_to_string(env.dir.join("sshd.log")).unwrap_or_default()
    );

    // Nothing open: it returns at once.
    let started = Instant::now();
    assert!(env.core.end_sessions(Duration::from_secs(5)).await);
    assert!(started.elapsed() < Duration::from_millis(500));

    // A server that stops answering does not hold Elti up: closing only
    // says goodbye, it does not wait for one. The connection goes through a
    // relay that, once told to, passes nothing back.
    let silent = Arc::new(AtomicBool::new(false));
    let relay = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay_port = relay.local_addr().unwrap().port();
    let (sshd_port, quiet) = (env.port, silent.clone());
    tokio::spawn(async move {
        while let Ok((client, _)) = relay.accept().await {
            let server = TcpStream::connect(("127.0.0.1", sshd_port)).await.unwrap();
            let (mut client_read, mut client_write) = client.into_split();
            let (mut server_read, mut server_write) = server.into_split();
            tokio::spawn(async move {
                let _ = tokio::io::copy(&mut client_read, &mut server_write).await;
            });
            let quiet = quiet.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 16 * 1024];
                while let Ok(n) = server_read.read(&mut buffer).await {
                    if n == 0 || quiet.load(Ordering::SeqCst) {
                        // Silent: hold the connection, pass nothing on.
                        if n > 0 {
                            std::future::pending::<()>().await;
                        }
                        return;
                    }
                    if client_write.write_all(&buffer[..n]).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
    let mut through = forwarding(&env.core, env.host, false);
    through.id = None;
    through.label = "through".into();
    through.port = relay_port;
    let through = env.core.vault.save_host(through).unwrap().id;
    env.core.sftp.open(&ctx, through).await.unwrap();
    silent.store(true, Ordering::SeqCst);
    let started = Instant::now();
    let ended = env.core.end_sessions(Duration::from_millis(500)).await;
    let took = started.elapsed();
    let _ = ended;
    assert!(took < Duration::from_millis(1500), "{took:?}");
    assert_eq!(terminals.count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn imports_an_encrypted_ppk_and_signs_in_with_the_openssh_copy() {
    use sshterm_core::client_import::{self, Choice, Location};

    let Some(env) = Env::start().await else {
        return;
    };
    let ppk = include_str!("fixtures/client_import/fixture.ppk");
    let public = include_str!("fixtures/client_import/fixture.pub");
    let key_path = env.dir.join("fixture.ppk");
    std::fs::write(&key_path, ppk).unwrap();

    let user = env.core.vault.host(env.host).unwrap().username;
    let export = include_str!("fixtures/client_import/putty.reg")
        .replace("db.example.test", "localhost")
        .replace("00000898", &format!("{:08x}", env.port))
        .replace("\"deploy\"", &format!("\"{user}\""));
    let path = env.dir.join("putty.reg");
    std::fs::write(&path, &export).unwrap();
    let location: Location =
        serde_json::from_value(serde_json::json!({ "source": "putty", "path": path })).unwrap();
    let preview = client_import::preview(&env.core.vault, &location, &user, &env.dir).unwrap();
    let choice = |phrase| -> Choice {
        serde_json::from_value(serde_json::json!({
            "revision": preview.revision,
            "hosts": [0],
            "snippets": [],
            "copyKeys": true,
            "passphrases": { "0": phrase }
        }))
        .unwrap()
    };
    for phrase in ["", "wrong"] {
        let error =
            client_import::apply(&env.core.vault, &location, &user, &env.dir, choice(phrase))
                .unwrap_err();
        assert_eq!(error.describe().code, "clientImportPhrase");
        assert_eq!(env.core.vault.snapshot().hosts.len(), 1);
    }
    let report = client_import::apply(
        &env.core.vault,
        &location,
        &user,
        &env.dir,
        choice("fixture passphrase"),
    )
    .unwrap();
    assert_eq!((report.imported, report.keys), (1, 1));
    let host = env
        .core
        .vault
        .hosts()
        .into_iter()
        .find(|h| h.address == "localhost")
        .unwrap();
    let key = env.core.vault.key(host.key_id.unwrap()).unwrap();
    assert!(
        key.private_key
            .starts_with("-----BEGIN OPENSSH PRIVATE KEY-----")
    );
    assert!(key.encrypted && key.passphrase.is_none());
    assert_eq!(std::fs::read_to_string(&key_path).unwrap(), ppk);
    assert_eq!(std::fs::read_to_string(path).unwrap(), export);
    std::fs::write(env.dir.join("authorized_keys"), public).unwrap();
    std::fs::remove_file(key_path).unwrap();
    env.interaction
        .replies
        .lock()
        .unwrap()
        .push_back(PromptReply {
            values: vec!["fixture passphrase".into()],
            remember: false,
            keep: false,
        });
    let client = SshClient::connect(&env.core.ssh(), host.id).await.unwrap();
    let mut out = Vec::new();
    let result = exec::run(&client, "echo signed-in", Some(WAIT), |_, bytes| {
        out.extend_from_slice(bytes)
    })
    .await
    .unwrap();
    assert_eq!(result.exit_code, Some(0));
    assert_eq!(out, b"signed-in\n");
    client.disconnect().await;
}

/// No authorised user keys: only a matching user certificate can succeed.
#[tokio::test(flavor = "multi_thread")]
async fn signs_in_with_an_openssh_user_certificate_and_in_a_custom_agent() {
    let Some(mut env) = Env::start().await else {
        return;
    };
    let host = env.core.vault.host(env.host).unwrap();
    let key_id = host.key_id.unwrap();
    let ca = env.dir.join("user_ca");
    let key = env.dir.join("client");
    assert!(
        Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-f"])
            .arg(&ca)
            .status()
            .unwrap()
            .success()
    );
    std::fs::write(key.with_extension("pub"), &env.authorized_key).unwrap();
    assert!(
        Command::new("ssh-keygen")
            .args(["-q", "-s"])
            .arg(&ca)
            .args(["-I", "test", "-n", &host.username, "-V", "-1m:+5m"])
            .arg(key.with_extension("pub"))
            .status()
            .unwrap()
            .success()
    );
    let cert = std::fs::read_to_string(env.dir.join("client-cert.pub")).unwrap();
    let vault = &env.core.vault;
    let other = vault.generate_key("other".into()).unwrap();
    assert!(vault.certify_key(other.id, Some(cert.clone())).is_err());
    let view = vault
        .certify_key(key_id, Some(cert))
        .unwrap()
        .certificate
        .unwrap();
    assert_eq!(view.principals, std::slice::from_ref(&host.username));
    assert!(view.valid_before.unwrap() > view.valid_after);
    env.sshd.kill().unwrap();
    env.sshd.wait().unwrap();
    env.sshd = spawn_sshd_with(
        &env.dir,
        env.port,
        "",
        &format!("TrustedUserCAKeys {}\n", ca.with_extension("pub").display()),
    )
    .await
    .unwrap();
    let mut ctx = env.core.ssh();
    ctx.settings.use_agent = false;
    SshClient::connect(&ctx, env.host)
        .await
        .unwrap()
        .disconnect()
        .await;
    vault.certify_key(key_id, None).unwrap();
    assert!(SshClient::connect(&ctx, env.host).await.is_err());

    // The same key and cert, this time exclusively through an isolated agent.
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&key)
        .unwrap();
    file.write_all(
        vault
            .key(key_id)
            .unwrap()
            .private_text()
            .unwrap()
            .as_bytes(),
    )
    .unwrap();
    drop(file);
    let socket = env.dir.join("provider.sock");
    let mut agent = tokio::process::Command::new("ssh-agent")
        .args(["-D", "-a"])
        .arg(&socket)
        .kill_on_drop(true)
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        Command::new("ssh-add")
            .arg(&key)
            .env("SSH_AUTH_SOCK", &socket)
            .status()
            .unwrap()
            .success()
    );
    let mut input = forwarding(&env.core, env.host, false);
    input.key_id = None;
    input.agent_socket = Some(socket.to_str().unwrap().into());
    vault.save_host(input).unwrap();
    ctx.settings.use_agent = true;
    SshClient::connect(&ctx, env.host)
        .await
        .unwrap()
        .disconnect()
        .await;
    agent.kill().await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn monitoring_polls_only_an_existing_enabled_shell() {
    let Some(env) = Env::start().await else {
        return;
    };
    assert!(env.core.monitor_host(env.host).await.is_none());
    assert_eq!(env.prompts(), 0);
    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, false)
        .await
        .unwrap();
    let sample = env
        .core
        .monitor_host(env.host)
        .await
        .expect("live shell sample");
    assert!(
        sample.load.is_some()
            && sample.memory_percent.is_some()
            && sample.uptime_seconds.is_some()
            && sample.disk.is_some()
    );
    let mut edit = forwarding(&env.core, env.host, false);
    edit.monitor_off = Some(true);
    env.core.vault.save_host(edit).unwrap();
    assert!(env.core.monitor_host(env.host).await.is_none());
    env.core.terminals.close(id);
    let _ = expect_closed(&mut events).await;
    let mut edit = forwarding(&env.core, env.host, false);
    edit.monitor_off = Some(false);
    env.core.vault.save_host(edit).unwrap();
    assert!(env.core.monitor_host(env.host).await.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn records_ssh_output_without_input_events() {
    let Some(env) = Env::start().await else {
        return;
    };
    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh_recorded(
            &env.core.ssh(),
            env.host,
            SIZE,
            sink,
            false,
            Some(env.dir.clone()),
        )
        .await
        .unwrap();
    env.core
        .terminals
        .write(id, b"echo recorded-42\n".to_vec())
        .unwrap();
    expect_output(&mut events, "recorded-42").await;
    env.core.terminals.close(id);
    let _ = expect_closed(&mut events).await;
    let path = std::fs::read_dir(&env.dir)
        .unwrap()
        .flatten()
        .map(|f| f.path())
        .find(|p| p.extension().is_some_and(|s| s == "cast"))
        .unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("recorded-42"));
    assert!(!text.contains("\"i\","));
    assert!(sshterm_core::recording::read(&path).is_ok());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_team_member_connects_with_a_shared_host_and_key() {
    use sshterm_core::team::{Device, Kind, Snapshot};

    let Some(owner) = Env::start().await else {
        return;
    };
    let member = Core::new(CoreConfig {
        data_dir: owner.dir.join("member"),
        keystore: Box::new(MemoryKeyStore::default()),
        interaction: owner.interaction.clone(),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .unwrap();
    let workspace = Id::new_v4();
    let actor = Id::new_v4();
    let revision = Id::new_v4();
    let device_id = Id::new_v4();
    let recipient = Device::from_seed(&[21; 32]);
    let key_id = owner.core.vault.host(owner.host).unwrap().key_id.unwrap();
    let mut snapshot = Snapshot::default();
    assert!(
        snapshot
            .share(workspace, actor, &owner.core.vault, Kind::Host, owner.host)
            .is_err()
    );
    snapshot
        .share(workspace, actor, &owner.core.vault, Kind::Key, key_id)
        .unwrap();
    snapshot
        .share(workspace, actor, &owner.core.vault, Kind::Host, owner.host)
        .unwrap();
    let content_key = [22; 32];
    let ciphertext = snapshot.seal(workspace, revision, 1, &content_key).unwrap();
    let envelope = Device::wrap(
        &recipient.public_keys().0,
        workspace,
        1,
        device_id,
        &content_key,
    )
    .unwrap();
    let unwrapped = recipient
        .unwrap(workspace, 1, device_id, &envelope)
        .unwrap();
    let summary = Snapshot::open(workspace, revision, 1, &unwrapped, &ciphertext)
        .unwrap()
        .mount(&member.vault, workspace)
        .unwrap();
    let host = summary.hosts[0].id;
    assert_ne!(host, owner.host);
    assert_eq!(
        summary
            .entries
            .iter()
            .find(|entry| entry.id == host)
            .unwrap()
            .modified_by,
        actor
    );
    assert!(member.vault.snapshot().hosts.is_empty());
    assert!(member.vault.snapshot().keys.is_empty());

    let (sink, mut events) = collector();
    let terminal = member
        .terminals
        .open_ssh(&member.ssh(), host, SIZE, sink, false)
        .await
        .unwrap();
    member
        .terminals
        .write(terminal, b"echo team-marker-$((40+2))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "team-marker-42").await;
    member
        .terminals
        .write(terminal, b"exit\n".to_vec())
        .unwrap();
    assert_eq!(expect_closed(&mut events).await, (Some(0), None));
    let files = member.sftp.open(&member.ssh(), host).await.unwrap();
    member
        .sftp
        .list(files.id, &owner.dir.to_string_lossy())
        .await
        .unwrap();
    member.sftp.close(files.id).await;

    member.vault.unmount_team(workspace);
    assert!(member.sftp.open(&member.ssh(), host).await.is_err());
}

#[tokio::test]
async fn quick_terminal_obeys_host_key_decisions_without_saving_a_host() {
    let Some(env) = Env::start().await else {
        return;
    };
    let saved = env.core.vault.host(env.host).unwrap();
    let target = sshterm_core::model::QuickSshTarget {
        address: saved.address.clone(),
        port: saved.port,
        username: saved.username.clone(),
    };
    let terminals = &env.core.terminals;
    let ctx = env.core.ssh();
    env.core.vault.delete_host(env.host).unwrap();
    env.interaction.accept.store(false, Ordering::SeqCst);
    let (sink, _) = collector();
    assert!(matches!(
        terminals
            .open_quick_ssh(&ctx, &target, saved.key_id, SIZE, sink)
            .await,
        Err(Error::HostKeyRejected { .. })
    ));
    assert_eq!(terminals.count(), 0);

    env.interaction.accept.store(true, Ordering::SeqCst);
    env.interaction.once.store(true, Ordering::SeqCst);
    let (sink, mut events) = collector();
    let id = terminals
        .open_quick_ssh(&ctx, &target, saved.key_id, SIZE, sink)
        .await
        .unwrap();
    terminals
        .write(id, b"printf 'quick_%s\\n' connected\n".to_vec())
        .unwrap();
    expect_output(&mut events, "quick_connected").await;
    terminals.close(id);
    let _ = expect_closed(&mut events).await;

    let vault = env.core.vault.snapshot();
    assert!(vault.hosts.is_empty());
    assert!(vault.known_hosts.is_empty());
    assert_eq!(env.prompts(), 2);
}
