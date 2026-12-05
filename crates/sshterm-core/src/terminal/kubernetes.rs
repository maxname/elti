use futures_util::SinkExt;
use kube::api::TerminalSize as KubeSize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::kubernetes::{PodTarget, shell, transport_error};

pub(super) async fn open(
    manager: &Arc<TerminalManager>,
    target: &PodTarget,
    size: TerminalSize,
    sink: TerminalSink,
) -> Result<TerminalId> {
    let (mut attached, bash) = shell(target).await?;
    let disconnected = || transport_error(&target.context);
    let mut input = attached.stdin().ok_or_else(disconnected)?;
    let mut output = attached.stdout().ok_or_else(disconnected)?;
    let mut sizes = attached.terminal_size().ok_or_else(disconnected)?;
    let status = attached.take_status().ok_or_else(disconnected)?;
    let (id, mut commands) = manager.register();
    let manager = manager.clone();
    let context = target.context.clone();
    let name = target
        .container
        .clone()
        .unwrap_or_else(|| target.pod.clone());

    tokio::spawn(async move {
        if !bash {
            sink(TerminalEvent::Note(
                Error::coded("noBash", "bash is unavailable; using sh", [("name", name)])
                    .describe(),
            ));
        }
        let receive = async {
            let mut buf = [0; 8192];
            loop {
                let read = output.read(&mut buf).await?;
                if read == 0 {
                    return Ok::<_, std::io::Error>(());
                }
                manager.received(id, &buf[..read], &sink);
            }
        };
        let send = async {
            let to_kube = |size: TerminalSize| KubeSize {
                width: size.cols,
                height: size.rows,
            };
            let _ = sizes.send(to_kube(size)).await;
            while let Some(command) = commands.recv().await {
                match command {
                    Command::Input(bytes) => input.write_all(&bytes).await?,
                    Command::Resize(size) => {
                        let _ = sizes.send(to_kube(size)).await;
                    }
                    Command::Close => break,
                    Command::Break => {}
                }
            }
            Ok::<_, std::io::Error>(())
        };
        let (exit_code, error) = tokio::select! {
            result = receive => {
                match result {
                    Ok(()) => {
                        let status = tokio::time::timeout(std::time::Duration::from_secs(2), status).await.ok().flatten();
                        match status {
                            Some(status) if status.status.as_deref() == Some("Success") => (Some(0), None),
                            Some(status) => {
                                let code = status.details.as_ref().and_then(|details| {
                                    details.causes.as_ref()?.iter().find(|cause| cause.reason.as_deref() == Some("ExitCode"))?.message.as_deref()?.parse().ok()
                                });
                                if code.is_some() { (code, None) } else { (None, Some(transport_error(&context).describe())) }
                            }
                            None => (None, Some(transport_error(&context).describe())),
                        }
                    }
                    Err(_) => (None, Some(transport_error(&context).describe())),
                }
            }
            result = send => (None, result.err().map(|_| transport_error(&context).describe())),
        };
        attached.abort();
        manager.forget(id);
        sink(TerminalEvent::Closed {
            exit_code,
            error,
            without_status: false,
            signal: None,
        });
    });
    Ok(id)
}
