//! Establishing authenticated SSH connections to hosts from the vault.

mod agent_forward;
mod auth;
mod handler;
pub mod progress;
#[cfg(test)]
pub(crate) mod test_server;

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use russh::{Channel, Disconnect, client};
use tokio::net::TcpStream;
use tokio::time::timeout;

pub use agent_forward::{agent_running, forward_agent_at, known_agent_sockets};
pub use auth::SignedIn;
pub use handler::{AgentGate, ClientHandler, RemoteForwards, ServerId};
pub use progress::{Progress, ProgressEvent, StepKind};

use crate::error::{Error, Result};
use crate::interaction::{
    AuthPrompt, HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision, HostKeyRequest,
    Interaction, PromptReply,
};
use crate::model::{Host, Id, QuickSshTarget};
use crate::settings::{AgentForwarding, ConnectionSettings, NewHostKey};
use crate::vault::Vault;

/// Covers the handshake only as a backstop: it includes the time a person
/// takes to read a host key prompt.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(180);

/// How long a server has to answer a request to forward the agent.
const AGENT_ANSWER: Duration = Duration::from_secs(10);

/// How often an open connection is pinged to measure how quickly the server answers.
const LATENCY_EVERY: Duration = Duration::from_secs(5);

/// What a connection needs besides the host itself.
#[derive(Clone)]
pub struct SshContext {
    pub vault: Arc<Vault>,
    pub interaction: Arc<dyn Interaction>,
    pub settings: ConnectionSettings,
    /// Where to report the steps of connecting, and later how quickly the
    /// server answers; `None` when nobody watches.
    pub progress: Option<Arc<Progress>>,
}

impl SshContext {
    /// The same context, reporting to `progress`.
    pub fn with_progress(mut self, progress: Arc<Progress>) -> Self {
        self.progress = Some(progress);
        self
    }
}

/// An authenticated connection, plus the jump hosts it runs through.
pub struct SshClient {
    pub handle: client::Handle<ClientHandler>,
    pub remote_forwards: RemoteForwards,
    /// `user@host:port`, for messages.
    pub target: String,
    /// Whether a terminal on this connection forwards the SSH agent: the
    /// host turned it on and the settings allow it.
    pub forward_agent: bool,
    /// Whether a terminal on this connection may start the user's shell with
    /// Elti's hooks: the host has not turned it off.
    pub shell_integration: bool,
    /// Lets the server reach the agent once a session asked for it.
    agent: AgentGate,
    /// How the server named itself.
    pub server: ServerId,
    /// Outermost first. Never read, but dropping them would cut the tunnel.
    upstream: Vec<client::Handle<ClientHandler>>,
}

/// Whether a session to `host` forwards the agent under `settings`.
pub fn forwards_agent(settings: &ConnectionSettings, host: &Host) -> bool {
    settings.agent_forwarding == AgentForwarding::PerHost && host.forward_agent
}

/// What asking for the agent to be forwarded came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentForwarded {
    /// The server agreed, and may reach the agent from now on.
    Asked,
    /// The server said no (`AllowAgentForwarding no`), or did not answer.
    Refused,
    /// No agent runs on this computer: there was nothing to forward.
    NoAgent,
}

/// Saves a host key seen for the first time without asking, as the settings
/// say; every other question goes to the person as usual.
struct TrustNewKeys(Arc<dyn Interaction>);

#[async_trait]
impl Interaction for TrustNewKeys {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        HostKeyDecision::Trust
    }

    async fn host_key_changed(&self, request: HostKeyChangedRequest) -> HostKeyChangedDecision {
        self.0.host_key_changed(request).await
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        self.0.prompt(prompt).await
    }

    fn prompt_closed(&self, question: Id) {
        self.0.prompt_closed(question);
    }
}

impl SshClient {
    /// Connects to a host from the vault, through its jump hosts if it has
    /// any, and authenticates on every hop. With a [`Progress`] in the
    /// context, every step is reported to it; the last one (the shell,
    /// SFTP) is left running for the caller to finish or fail.
    pub async fn connect(ctx: &SshContext, host_id: Id) -> Result<Self> {
        Self::connect_with_progress(ctx, resolve_chain(&ctx.vault, host_id), true).await
    }

    pub(crate) async fn connect_quick(
        ctx: &SshContext,
        target: &QuickSshTarget,
        key_id: Option<Id>,
    ) -> Result<Self> {
        let chain = ctx
            .vault
            .ensure_unlocked()
            .and_then(|()| quick_host(target, key_id))
            .map(|host| vec![host]);
        Self::connect_with_progress(ctx, chain, false).await
    }

