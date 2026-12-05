//! An SSH server in the test process, for what a real OpenSSH server cannot
//! be made to do on demand: list the sign-in methods it is told to, take a
//! password or the answers to its questions without PAM or root, send rounds
//! of questions with nothing in them, hold a session and then drop the
//! connection under it, write any amount of output.
//!
//! It runs on russh's server side, on a loopback port of its own, and notes
//! everything a client asks of it, in order, for the tests to compare.

use std::borrow::Cow;
use std::collections::HashMap;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use russh::keys::{Algorithm, Certificate, HashAlg, PrivateKey, PublicKey};
use russh::server::{self, Auth, Msg, PublicKeyOffer, Response, Session, VerifiedPublicKey};
use russh::{Channel, ChannelId, MethodKind, MethodSet};
use tokio::net::TcpListener;

/// What a client did, as the server saw it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Seen {
    /// The "none" method, which lists the others.
    None,
    /// A public key offered, by its SHA-256 fingerprint.
    Key(String),
    /// A password, as typed.
    Password(String),
    /// Keyboard-interactive begun.
    Questions,
    /// The answers to one round of questions (none for a round without).
    Answers(Vec<String>),
    /// A terminal of this size.
    Pty {
        cols: u32,
        rows: u32,
    },
    /// The terminal was resized.
    Resize {
        cols: u32,
        rows: u32,
    },
    Shell,
    Exec(String),
}

/// One round of keyboard-interactive questions: `(prompt, echo)`.
#[derive(Debug, Clone, Default)]
pub(crate) struct Round {
    pub name: String,
    pub instructions: String,
    pub prompts: Vec<(String, bool)>,
}

impl Round {
    pub(crate) fn asking(prompts: &[(&str, bool)]) -> Self {
        Self {
            prompts: prompts
                .iter()
                .map(|(prompt, echo)| ((*prompt).to_owned(), *echo))
                .collect(),
            ..Self::default()
        }
    }

    /// A round with nothing to answer, as some servers send.
    pub(crate) fn empty() -> Self {
        Self::default()
    }
}

/// How the server behaves.
#[derive(Clone)]
pub(crate) struct Script {
    /// What it lists after "none" and after every refusal.
    pub methods: Vec<MethodKind>,
    /// The password it takes.
    pub password: Option<String>,
    /// The key it takes.
    pub key: Option<PublicKey>,
    /// With `key`: the key is only a first step, after which these are
    /// listed (`AuthenticationMethods publickey,keyboard-interactive`).
    pub after_key: Option<Vec<MethodKind>>,
    /// The rounds of keyboard-interactive, in order.
    pub rounds: Vec<Round>,
    /// The answers that let the user in, all rounds' put together.
    pub answers: Vec<String>,
    /// Refused passwords after which password is no longer listed.
    pub passwords_allowed: usize,
    /// Refused answers after which keyboard-interactive is no longer listed.
    pub answers_allowed: usize,
    /// Lets anyone in without asking for anything ("none").
    pub anyone: bool,
    /// Commands run for real, by `sh`, with only this directory on `PATH`
    /// (a fake `docker` and the few tools it needs), their input from the
    /// channel and their output back to it.
    pub path: Option<std::path::PathBuf>,
}

impl Script {
    /// A server that lets anyone in.
    pub(crate) fn open() -> Self {
        Self {
            anyone: true,
            ..Self::default()
        }
    }
}

impl Default for Script {
    fn default() -> Self {
        Self {
            methods: Vec::new(),
            password: None,
            key: None,
            after_key: None,
            rounds: Vec::new(),
            answers: Vec::new(),
            passwords_allowed: usize::MAX,
            answers_allowed: usize::MAX,
            anyone: false,
            path: None,
        }
    }
}

struct State {
    script: Script,
    seen: Mutex<Vec<Seen>>,
    /// The connections so far, to drop them all at once as a network that
    /// went away would.
    sockets: Mutex<Vec<std::net::TcpStream>>,
}

impl State {
    fn cut(&self) {
        for socket in self.sockets.lock().unwrap().drain(..) {
            let _ = socket.shutdown(std::net::Shutdown::Both);
        }
    }
}

pub(crate) struct TestServer {
    pub port: u16,
    /// The key it proves itself with.
    pub host_key: PublicKey,
    state: Arc<State>,
}

impl TestServer {
    pub(crate) async fn start(script: Script) -> Self {
        Self::start_with(script, None).await
    }

