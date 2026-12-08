//! A shell on a remote host, or a command in a terminal there (a shell in
//! one of its containers: `docker exec -it`).

use std::sync::Arc;

use russh::ChannelMsg;

use super::{
    Command, RemoteEndCheck, TerminalEvent, TerminalId, TerminalManager, TerminalSink,
    TerminalSize, integration,
};
use crate::error::{Described, Error, Result};
use crate::model::{Id, QuickSshTarget};
use crate::ssh::{SshClient, SshContext};

/// What runs in the terminal: the login shell, or a command.
pub(super) struct Run {
    /// `None`: the login shell.
    pub command: Option<String>,
    /// For the login shell: whether the settings let it start with Elti's
    /// hooks ([`integration`]), where the host allows it too.
    pub integrate: bool,
    pub record_folder: Option<std::path::PathBuf>,
    /// Asked when the command ends by itself, while the connection is
    /// still there.
    pub check: Option<RemoteEndCheck>,
    /// The user's own session on the host (the login shell, or tmux or
    /// screen attached in its place): the agent goes with it, and what else
    /// is asked of the host meanwhile goes over its connection. Not a
    /// container's shell.
    pub login: bool,
    /// A program asked for on the host before the terminal opens, so that
    /// its absence is said as such (tmux, screen).
    pub needs: Option<&'static str>,
}

pub(super) async fn spawn(
    manager: &Arc<TerminalManager>,
    ctx: &SshContext,
    host_id: Id,
    size: TerminalSize,
    sink: TerminalSink,
    run: Run,
) -> Result<TerminalId> {
    spawn_target(manager, ctx, Target::Saved(host_id), size, sink, run).await
}

pub(super) enum Target<'a> {
    Saved(Id),
    Quick(&'a QuickSshTarget, Option<Id>),
}

pub(super) async fn spawn_target(
    manager: &Arc<TerminalManager>,
    ctx: &SshContext,
    target: Target<'_>,
    size: TerminalSize,
    sink: TerminalSink,
    run: Run,
) -> Result<TerminalId> {
    let (client, host_id) = match target {
        Target::Saved(id) => (SshClient::connect(ctx, id).await?, Some(id)),
        Target::Quick(target, key_id) => {
            (SshClient::connect_quick(ctx, target, key_id).await?, None)
        }
    };
    let client = Arc::new(client);
    if let Some(program) = run.needs
        && let Err(error) = super::persistent::check_on_host(&client, program).await
    {
        client.disconnect().await;
        return Err(error);
    }
    let mut channel = client.handle.channel_open_session().await?;
    // The agent goes with the user's session only, not into a container.
    if client.forward_agent && run.login {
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
    let shell = run.login;
    // The host's server ran a command of its own in place of Elti's once:
    // it does so for every session (ForceCommand), and every command Elti
    // runs there would run it again.
    let forced = host_id.is_some_and(|id| manager.plain_on(id));
    // The login shell with Elti's hooks: one command in its place, on a
    // server with a Unix shell behind it. Nothing else is run for it.
    let integrate = shell
        && run.command.is_none()
        && run.integrate
        && client.shell_integration
        && !forced
        && client
            .server
            .get(SERVER_NAMED_WITHIN)
            .await
            .is_some_and(|named| integration::server_runs_it(&named));
    // The token the hooks mark this session's commands with.
    let token = integration::new_token();
    match &run.command {
        Some(command) => channel.exec(false, command.as_str()).await?,
        None if integrate => channel.exec(false, integration::launcher(&token)).await?,
        None => channel.request_shell(false).await?,
    }

    let (id, mut commands) = manager.register();
    // The command journal, where the host keeps one: only with the hooks,
    // which say the commands.
    if integrate
        && let Some(host) = host_id
            .and_then(|id| ctx.vault.host(id))
            .filter(|h| h.journal)
    {
        manager.start_journal(id, &token, &host.label);
    }
    if let Some(folder) = run.record_folder
        && let Err(e) = manager.start_recording(id, &folder, size, false)
    {
        manager.forget(id);
        return Err(e);
    }
    // Other commands for the host (its containers looked at, the host
    // monitored) go over a session's connection, and the rest of Elti hears
    // of the session, once it shows it runs Elti's command: a server that
    // runs one of its own in place of every session's would run that again
    // for each of them. Never for a host known to do so.
    if let Some(host_id) = host_id {
        manager.connected(id, host_id, client.clone(), shell, !integrate && !forced);
    }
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
        // Whether the launcher has said it runs, and the output until then.
        let mut started = !integrate;
        let mut head: Vec<u8> = Vec::new();
        loop {
            tokio::select! {
                () = &mut latency => {}
                message = reader.wait() => match message {
                    Some(ChannelMsg::Data { data }) => {
                        if !started {
                            head.extend_from_slice(&data);
                            if head.windows(integration::STARTED.len()).any(|w| w == integration::STARTED) {
                                started = true;
                                head = Vec::new();
                                if let Some(host_id) = host_id {
                                    manager.known_shell(id, host_id);
                                }
                            } else {
                                let keep = head.len().saturating_sub(integration::STARTED.len());
                                head.drain(..keep);
                            }
                        }
                        manager.record(id, |w| w.output(&data));
                        let journal = manager.journal(id, &data);
                        sink(TerminalEvent::Output(data.to_vec()));
                        for entry in journal {
                            sink(TerminalEvent::Journal(entry));
                        }
                    }
                    Some(ChannelMsg::ExtendedData { data, .. }) => {
                        manager.record(id, |w| w.output(&data));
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
                    Some(Command::Break) => {},
                    Some(Command::Close) | None => {
                        closed_by_user = true;
                        let _ = writer.close().await;
                        break;
                    }
                },
            }
        }

        if let Some(entry) = manager.end_journal(id) {
            sink(TerminalEvent::Journal(entry));
        }
        manager.forget(id);
        // Something else ran in place of the launcher: the server's own
        // command, or a shell that could not read it. The next session to
        // the host opens the plain shell; this one is not tried again, as
        // that would run the server's command once more.
        if !started && !closed_by_user {
            if let Some(host_id) = host_id {
                manager.mark_plain(host_id);
            }
            if exit_code.is_some_and(|code| code != 0) {
                sink(TerminalEvent::Note(
                    Error::coded(
                        "shellIntegrationDidNotStart",
                        format!(
                            "Shell integration did not start on {}: reconnect for the plain shell",
                            client.target
                        ),
                        [("target", client.target.clone())],
                    )
                    .describe(),
                ));
            }
        }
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

/// How long to wait for the server's identification, which russh tells a
/// moment after the channel opened.
const SERVER_NAMED_WITHIN: std::time::Duration = std::time::Duration::from_secs(2);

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