    async fn connect_with_progress(
        ctx: &SshContext,
        chain: Result<Vec<Host>>,
        saved_host: bool,
    ) -> Result<Self> {
        let result = match chain {
            Ok(chain) => Self::connect_chain(ctx, chain, saved_host).await,
            Err(error) => Err(error),
        };
        if let (Err(error), Some(progress)) = (&result, &ctx.progress) {
            progress.fail(error);
        }
        result
    }

    async fn connect_chain(ctx: &SshContext, chain: Vec<Host>, saved_host: bool) -> Result<Self> {
        let progress = ctx.progress.clone();
        let report = |f: &dyn Fn(&Progress)| {
            if let Some(progress) = &progress {
                f(progress);
            }
        };
        report(&|p| p.plan(&chain));
        if !saved_host {
            report(&|p| p.log("quickUnsaved", []));
        }

        let settings = &ctx.settings;
        let config = Arc::new(client::Config {
            keepalive_interval: settings
                .keep_alive
                .then(|| Duration::from_secs(settings.keep_alive_seconds.into())),
            keepalive_max: settings.keep_alive_max as usize,
            nodelay: true,
            ..Default::default()
        });
        let connect_timeout = Duration::from_secs(settings.connect_timeout_seconds.into());

        // Trusting a new key means saving it, which a read-only vault (the
        // `elti` command line) cannot: there it is put to the person, who is
        // not there, and refused.
        let interaction: Arc<dyn Interaction> =
            if settings.new_host_key == NewHostKey::Trust && !ctx.vault.is_read_only() {
                Arc::new(TrustNewKeys(ctx.interaction.clone()))
            } else {
                ctx.interaction.clone()
            };
        let ctx = &SshContext {
            interaction,
            ..ctx.clone()
        };
        // The agent goes to the host the session is for, never to a jump host.
        let forward_agent = chain
            .last()
            .is_some_and(|target| forwards_agent(settings, target));
        let shell_integration = chain.last().is_some_and(|target| target.shell_integration);

        let mut upstream = Vec::new();
        let mut current: Option<(
            client::Handle<ClientHandler>,
            RemoteForwards,
            String,
            AgentGate,
            ServerId,
        )> = None;
        let mut previous_label: Option<String> = None;

        for (hop, host) in chain.into_iter().enumerate() {
            let address = if host.address.contains(':') && !host.address.starts_with('[') {
                format!("[{}]", host.address)
            } else {
                host.address.clone()
            };
            let target = format!("{}@{}:{}", host.username, address, host.port);
            let forwards = RemoteForwards::default();
            let mut agent = AgentGate::default();
            agent.1.clone_from(&host.agent_socket);
            let server = ServerId::default();
            // The questions of this hop pass through the progress on their
            // way to the user: they say how far the connection got.
            let hop_ctx = match &progress {
                Some(progress) => SshContext {
                    interaction: Arc::new(progress::Watched {
                        inner: ctx.interaction.clone(),
                        progress: progress.clone(),
                        hop,
                    }),
                    ..ctx.clone()
                },
                None => ctx.clone(),
            };
            let handler = ClientHandler {
                host: host.address.clone(),
                port: host.port,
                label: host.label.clone(),
                vault: ctx.vault.clone(),
                interaction: hop_ctx.interaction.clone(),
                forwards: forwards.clone(),
                new_host_key: settings.new_host_key,
                agent: agent.clone(),
                server: server.clone(),
            };
            let port = host.port.to_string();

            report(&|p| p.begin(hop, StepKind::Reach));
            let stream: Box<dyn Stream> = match (&current, &previous_label) {
                (Some((jump, _, _, _, _)), Some(via)) => {
                    report(&|p| {
                        p.log(
                            "connectingVia",
                            [
                                ("via", via.clone()),
                                ("address", host.address.clone()),
                                ("port", port.clone()),
                            ],
                        )
                    });
                    // The jump host waits on the server's own connect,
                    // which may take minutes to give up: the same limit as
                    // for a direct connection applies.
                    let tunnel = timeout(
                        connect_timeout,
                        jump.channel_open_direct_tcpip(
                            host.address.clone(),
                            u32::from(host.port),
                            "127.0.0.1",
                            0,
                        ),
                    )
                    .await
                    .map_err(|_| Error::Timeout(target.clone()))??;
                    Box::new(tunnel.into_stream())
                }
                _ => {
                    report(&|p| {
                        p.log(
                            "connecting",
                            [("address", host.address.clone()), ("port", port.clone())],
                        )
                    });
                    let socket = timeout(
                        connect_timeout,
                        TcpStream::connect((host.address.as_str(), host.port)),
                    )
                    .await
                    .map_err(|_| Error::Timeout(target.clone()))??;
                    let _ = socket.set_nodelay(true);
                    Box::new(socket)
                }
            };
            report(&|p| p.done(hop, StepKind::Reach, None));
            // Cancelling the attempt fails the stream, which ends the handshake.
            let stream: Box<dyn Stream> = match &progress {
                Some(progress) => Box::new(progress::Cancellable::new(stream, progress.clone())),
                None => stream,
            };

            report(&|p| p.begin(hop, StepKind::HostKey));
            let known = ctx.vault.known_hosts_for(&host.address, host.port);
            let mut handle = timeout(
                HANDSHAKE_TIMEOUT,
                client::connect_stream(config.clone(), stream, handler),
            )
            .await
            .map_err(|_| Error::Timeout(target.clone()))??;
            report(&|p| p.host_key_passed(hop, &known));

            report(&|p| p.begin(hop, StepKind::SignIn));
            let how = auth::authenticate(&mut handle, &host, &hop_ctx, saved_host).await?;
            report(&|p| p.signed_in(hop, &host, &how));
            if saved_host {
                ctx.vault.mark_connected(host.id);
            }

            previous_label = Some(host.label.clone());
            if let Some((previous, _, _, _, _)) =
                current.replace((handle, forwards, target, agent, server))
            {
                upstream.push(previous);
            }
        }

        let (handle, remote_forwards, target, agent, server) =
            current.ok_or(Error::NotFound("host"))?;
        if let Some(progress) = &progress {
            let last = progress.steps().last().map(|s| (s.hop, s.kind));
            if let Some((hop, kind)) = last {
                progress.begin(hop, kind);
                progress.log(
                    match kind {
                        StepKind::Files => "openingFiles",
                        StepKind::Command => "sendingCommand",
                        _ => "openingShell",
                    },
                    [],
                );
            }
        }
        Ok(Self {
            handle,
            remote_forwards,
            target,
            forward_agent,
            shell_integration,
            agent,
            server,
            upstream,
        })
    }