    /// A server that proves itself with a certificate of its key, signed by
    /// `ca`, to clients that ask for one.
    pub(crate) async fn start_with(script: Script, ca: Option<&PrivateKey>) -> Self {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let host_key = key.public_key().clone();
        let certificates = ca
            .map(|ca| certificate(key.public_key(), ca))
            .into_iter()
            .collect();
        let config = Arc::new(server::Config {
            keys: vec![key],
            certificates,
            // Refusals are answered at once: these servers are not under attack.
            auth_rejection_time: std::time::Duration::ZERO,
            auth_rejection_time_initial: Some(std::time::Duration::ZERO),
            max_auth_attempts: 100,
            methods: MethodSet::from(&script.methods[..]),
            ..Default::default()
        });
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(State {
            script,
            seen: Mutex::default(),
            sockets: Mutex::default(),
        });
        let accepting = state.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let handler = Connection {
                    state: accepting.clone(),
                    round: 0,
                    answers: Vec::new(),
                    passwords_refused: 0,
                    answers_refused: 0,
                    key_taken: false,
                    deaf: Arc::default(),
                    inputs: HashMap::new(),
                };
                let deaf = handler.deaf.clone();
                // A second handle on the socket, to shut it down from outside.
                let socket = socket.into_std().unwrap();
                accepting
                    .sockets
                    .lock()
                    .unwrap()
                    .push(socket.try_clone().unwrap());
                let socket = Deafened {
                    socket: tokio::net::TcpStream::from_std(socket).unwrap(),
                    deaf,
                };
                let config = config.clone();
                tokio::spawn(async move {
                    if let Ok(session) = server::run_stream(config, socket, handler).await {
                        let _ = session.await;
                    }
                });
            }
        });
        Self {
            port,
            host_key,
            state,
        }
    }

    /// What clients did so far, in order.
    pub(crate) fn seen(&self) -> Vec<Seen> {
        self.state.seen.lock().unwrap().clone()
    }

    /// What clients did that `pick` cares for.
    pub(crate) fn seen_where(&self, pick: impl Fn(&Seen) -> bool) -> Vec<Seen> {
        self.seen().into_iter().filter(|seen| pick(seen)).collect()
    }

    /// How many connections were made to it (asked by tests that run
    /// commands for real, which need a Unix shell).
    #[cfg(unix)]
    pub(crate) fn connections(&self) -> usize {
        self.state.sockets.lock().unwrap().len()
    }

    /// Drops every open connection at once, without a goodbye.
    pub(crate) fn cut(&self) {
        self.state.cut();
    }
}

/// A host certificate of `key`, signed by `ca`, valid for an hour.
pub(crate) fn certificate(key: &PublicKey, ca: &PrivateKey) -> Certificate {
    use russh::keys::ssh_key::certificate::{Builder, CertType};
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let mut builder = Builder::new_with_random_nonce(
        &mut rand::rng(),
        key.key_data().clone(),
        now - 60,
        now + 3600,
    )
    .unwrap();
    builder.cert_type(CertType::Host).unwrap();
    builder.key_id("test host").unwrap();
    builder.valid_principal("127.0.0.1").unwrap();
    builder.sign(ca).unwrap()
}

pub(crate) fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

struct Connection {
    state: Arc<State>,
    /// The next keyboard-interactive round.
    round: usize,
    answers: Vec<String>,
    passwords_refused: usize,
    answers_refused: usize,
    /// The key was taken as a first step.
    key_taken: bool,
    /// The server stopped reading from this connection (`hang`).
    deaf: Arc<AtomicBool>,
    /// The input of the commands run for real, by channel.
    inputs: HashMap<ChannelId, tokio::sync::mpsc::UnboundedSender<Vec<u8>>>,
}

/// A connection's socket that can stop being read from while what is
/// written still goes out: a server that stopped listening.
struct Deafened {
    socket: tokio::net::TcpStream,
    deaf: Arc<AtomicBool>,
}

impl tokio::io::AsyncRead for Deafened {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        if self.deaf.load(Ordering::SeqCst) {
            return Poll::Pending;
        }
        Pin::new(&mut self.socket).poll_read(cx, buf)
    }
}

impl tokio::io::AsyncWrite for Deafened {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.socket).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.socket).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.socket).poll_shutdown(cx)
    }
}

