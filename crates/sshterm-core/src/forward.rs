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
use crate::model::{ForwardKind, Id, PortForward, now_ms};
use crate::ssh::{SshClient, SshContext};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod kube;

const HEALTH_CHECK: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ForwardStatus {
    Stopped,
    Starting,
    /// Forwarding since `since`, in milliseconds since the Unix epoch.
    Active {
        since: i64,
    },
    /// Why, in English and with the code the app translates it by.
    Failed {
        error: Described,
    },
}

/// How far a start got.
enum Launched {
    Running,
    /// Stopped before it was up.
    Stopped,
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
        // A locked vault has no rules to give, and should say why.
        ctx.vault.ensure_unlocked()?;
        let rule = ctx
            .vault
            .forward(rule_id)
            .ok_or(Error::NotFound("port forwarding rule"))?;
        let (stop_tx, stop_rx) = oneshot::channel();
        {
            let mut rules = self.lock();
            if let Some(running) = rules.get(&rule_id)
                && matches!(
                    running.status,
                    ForwardStatus::Starting | ForwardStatus::Active { .. }
                )
            {
                return Ok(());
            }
            // Stop works while the rule is starting too: a host key or
            // password question may keep it starting for as long as nobody
            // answers.
            rules.insert(
                rule_id,
                Running {
                    status: ForwardStatus::Starting,
                    stop: Some(stop_tx),
                },
            );
        }
        (self.sink)(rule_id, ForwardStatus::Starting);

