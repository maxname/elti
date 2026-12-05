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
                    Some(ChannelMsg::Close) | None => break,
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
        client.disconnect().await;
        // A shell that exits reports a status first; a channel that just
        // disappears means the connection went away underneath it.
        let error = (exit_code.is_none() && !closed_by_user).then(|| Described {
            code: "terminalConnectionLost".into(),
            args: [("target".to_owned(), client.target.clone())].into(),
            message: format!("Connection to {} was lost", client.target),
            cause: None,
        });
        sink(TerminalEvent::Closed { exit_code, error });
    });

    Ok(id)
}

#[cfg(test)]
#[path = "remote_tests.rs"]
mod tests;
