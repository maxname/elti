//! The Docker Engine API (Podman answers it too), through bollard: on a
//! Unix socket, a Windows named pipe, or plain HTTP.

use std::collections::HashMap;

use bollard::Docker;
use bollard::exec::{CreateExecOptions, StartExecOptions, StartExecResults};
use bollard::query_parameters::{EventsOptions, ListContainersOptions};
use futures_util::StreamExt;
use tokio::sync::mpsc;

use super::{
    Container, Failure, Inspected, Listing, from_inspect,
    said::{BASH_PROBE, bash_answer, changes_list},
};
use crate::error::{Error, Result};

/// Seconds a request may take before bollard gives up on it.
const TIMEOUT: u64 = 8;

/// A client for `address`, or why there can be none: on a Unix socket, the
/// socket is tried first, which tells a stopped engine (no socket, nothing
/// listening) from one the user may not use.
async fn client(address: &str) -> std::result::Result<Docker, Failure> {
    #[cfg(unix)]
    if let Some(path) = address.strip_prefix("unix://") {
        match tokio::net::UnixStream::connect(path).await {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                return Err(Failure::NoAccess);
            }
            Err(_) => return Err(Failure::NotRunning),
        }
    }
    let docker = if address.starts_with("tcp://") || address.starts_with("http://") {
        Docker::connect_with_http(address, TIMEOUT, bollard::API_DEFAULT_VERSION)
    } else {
        Docker::connect_with_socket(address, TIMEOUT, bollard::API_DEFAULT_VERSION)
    }
    .map_err(|e| failure(&e))?;
    // The engine says which version of the API it speaks; an older Podman
    // speaks an older one than bollard's.
    docker.negotiate_version().await.map_err(|e| failure(&e))
}

/// What a bollard error says about the engine.
fn failure(error: &bollard::errors::Error) -> Failure {
    use bollard::errors::Error as E;
    match error {
        E::SocketNotFoundError(_) => Failure::NotRunning,
        E::RequestTimeoutError => Failure::NotAnswering,
        E::IOError { err } if err.kind() == std::io::ErrorKind::PermissionDenied => {
            Failure::NoAccess
        }
        E::IOError { err }
            if matches!(
                err.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
            ) =>
        {
            Failure::NotRunning
        }
        E::HyperResponseError { .. } => Failure::NotRunning,
        E::DockerResponseServerError { message, .. } => Failure::Failed(message.clone()),
        other => {
            let text = other.to_string();
            // A named pipe that is not there: Docker Desktop is not running.
            if text.contains("os error 2") || text.contains("The system cannot find the file") {
                Failure::NotRunning
            } else {
                Failure::Failed(text)
            }
        }
    }
}

pub(super) async fn list(address: &str) -> std::result::Result<Listing, Failure> {
    let docker = client(address).await?;
    let version = docker.version().await.map_err(|e| failure(&e))?;
    let summaries = docker
        .list_containers(Some(ListContainersOptions {
            all: true,
            ..Default::default()
        }))
        .await
        .map_err(|e| failure(&e))?;
    let ids: Vec<String> = summaries.into_iter().filter_map(|s| s.id).collect();
    // Inspected side by side: the list alone has neither the user nor the times.
    let inspected =
        futures_util::future::join_all(ids.iter().map(|id| inspect_with(&docker, id))).await;
    let platform = version
        .platform
        .and_then(|p| Some(p.name).filter(|n| !n.trim().is_empty()));
    Ok(Listing {
        // "Docker Desktop 4.37.1 (178610)" says more than "27.4.0".
        version: platform
            .filter(|name| name.starts_with("Docker Desktop"))
            .map(|name| name.split(" (").next().unwrap_or(&name).to_owned())
            .or(version.version),
        containers: inspected.into_iter().flatten().collect(),
    })
}

async fn inspect_with(docker: &Docker, id: &str) -> Option<Container> {
    let inspected = docker.inspect_container(id, None).await.ok()?;
    from_inspect(&serde_json::to_value(inspected).ok()?)
}

