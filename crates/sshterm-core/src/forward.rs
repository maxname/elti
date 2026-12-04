//! Port forwarding: local (`-L`), remote (`-R`) and dynamic SOCKS5 (`-D`).
//!
//! Each running rule owns its own SSH connection, so stopping a rule or losing
//! its connection never touches terminals or other rules.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use crate::error::{Described, Error, Result};
use crate::model::{ForwardKind, Id, PortForward};
use crate::ssh::{SshClient, SshContext};

const HEALTH_CHECK: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ForwardStatus {
    Stopped,
    Starting,
    Active,
    /// Why, in English and with the code the app translates it by.
    Failed {
        error: Described,
    },
}

/// Called whenever a rule changes state.
pub type ForwardSink = Arc<dyn Fn(Id, ForwardStatus) + Send + Sync>;

struct Running {
    status: ForwardStatus,
    stop: Option<oneshot::Sender<()>>,
}

pub struct ForwardManager {
    sink: ForwardSink,
    rules: Mutex<HashMap<Id, Running>>,
}

impl ForwardManager {
    pub fn new(sink: ForwardSink) -> Self {
        Self {
            sink,
            rules: Mutex::default(),
        }
    }

    /// State of every rule that was started at least once.
    pub fn statuses(&self) -> HashMap<Id, ForwardStatus> {
        self.lock()
            .iter()
            .map(|(id, rule)| (*id, rule.status.clone()))
            .collect()
    }

    /// Connects and starts forwarding. Does nothing if the rule already runs.
    pub async fn start(self: &Arc<Self>, ctx: &SshContext, rule_id: Id) -> Result<()> {
        let rule = ctx
            .vault
            .forward(rule_id)
            .ok_or(Error::NotFound("port forwarding rule"))?;
        {
            let mut rules = self.lock();
            if let Some(running) = rules.get(&rule_id)
                && matches!(
                    running.status,
                    ForwardStatus::Starting | ForwardStatus::Active
                )
            {
                return Ok(());
            }
            rules.insert(
                rule_id,
                Running {
                    status: ForwardStatus::Starting,
                    stop: None,
                },
            );
        }
        (self.sink)(rule_id, ForwardStatus::Starting);

        match self.launch(ctx, &rule).await {
            Ok(stop) => {
                self.set(rule_id, ForwardStatus::Active, Some(stop));
                Ok(())
            }
            Err(e) => {
                self.set(
                    rule_id,
                    ForwardStatus::Failed {
                        error: e.describe(),
                    },
                    None,
                );
                Err(e)
            }
        }
    }