        match self.launch(ctx, &rule, stop_rx).await {
            Ok(Launched::Running) => {
                self.settle(rule_id, ForwardStatus::Active { since: now_ms() });
                Ok(())
            }
            Ok(Launched::Stopped) => {
                self.settle(rule_id, ForwardStatus::Stopped);
                Ok(())
            }
            // Stopped once connected, before the port opened: what went
            // wrong after that no longer matters to anyone.
            Err(_) if self.stop_requested(rule_id) => {
                self.settle(rule_id, ForwardStatus::Stopped);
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

    /// Whether Stop was pressed for a rule that is still starting.
    fn stop_requested(&self, rule_id: Id) -> bool {
        self.lock()
            .get(&rule_id)
            .is_some_and(|rule| rule.status == ForwardStatus::Starting && rule.stop.is_none())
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

    /// Stops every rule that runs or is starting.
    pub fn stop_all(&self) {
        let stops: Vec<_> = self
            .lock()
            .values_mut()
            .filter_map(|rule| rule.stop.take())
            .collect();
        for stop in stops {
            let _ = stop.send(());
        }
    }

    /// Waits until no rule is forwarding any more, for at most `within`.
    /// True when none is.
    pub async fn wait_stopped(&self, within: std::time::Duration) -> bool {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let active = self
                .lock()
                .values()
                .any(|rule| matches!(rule.status, ForwardStatus::Active { .. }));
            if !active {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<Id, Running>> {
        self.rules.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The state a start came to, unless the rule's task got further while
    /// it was being set (stopped at once, or its connection gone already).
    fn settle(&self, rule_id: Id, status: ForwardStatus) {
        {
            let mut rules = self.lock();
            match rules.get_mut(&rule_id) {
                Some(rule) if rule.status == ForwardStatus::Starting => {
                    rule.status = status.clone();
                    if status == ForwardStatus::Stopped {
                        rule.stop = None;
                    }
                }
                _ => return,
            }
        }
        (self.sink)(rule_id, status);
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

    /// Connects and sets the rule going; `stop` ends it, even before it is up.
    async fn launch(
        self: &Arc<Self>,
        ctx: &SshContext,
        rule: &PortForward,
        mut stop_rx: oneshot::Receiver<()>,
    ) -> Result<Launched> {
        if rule.kind == ForwardKind::Kubernetes {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            return kube::launch(self, rule, stop_rx).await;
            #[cfg(any(target_os = "android", target_os = "ios"))]
            return Err(crate::kubernetes::unsupported());
        }
        // Stopped while connecting: the attempt is dropped, and with it any
        // question it was waiting on.
        let client = tokio::select! {
            biased;
            _ = &mut stop_rx => return Ok(Launched::Stopped),
            client = SshClient::connect(ctx, rule.host_id) => Arc::new(client?),
        };
        let manager = self.clone();
        let rule_id = rule.id;

        match rule.kind {
            ForwardKind::Local | ForwardKind::Dynamic => {
                let listener = match listen(&rule.bind_address, rule.bind_port).await {
                    Ok(listener) => listener,
                    Err(e) => {
                        client.disconnect().await;
                        return Err(e);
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
            ForwardKind::Kubernetes => unreachable!("Kubernetes rules have their own transport"),
        }
        Ok(Launched::Running)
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

/// Opens the local port a rule listens on.
async fn listen(address: &str, port: u16) -> Result<TcpListener> {
    TcpListener::bind((address, port))
        .await
        .map_err(|e| listen_error(&format!("{address}:{port}"), e, Machine::THIS))
}

/// What the machine Elti runs on is called: "this Mac", "this PC" (as
/// Windows calls itself), "this computer" elsewhere.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Machine {
    Mac,
    Pc,
    Computer,
}

impl Machine {
    const THIS: Machine = if cfg!(target_os = "macos") {
        Machine::Mac
    } else if cfg!(windows) {
        Machine::Pc
    } else {
        Machine::Computer
    };

    fn name(self) -> &'static str {
        match self {
            Machine::Mac => "this Mac",
            Machine::Pc => "this PC",
            Machine::Computer => "this computer",
        }
    }
}

/// Why a local port could not be opened. A port something else holds is the
/// common case, and says what to do about it, naming the machine it is on.
fn listen_error(address: &str, e: std::io::Error, machine: Machine) -> Error {
    let address = address.to_owned();
    let reason = e.to_string();
    let in_use = e.kind() == std::io::ErrorKind::AddrInUse;
    // The words of a port in use differ only by the machine's name.
    let code = match (in_use, machine) {
        (false, _) => "cannotListen",
        (true, Machine::Mac) => "portInUseMac",
        (true, Machine::Pc) => "portInUseWindows",
        (true, Machine::Computer) => "portInUse",
    };
    let text = if in_use {
        format!(
            "{address} is already in use on {}. \
             Stop what is listening there or change the port.",
            machine.name()
        )
    } else {
        format!("cannot listen on {address}: {reason}")
    };
    Error::coded(code, text, [("address", address), ("reason", reason)]).because(&Error::Io(e))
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

#[cfg(test)]
#[path = "forward_starting_tests.rs"]
mod starting_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// Every state a manager reports, in order.
    type Seen = Arc<Mutex<Vec<(Id, ForwardStatus)>>>;

    fn recording() -> (Arc<ForwardManager>, Seen) {
        let seen: Seen = Arc::default();
        let sink = seen.clone();
        let manager = Arc::new(ForwardManager::new(Arc::new(move |id, status| {
            sink.lock().unwrap().push((id, status));
        })));
        (manager, seen)
    }

    #[test]
    fn a_running_rule_says_since_when() {
        let json = |status: &ForwardStatus| serde_json::to_value(status).unwrap();
        assert_eq!(
            json(&ForwardStatus::Active {
                since: 1_764_879_240_000
            }),
            serde_json::json!({ "state": "active", "since": 1_764_879_240_000_i64 })
        );
        assert_eq!(
            json(&ForwardStatus::Stopped),
            serde_json::json!({ "state": "stopped" })
        );
    }

    #[test]
    fn a_port_in_use_says_what_to_do() {
        let in_use = || std::io::Error::from(std::io::ErrorKind::AddrInUse);

        let mac = listen_error("127.0.0.1:3000", in_use(), Machine::Mac).describe();
        assert_eq!(mac.code, "portInUseMac");
        assert_eq!(
            mac.message,
            "127.0.0.1:3000 is already in use on this Mac. \
             Stop what is listening there or change the port."
        );
        assert_eq!(mac.args["address"], "127.0.0.1:3000");

        let pc = listen_error("127.0.0.1:5432", in_use(), Machine::Pc).describe();
        assert_eq!(pc.code, "portInUseWindows");
        assert_eq!(
            pc.message,
            "127.0.0.1:5432 is already in use on this PC. \
             Stop what is listening there or change the port."
        );

        let other = listen_error("[::1]:8080", in_use(), Machine::Computer).describe();
        assert_eq!(other.code, "portInUse");
        assert_eq!(
            other.message,
            "[::1]:8080 is already in use on this computer. \
             Stop what is listening there or change the port."
        );

        // Anything else keeps the system's reason.
        let denied = listen_error(
            "0.0.0.0:80",
            std::io::Error::from(std::io::ErrorKind::PermissionDenied),
            Machine::Mac,
        )
        .describe();
        assert_eq!(denied.code, "cannotListen");
        assert!(
            denied.message.starts_with("cannot listen on 0.0.0.0:80: "),
            "{}",
            denied.message
        );
        assert!(denied.cause.is_some());
    }

    #[test]
    fn the_machine_is_named_as_its_system_names_it() {
        let expected = if cfg!(target_os = "macos") {
            Machine::Mac
        } else if cfg!(target_os = "windows") {
            Machine::Pc
        } else {
            Machine::Computer
        };
        assert_eq!(Machine::THIS, expected);
    }

    #[tokio::test]
    async fn a_taken_port_is_reported_as_in_use() {
        let expected = match Machine::THIS {
            Machine::Mac => "portInUseMac",
            Machine::Pc => "portInUseWindows",
            Machine::Computer => "portInUse",
        };
        // A port of this run's block, never let go of until the end: once
        // free, a program outside the scheme of test ports could take it
        // before it is opened again (this test lost it so between a probe and
        // its bind, and before "a freed port opens"). So a free port opens,
        // and what opened it holds it while it is checked as taken. A port
        // another program holds is passed over for the next.
        let (port, opened) = loop {
            let port = crate::test_ports::claimed_port();
            match listen("127.0.0.1", port).await {
                Ok(opened) => break (port, opened),
                Err(e) if e.describe().code == expected => continue,
                Err(e) => panic!("a free port does not open: {:?}", e.describe()),
            }
        };

        let error = listen("127.0.0.1", port).await.unwrap_err().describe();
        assert_eq!(error.code, expected);
        assert!(
            error.message.starts_with(&format!(
                "127.0.0.1:{port} is already in use on {}.",
                Machine::THIS.name()
            )),
            "{}",
            error.message
        );

        // The attempt left the port to what holds it: a connection reaches it.
        let _client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), opened.accept())
            .await
            .expect("the holder of the port is reached")
            .unwrap();
    }

    #[test]
    fn stopping_is_not_a_failure_and_a_drop_is() {
        let (manager, seen) = recording();
        let rule = Id::new_v4();

        // Running, then stopped on request: the task ends without a failure.
        let (stop, mut stopped) = oneshot::channel();
        manager.set(rule, ForwardStatus::Active { since: 1 }, Some(stop));
        manager.stop(rule);
        assert!(stopped.try_recv().is_ok(), "stop reaches the task");
        manager.finished(rule, None);
        assert_eq!(manager.statuses()[&rule], ForwardStatus::Stopped);

        // Stopping again, or a rule that never ran, does nothing.
        manager.stop(rule);
        manager.stop(Id::new_v4());

        // Running, then the connection goes away by itself.
        let (stop, _task) = oneshot::channel();
        manager.set(rule, ForwardStatus::Active { since: 2 }, Some(stop));
        manager.finished(
            rule,
            Some(Error::coded(
                "connectionLost",
                "the connection to deploy@example was lost",
                [("target", "deploy@example".to_owned())],
            )),
        );
        let ForwardStatus::Failed { error } = &manager.statuses()[&rule] else {
            panic!("a drop is a failure: {:?}", manager.statuses()[&rule]);
        };
        assert_eq!(error.code, "connectionLost");

        let states: Vec<_> = seen
            .lock()
            .unwrap()
            .iter()
            .map(|(id, status)| {
                assert_eq!(*id, rule);
                match status {
                    ForwardStatus::Stopped => "stopped",
                    ForwardStatus::Starting => "starting",
                    ForwardStatus::Active { .. } => "active",
                    ForwardStatus::Failed { .. } => "failed",
                }
            })
            .collect();
        assert_eq!(states, ["active", "stopped", "active", "failed"]);
    }
}