impl Connection {
    fn note(&self, seen: Seen) {
        self.state.seen.lock().unwrap().push(seen);
    }

    fn script(&self) -> &Script {
        &self.state.script
    }

    /// What is listed now.
    fn methods(&self) -> MethodSet {
        let mut methods: Vec<MethodKind> = match (&self.script().after_key, self.key_taken) {
            (Some(after), true) => after.clone(),
            _ => self.script().methods.clone(),
        };
        if self.passwords_refused >= self.script().passwords_allowed {
            methods.retain(|m| *m != MethodKind::Password);
        }
        if self.answers_refused >= self.script().answers_allowed {
            methods.retain(|m| *m != MethodKind::KeyboardInteractive);
        }
        MethodSet::from(&methods[..])
    }

    fn reject(&self) -> Auth {
        Auth::Reject {
            proceed_with_methods: Some(self.methods()),
            partial_success: false,
        }
    }

    /// The next round of questions, or the verdict once none are left.
    fn next_round(&mut self) -> Auth {
        if let Some(round) = self.script().rounds.get(self.round).cloned() {
            self.round += 1;
            return Auth::Partial {
                name: Cow::Owned(round.name),
                instructions: Cow::Owned(round.instructions),
                prompts: Cow::Owned(
                    round
                        .prompts
                        .into_iter()
                        .map(|(prompt, echo)| (Cow::Owned(prompt), echo))
                        .collect(),
                ),
            };
        }
        self.round = 0;
        let answers = std::mem::take(&mut self.answers);
        if answers == self.script().answers {
            Auth::Accept
        } else {
            self.answers_refused += 1;
            self.reject()
        }
    }
}

impl server::Handler for Connection {
    type Error = russh::Error;

    async fn auth_none(&mut self, _user: &str) -> Result<Auth, Self::Error> {
        self.note(Seen::None);
        Ok(if self.script().anyone {
            Auth::Accept
        } else {
            self.reject()
        })
    }

    async fn auth_password(&mut self, _user: &str, password: &str) -> Result<Auth, Self::Error> {
        self.note(Seen::Password(password.to_owned()));
        if self.script().password.as_deref() == Some(password) {
            return Ok(Auth::Accept);
        }
        self.passwords_refused += 1;
        Ok(self.reject())
    }

    async fn auth_publickey_offered(
        &mut self,
        _user: &str,
        offer: PublicKeyOffer<'_>,
    ) -> Result<Auth, Self::Error> {
        self.note(Seen::Key(fingerprint(offer.public_key)));
        let ours = self
            .script()
            .key
            .as_ref()
            .is_some_and(|key| key.key_data() == offer.public_key.key_data());
        Ok(if ours { Auth::Accept } else { self.reject() })
    }

    async fn auth_publickey(
        &mut self,
        _user: &str,
        _key: VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        // Only the key offered and taken gets this far.
        if self.script().after_key.is_some() {
            self.key_taken = true;
            return Ok(Auth::Reject {
                proceed_with_methods: Some(self.methods()),
                partial_success: true,
            });
        }
        Ok(Auth::Accept)
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _user: &str,
        _submethods: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        match response {
            None => {
                self.note(Seen::Questions);
                self.round = 0;
                self.answers.clear();
            }
            Some(response) => {
                let answers: Vec<String> = response
                    .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                    .collect();
                self.note(Seen::Answers(answers.clone()));
                self.answers.extend(answers);
            }
        }
        Ok(self.next_round())
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn pty_request(
        &mut self,
        _channel: ChannelId,
        _term: &str,
        cols: u32,
        rows: u32,
        _pix_width: u32,
        _pix_height: u32,
        _modes: &[(russh::Pty, u32)],
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.note(Seen::Pty { cols, rows });
        Ok(())
    }

    /// The end of a command's input: what runs for real gets it too.
    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.inputs.remove(&channel);
        Ok(())
    }

    async fn channel_close(
        &mut self,
        channel: ChannelId,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.inputs.remove(&channel);
        Ok(())
    }

    async fn window_change_request(
        &mut self,
        _channel: ChannelId,
        cols: u32,
        rows: u32,
        _pix_width: u32,
        _pix_height: u32,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.note(Seen::Resize { cols, rows });
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.note(Seen::Shell);
        session.data(channel, &b"$ "[..])?;
        Ok(())
    }

