//! A shell on a remote host, or a command in a terminal there (a shell in
//! one of its containers: `docker exec -it`).

use std::sync::Arc;

use russh::ChannelMsg;

use super::{
    Command, RemoteEndCheck, TerminalEvent, TerminalId, TerminalManager, TerminalSink,
    TerminalSize, integration,
};
use crate::error::{Described, Result};
use crate::model::Id;
use crate::ssh::{SshClient, SshContext};

/// What runs in the terminal: the login shell, or a command.
pub(super) struct Run {
    /// `None`: the login shell.
    pub command: Option<String>,
    /// For the login shell: whether the settings let it start with Elti's
    /// hooks ([`integration`]), where the host allows it too.
    pub integrate: bool,
    /// Asked when the command ends by itself, while the connection is
    /// still there.
    pub check: Option<RemoteEndCheck>,
}

pub(super) async fn spawn(
    manager: &Arc<TerminalManager>,
    ctx: &SshContext,
    host_id: Id,
    size: TerminalSize,
    sink: TerminalSink,
    run: Run,
) -> Result<TerminalId> {
    let client = Arc::new(SshClient::connect(ctx, host_id).await?);
    let mut channel = client.handle.channel_open_session().await?;
    // The agent goes with the login shell only, not into a container.
    if client.forward_agent && run.command.is_none() {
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
    let shell = run.command.is_none();
    // The login shell with Elti's hooks, where it is one Elti has them for.
    let hooked = if shell && run.integrate && client.shell_integration {
        manager.shell_of(host_id, &client).await
    } else {
        None
    };
    match (&run.command, hooked) {
        (Some(command), _) => channel.exec(false, command.as_str()).await?,
        (None, Some(kind)) => channel.exec(false, integration::bootstrap(kind)).await?,
        (None, None) => channel.request_shell(false).await?,
    }

    let (id, mut commands) = manager.register();
    manager.connected(id, host_id, client.clone(), shell);
    let check = run.check;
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
        // A command that ended by itself, on a connection still there, may
        // have ended because of what it ran in (its container stopped).
        let underneath = match check {
            Some(check) if !closed_by_user && (exit_code.is_some() || closed_by_server) => {
                if client.still_answers(STILL_THERE_WITHIN).await {
                    check(client.clone(), exit_code).await
                } else {
                    None
                }
            }
            _ => None,
        };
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
        let error = underneath.clone().or_else(|| {
            (exit_code.is_none() && !closed_by_user && !without_status).then(|| Described {
                code: "terminalConnectionLost".into(),
                args: [("target".to_owned(), client.target.clone())].into(),
                message: format!("Connection to {} was lost", client.target),
                cause: None,
            })
        });
        let without_status = without_status && underneath.is_none();
        sink(TerminalEvent::Closed {
            exit_code,
            error,
            without_status,
            signal: signal.filter(|_| without_status),
        });
    });

    Ok(id)
}

/// Asks the server which login shell the user has, on a channel of its own
/// ([`integration::PROBE`]); `None` for one Elti has no hooks for, or no
/// clear answer in time.
pub(super) async fn probe(client: &SshClient) -> Option<integration::Shell> {
    let ask = async {
        let mut channel = client.handle.channel_open_session().await.ok()?;
        channel.exec(true, integration::PROBE).await.ok()?;
        let mut answer = Vec::new();
        while let Some(message) = channel.wait().await {
            match message {
                ChannelMsg::Data { data } => {
                    answer.extend_from_slice(&data);
                    if answer.len() > 16 * 1024 {
                        break;
                    }
                }
                ChannelMsg::Eof | ChannelMsg::Close | ChannelMsg::Failure => break,
                _ => {}
            }
        }
        let _ = channel.close().await;
        integration::shell_of(&String::from_utf8_lossy(&answer))
    };
    tokio::time::timeout(integration::PROBE_WITHIN, ask)
        .await
        .ok()
        .flatten()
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
