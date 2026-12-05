//! Forwarding the SSH agent of this computer to a host: each channel the
//! server opens for it is relayed, byte for byte, to a fresh connection to
//! the local agent. The agent does the signing; no key leaves this computer.

use std::io;
use std::sync::Mutex;

use russh::{Channel, client};
use tokio::io::{AsyncRead, AsyncWrite};

/// A connection to the local agent.
pub(super) trait AgentStream: AsyncRead + AsyncWrite + Unpin + Send + 'static {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + 'static> AgentStream for T {}

/// An agent to forward instead of the one in `SSH_AUTH_SOCK`.
static AGENT_AT: Mutex<Option<String>> = Mutex::new(None);

/// Forwards the agent listening at `socket` instead of the one in
/// `SSH_AUTH_SOCK`; `None` goes back to that one. For tests, which share
/// one process environment and must not change it for each other.
#[doc(hidden)]
pub fn forward_agent_at(socket: Option<String>) {
    *AGENT_AT.lock().unwrap_or_else(|e| e.into_inner()) = socket;
}

/// Where the local agent listens, if one is running: `SSH_AUTH_SOCK`, and on
/// Windows the pipe of the OpenSSH agent service when that is not set.
pub fn agent_address() -> Option<String> {
    if let Some(socket) = AGENT_AT.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(socket);
    }
    let set = std::env::var("SSH_AUTH_SOCK")
        .ok()
        .filter(|path| !path.trim().is_empty());
    #[cfg(windows)]
    let set = set.or_else(|| Some(r"\\.\pipe\openssh-ssh-agent".to_owned()));
    set
}

/// Whether an agent is there to forward. A socket path that does not exist
/// (an agent that has gone) counts as none; a Windows pipe is taken on trust
/// until it is connected to.
pub fn agent_running() -> bool {
    running_at(None)
}

pub(super) fn running_at(socket: Option<&str>) -> bool {
    match socket.map(str::to_owned).or_else(agent_address) {
        #[cfg(unix)]
        Some(path) => std::path::Path::new(&path).exists(),
        #[cfg(not(unix))]
        Some(_) => true,
        None => false,
    }
}

pub(super) async fn connect(socket: Option<&str>) -> io::Result<Box<dyn AgentStream>> {
    let address = socket
        .map(str::to_owned)
        .or_else(agent_address)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no SSH agent is running"))?;
    #[cfg(unix)]
    {
        Ok(Box::new(tokio::net::UnixStream::connect(address).await?))
    }
    #[cfg(windows)]
    {
        let pipe = tokio::net::windows::named_pipe::ClientOptions::new().open(address)?;
        Ok(Box::new(pipe))
    }
}

/// Carries one agent channel to the local agent and back until either side
/// closes it.
pub(super) async fn relay(channel: Channel<client::Msg>, mut agent: Box<dyn AgentStream>) {
    let mut stream = channel.into_stream();
    if let Err(e) = tokio::io::copy_bidirectional(&mut stream, &mut agent).await {
        log::debug!("agent forwarding channel ended: {e}");
    }
}

/// Known providers on this computer. Discovery only inspects file types;
/// an agent is contacted only when the user selects it for a host.
pub fn known_agent_sockets() -> Vec<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        let Some(home) = std::env::home_dir() else {
            return vec![];
        };
        [
            ".1password/agent.sock",
            "Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock",
            ".bitwarden-ssh-agent.sock",
            "Library/Containers/com.bitwarden.desktop/Data/.bitwarden-ssh-agent.sock",
            "Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/socket.ssh",
        ]
        .iter()
        .map(|path| home.join(path))
        .filter(|path| {
            path.metadata()
                .is_ok_and(|meta| meta.file_type().is_socket())
        })
        .filter_map(|path| path.into_os_string().into_string().ok())
        .collect()
    }
    #[cfg(not(unix))]
    {
        vec![]
    }
}