    /// A shell that understands a few lines: `exit N`; `drop`, after which
    /// the channel closes without an exit status; `signal NAME`, the shell
    /// killed by that signal; and `hang`, the channel closed and the server
    /// no longer listening, as one going down.
    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(input) = self.inputs.get(&channel) {
            let _ = input.send(data.to_vec());
            return Ok(());
        }
        let line = String::from_utf8_lossy(data);
        let line = line.trim();
        if let Some(code) = line.strip_prefix("exit ") {
            session.exit_status_request(channel, code.parse().unwrap_or(1))?;
            session.eof(channel)?;
            session.close(channel)?;
        } else if line == "drop" {
            session.close(channel)?;
        } else if let Some(name) = line.strip_prefix("signal ") {
            session.exit_signal_request(
                channel,
                russh::Sig::Custom(name.to_owned()),
                false,
                "",
                "",
            )?;
            session.close(channel)?;
        } else if line == "hang" {
            self.deaf.store(true, Ordering::SeqCst);
            session.close(channel)?;
        } else {
            session.data(channel, format!("{line}\r\n$ ").into_bytes())?;
        }
        Ok(())
    }

    /// Commands: `output N` writes N bytes to stdout and a line to stderr,
    /// `silent` never answers, `cut` drops the connection, anything else
    /// exits 0 at once.
    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let command = String::from_utf8_lossy(data).into_owned();
        self.note(Seen::Exec(command.clone()));
        session.channel_success(channel)?;
        let handle = session.handle();
        if let Some(path) = self.script().path.clone() {
            let (input, received) = tokio::sync::mpsc::unbounded_channel();
            self.inputs.insert(channel, input);
            tokio::spawn(run_for_real(command, path, handle, channel, received));
            return Ok(());
        }
        let state = self.state.clone();
        tokio::spawn(async move {
            if let Some(count) = command.strip_prefix("output ") {
                let count: usize = count.parse().unwrap();
                let mut sent = 0;
                while sent < count {
                    let chunk = pattern(sent, (count - sent).min(30_000));
                    sent += chunk.len();
                    if handle.data(channel, chunk).await.is_err() {
                        return;
                    }
                }
                let _ = handle
                    .extended_data(channel, 1, &b"done on stderr\n"[..])
                    .await;
            } else if command == "silent" {
                return;
            } else if command == "cut" {
                state.cut();
                return;
            }
            let _ = handle.exit_status_request(channel, 0).await;
            let _ = handle.eof(channel).await;
            let _ = handle.close(channel).await;
        });
        Ok(())
    }
}

/// Runs `command` with `sh`, `path` alone on `PATH`, until it ends; its
/// input from `received` (closed at the channel's end of input).
async fn run_for_real(
    command: String,
    path: std::path::PathBuf,
    handle: server::Handle,
    channel: ChannelId,
    mut received: tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>,
) {
    use std::process::Stdio;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut child = tokio::process::Command::new(path.join("sh"))
        .arg("-c")
        .arg(&command)
        .env_clear()
        .env("PATH", &path)
        .env("HOME", &path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take();
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let out = {
        let handle = handle.clone();
        tokio::spawn(async move {
            let mut buf = vec![0; 8192];
            while let Ok(n) = stdout.read(&mut buf).await {
                if n == 0 || handle.data(channel, buf[..n].to_vec()).await.is_err() {
                    break;
                }
            }
        })
    };
    let err = {
        let handle = handle.clone();
        tokio::spawn(async move {
            let mut buf = vec![0; 8192];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0
                    || handle
                        .extended_data(channel, 1, buf[..n].to_vec())
                        .await
                        .is_err()
                {
                    break;
                }
            }
        })
    };
    let feeding = async {
        while let Some(bytes) = received.recv().await {
            let Some(input) = stdin.as_mut() else { break };
            if input.write_all(&bytes).await.is_err() {
                break;
            }
        }
        drop(stdin.take());
        std::future::pending::<()>().await
    };
    let status = tokio::select! {
        status = child.wait() => status,
        () = feeding => unreachable!(),
    };
    let _ = out.await;
    let _ = err.await;
    let code = status.ok().and_then(|s| s.code()).unwrap_or(255);
    let _ = handle.exit_status_request(channel, code as u32).await;
    let _ = handle.eof(channel).await;
    let _ = handle.close(channel).await;
}