    /// Stops a rule. The state turns to `Stopped` once its task has wound down.
    pub fn stop(&self, rule_id: Id) {
        let stop = self
            .lock()
            .get_mut(&rule_id)
            .and_then(|rule| rule.stop.take());
        if let Some(stop) = stop {
            let _ = stop.send(());
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<Id, Running>> {
        self.rules.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, rule_id: Id, status: ForwardStatus, stop: Option<oneshot::Sender<()>>) {
        self.lock().insert(
            rule_id,
            Running {
                status: status.clone(),
                stop,
            },
        );
        (self.sink)(rule_id, status);
    }

    async fn launch(
        self: &Arc<Self>,
        ctx: &SshContext,
        rule: &PortForward,
    ) -> Result<oneshot::Sender<()>> {
        let client = Arc::new(SshClient::connect(ctx, rule.host_id).await?);
        let (stop_tx, stop_rx) = oneshot::channel();
        let manager = self.clone();
        let rule_id = rule.id;

        match rule.kind {
            ForwardKind::Local | ForwardKind::Dynamic => {
                let listener =
                    match TcpListener::bind((rule.bind_address.as_str(), rule.bind_port)).await {
                        Ok(listener) => listener,
                        Err(e) => {
                            client.disconnect().await;
                            let address = format!("{}:{}", rule.bind_address, rule.bind_port);
                            let code = if e.kind() == std::io::ErrorKind::AddrInUse {
                                "portInUse"
                            } else {
                                "cannotListen"
                            };
                            let reason = e.to_string();
                            let e = Error::Io(e);
                            return Err(Error::coded(
                                code,
                                format!("cannot listen on {address}: {reason}"),
                                [("address", address), ("reason", reason)],
                            )
                            .because(&e));
                        }
                    };
                let destination = (rule.kind == ForwardKind::Local)
                    .then(|| (rule.dest_host.clone(), rule.dest_port));
                tokio::spawn(async move {
                    let failure = serve(listener, &client, destination, stop_rx).await;
                    client.disconnect().await;
                    manager.finished(rule_id, failure);
                });
            }
            ForwardKind::Remote => {
                let address = rule.bind_address.clone();
                let port = u32::from(rule.bind_port);
                if let Err(e) = client.handle.tcpip_forward(address.clone(), port).await {
                    client.disconnect().await;
                    return Err(Error::coded(
                        "remoteListenRefused",
                        format!(
                            "{} refused to listen on {address}:{port}: {e}",
                            client.target
                        ),
                        [
                            ("target", client.target.clone()),
                            ("address", format!("{address}:{port}")),
                            ("reason", e.to_string()),
                        ],
                    )
                    .because(&Error::Ssh(e)));
                }
                client
                    .remote_forwards
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(port, (rule.dest_host.clone(), rule.dest_port));
                tokio::spawn(async move {
                    let failure = hold(&client, stop_rx).await;
                    let _ = client.handle.cancel_tcpip_forward(address, port).await;
                    client.disconnect().await;
                    manager.finished(rule_id, failure);
                });
            }
        }
        Ok(stop_tx)
    }

    fn finished(&self, rule_id: Id, failure: Option<Error>) {
        let status = match failure {
            Some(error) => ForwardStatus::Failed {
                error: error.describe(),
            },
            None => ForwardStatus::Stopped,
        };
        self.set(rule_id, status, None);
    }
}

/// Accepts local connections until stopped. Returns why it ended, if not on
/// request.
async fn serve(
    listener: TcpListener,
    client: &Arc<SshClient>,
    destination: Option<(String, u16)>,
    mut stop: oneshot::Receiver<()>,
) -> Option<Error> {
    let mut health = tokio::time::interval(HEALTH_CHECK);
    loop {
        tokio::select! {
            _ = &mut stop => return None,
            _ = health.tick() => {
                if client.is_closed() {
                    return Some(connection_lost(client));
                }
            }
            accepted = listener.accept() => match accepted {
                Ok((socket, peer)) => {
                    let client = client.clone();
                    let destination = destination.clone();
                    tokio::spawn(async move {
                        if let Err(e) = tunnel(socket, peer, &client, destination).await {
                            log::debug!("forwarded connection from {peer} ended: {e}");
                        }
                    });
                }
                Err(e) => {
                    return Some(Error::coded(
                        "listenerFailed",
                        format!("the listener failed: {e}"),
                        [("reason", e.to_string())],
                    )
                    .because(&Error::Io(e)));
                }
            },
        }
    }
}

fn connection_lost(client: &SshClient) -> Error {
    Error::coded(
        "connectionLost",
        format!("the connection to {} was lost", client.target),
        [("target", client.target.clone())],
    )
}

/// Keeps a remote forward alive until stopped or the connection drops.
async fn hold(client: &SshClient, mut stop: oneshot::Receiver<()>) -> Option<Error> {
    let mut health = tokio::time::interval(HEALTH_CHECK);
    loop {
        tokio::select! {
            _ = &mut stop => return None,
            _ = health.tick() => {
                if client.is_closed() {
                    return Some(connection_lost(client));
                }
            }
        }
    }
}

/// Pipes one accepted connection through the SSH connection. Without a fixed
/// destination the client is a SOCKS5 client and names it itself.
async fn tunnel(
    mut socket: TcpStream,
    peer: SocketAddr,
    client: &SshClient,
    destination: Option<(String, u16)>,
) -> Result<()> {
    let is_socks = destination.is_none();
    let (host, port) = match destination {
        Some(destination) => destination,
        None => socks5::read_request(&mut socket).await?,
    };

    let channel = client
        .handle
        .channel_open_direct_tcpip(
            host,
            u32::from(port),
            peer.ip().to_string(),
            u32::from(peer.port()),
        )
        .await;
    if is_socks {
        socks5::reply(&mut socket, channel.is_ok()).await?;
    }
    let mut stream = channel?.into_stream();
    tokio::io::copy_bidirectional(&mut socket, &mut stream).await?;
    Ok(())
}

/// The part of SOCKS5 (RFC 1928) that browsers and curl use: no
/// authentication, CONNECT only.
mod socks5 {
    use super::*;

    const VERSION: u8 = 5;
    const CONNECT: u8 = 1;

    pub async fn read_request(socket: &mut TcpStream) -> Result<(String, u16)> {
        let bad = |what: &str| Error::invalid(format!("SOCKS5: {what}"));

        let mut head = [0u8; 2];
        socket.read_exact(&mut head).await?;
        if head[0] != VERSION {
            return Err(bad("not a SOCKS5 client"));
        }
        let mut methods = vec![0u8; usize::from(head[1])];
        socket.read_exact(&mut methods).await?;
        socket.write_all(&[VERSION, 0]).await?; // no authentication

        let mut request = [0u8; 4];
        socket.read_exact(&mut request).await?;
        if request[1] != CONNECT {
            socket
                .write_all(&[VERSION, 7, 0, 1, 0, 0, 0, 0, 0, 0])
                .await?;
            return Err(bad("only CONNECT is supported"));
        }
        let host = match request[3] {
            1 => {
                let mut ip = [0u8; 4];
                socket.read_exact(&mut ip).await?;
                std::net::Ipv4Addr::from(ip).to_string()
            }
            3 => {
                let length = socket.read_u8().await?;
                let mut name = vec![0u8; usize::from(length)];
                socket.read_exact(&mut name).await?;
                String::from_utf8(name).map_err(|_| bad("invalid host name"))?
            }
            4 => {
                let mut ip = [0u8; 16];
                socket.read_exact(&mut ip).await?;
                std::net::Ipv6Addr::from(ip).to_string()
            }
            _ => return Err(bad("unknown address type")),
        };
        let port = socket.read_u16().await?;
        Ok((host, port))
    }

    pub async fn reply(socket: &mut TcpStream, connected: bool) -> Result<()> {
        // 0 = succeeded, 5 = connection refused; the bound address is unused.
        let status = if connected { 0 } else { 5 };
        socket
            .write_all(&[VERSION, status, 0, 1, 0, 0, 0, 0, 0, 0])
            .await?;
        Ok(())
    }
}