    /// Asks the server to forward the SSH agent of this computer to the
    /// session on `channel`, before anything else is asked of it, and waits
    /// for the answer. What the server said goes to the connection's log; a
    /// refusal does not stop the session.
    pub async fn forward_agent_to(
        &self,
        channel: &mut Channel<client::Msg>,
        progress: Option<&Progress>,
    ) -> Result<AgentForwarded> {
        let log = |code: &str| {
            if let Some(progress) = progress {
                progress.log(code, []);
            }
        };
        if !agent_forward::running_at(self.agent.1.as_deref()) {
            log("agentNotRunning");
            return Ok(AgentForwarded::NoAgent);
        }
        self.agent.open();
        channel.agent_forward(true).await?;
        let answer = timeout(AGENT_ANSWER, async {
            loop {
                match channel.wait().await {
                    Some(russh::ChannelMsg::Success) => return true,
                    Some(russh::ChannelMsg::Failure) | None => return false,
                    Some(_) => {}
                }
            }
        })
        .await
        .unwrap_or(false);
        if answer {
            log("agentForwarded");
            Ok(AgentForwarded::Asked)
        } else {
            log("agentRefused");
            Ok(AgentForwarded::Refused)
        }
    }

    /// Pings the server for as long as the connection is open and reports
    /// how quickly it answers to the context's progress, if it has one and
    /// keep-alives are on. Returns when the connection is gone; meant to run
    /// beside whatever uses the connection.
    pub async fn watch_latency(&self, ctx: &SshContext) {
        let Some(progress) = ctx.progress.clone().filter(|_| ctx.settings.keep_alive) else {
            return std::future::pending().await;
        };
        progress::watch_latency(
            || async {
                // A connection that went away drops the reply instead of
                // sending one: that is no answer.
                self.handle.send_ping().await.is_ok() && !self.handle.is_closed()
            },
            LATENCY_EVERY,
            |event| progress.report(event),
        )
        .await;
        std::future::pending().await
    }

    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }

    /// Whether the server still answers a ping within `within`. A connection
    /// that went away does not, and neither does a server going down that
    /// stopped listening before the socket closed.
    pub async fn still_answers(&self, within: std::time::Duration) -> bool {
        // A connection that went away drops the reply instead of sending
        // one, and the ping looks answered: the state after it tells.
        !self.handle.is_closed()
            && matches!(
                tokio::time::timeout(within, self.handle.send_ping()).await,
                Ok(Ok(()))
            )
            && !self.handle.is_closed()
    }

    /// Closes the connection and the jump hosts behind it.
    pub async fn disconnect(&self) {
        let _ = self
            .handle
            .disconnect(Disconnect::ByApplication, "", "en")
            .await;
        for jump in self.upstream.iter().rev() {
            let _ = jump.disconnect(Disconnect::ByApplication, "", "en").await;
        }
    }
}