/// `len` bytes of output starting at `offset` of an endless pattern in which
/// a byte out of place, missing or doubled shows.
pub(crate) fn pattern(offset: usize, len: usize) -> Vec<u8> {
    (offset..offset + len)
        .map(|i| b"0123456789abcdefghijklmnopqrstuvwxyz\n"[i % 37])
        .collect()
}

// ---- the client side ---------------------------------------------------------

use std::collections::VecDeque;
use std::path::PathBuf;

use async_trait::async_trait;

use crate::interaction::{
    AuthPrompt, HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision, HostKeyRequest,
    Interaction, PromptReply,
};
use crate::model::{HostInput, Id, SecretChange};
use crate::settings::ConnectionSettings;
use crate::ssh::SshContext;
use crate::vault::Vault;
use crate::vault::keystore::MemoryKeyStore;

/// Whoever answers the questions: host keys as told, sign-in questions with
/// the replies it holds, in order, and cancelled once none are left.
pub(crate) struct Person {
    pub host_key: Mutex<HostKeyDecision>,
    pub changed: Mutex<HostKeyChangedDecision>,
    /// Never answers a host key question, as someone who walked away.
    pub stall: AtomicBool,
    pub host_keys: Mutex<Vec<HostKeyRequest>>,
    pub changes: Mutex<Vec<HostKeyChangedRequest>>,
    pub replies: Mutex<VecDeque<Option<PromptReply>>>,
    pub asked: Mutex<Vec<AuthPrompt>>,
    pub closed: Mutex<Vec<Id>>,
}

impl Default for Person {
    fn default() -> Self {
        Self {
            host_key: Mutex::new(HostKeyDecision::Trust),
            changed: Mutex::new(HostKeyChangedDecision::Disconnect),
            stall: AtomicBool::new(false),
            host_keys: Mutex::default(),
            changes: Mutex::default(),
            replies: Mutex::default(),
            asked: Mutex::default(),
            closed: Mutex::default(),
        }
    }
}

impl Person {
    /// Answers the next questions with these, one reply each.
    pub(crate) fn answering(&self, replies: &[&[&str]]) {
        self.replies
            .lock()
            .unwrap()
            .extend(replies.iter().map(|values| {
                Some(PromptReply {
                    values: values.iter().map(|v| (*v).to_owned()).collect(),
                    remember: false,
                    keep: false,
                })
            }));
    }

    pub(crate) fn asked(&self) -> Vec<AuthPrompt> {
        self.asked.lock().unwrap().clone()
    }
}

#[async_trait]
impl Interaction for Person {
    async fn confirm_host_key(&self, request: HostKeyRequest) -> HostKeyDecision {
        self.host_keys.lock().unwrap().push(request);
        if self.stall.load(Ordering::SeqCst) {
            return std::future::pending().await;
        }
        *self.host_key.lock().unwrap()
    }

    async fn host_key_changed(&self, request: HostKeyChangedRequest) -> HostKeyChangedDecision {
        self.changes.lock().unwrap().push(request);
        *self.changed.lock().unwrap()
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        self.asked.lock().unwrap().push(prompt);
        self.replies.lock().unwrap().pop_front().flatten()
    }

    fn prompt_closed(&self, question: Id) {
        self.closed.lock().unwrap().push(question);
    }
}

/// A vault of its own, and someone to answer for it.
pub(crate) struct Client {
    pub ctx: SshContext,
    pub person: Arc<Person>,
    dir: PathBuf,
}

impl Client {
    pub(crate) fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("elti-test-server-{}", Id::new_v4()));
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let person = Arc::new(Person::default());
        let ctx = SshContext {
            vault: Arc::new(vault),
            interaction: person.clone(),
            settings: ConnectionSettings {
                // No SSH agent here unless a test brings one of its own.
                use_agent: false,
                ..ConnectionSettings::default()
            },
            progress: None,
        };
        Self { ctx, person, dir }
    }

    pub(crate) fn vault(&self) -> &Vault {
        &self.ctx.vault
    }

    /// A host at `server`, signing in as `user`, with these secrets.
    pub(crate) fn host(
        &self,
        server: &TestServer,
        key_id: Option<Id>,
        password: Option<&str>,
    ) -> Id {
        self.vault()
            .save_host(HostInput {
                id: None,
                label: "test".into(),
                address: "127.0.0.1".into(),
                port: server.port,
                username: "tester".into(),
                password: match password {
                    Some(p) => SecretChange::Set(p.to_owned()),
                    None => SecretChange::Keep,
                },
                key_id,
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
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
