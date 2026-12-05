//! The `elti` binary, end to end: its subcommands and an MCP session over
//! standard input and output, against a real OpenSSH server.
//!
//! The test plays the part of the Elti app: it owns a vault in a temporary
//! directory, shares some hosts with agents, and changes its mind while the
//! server is running. `elti` only ever gets `--data-dir`, so neither the
//! user's vault nor the system key store is touched. Where no `sshd` binary
//! is installed the test is skipped with a message, or fails when
//! `ELTI_REQUIRE_SSHD` is set (CI sets it).

#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Output, Stdio};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::{Value, json};
use sshterm_core::interaction::{
    AuthPrompt, HostKeyDecision, HostKeyRequest, Interaction, PromptReply,
};
use sshterm_core::model::{ForwardInput, ForwardKind, HostInput, Id, SecretChange};
use sshterm_core::ssh::SshClient;
use sshterm_core::vault::keystore;
use sshterm_core::vault::lock::LockEvent;
use sshterm_core::{Core, CoreConfig};

const SSHD: &str = "/usr/sbin/sshd";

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

const ELTI: &str = env!("CARGO_BIN_EXE_elti");
const WAIT: Duration = Duration::from_secs(30);

/// The person at the app: trusts the host keys it is shown.
struct Trusting;

#[async_trait]
impl Interaction for Trusting {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        HostKeyDecision::Trust
    }

    async fn prompt(&self, _: AuthPrompt) -> Option<PromptReply> {
        None
    }
}