pub(super) async fn inspect(address: &str, id: &str) -> Inspected {
    let docker = client(address).await?;
    match docker.inspect_container(id, None).await {
        Ok(inspected) => Ok(serde_json::to_value(inspected)
            .ok()
            .and_then(|v| from_inspect(&v))),
        // The engine answered: there is no such container.
        Err(bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        }) => Ok(None),
        Err(e) => Err(failure(&e)),
    }
}

/// Returns once the engine says the container is not running: `wait`
/// with its default condition, `not-running`, which answers at once for a
/// container that is not.
pub(super) async fn stopped(address: &str, id: &str) {
    let Ok(docker) = client(address).await else {
        return;
    };
    // Its answer (or an error: an exit code other than 0 is one to bollard)
    // is all that is wanted; the stream ends there.
    let _ = docker.wait_container(id, None).next().await;
}

/// Asks the container's `sh` whether there is a bash.
pub(super) async fn has_bash(address: &str, id: &str) -> Option<bool> {
    let docker = client(address).await.ok()?;
    let exec = docker
        .create_exec(
            id,
            CreateExecOptions {
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                cmd: Some(vec!["sh", "-c", BASH_PROBE]),
                ..Default::default()
            },
        )
        .await
        .ok()?;
    let mut printed = String::new();
    if let Ok(StartExecResults::Attached { mut output, .. }) = docker
        .start_exec(
            &exec.id,
            Some(StartExecOptions {
                detach: false,
                tty: false,
                output_capacity: None,
            }),
        )
        .await
    {
        while let Some(Ok(chunk)) = output.next().await {
            printed.push_str(&String::from_utf8_lossy(&chunk.into_bytes()));
        }
    }
    bash_answer(&printed)
}

pub(super) async fn start(address: &str, id: &str) -> Result<()> {
    let docker = client(address).await.map_err(|f| start_error(id, &f))?;
    docker
        .start_container(id, None)
        .await
        .map_err(|e| start_error(id, &failure(&e)))
}

fn start_error(id: &str, failure: &Failure) -> Error {
    let reason = failure.reason();
    Error::coded(
        "containerStartFailed",
        format!("{id} did not start: {reason}"),
        [("name", id.to_owned()), ("reason", reason)],
    )
}

