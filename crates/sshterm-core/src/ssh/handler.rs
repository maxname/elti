//! The callbacks russh invokes on a client connection.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use russh::keys::{HashAlg, PublicKey, PublicKeyOrCertificate};
use russh::{Channel, ChannelOpenFailure, client};
use tokio::net::TcpStream;

use crate::error::Error;
use crate::interaction::{
    HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision, HostKeyRequest, Interaction,
};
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
}

impl client::Handler for ClientHandler {
    type Error = Error;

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