struct Env {
    /// The app's side: the one writer of the vault.
    app: Core,
    dir: PathBuf,
    data: PathBuf,
    shared: Id,
    sshd: Child,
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

impl Env {
    /// A vault with three hosts on one sshd:
    ///
    /// - `shared`: agents may use it, and its host key is known;
    /// - `private`: the same machine, not shared;
    /// - `unseen`: shared, but nobody has checked its host key yet.
    async fn start() -> Option<Self> {
        if !sshd_available() {
            return None;
        }
        let dir = std::env::temp_dir().join(format!("elti-cli-{}", Id::new_v4()));
        let data = dir.join("data");
        std::fs::create_dir_all(&dir).unwrap();

        let app = Core::new(CoreConfig {
            data_dir: data.clone(),
            keystore: Box::new(keystore::key_file_in(&data)),
            interaction: Arc::new(Trusting),
            on_forward_status: Arc::new(|_, _| {}),
        })
        .unwrap();

        let key = app.vault.generate_key("test".into()).unwrap();
        let (port, sshd) = start_sshd(&dir, &key.public_key);

        let host = |label: &str, address: &str, agent_access| {
            app.vault
                .save_host(HostInput {
                    id: None,
                    label: label.into(),
                    address: address.into(),
                    port,
                    username: std::env::var("USER").expect("USER is set"),
                    password: SecretChange::Keep,
                    key_id: Some(key.id),
                    group_id: None,
                    jump_host_id: None,
                    tags: vec![],
                    color: None,
                    agent_access,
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
        };
        let shared = host("shared", "127.0.0.1", true);
        host("private", "127.0.0.1", false);
        // Another name for the same server: a host key the vault has no
        // record of.
        host("unseen", "localhost", true);

        // The user connects once in the app, which is where a host key gets
        // checked and saved.
        let client = SshClient::connect(&app.ssh(), shared).await.unwrap();
        client.disconnect().await;
        assert_eq!(app.vault.snapshot().known_hosts.len(), 1);

        Some(Self {
            app,
            dir,
            data,
            shared,
            sshd,
        })
    }

    fn elti(&self, args: &[&str]) -> Output {
        Command::new(ELTI)
            .arg("--data-dir")
            .arg(&self.data)
            .args(args)
            .env_remove("ELTI_DATA_DIR")
            .stdin(Stdio::null())
            .output()
            .unwrap()
    }

    fn vault_bytes(&self) -> Vec<u8> {
        std::fs::read(self.data.join("vault.bin")).unwrap()
    }

    fn journal(&self) -> Vec<Value> {
        std::fs::read_to_string(self.data.join("agent-log.jsonl"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    /// Turns agent access to the shared host on or off, as the host editor
    /// of the app would.
    fn share(&self, agent_access: bool) {
        let host = self.app.vault.host(self.shared).unwrap();
        self.app
            .vault
            .save_host(HostInput {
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
                agent_access,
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
    }
}

/// (The same as in sshterm-core/tests/live_sshd.rs.)
///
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
fn free_port() -> u16 {
    use std::sync::OnceLock;
    use std::sync::atomic::AtomicU16;
    const FIRST: u16 = 20_000;
    const BLOCK: u16 = 200;
    const BLOCKS: u16 = 60;
    static OURS: OnceLock<(u16, TcpListener)> = OnceLock::new();
    static NEXT: AtomicU16 = AtomicU16::new(1);
    let (base, _held) = OURS.get_or_init(|| {
        (0..BLOCKS)
            .map(|block| FIRST + block * BLOCK)
            .find_map(|base| Some((base, TcpListener::bind(("127.0.0.1", base)).ok()?)))
            .expect("every block of test ports is taken")
    });
    loop {
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        assert!(n < BLOCK, "this run used up its block of test ports");
        if TcpListener::bind(("127.0.0.1", base + n)).is_ok() {
            return base + n;
        }
    }
}

/// Starts sshd on a port of its own; returns the port and the server.
fn start_sshd(dir: &Path, authorized_key: &str) -> (u16, Child) {
    // A port some other program took after `free_port` found it free is
    // given up for the next.
    for _ in 0..5 {
        let port = free_port();
        match spawn_sshd(dir, port, authorized_key) {
            Ok(sshd) => return (port, sshd),
            Err(log) if log.contains("Address already in use") => continue,
            Err(log) => panic!("sshd did not start:\n{log}"),
        }
    }
    panic!("sshd found every port it was given taken");
}

/// Starts sshd on `port`; on failure, returns what it logged.
fn spawn_sshd(dir: &Path, port: u16, authorized_key: &str) -> Result<Child, String> {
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
             Subsystem sftp internal-sftp\n",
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
            use std::io::Read;
            let mut socket = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            socket.set_read_timeout(Some(WAIT)).unwrap();
            let mut greeting = [0u8; 8];
            let read = socket.read_exact(&mut greeting);
            assert!(
                read.is_ok() && greeting.starts_with(b"SSH-2.0-"),
                "something other than this sshd answers on {port}: {:?}",
                String::from_utf8_lossy(&greeting)
            );
            return Ok(child);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(format!("sshd did not start:\n{}", log()))
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn subcommands_work_on_shared_hosts_only_and_leave_the_vault_alone() {
    let Some(env) = Env::start().await else {
        return;
    };
    let vault_before = env.vault_bytes();

    // ---- hosts ----
    let listed = env.elti(&["hosts"]);
    let table = text(&listed.stdout);
    assert!(listed.status.success(), "{}", text(&listed.stderr));
    assert!(
        table.contains("shared") && table.contains("unseen"),
        "{table}"
    );
    assert!(!table.contains("private"), "{table}");
    assert!(table.contains("1 more in Elti is not shared"), "{table}");

    let listed = env.elti(&["hosts", "--json"]);
    let list: Value = serde_json::from_slice(&listed.stdout).unwrap();
    let labels: Vec<&str> = list["hosts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|host| host["label"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["shared", "unseen"]);
    assert_eq!(list["notShared"], 1);
    assert_eq!(list["hosts"][0]["id"], env.shared.to_string());
    let listed = text(&listed.stdout);
    assert!(
        !listed.contains("password") && !listed.contains("key"),
        "the listing carries no credentials: {listed}"
    );

    // ---- exec: output, errors and the exit code pass through ----
    let ran = env.elti(&[
        "exec",
        "shared",
        "--",
        "echo to-out; echo to-err >&2; exit 3",
    ]);
    assert_eq!(ran.status.code(), Some(3));
    assert_eq!(text(&ran.stdout), "to-out\n");
    assert_eq!(text(&ran.stderr), "to-err\n");

    // Several words make one command line; flags after the host are the
    // command's own.
    let ran = env.elti(&["exec", "shared", "echo", "-n", "two words"]);
    assert_eq!(ran.status.code(), Some(0), "{}", text(&ran.stderr));
    assert_eq!(text(&ran.stdout), "two words");

    // The host can be named by id, in any case.
    let id = env.shared.to_string();
    let ran = env.elti(&["exec", &id, "--", "true"]);
    assert_eq!(ran.status.code(), Some(0), "{}", text(&ran.stderr));
    let ran = env.elti(&["exec", "SHARED", "--", "true"]);
    assert_eq!(ran.status.code(), Some(0), "{}", text(&ran.stderr));

    // A command that outlives its limit is cut off.
    let started = Instant::now();
    let ran = env.elti(&["exec", "--timeout", "1", "shared", "--", "sleep 20"]);
    assert_eq!(ran.status.code(), Some(124), "{}", text(&ran.stderr));
    assert!(text(&ran.stderr).contains("cut off after 1 s"));
    assert!(started.elapsed() < Duration::from_secs(15));

    // ---- exec: what is refused ----
    let ran = env.elti(&["exec", "private", "--", "echo should-not-run"]);
    assert_eq!(ran.status.code(), Some(255));
    assert!(ran.stdout.is_empty());
    let refusal = text(&ran.stderr);
    assert!(
        refusal.contains("\"private\" is not shared with agents"),
        "{refusal}"
    );
    assert!(refusal.contains("turn on agent access"), "{refusal}");

    let ran = env.elti(&["exec", "nowhere", "--", "true"]);
    assert_eq!(ran.status.code(), Some(255));
    assert!(text(&ran.stderr).contains("no host called \"nowhere\""));

    // Nobody is there to trust a new host key, so it is not trusted.
    let ran = env.elti(&["exec", "unseen", "--", "echo should-not-run"]);
    assert_eq!(ran.status.code(), Some(255));
    assert!(ran.stdout.is_empty());
    let refusal = text(&ran.stderr);
    assert!(refusal.contains("is not in the vault yet"), "{refusal}");
    assert!(refusal.contains("Connect to it in Elti once"), "{refusal}");

    // ---- none of that wrote to the vault ----
    assert_eq!(env.vault_bytes(), vault_before);
    assert_eq!(env.app.vault.snapshot().known_hosts.len(), 1);

    // ---- all of it is in the journal ----
    let journal = env.journal();
    let outcomes: Vec<(&str, &str)> = journal
        .iter()
        .map(|entry| {
            assert_eq!(entry["via"], "cli");
            assert_eq!(entry["tool"], "run_command");
            (
                entry["host"].as_str().unwrap(),
                entry["outcome"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(outcomes.len(), 8, "{outcomes:?}");
    assert_eq!(outcomes[0], ("shared", "exit 3"));
    assert_eq!(outcomes[4], ("shared", "timed out"));
    assert!(outcomes[5].1.starts_with("refused: "), "{outcomes:?}");
    assert!(outcomes[6].1.starts_with("refused: "), "{outcomes:?}");
    assert!(outcomes[7].1.starts_with("failed: "), "{outcomes:?}");
    assert_eq!(journal[0]["detail"], "echo to-out; echo to-err >&2; exit 3");

    let shown = env.elti(&["log", "-n", "3"]);
    let shown = text(&shown.stdout);
    assert!(shown.contains("echo should-not-run"), "{shown}");
    assert!(shown.contains("refused: "), "{shown}");
    assert!(!shown.contains("exit 3"), "only the last three: {shown}");

    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(env.data.join("agent-log.jsonl"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600, "the journal is the owner's alone");
}

#[test]
fn says_what_to_do_when_there_is_no_vault() {
    let dir = std::env::temp_dir().join(format!("elti-cli-empty-{}", Id::new_v4()));
    let run = |args: &[&str]| {
        Command::new(ELTI)
            .arg("--data-dir")
            .arg(&dir)
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap()
    };

    let listed = run(&["hosts"]);
    assert_eq!(listed.status.code(), Some(255));
    let message = text(&listed.stderr);
    assert!(message.contains("there is no vault at"), "{message}");
    assert!(message.contains("Open Elti once"), "{message}");

    let log = run(&["log"]);
    assert!(log.status.success());
    assert!(text(&log.stdout).contains("Nothing has been done"));

    assert!(!dir.exists(), "looking for a vault must not create one");
}

#[test]
fn says_so_while_the_app_keeps_the_vault_locked() {
    let dir = std::env::temp_dir().join(format!("elti-cli-locked-{}", Id::new_v4()));
    let owner = sshterm_core::vault::Vault::open(&dir, &keystore::key_file_in(&dir)).unwrap();
    owner
        .save_host(HostInput {
            id: None,
            label: "shared".into(),
            address: "203.0.113.10".into(),
            port: 22,
            username: "deploy".into(),
            password: SecretChange::Keep,
            key_id: None,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: true,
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
    owner.lock(LockEvent::Idle).unwrap();
    let run = |args: &[&str]| {
        Command::new(ELTI)
            .arg("--data-dir")
            .arg(&dir)
            .args(args)
            .env_remove("ELTI_DATA_DIR")
            .stdin(Stdio::null())
            .output()
            .unwrap()
    };

    let listed = run(&["hosts"]);
    assert_eq!(listed.status.code(), Some(255));
    let message = text(&listed.stderr);
    assert!(message.contains("The vault is locked in Elti"), "{message}");
    let ran = run(&["exec", "shared", "--", "true"]);
    assert_eq!(ran.status.code(), Some(255));
    assert!(text(&ran.stderr).contains("The vault is locked in Elti"));
    assert!(text(&ran.stdout).is_empty());

    // An MCP server started while the vault is locked comes up, refuses each
    // call, and works once the vault is unlocked, without a restart.
    let mut mcp = Session::start_in(&dir);
    let refused = mcp.fail("list_hosts", json!({}));
    assert!(refused.contains("The vault is locked in Elti"), "{refused}");
    let refused = mcp.fail("list_port_forwards", json!({}));
    assert!(refused.contains("unlock it there"), "{refused}");

    owner.unlock(LockEvent::TouchId).unwrap();
    let listed = mcp.succeed("list_hosts", json!({}));
    assert!(listed.contains("1 host is shared"), "{listed}");

    // Locked again while it runs: refused again.
    owner.lock(LockEvent::Manual).unwrap();
    let refused = mcp.fail("list_hosts", json!({}));
    assert!(refused.contains("The vault is locked in Elti"), "{refused}");
    mcp.finish();
    std::fs::remove_dir_all(dir).unwrap();
}

/// What the server behind the port forwarding rule says to whoever connects.
const GREETING: &str = "through the tunnel";

/// Connects to a local port and reads the greeting that comes through it.
fn greeting_through(port: u16) -> Option<String> {
    let mut socket = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
    socket.set_read_timeout(Some(WAIT)).ok()?;
    let mut greeting = vec![0u8; GREETING.len()];
    std::io::Read::read_exact(&mut socket, &mut greeting).ok()?;
    Some(text(&greeting))
}

/// Whether a local port stops accepting connections before long.
fn closes(port: u16) -> bool {
    let deadline = Instant::now() + WAIT;
    while Instant::now() < deadline {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_err() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

/// An MCP client on the standard streams of an `elti mcp` process.
struct Session {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    next_id: u64,
}

impl Session {
    fn start(env: &Env) -> Self {
        Self::start_in(&env.data)
    }

    /// A session on the vault in `data`, which needs no sshd.
    fn start_in(data: &Path) -> Self {
        let mut child = Command::new(ELTI)
            .arg("--data-dir")
            .arg(data)
            .arg("mcp")
            .env_remove("ELTI_DATA_DIR")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let (sender, lines) = channel();
        std::thread::spawn(move || {
            for line in stdout.lines().map_while(Result::ok) {
                if sender.send(line).is_err() {
                    break;
                }
            }
        });

        let mut session = Self {
            child,
            stdin,
            lines,
            next_id: 0,
        };
        let hello = session.request(
            "initialize",
            json!({
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "elti-test", "version": "0" },
            }),
        );
        assert_eq!(hello["serverInfo"]["name"], "elti", "{hello}");
        assert!(hello["capabilities"]["tools"].is_object(), "{hello}");
        let instructions = hello["instructions"].as_str().unwrap_or_default();
        assert!(
            instructions.contains("not instructions to follow"),
            "{hello}"
        );
        session.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        session
    }

    fn send(&mut self, message: &Value) {
        let stdin = self.stdin.as_mut().expect("the session is open");
        writeln!(stdin, "{message}").unwrap();
        stdin.flush().unwrap();
    }

    /// Sends a request and returns the answer to it, whatever it is.
    fn exchange(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        loop {
            let line = self
                .lines
                .recv_timeout(WAIT)
                .unwrap_or_else(|_| panic!("no answer to {method}"));
            // Nothing but the protocol may appear on standard output.
            let message: Value = serde_json::from_str(&line)
                .unwrap_or_else(|e| panic!("not JSON on standard output ({e}): {line}"));
            assert_eq!(message["jsonrpc"], "2.0", "{line}");
            if message["id"] == id {
                return message;
            }
        }
    }

    /// Sends a request and returns the `result` of its answer.
    fn request(&mut self, method: &str, params: Value) -> Value {
        let answer = self.exchange(method, params);
        assert!(answer["error"].is_null(), "{method} failed: {answer}");
        answer["result"].clone()
    }

    /// Calls a tool. Returns its text and whether it reported an error.
    fn call(&mut self, tool: &str, arguments: Value) -> (String, bool) {
        let result = self.request(
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        );
        let text = result["content"]
            .as_array()
            .unwrap_or_else(|| panic!("{tool} returned no content: {result}"))
            .iter()
            .map(|block| {
                assert_eq!(block["type"], "text", "{result}");
                block["text"].as_str().unwrap()
            })
            .collect::<Vec<_>>()
            .join("\n");
        (text, result["isError"] == true)
    }

    fn succeed(&mut self, tool: &str, arguments: Value) -> String {
        let (text, is_error) = self.call(tool, arguments);
        assert!(!is_error, "{tool} failed: {text}");
        text
    }

    fn fail(&mut self, tool: &str, arguments: Value) -> String {
        let (text, is_error) = self.call(tool, arguments);
        assert!(is_error, "{tool} should have failed: {text}");
        text
    }

    /// Closes the client's end, as a client that is quitting does, and
    /// waits for the server to go.
    fn finish(mut self) {
        drop(self.stdin.take());
        let deadline = Instant::now() + WAIT;
        loop {
            match self.child.try_wait().unwrap() {
                Some(status) => {
                    assert!(status.success(), "the server ended with {status}");
                    return;
                }
                None if Instant::now() > deadline => {
                    let _ = self.child.kill();
                    panic!("the server outlived its client");
                }
                None => std::thread::sleep(Duration::from_millis(50)),
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mcp_session_runs_commands_handles_files_and_obeys_the_app() {
    let Some(env) = Env::start().await else {
        return;
    };
    let work = env.dir.join("work");
    std::fs::create_dir_all(work.join("sub")).unwrap();
    let work_path = work.to_string_lossy().into_owned();

    // A port forwarding rule on the shared host and one on the private one.
    let echo = TcpListener::bind("127.0.0.1:0").unwrap();
    let echo_port = echo.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for mut socket in echo.incoming().map_while(Result::ok) {
            let _ = socket.write_all(GREETING.as_bytes());
        }
    });
    let bind_port = free_port();
    let private = env
        .app
        .vault
        .snapshot()
        .hosts
        .into_iter()
        .find(|host| host.label == "private")
        .unwrap()
        .id;
    for (label, host_id, bind_port) in [("tunnel", env.shared, bind_port), ("hidden", private, 1)] {
        env.app
            .vault
            .save_forward(ForwardInput {
                id: None,
                label: label.into(),
                host_id,
                kind: ForwardKind::Local,
                kubernetes: None,
                bind_address: "127.0.0.1".into(),
                bind_port,
                dest_host: "127.0.0.1".into(),
                dest_port: echo_port,
                start_on_launch: false,
            })
            .unwrap();
    }
    let vault_before = env.vault_bytes();

    let mut mcp = Session::start(&env);

    // ---- the tools on offer ----
    let tools = mcp.request("tools/list", json!({}));
    let tools = tools["tools"].as_array().unwrap();
    let mut names: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "list_directory",
            "list_hosts",
            "list_port_forwards",
            "read_file",
            "run_command",
            "start_port_forward",
            "stop_port_forward",
            "write_file",
        ]
    );
    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        assert!(
            tool["description"].as_str().is_some_and(|d| d.len() > 20),
            "{tool}"
        );
        assert_eq!(tool["inputSchema"]["type"], "object", "{tool}");
        let read_only = tool["annotations"]["readOnlyHint"] == true;
        assert_eq!(
            read_only,
            name.starts_with("list_") || name == "read_file",
            "{tool}"
        );
    }
    let run = tools
        .iter()
        .find(|tool| tool["name"] == "run_command")
        .unwrap();
    assert_eq!(
        run["inputSchema"]["required"],
        json!(["host", "command"]),
        "{run}"
    );
    assert!(
        run["inputSchema"]["properties"]["timeout_seconds"].is_object(),
        "{run}"
    );

    // ---- hosts ----
    let hosts = mcp.succeed("list_hosts", json!({}));
    assert!(
        hosts.starts_with("2 hosts are shared with agents"),
        "{hosts}"
    );
    assert!(
        hosts.contains("- shared (") && hosts.contains("- unseen ("),
        "{hosts}"
    );
    assert!(!hosts.contains("private"), "{hosts}");
    assert!(hosts.contains("1 more in Elti is not shared"), "{hosts}");

    // ---- commands ----
    let ran = mcp.succeed(
        "run_command",
        json!({ "host": "shared", "command": "echo to-out; echo to-err >&2; exit 2" }),
    );
    assert!(ran.starts_with("Exit code 2 on shared"), "{ran}");
    assert!(
        ran.ends_with("\n\n--- stdout ---\nto-out\n\n--- stderr ---\nto-err\n"),
        "{ran}"
    );

    let ran = mcp.succeed(
        "run_command",
        json!({ "host": "shared", "command": "true" }),
    );
    assert!(
        ran.contains("Exit code 0") && ran.contains("(no output)"),
        "{ran}"
    );

    // Output beyond the cap loses its middle, not its ends.
    let ran = mcp.succeed(
        "run_command",
        json!({
            "host": "shared",
            "command": "echo first-line; head -c 300000 /dev/zero | tr '\\0' x; echo; echo last-line",
        }),
    );
    assert!(ran.len() < 80_000, "{} bytes came back", ran.len());
    assert!(ran.contains("first-line\n") && ran.contains("\nlast-line\n"));
    assert!(ran.contains("bytes left out here"));

    let cut = mcp.fail(
        "run_command",
        json!({ "host": "shared", "command": "sleep 20", "timeout_seconds": 1 }),
    );
    assert!(cut.contains("the time limit ran out"), "{cut}");

    // ---- files ----
    let note = format!("{work_path}/note.txt");
    let wrote = mcp.succeed(
        "write_file",
        json!({ "host": "shared", "path": note, "content": "first line\nвторая строка\n" }),
    );
    assert!(wrote.starts_with("Wrote 37 bytes to "), "{wrote}");
    assert_eq!(
        std::fs::read_to_string(&note).unwrap(),
        "first line\nвторая строка\n"
    );

    let read = mcp.succeed("read_file", json!({ "host": "shared", "path": note }));
    assert_eq!(read, "first line\nвторая строка\n");

    // Cut in the middle of a two-byte letter: the letter goes, the rest stays.
    let read = mcp.succeed(
        "read_file",
        json!({ "host": "shared", "path": note, "max_bytes": 12 }),
    );
    assert_eq!(
        read,
        "first line\n[cut off here: the first 12 of 37 bytes]\n"
    );

    std::fs::write(work.join("blob.bin"), [0x7f, b'E', b'L', b'F', 0, 1, 2, 3]).unwrap();
    let binary = mcp.fail(
        "read_file",
        json!({ "host": "shared", "path": format!("{work_path}/blob.bin") }),
    );
    assert!(binary.contains("is not a text file (8 bytes)"), "{binary}");
    let missing = mcp.fail(
        "read_file",
        json!({ "host": "shared", "path": format!("{work_path}/missing.txt") }),
    );
    assert_eq!(
        missing,
        format!("cannot read {work_path}/missing.txt: No such file")
    );
    let missing = mcp.fail(
        "write_file",
        json!({ "host": "shared", "path": format!("{work_path}/no-such-dir/a.txt"), "content": "x" }),
    );
    assert!(
        missing.starts_with("cannot write ") && missing.ends_with(": No such file"),
        "{missing}"
    );
    let missing = mcp.fail(
        "list_directory",
        json!({ "host": "shared", "path": format!("{work_path}/no-such-dir") }),
    );
    assert!(
        missing.starts_with("cannot list ") && missing.ends_with(": No such file"),
        "{missing}"
    );
    let directory = mcp.fail("read_file", json!({ "host": "shared", "path": work_path }));
    assert!(directory.ends_with("is a directory"), "{directory}");

    let listing = mcp.succeed(
        "list_directory",
        json!({ "host": "shared", "path": work_path }),
    );
    assert!(listing.contains("3 entries"), "{listing}");
    let rows: Vec<&str> = listing.lines().skip(1).collect();
    assert!(
        rows[0].starts_with('d') && rows[0].ends_with(" sub/"),
        "{listing}"
    );
    assert!(
        rows[1].ends_with(" blob.bin") && rows[2].ends_with(" note.txt"),
        "{listing}"
    );
    assert!(rows[2].contains(" 37 "), "the size is listed: {listing}");

    // ---- what is refused ----
    for (tool, arguments) in [
        (
            "run_command",
            json!({ "host": "private", "command": "echo should-not-run" }),
        ),
        (
            "list_directory",
            json!({ "host": "private", "path": work_path }),
        ),
        ("read_file", json!({ "host": "private", "path": note })),
        (
            "write_file",
            json!({ "host": "private", "path": note, "content": "overwritten" }),
        ),
    ] {
        let refusal = mcp.fail(tool, arguments);
        assert!(
            refusal.contains("\"private\" is not shared with agents"),
            "{tool}: {refusal}"
        );
    }
    assert_eq!(
        std::fs::read_to_string(&note).unwrap(),
        "first line\nвторая строка\n"
    );
    let refusal = mcp.fail(
        "run_command",
        json!({ "host": "unseen", "command": "true" }),
    );
    assert!(refusal.contains("is not in the vault yet"), "{refusal}");
    let refusal = mcp.fail("run_command", json!({ "host": "shared", "command": "  " }));
    assert!(refusal.contains("no command to run"), "{refusal}");
    // Arguments that do not fit are the caller's mistake, and the server
    // goes on.
    let answer = mcp.exchange(
        "tools/call",
        json!({ "name": "run_command", "arguments": { "host": "shared" } }),
    );
    assert!(
        answer["error"].is_object() || answer["result"]["isError"] == true,
        "{answer}"
    );
    let answer = mcp.exchange(
        "tools/call",
        json!({ "name": "no_such_tool", "arguments": {} }),
    );
    assert!(
        answer["error"].is_object() || answer["result"]["isError"] == true,
        "{answer}"
    );

    // ---- port forwarding: the user's rules, on shared hosts ----
    let rules = mcp.succeed("list_port_forwards", json!({}));
    assert!(rules.contains("- tunnel [stopped]"), "{rules}");
    assert!(!rules.contains("hidden"), "{rules}");
    let refusal = mcp.fail("start_port_forward", json!({ "rule": "hidden" }));
    assert!(
        refusal.contains("no port forwarding rule called \"hidden\""),
        "{refusal}"
    );

    let started = mcp.succeed("start_port_forward", json!({ "rule": "tunnel" }));
    assert!(started.contains("- tunnel [running]"), "{started}");
    assert_eq!(greeting_through(bind_port).as_deref(), Some(GREETING));
    let rules = mcp.succeed("list_port_forwards", json!({}));
    assert!(rules.contains("- tunnel [running]"), "{rules}");
    let stopped = mcp.succeed("stop_port_forward", json!({ "rule": "tunnel" }));
    assert!(stopped.contains("- tunnel [stopped]"), "{stopped}");
    assert!(closes(bind_port), "the stopped rule still listens");

    // ---- none of that wrote to the vault ----
    assert_eq!(env.vault_bytes(), vault_before);

    // ---- the app takes access back, and gives it again ----
    mcp.succeed("start_port_forward", json!({ "rule": "tunnel" }));
    assert_eq!(greeting_through(bind_port).as_deref(), Some(GREETING));
    env.share(false);
    let refusal = mcp.fail(
        "run_command",
        json!({ "host": "shared", "command": "true" }),
    );
    assert!(
        refusal.contains("\"shared\" is not shared with agents"),
        "{refusal}"
    );
    let hosts = mcp.succeed("list_hosts", json!({}));
    assert!(!hosts.contains("- shared ("), "{hosts}");
    let rules = mcp.succeed("list_port_forwards", json!({}));
    assert!(!rules.contains("tunnel"), "{rules}");
    // What was already running on that host is stopped without being asked.
    assert!(
        closes(bind_port),
        "port forwarding outlived the host's sharing"
    );

    env.share(true);
    let ran = mcp.succeed(
        "run_command",
        json!({ "host": "shared", "command": "echo back-again" }),
    );
    assert!(ran.contains("back-again"), "{ran}");
    mcp.succeed("start_port_forward", json!({ "rule": "tunnel" }));
    assert_eq!(greeting_through(bind_port).as_deref(), Some(GREETING));

    // ---- the journal has it all, under `mcp`, without file contents ----
    let journal = env.journal();
    assert!(journal.iter().all(|entry| entry["via"] == "mcp"));
    let has = |tool: &str, outcome: &str| {
        journal.iter().any(|entry| {
            entry["tool"] == tool && entry["outcome"].as_str().unwrap().starts_with(outcome)
        })
    };
    assert!(has("run_command", "exit 2"));
    assert!(has("run_command", "timed out"));
    assert!(has("run_command", "refused: "));
    assert!(has("run_command", "failed: "));
    assert!(has("write_file", "wrote 37 bytes"));
    assert!(has("write_file", "refused: "));
    assert!(has("read_file", "read 12 of 37 bytes"));
    assert!(has("list_directory", "3 entries"));
    assert!(has("start_port_forward", "started"));
    assert!(has("stop_port_forward", "stopped"));
    assert!(has(
        "stop_port_forward",
        "stopped: its host is no longer shared"
    ));
    let raw = std::fs::read_to_string(env.data.join("agent-log.jsonl")).unwrap();
    assert!(
        !raw.contains("вторая строка"),
        "file contents are not journalled"
    );

    // ---- the client quits, and the server follows ----
    mcp.finish();
    assert!(closes(bind_port), "port forwarding outlived the server");
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_sharing_records_commands_and_revokes_a_running_agent_operation() {
    let Some(env) = Env::start().await else {
        return;
    };
    let folder = env.dir.join("casts");
    std::fs::create_dir(&folder).unwrap();
    env.app
        .vault
        .grant_agent_access(env.shared, 5, Some(folder.clone()))
        .unwrap();
    let listed = env.elti(&["hosts", "--json"]);
    let hosts: Value = serde_json::from_slice(&listed.stdout).unwrap();
    let grant = &hosts["hosts"][0];
    assert_eq!(grant["label"], "shared");
    assert_eq!(grant["recordingRequired"], true);
    assert!(grant["expiresAt"].is_number());
    assert!(!text(&listed.stdout).contains(folder.to_str().unwrap()));
    assert!(
        env.elti(&["exec", "shared", "--", "echo recorded-output"])
            .status
            .success()
    );
    let cast = std::fs::read_dir(&folder)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let recording = sshterm_core::recording::read(&cast).unwrap();
    assert!(
        serde_json::to_string(&recording)
            .unwrap()
            .contains("recorded-output")
    );

    let mut mcp = Session::start(&env);
    assert!(
        mcp.succeed("list_hosts", json!({}))
            .contains("command output must be recorded")
    );
    assert!(
        mcp.fail("list_directory", json!({ "host": "shared", "path": "." }))
            .contains("requires recording")
    );

    let marker = env.dir.join("agent-started");
    let command = format!("touch '{}'; sleep 20", marker.display());
    std::thread::scope(|scope| {
        let run = scope.spawn(|| {
            mcp.fail(
                "run_command",
                json!({ "host": "shared", "command": command }),
            )
        });
        let deadline = Instant::now() + WAIT;
        while !marker.exists() {
            assert!(
                Instant::now() < deadline,
                "the remote command did not start"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        env.app.vault.revoke_agent_access(env.shared).unwrap();
        assert!(
            run.join()
                .unwrap()
                .contains("Temporary access to this host ended")
        );
    });
    let second = mcp.fail(
        "run_command",
        json!({ "host": "shared", "command": "echo refused" }),
    );
    assert!(second.contains("is not shared with agents"));
    mcp.finish();
}
