//! Kubernetes targets are stored by name. Credentials always come from the
//! local kubeconfig and are never saved in the vault or sent across IPC.

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod client;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use client::{ContextList, Event, LogEvent, contexts, logs, watch};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) use client::{api, connect, open_port, shell, transport_error};

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PodTarget {
    pub context: String,
    pub namespace: String,
    pub pod: String,
    #[serde(default)]
    pub container: Option<String>,
}

impl PodTarget {
    pub(crate) fn validate(&self) -> Result<()> {
        if self.context.trim().is_empty()
            || !namespace_name(&self.namespace)
            || self.pod.len() > 253
            || !self.pod.split('.').all(namespace_name)
            || self
                .container
                .as_ref()
                .is_some_and(|name| !namespace_name(name))
        {
            return Err(invalid_target());
        }
        Ok(())
    }
}

pub(crate) fn namespace_name(name: &str) -> bool {
    let edge = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 63
        && edge(bytes[0])
        && edge(bytes[bytes.len() - 1])
        && bytes.iter().all(|&byte| edge(byte) || byte == b'-')
}

pub(crate) fn invalid_target() -> Error {
    Error::coded(
        "kubeTargetInvalid",
        "enter a Kubernetes context, namespace, and pod name",
        [],
    )
}

pub(crate) fn validate_bind(address: &str) -> Result<()> {
    if address
        .parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
    {
        return Ok(());
    }
    Err(Error::coded(
        "kubeForwardLoopback",
        "Kubernetes forwarding listens only on a loopback address",
        [],
    ))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn unsupported() -> Error {
    Error::coded("kubeUnsupported", "Kubernetes is available on desktop", [])
}
