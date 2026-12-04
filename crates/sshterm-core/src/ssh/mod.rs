//! Establishing authenticated SSH connections to hosts from the vault.

mod auth;
mod handler;

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use russh::{Disconnect, client};
use tokio::net::TcpStream;
use tokio::time::timeout;

pub use handler::{ClientHandler, RemoteForwards};

use crate::error::{Error, Result};
use crate::interaction::Interaction;
use crate::model::{Host, Id};
use crate::settings::ConnectionSettings;
use crate::vault::Vault;

/// Covers the handshake only as a backstop: it includes the time a person
/// takes to read a host key prompt.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(180);

/// What a connection needs besides the host itself.
#[derive(Clone)]
pub struct SshContext {
    pub vault: Arc<Vault>,
    pub interaction: Arc<dyn Interaction>,
    pub settings: ConnectionSettings,
}

/// An authenticated connection, plus the jump hosts it runs through.
pub struct SshClient {
    pub handle: client::Handle<ClientHandler>,
    pub remote_forwards: RemoteForwards,
    /// `user@host:port`, for messages.
    pub target: String,
    /// Outermost first. Never read, but dropping them would cut the tunnel.
    upstream: Vec<client::Handle<ClientHandler>>,
}

impl SshClient {
    /// Connects to a host from the vault, through its jump hosts if it has
    /// any, and authenticates on every hop.
    pub async fn connect(ctx: &SshContext, host_id: Id) -> Result<Self> {
        let chain = resolve_chain(&ctx.vault, host_id)?;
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

        let mut upstream = Vec::new();
        let mut current: Option<(client::Handle<ClientHandler>, RemoteForwards, String)> = None;

        for host in chain {
            let target = format!("{}@{}:{}", host.username, host.address, host.port);
            let forwards = RemoteForwards::default();
            let handler = ClientHandler {
                host: host.address.clone(),
                port: host.port,
                vault: ctx.vault.clone(),
                interaction: ctx.interaction.clone(),
                forwards: forwards.clone(),
            };

            let handshake = async {
                match &current {
                    None => {
                        let socket = timeout(
                            connect_timeout,
                            TcpStream::connect((host.address.as_str(), host.port)),
                        )
                        .await
                        .map_err(|_| Error::Timeout(target.clone()))??;
                        let _ = socket.set_nodelay(true);
                        client::connect_stream(config.clone(), socket, handler).await
                    }
                    Some((jump, _, _)) => {
                        let tunnel = jump
                            .channel_open_direct_tcpip(
                                host.address.clone(),
                                u32::from(host.port),
                                "127.0.0.1",
                                0,
                            )
                            .await?;
                        client::connect_stream(config.clone(), tunnel.into_stream(), handler).await
                    }
                }
            };
            let mut handle = timeout(HANDSHAKE_TIMEOUT, handshake)
                .await
                .map_err(|_| Error::Timeout(target.clone()))??;

            auth::authenticate(&mut handle, &host, ctx).await?;
            ctx.vault.mark_connected(host.id);

            if let Some((previous, _, _)) = current.replace((handle, forwards, target)) {
                upstream.push(previous);
            }
        }

        let (handle, remote_forwards, target) = current.ok_or(Error::NotFound("host"))?;
        Ok(Self {
            handle,
            remote_forwards,
            target,
            upstream,
        })
    }

    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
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
        next = host.jump_host_id;
        chain.push(host);
    }
    chain.reverse();
    Ok(chain)
}
