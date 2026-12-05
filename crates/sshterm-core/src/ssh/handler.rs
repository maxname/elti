//! The callbacks russh invokes on a client connection.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use russh::keys::{HashAlg, PublicKey, PublicKeyOrCertificate};
use russh::{Channel, ChannelOpenFailure, client};
use tokio::net::TcpStream;

use crate::error::Error;
use crate::interaction::{
    HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision, HostKeyRequest, Interaction,
};
use crate::settings::NewHostKey;
use crate::vault::Vault;

/// Remote forwards requested on a connection: port the server listens on ->
/// where to connect on this side when someone reaches it.
pub type RemoteForwards = Arc<Mutex<HashMap<u32, (String, u16)>>>;

pub struct ClientHandler {
    pub(super) host: String,
    pub(super) port: u16,
    /// The vault's name for the host, for questions about it.
    pub(super) label: String,
    pub(super) vault: Arc<Vault>,
    pub(super) interaction: Arc<dyn Interaction>,
    pub(super) forwards: RemoteForwards,
    /// What to do about a host key Known Hosts has none of.
    pub(super) new_host_key: NewHostKey,
    /// Whether the server may open channels to the SSH agent of this
    /// computer: only once a session asked for the agent to be forwarded.
    pub(super) agent: AgentGate,
    /// How the server named itself (`SSH-2.0-OpenSSH_9.6p1 …`), once a
    /// channel opened.
    pub(super) server: ServerId,
}

/// The identification the server sent when the connection began, as russh
/// hands it to the callbacks of a session: there by the time a channel is
/// open, or a moment after (russh tells the channel first).
#[derive(Clone, Default)]
pub struct ServerId(Arc<(std::sync::OnceLock<String>, tokio::sync::Notify)>);

impl ServerId {
    fn set(&self, identification: &[u8]) {
        let text = String::from_utf8_lossy(identification).trim().to_owned();
        if self.0.0.set(text).is_ok() {
            self.0.1.notify_waiters();
        }
    }

    /// The identification, waiting up to `within` for it.
    pub async fn get(&self, within: std::time::Duration) -> Option<String> {
        let notified = self.0.1.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(known) = self.0.0.get() {
            return Some(known.clone());
        }
        tokio::time::timeout(within, notified).await.ok()?;
        self.0.0.get().cloned()
    }
}

/// Opened when a session on the connection asks the server to forward the
/// agent; a server that opens an agent channel before that, or on a
/// connection that never asked, is refused.
#[derive(Clone, Default)]
pub struct AgentGate(Arc<AtomicBool>, pub(super) Option<String>);

