use std::sync::Arc;

use k8s_openapi::api::core::v1::Pod;
use kube::{Api, api::Portforwarder};
use tokio::io::copy_bidirectional;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinSet;

use super::{ForwardManager, Launched, listen};
use crate::kubernetes::{
    PodTarget, api, connect, invalid_target, open_port, transport_error, validate_bind,
};
use crate::{Error, Result, model::PortForward};

struct Tunnel(Portforwarder);

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(super) async fn launch(
    manager: &Arc<ForwardManager>,
    rule: &PortForward,
    mut stop: oneshot::Receiver<()>,
) -> Result<Launched> {
    let target = rule.kubernetes.clone().ok_or_else(invalid_target)?;
    target.validate()?;
    validate_bind(&rule.bind_address)?;
    let port = rule.dest_port;
    if port == 0 {
        return Err(invalid_target());
    }
    let started = async {
        let api = api(connect(&target.context).await?, &target);
        // Verify the actual port-forward subresource before showing Active.
        let tunnel = Tunnel(open_port(&api, &target, port).await?);
        drop(tunnel);
        Ok::<_, Error>((api, listen(&rule.bind_address, rule.bind_port).await?))
    };
    let (api, listener) = tokio::select! {
        biased;
        _ = &mut stop => return Ok(Launched::Stopped),
        result = started => result?,
    };
    let manager = manager.clone();
    let id = rule.id;
    tokio::spawn(async move {
        let failure = serve(listener, api, target, port, stop).await.err();
        manager.finished(id, failure);
    });
    Ok(Launched::Running)
}

async fn serve(
    listener: TcpListener,
    api: Api<Pod>,
    target: PodTarget,
    port: u16,
    mut stop: oneshot::Receiver<()>,
) -> Result<()> {
    let mut connections = JoinSet::<Result<()>>::new();
    loop {
        tokio::select! {
            biased;
            _ = &mut stop => break,
            result = connections.join_next(), if !connections.is_empty() => {
                if let Some(Ok(Err(error))) = result {
                    let code = error.describe().code;
                    if matches!(code.as_str(), "kubeForbidden" | "kubeCredentials" | "kubeNotFound" | "kubePluginMissing") {
                        return Err(error);
                    }
                    // This local socket failed. Keep the listener so later
                    // connections work when the service is back.
                    log::debug!("Kubernetes connection to {}:{} ended: {code}", target.pod, port);
                }
            }
            result = listener.accept(), if connections.len() < 128 => {
                let (socket, _) = result?;
                connections.spawn(copy_port(socket, api.clone(), target.clone(), port));
            }
        }
    }
    Ok(())
}

async fn copy_port(
    mut socket: TcpStream,
    api: Api<Pod>,
    target: PodTarget,
    port: u16,
) -> Result<()> {
    let mut tunnel = Tunnel(open_port(&api, &target, port).await?);
    let mut stream = tunnel
        .0
        .take_stream(port)
        .ok_or_else(|| transport_error(&target.context))?;
    let error = tunnel
        .0
        .take_error(port)
        .ok_or_else(|| transport_error(&target.context))?;
    let failed = async {
        if error.await.is_none() {
            // A clean server-side close still has buffered data to deliver.
            std::future::pending::<()>().await;
        }
    };
    tokio::select! {
        biased;
        () = failed => {
            return Err(Error::coded("kubePortFailed", "the pod did not accept the forwarded connection", [("pod", target.pod), ("port", port.to_string())]));
        }
        // A browser closing its end is normal.
        _ = copy_bidirectional(&mut socket, &mut stream) => {},
    }
    Ok(())
}