/// The engine's events about containers, one message for each that changes
/// the list.
pub(super) async fn watch(address: &str, since: i64) -> Option<mpsc::Receiver<()>> {
    let docker = client(address).await.ok()?;
    let (tx, rx) = mpsc::channel(64);
    tokio::spawn(async move {
        let filters = HashMap::from([("type".to_owned(), vec!["container".to_owned()])]);
        // No time limit on a stream that waits for what happens.
        let docker = docker.with_timeout(std::time::Duration::from_secs(u64::from(u32::MAX)));
        let mut events = docker.events(Some(EventsOptions {
            since: Some(since.to_string()),
            filters: Some(filters),
            ..Default::default()
        }));
        while let Some(Ok(event)) = events.next().await {
            if event.action.as_deref().is_some_and(changes_list) && tx.send(()).await.is_err() {
                return;
            }
        }
    });
    Some(rx)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::UnixListener;

    /// A fake engine on a Unix socket that answers the few requests Elti
    /// makes, as Docker Desktop would.
    fn serve(path: &std::path::Path) {
        let listener = UnixListener::bind(path).unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut request = Vec::new();
                    let mut buffer = [0u8; 4096];
                    loop {
                        let Ok(n) = stream.read(&mut buffer).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        request.extend_from_slice(&buffer[..n]);
                        let text = String::from_utf8_lossy(&request).into_owned();
                        let Some(end) = text.find("\r\n\r\n") else {
                            continue;
                        };
                        let path = text.split_whitespace().nth(1).unwrap_or("/").to_owned();
                        request.drain(..end + 4);
                        let body = if status(&path).starts_with("404") {
                            r#"{"message":"No such container: gone"}"#.to_owned()
                        } else {
                            answer(&path)
                        };
                        let reply = format!(
                            "HTTP/1.1 {}\r\nContent-Type: application/json\r\nApi-Version: 1.47\r\nContent-Length: {}\r\n\r\n{body}",
                            status(&path),
                            body.len()
                        );
                        if stream.write_all(reply.as_bytes()).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });
    }

    fn answer(path: &str) -> String {
        let path = path.split('?').next().unwrap_or(path);
        if path.ends_with("/version") {
            return serde_json::json!({
                "Platform": {"Name": "Docker Desktop 4.37.1 (178610)"},
                "Version": "27.4.0", "ApiVersion": "1.47", "MinAPIVersion": "1.24"
            })
            .to_string();
        }
        if path.ends_with("/containers/json") {
            return serde_json::json!([{"Id": "3f2a"}, {"Id": "77b1"}]).to_string();
        }
        if path.ends_with("/containers/3f2a/json") {
            return serde_json::json!({
                "Id": "3f2a", "Name": "/api-dev",
                "State": {"Status": "running", "Running": true, "StartedAt": "2026-12-04T08:47:00Z"},
                "Config": {"Image": "ghcr.io/acme/api:dev", "User": "node", "WorkingDir": "/app",
                           "Labels": {"com.docker.compose.project": "acme-api", "com.docker.compose.service": "api"}},
                "NetworkSettings": {"Ports": {"3000/tcp": [{"HostIp": "0.0.0.0", "HostPort": "3000"}]}}
            })
            .to_string();
        }
        if path.ends_with("/containers/77b1/json") {
            return serde_json::json!({
                "Id": "77b1", "Name": "/migrate",
                "State": {"Status": "exited", "ExitCode": 0, "FinishedAt": "2026-12-04T07:00:00Z"},
                "Config": {"Image": "ghcr.io/acme/api:dev"}
            })
            .to_string();
        }
        "{}".into()
    }

    /// The status line of an answer: 404 for a container the engine does not have.
    fn status(path: &str) -> &'static str {
        if path.contains("/containers/gone/") {
            "404 Not Found"
        } else {
            "200 OK"
        }
    }

    fn socket() -> std::path::PathBuf {
        // Short: a Unix socket's path has a small limit.
        std::env::temp_dir().join(format!(
            "elti-{}.sock",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ))
    }

    #[tokio::test]
    async fn the_engine_api_lists_its_containers_with_what_inspect_says() {
        let path = socket();
        serve(&path);
        let address = format!("unix://{}", path.display());
        let listing = list(&address).await.unwrap();
        assert_eq!(listing.version.as_deref(), Some("Docker Desktop 4.37.1"));
        assert_eq!(listing.containers.len(), 2);
        let api = &listing.containers[0];
        assert_eq!(api.name, "api-dev");
        assert!(api.running());
        assert_eq!(api.user, "node");
        assert_eq!(api.ports, ["3000→3000"]);
        assert_eq!(api.target(), "compose:acme-api/api");
        assert_eq!(listing.containers[1].exit_code, Some(0));
        assert_eq!(
            inspect(&address, "77b1").await.unwrap().unwrap().name,
            "migrate"
        );
        // A 404: the engine says there is no such container.
        assert_eq!(inspect(&address, "gone").await, Ok(None));
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn no_socket_is_not_running_and_a_closed_one_is_no_access() {
        let path = socket();
        let address = format!("unix://{}", path.display());
        assert_eq!(list(&address).await.unwrap_err(), Failure::NotRunning);
        // A socket file nobody listens on: not running either.
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
        assert_eq!(list(&address).await.unwrap_err(), Failure::NotRunning);
        let _ = std::fs::remove_file(&path);
        // One the user may not open (as /var/run/docker.sock outside the docker group).
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        let is_root = std::fs::metadata("/proc/self").map(|m| {
            use std::os::unix::fs::MetadataExt;
            m.uid() == 0
        });
        if !is_root.unwrap_or(false) {
            assert_eq!(list(&address).await.unwrap_err(), Failure::NoAccess);
        }
        drop(listener);
        let _ = std::fs::remove_file(path);
    }
}