/// What a connection runs over: a socket, or a channel through a jump host.
trait Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static> Stream for T {}

/// Validate an IPC target and give SSH's authentication and progress code a
/// host description without inserting it in the vault.
fn quick_host(target: &QuickSshTarget, key_id: Option<Id>) -> Result<Host> {
    let QuickSshTarget {
        address,
        port,
        username,
    } = target;
    let valid_address = if address.contains(':') {
        let (ip, scope) = address.split_once('%').unwrap_or((address, ""));
        ip.parse::<std::net::Ipv6Addr>().is_ok()
            && (!address.contains('%')
                || (!scope.is_empty()
                    && scope
                        .chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))))
    } else {
        address
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))
            && address.chars().any(char::is_alphanumeric)
            && !address.starts_with(['.', '-'])
    };
    if address.len() > 253 || !valid_address {
        return Err(Error::coded(
            "quickSshAddress",
            "enter a host name or IP address",
            [],
        ));
    }
    if *port == 0 {
        return Err(Error::coded(
            "portRange",
            "port must be between 1 and 65535",
            [],
        ));
    }
    if username.is_empty()
        || username.len() > 255
        || username.starts_with('-')
        || username
            .chars()
            .any(|c| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '-' | '+' | '$' | '\\')))
    {
        return Err(Error::coded(
            "quickSshUser",
            "enter a valid SSH user name",
            [],
        ));
    }
    Ok(Host {
        id: Id::new_v4(),
        label: address.clone(),
        address: address.clone(),
        port: *port,
        username: username.clone(),
        password: None,
        key_id,
        group_id: None,
        jump_host_id: None,
        tags: Vec::new(),
        color: None,
        agent_access: false,
        forward_agent: false,
        agent_socket: None,
        containers_sudo: false,
        shell_integration: false,
        journal: false,
        persistent_session: Default::default(),
        monitor_off: true,
        transport: Default::default(),
        last_connected_at: None,
        updated_at: 0,
    })
}

/// The hosts to connect through, outermost jump host first, target last.
fn resolve_chain(vault: &Vault, host_id: Id) -> Result<Vec<Host>> {
    // A locked vault has no hosts to give, and should say why.
    vault.ensure_unlocked()?;
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut next = Some(host_id);
    while let Some(id) = next {
        if !seen.insert(id) {
            return Err(Error::coded(
                "jumpLoop",
                "the jump hosts of this host form a loop",
                [],
            ));
        }
        let host = vault.host(id).ok_or(Error::NotFound("host"))?;
        if host.transport != crate::transport::Transport::Ssh {
            return Err(Error::coded(
                "requiresSsh",
                "this action requires an SSH host",
                [],
            ));
        }
        next = host.jump_host_id;
        chain.push(host);
    }
    chain.reverse();
    Ok(chain)
}

#[cfg(test)]
mod quick_target_tests {
    use super::*;

    fn target(address: &str, port: u16, username: &str) -> QuickSshTarget {
        QuickSshTarget {
            address: address.into(),
            port,
            username: username.into(),
        }
    }

    #[test]
    fn quick_target_has_no_saved_host_behavior() {
        let key = Id::new_v4();
        let host = quick_host(&target("fe80::1%eth0", 2222, "DOMAIN\\deploy"), Some(key)).unwrap();
        assert_eq!(host.address, "fe80::1%eth0");
        assert_eq!(host.port, 2222);
        assert_eq!(host.key_id, Some(key));
        assert!(host.password.is_none() && host.jump_host_id.is_none());
        assert!(
            !host.agent_access && !host.forward_agent && !host.shell_integration && !host.journal
        );
    }

    #[test]
    fn invalid_quick_targets_return_error_codes() {
        for address in [
            "",
            "ssh host",
            "host:invalid",
            "[::1]",
            "1::2::3",
            "host/path",
            "fe80::1%",
        ] {
            assert_eq!(
                quick_host(&target(address, 22, "user"), None)
                    .unwrap_err()
                    .describe()
                    .code,
                "quickSshAddress"
            );
        }
        let long_address = "a".repeat(254);
        assert!(quick_host(&target(&long_address, 22, "user"), None).is_err());
        assert_eq!(
            quick_host(&target("host", 0, "user"), None)
                .unwrap_err()
                .describe()
                .code,
            "portRange"
        );
        assert_eq!(
            quick_host(&target("host", 22, ""), None)
                .unwrap_err()
                .describe()
                .code,
            "quickSshUser"
        );
    }
}
