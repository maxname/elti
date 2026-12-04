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
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            local::spawn(self, size, cwd, sink)
        }
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = (size, cwd, sink);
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