impl AgentGate {
    pub(super) fn open(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub(super) fn is_open(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

impl client::Handler for ClientHandler {
    type Error = Error;

    async fn channel_open_confirmation(
        &mut self,
        _id: russh::ChannelId,
        _max_packet_size: u32,
        _window_size: u32,
        session: &mut client::Session,
    ) -> Result<(), Error> {
        self.server.set(session.remote_sshid());
        Ok(())
    }

    /// Trust on first use, backed by the vault's known hosts: a known key
    /// passes silently, an unknown one is put to the user, and a key that
    /// differs from the stored one of the same type is too, with Disconnect
    /// as the safe answer. Every check is noted on the saved key.
    async fn check_server_key(&mut self, offered: &PublicKeyOrCertificate) -> Result<bool, Error> {
        let key = match offered {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
            // Host certificates would need a trusted CA list; until there is
            // one, pin the certified key itself like any other host key.
            PublicKeyOrCertificate::Certificate(cert) => PublicKey::from(cert.public_key().clone()),
        };
        let algorithm = key.algorithm().as_str().to_string();
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();

        let known = self.vault.known_hosts_for(&self.host, self.port);
        if let Some(entry) = known.iter().find(|k| k.algorithm == algorithm) {
            if entry.fingerprint == fingerprint {
                self.vault.known_host_matched(entry.id);
                return Ok(true);
            }
            self.vault.known_host_changed(entry.id);
            let decision = self
                .interaction
                .host_key_changed(HostKeyChangedRequest {
                    host: self.host.clone(),
                    port: self.port,
                    label: self.label.clone(),
                    algorithm,
                    known_host_id: entry.id,
                    saved_fingerprint: entry.fingerprint.clone(),
                    saved_at: entry.added_at,
                    offered_fingerprint: fingerprint.clone(),
                })
                .await;
            return match decision {
                HostKeyChangedDecision::Disconnect => Err(Error::HostKeyChanged {
                    host: self.host.clone(),
                    port: self.port,
                    expected: entry.fingerprint.clone(),
                    actual: fingerprint,
                }),
                HostKeyChangedDecision::Replace => {
                    let public_key = openssh_line(&key);
                    self.vault
                        .replace_known_host(entry.id, fingerprint, public_key)?;
                    Ok(true)
                }
            };
        }

        if self.new_host_key == NewHostKey::Refuse {
            return Err(Error::coded(
                "hostKeyNewRefused",
                format!(
                    "{}:{} is not in Known Hosts, and Elti is set to connect only to hosts \
                     whose key it already has",
                    self.host, self.port
                ),
                [
                    ("host", self.host.clone()),
                    ("port", self.port.to_string()),
                    ("fingerprint", fingerprint.clone()),
                ],
            ));
        }
        let decision = self
            .interaction
            .confirm_host_key(HostKeyRequest {
                host: self.host.clone(),
                port: self.port,
                algorithm: algorithm.clone(),
                fingerprint: fingerprint.clone(),
                known_with_other_key: !known.is_empty(),
            })
            .await;
        match decision {
            HostKeyDecision::Reject => {
                return Err(Error::HostKeyRejected {
                    host: self.host.clone(),
                    port: self.port,
                });
            }
            // Trusted for this connection only: nothing is written down.
            HostKeyDecision::Once => return Ok(true),
            HostKeyDecision::Trust => {}
        }

        let public_key = openssh_line(&key);
        self.vault
            .add_known_host(&self.host, self.port, algorithm, fingerprint, public_key)?;
        Ok(true)
    }

    /// A connection arrived on a port the server listens on for us (`-R`).
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<client::Msg>,
        _connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Error> {
        let target = self
            .forwards
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&connected_port)
            .cloned();
        let Some((host, port)) = target else {
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        };

        reply.accept().await;
        tokio::spawn(async move {
            match TcpStream::connect((host.as_str(), port)).await {
                Ok(mut socket) => {
                    let mut stream = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut stream, &mut socket).await;
                }
                Err(e) => log::warn!("remote forward: cannot reach {host}:{port}: {e}"),
            }
        });
        Ok(())
    }

    /// The server wants to reach the SSH agent of this computer for a
    /// program on the host (`ssh-add -l`, `git` over SSH). Only on a
    /// connection that asked for it, and only while an agent is running here.
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<client::Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Error> {
        if !self.agent.is_open() {
            log::warn!(
                "{}:{} asked for the SSH agent without it being forwarded",
                self.host,
                self.port
            );
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        let agent = match super::agent_forward::connect(self.agent.1.as_deref()).await {
            Ok(agent) => agent,
            Err(e) => {
                log::info!("the SSH agent cannot be reached for forwarding: {e}");
                reply.reject(ChannelOpenFailure::ConnectFailed).await;
                return Ok(());
            }
        };
        reply.accept().await;
        tokio::spawn(super::agent_forward::relay(channel, agent));
        Ok(())
    }
}

/// The key as an OpenSSH public key line, for Known Hosts. The fingerprint is
/// what connections are checked against, so a key that cannot be written out
/// is still saved, without the line, and the log says so.
fn openssh_line(key: &PublicKey) -> String {
    key.to_openssh().unwrap_or_else(|e| {
        log::warn!("the host key cannot be written out for Known Hosts: {e}");
        String::new()
    })
}

#[cfg(test)]
#[path = "handler_tests.rs"]
mod tests;
