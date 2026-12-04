//! Terminal sessions: a remote shell over SSH or a local shell in a PTY.
//!
//! Both kinds look the same from outside: bytes come out through a
//! [`TerminalSink`], input and resizes go in through the [`TerminalManager`].

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod local;
mod remote;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::error::{Described, Error, Result};
use crate::model::Id;
use crate::ssh::SshContext;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub use local::{LocalShells, local_shells};

/// The shells a local terminal can run: none where there is no local terminal.
#[cfg(any(target_os = "ios", target_os = "android"))]
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShells {
    pub login: String,
    pub others: Vec<String>,
}

#[cfg(any(target_os = "ios", target_os = "android"))]
pub fn local_shells() -> LocalShells {
    LocalShells::default()
}

pub type TerminalId = Uuid;

#[derive(Debug, Clone)]
pub enum TerminalEvent {
    /// Raw bytes for the terminal emulator.
    Output(Vec<u8>),
    /// The session is over. `error` is set when it did not end by the shell
    /// exiting or the user closing it.
    Closed {
        exit_code: Option<u32>,
        error: Option<Described>,
    },
}

pub type TerminalSink = Arc<dyn Fn(TerminalEvent) + Send + Sync>;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

pub(crate) enum Command {
    Input(Vec<u8>),
    Resize(TerminalSize),
    Close,
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: Mutex<HashMap<TerminalId, mpsc::UnboundedSender<Command>>>,
}

impl TerminalManager {
    /// Connects to a host and starts its login shell. Returns once the shell
    /// is running; connection problems are returned, later ones arrive as
    /// [`TerminalEvent::Closed`].
    pub async fn open_ssh(
        self: &Arc<Self>,
        ctx: &SshContext,
        host_id: Id,
        size: TerminalSize,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        remote::spawn(self, ctx, host_id, size, sink).await
    }

    /// Starts the user's shell on this machine.
    pub fn open_local(
        self: &Arc<Self>,
        size: TerminalSize,
        cwd: Option<PathBuf>,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        self.open_local_shell(size, cwd, "", sink)
    }

    /// Starts `shell` on this machine (a path, as the settings keep it), or
    /// the user's login shell when it is empty or no longer there.
    pub fn open_local_shell(
        self: &Arc<Self>,
        size: TerminalSize,
        cwd: Option<PathBuf>,
        shell: &str,
        sink: TerminalSink,
    ) -> Result<TerminalId> {
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            local::spawn(self, size, cwd, shell, sink)
        }
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = (size, cwd, shell, sink);
            Err(Error::Unsupported("a local terminal"))
        }
    }

    pub fn write(&self, id: TerminalId, data: Vec<u8>) -> Result<()> {
        self.send(id, Command::Input(data))
    }

    pub fn resize(&self, id: TerminalId, size: TerminalSize) -> Result<()> {
        self.send(id, Command::Resize(size))
    }

    /// Asks a session to end. Closing one that is already gone is not an error.
    pub fn close(&self, id: TerminalId) {
        let _ = self.send(id, Command::Close);
    }

    /// How many sessions are open: shells on hosts and on this machine.
    pub fn count(&self) -> usize {
        self.lock().len()
    }

    /// Asks every session to end, as Close does one by one: a remote shell
    /// says goodbye to its server, a local one is ended.
    pub fn close_all(&self) {
        let senders: Vec<_> = self.lock().values().cloned().collect();
        for sender in senders {
            let _ = sender.send(Command::Close);
        }
    }

    /// Waits until no session is left, for at most `within`. True when none is.
    pub async fn wait_closed(&self, within: std::time::Duration) -> bool {
        let deadline = tokio::time::Instant::now() + within;
        while self.count() > 0 {
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        true
    }

    fn send(&self, id: TerminalId, command: Command) -> Result<()> {
        self.lock()
            .get(&id)
            .ok_or(Error::NotFound("terminal session"))?
            .send(command)
            .map_err(|_| Error::NotFound("terminal session"))
    }

    fn register(&self) -> (TerminalId, mpsc::UnboundedReceiver<Command>) {
        let id = TerminalId::new_v4();
        let (tx, rx) = mpsc::unbounded_channel();
        self.lock().insert(id, tx);
        (id, rx)
    }

    fn forget(&self, id: TerminalId) {
        self.lock().remove(&id);
    }

    fn lock(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<TerminalId, mpsc::UnboundedSender<Command>>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::*;

    #[tokio::test]
    async fn waiting_for_sessions_to_close_ends_at_its_deadline() {
        let manager = TerminalManager::default();
        assert!(
            manager.wait_closed(Duration::from_secs(5)).await,
            "none open"
        );

        // A session that never ends, as one whose server does not answer.
        let (id, mut commands) = manager.register();
        assert_eq!(manager.count(), 1);
        manager.close_all();
        assert!(matches!(commands.recv().await, Some(Command::Close)));
        let started = Instant::now();
        assert!(!manager.wait_closed(Duration::from_millis(100)).await);
        assert!(started.elapsed() < Duration::from_secs(1));

        // Once it is gone, the wait ends.
        manager.forget(id);
        assert!(manager.wait_closed(Duration::from_secs(5)).await);
        assert_eq!(manager.count(), 0);
    }
}
