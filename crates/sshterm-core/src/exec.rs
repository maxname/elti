//! Running a single command on a host, without a terminal.
//!
//! A shell in a tab (`terminal::remote`) has a PTY: output and errors come
//! back as one stream, input is echoed and the shell stays open. Here the
//! command gets no PTY and no input, its standard output and standard error
//! arrive apart, and its exit status comes back when it ends. That is what a
//! script or an agent needs.

use std::time::Duration;

use russh::{ChannelMsg, Sig};
use tokio::time::{Instant, timeout_at};

use crate::error::{Error, Result};
use crate::ssh::SshClient;

/// Which of the command's output streams a chunk came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}

/// How a command ended.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecStatus {
    /// `None` when a signal ended the command, when it was cut off by the
    /// time limit, or when the server reports no status at all (some
    /// embedded SSH servers do not).
    pub exit_code: Option<u32>,
    /// Name of the signal that ended the command, without the `SIG` prefix.
    pub signal: Option<String>,
    /// The time limit ran out. The channel was closed, but the command may
    /// still be running on the host: without a PTY nothing hangs it up.
    pub timed_out: bool,
}

/// Runs `command` through the user's login shell on the host and returns when
/// it ends or `limit` runs out. Output goes to `sink` as it arrives; nothing
/// is buffered here, so the caller decides how much of it to keep.
pub async fn run(
    client: &SshClient,
    command: &str,
    limit: Option<Duration>,
    mut sink: impl FnMut(Stream, &[u8]) + Send,
) -> Result<ExecStatus> {
    let mut channel = client.handle.channel_open_session().await?;
    channel.exec(true, command).await?;
    // The command gets no input. Closing its stdin right away keeps anything
    // that reads it (`cat`, `sudo` asking for a password) from waiting forever.
    channel.eof().await?;

    let deadline = limit.map(|limit| Instant::now() + limit);
    let mut status = ExecStatus::default();
    loop {
        let message = match deadline {
            Some(deadline) => match timeout_at(deadline, channel.wait()).await {
                Ok(message) => message,
                Err(_) => {
                    status.timed_out = true;
                    let _ = channel.close().await;
                    return Ok(status);
                }
            },
            None => channel.wait().await,
        };
        match message {
            Some(ChannelMsg::Data { data }) => sink(Stream::Stdout, &data),
            Some(ChannelMsg::ExtendedData { data, ext: 1 }) => sink(Stream::Stderr, &data),
            Some(ChannelMsg::ExitStatus { exit_status }) => status.exit_code = Some(exit_status),
            Some(ChannelMsg::ExitSignal { signal_name, .. }) => {
                status.signal = Some(match signal_name {
                    Sig::Custom(name) => name,
                    known => format!("{known:?}"),
                });
            }
            // The answer to the exec request itself.
            Some(ChannelMsg::Failure) => {
                return Err(Error::coded(
                    "commandRefused",
                    format!("{} refused to run the command", client.target),
                    [("target", client.target.clone())],
                ));
            }
            Some(ChannelMsg::Close) | None => break,
            Some(_) => {}
        }
    }

    if status.exit_code.is_none() && status.signal.is_none() && client.is_closed() {
        return Err(Error::coded(
            "commandConnectionLost",
            format!(
                "the connection to {} was lost before the command finished",
                client.target
            ),
            [("target", client.target.clone())],
        ));
    }
    Ok(status)
}
