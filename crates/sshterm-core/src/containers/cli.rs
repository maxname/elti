//! Engines only the command line reaches: a Podman machine, a Docker
//! context over SSH or TLS. `ps`, `inspect`, `exec`, `start` and `events`
//! of `docker` or `podman`, each with a time limit.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

use super::said::{
    BASH_PROBE, bash_answer, classify, event_changes_list, no_such_container, parse_inspect,
};
use super::{Container, EngineKind, EngineSpec, Failure, Inspected, Listing};
use crate::error::{Error, Result};

const LIMIT: Duration = Duration::from_secs(8);

fn command(engine: &EngineSpec) -> Option<Command> {
    let mut command = Command::new(engine.cli.as_ref()?);
    command
        .args(engine.cli_args())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // No console window flashing up for a moment.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Some(command)
}

/// What a command printed, or why the engine did not answer.
async fn run(engine: &EngineSpec, args: &[&str]) -> std::result::Result<Vec<u8>, Failure> {
    let mut command = command(engine).ok_or(Failure::NotRunning)?;
    command.args(args);
    let output = match tokio::time::timeout(LIMIT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => return Err(Failure::Failed(e.to_string())),
        Err(_) => return Err(Failure::NotAnswering),
    };
    if output.status.success() {
        return Ok(output.stdout);
    }
    Err(classify(&String::from_utf8_lossy(&output.stderr)))
}

pub(super) async fn list(engine: &EngineSpec) -> std::result::Result<Listing, Failure> {
    // `ps` first: it is what tells an engine that is not running.
    let ids = run(engine, &["ps", "--all", "--quiet", "--no-trunc"]).await?;
    let ids: Vec<String> = String::from_utf8_lossy(&ids)
        .lines()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect();
    let format = match engine.kind {
        EngineKind::Docker => "{{.Server.Version}}",
        // Without a remote, Podman's version has no server part.
        // Proxmox LXC is asked on hosts only ([`super::pct`]), never here.
        EngineKind::Podman | EngineKind::ProxmoxLxc | EngineKind::ProxmoxVm => {
            "{{.Client.Version}}"
        }
    };
    let version = run(engine, &["version", "--format", format])
        .await
        .ok()
        .map(|v| String::from_utf8_lossy(&v).trim().to_owned())
        .filter(|v| !v.is_empty());
    Ok(Listing {
        version,
        containers: inspect_all(engine, &ids).await,
    })
}

async fn inspect_all(engine: &EngineSpec, ids: &[String]) -> Vec<Container> {
    if ids.is_empty() {
        return Vec::new();
    }
    let Some(mut command) = command(engine) else {
        return Vec::new();
    };
    command.arg("inspect").args(ids);
    // One that went between `ps` and here fails the command, and the
    // others are printed all the same.
    let Ok(Ok(output)) = tokio::time::timeout(LIMIT, command.output()).await else {
        return Vec::new();
    };
    parse_inspect(&output.stdout)
}

pub(super) async fn inspect(engine: &EngineSpec, id: &str) -> Inspected {
    match run(engine, &["inspect", id]).await {
        Ok(json) => Ok(parse_inspect(&json).into_iter().next()),
        Err(Failure::Failed(said)) if no_such_container(&said) => Ok(None),
        Err(failure) => Err(failure),
    }
}

pub(super) async fn has_bash(engine: &EngineSpec, id: &str) -> Option<bool> {
    let mut command = command(engine)?;
    command.args(["exec", id, "sh", "-c", BASH_PROBE]);
    let output = tokio::time::timeout(LIMIT, command.output())
        .await
        .ok()?
        .ok()?;
    bash_answer(&String::from_utf8_lossy(&output.stdout))
}

pub(super) async fn start(engine: &EngineSpec, id: &str) -> Result<()> {
    run(engine, &["start", id])
        .await
        .map(|_| ())
        .map_err(|failure| {
            let reason = failure.reason();
            Error::coded(
                "containerStartFailed",
                format!("{id} did not start: {reason}"),
                [("name", id.to_owned()), ("reason", reason)],
            )
        })
}

/// Returns once `wait` does: the container is not running (Docker's and
/// Podman's `wait` both answer at once for one that is not). The caller
/// bounds it; the program is ended when dropped.
pub(super) async fn stopped(engine: &EngineSpec, id: &str) {
    let Some(mut command) = command(engine) else {
        return;
    };
    command.args(["wait", id]);
    let _ = command.output().await;
}

/// `events` for as long as the engine tells.
pub(super) async fn watch(engine: &EngineSpec, since: i64) -> Option<mpsc::Receiver<()>> {
    let mut command = command(engine)?;
    command.args(["events", "--since", &since.to_string()]);
    command.args(["--filter", "type=container", "--format", "{{json .}}"]);
    let mut child = command.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel(64);
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if event_changes_list(&line) && tx.send(()).await.is_err() {
                break;
            }
        }
        let _ = child.kill().await;
    });
    Some(rx)
}
