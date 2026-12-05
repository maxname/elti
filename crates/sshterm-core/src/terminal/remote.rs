//! A shell on a remote host.

use std::sync::Arc;

use russh::ChannelMsg;

use super::{Command, TerminalEvent, TerminalId, TerminalManager, TerminalSink, TerminalSize};
use crate::error::{Described, Result};
use crate::model::Id;
use crate::ssh::{SshClient, SshContext};

pub(super) async fn spawn(
    manager: &Arc<TerminalManager>,
    ctx: &SshContext,
    host_id: Id,
    size: TerminalSize,
    sink: TerminalSink,
) -> Result<TerminalId> {
    let client = SshClient::connect(ctx, host_id).await?;
    let mut channel = client.handle.channel_open_session().await?;
    if client.forward_agent {
        client
            .forward_agent_to(&mut channel, ctx.progress.as_deref())
            .await?;
    }
    channel
        .request_pty(
            false,
            "xterm-256color",
            u32::from(size.cols),
            u32::from(size.rows),
            0,
            0,
            &[],
        )
        .await?;
    channel.request_shell(false).await?;

    let (id, mut commands) = manager.register();
    let manager = manager.clone();
    let (mut reader, writer) = channel.split();
    let ctx = ctx.clone();

    tokio::spawn(async move {
        let mut exit_code = None;
        let mut closed_by_user = false;
        // The server closed the channel itself, rather than the connection
        // going away under it.
        let mut closed_by_server = false;
        let mut signal = None;
        // How quickly the server answers, for the status bar.
        let mut latency = std::pin::pin!(client.watch_latency(&ctx));
        loop {
            tokio::select! {
                () = &mut latency => {}
                message = reader.wait() => match message {
                    Some(ChannelMsg::Data { data }) => sink(TerminalEvent::Output(data.to_vec())),
                    Some(ChannelMsg::ExtendedData { data, .. }) => {
                        sink(TerminalEvent::Output(data.to_vec()));
                    }
                    Some(ChannelMsg::ExitStatus { exit_status }) => exit_code = Some(exit_status),
                    Some(ChannelMsg::ExitSignal { signal_name, .. }) => {
                        signal = Some(signal_text(signal_name));
                    }
                    Some(ChannelMsg::Close) => {
                        closed_by_server = true;
                        break;
                    }
                    None => break,
                    Some(_) => {}
                },
                command = commands.recv() => match command {
                    Some(Command::Input(bytes)) => {
                        if writer.data_bytes(bytes).await.is_err() {
                            break;
                        }
                    }
                    Some(Command::Resize(size)) => {
                        let _ = writer
                            .window_change(u32::from(size.cols), u32::from(size.rows), 0, 0)
                            .await;
                    }
                    Some(Command::Close) | None => {
                        closed_by_user = true;
                        let _ = writer.close().await;
                        break;
                    }
                },
            }
        }

        manager.forget(id);
        // A shell that exits reports a status first. A channel the server
        // closed without one, on a connection still up, ended without saying
        // how (some servers do so on logout, or when the shell is killed);
        // a channel that just disappears means the connection went away
        // underneath it. A server going down may close the channel just
        // before the connection: it is still there only if it answers.
        let without_status = exit_code.is_none()
            && !closed_by_user
            && closed_by_server
            && client.still_answers(STILL_THERE_WITHIN).await;
        client.disconnect().await;
        let error =
            (exit_code.is_none() && !closed_by_user && !without_status).then(|| Described {
                code: "terminalConnectionLost".into(),
                args: [("target".to_owned(), client.target.clone())].into(),
                message: format!("Connection to {} was lost", client.target),
                cause: None,
            });
        sink(TerminalEvent::Closed {
            exit_code,
            error,
            without_status,
            signal: signal.filter(|_| without_status),
        });
    });

    Ok(id)
}

/// How long a server that closed a session without an exit status has to
/// answer a ping before the connection counts as lost.
const STILL_THERE_WITHIN: std::time::Duration = std::time::Duration::from_secs(3);

/// A signal's name as the server gave it, without `SIG`.
fn signal_text(signal: russh::Sig) -> String {
    match signal {
        russh::Sig::Custom(name) => name,
        other => format!("{other:?}"),
    }
}

#[cfg(test)]
#[path = "remote_tests.rs"]
mod tests;
