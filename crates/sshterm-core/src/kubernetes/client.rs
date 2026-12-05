use std::fmt::Debug;
use std::time::Duration;

use futures_util::{AsyncReadExt, StreamExt};
use k8s_openapi::api::core::v1::{Namespace, Pod};
use kube::api::{AttachParams, AttachedProcess, LogParams, Portforwarder};
use kube::config::{KubeConfigOptions, Kubeconfig, KubeconfigError};
use kube::runtime::{WatchStreamExt, watcher};
use kube::{Api, Client, Config, Resource, ResourceExt};
use serde::Serialize;

use super::*;

const START_TIMEOUT: Duration = Duration::from_secs(30);
const AUTH_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextList {
    pub current: Option<String>,
    pub contexts: Vec<Context>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub name: String,
    pub cluster: String,
    pub namespace: String,
}

fn context_list(config: Kubeconfig) -> ContextList {
    let mut contexts: Vec<_> = config
        .contexts
        .into_iter()
        .filter_map(|named| {
            let context = named.context?;
            Some(Context {
                name: named.name,
                cluster: context.cluster,
                namespace: context
                    .namespace
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| "default".into()),
            })
        })
        .collect();
    contexts.sort_by(|a, b| a.name.cmp(&b.name));
    let current = config
        .current_context
        .filter(|name| contexts.iter().any(|context| context.name == *name));
    ContextList { current, contexts }
}

fn config_error() -> Error {
    Error::coded(
        "kubeConfig",
        "check the selected context and the kubeconfig file",
        [],
    )
}

async fn kubeconfig() -> Result<Kubeconfig> {
    tokio::task::spawn_blocking(|| match Kubeconfig::read() {
        Ok(config) => Ok(config),
        Err(KubeconfigError::ReadConfig(error, _))
            if error.kind() == std::io::ErrorKind::NotFound
                && std::env::var_os("KUBECONFIG").is_none_or(|value| value.is_empty()) =>
        {
            Ok(Kubeconfig::default())
        }
        Err(_) => Err(config_error()),
    })
    .await
    .map_err(|_| config_error())?
}

pub async fn contexts() -> Result<ContextList> {
    Ok(context_list(kubeconfig().await?))
}

pub(crate) async fn connect(context: &str) -> Result<Client> {
    configured_client(kubeconfig().await?, context, None).await
}

async fn configured_client(
    kubeconfig: Kubeconfig,
    context: &str,
    read_timeout: Option<Duration>,
) -> Result<Client> {
    let options = KubeConfigOptions {
        context: Some(context.to_owned()),
        ..Default::default()
    };
    let mut config = Config::from_custom_kubeconfig(kubeconfig, &options)
        .await
        .map_err(|_| config_error())?;
    config.connect_timeout = Some(START_TIMEOUT);
    // The watcher handles its own stream timeout; a quiet log or interactive
    // shell should not close merely because there was nothing to read.
    config.read_timeout = read_timeout;
    #[cfg(target_os = "macos")]
    if let Some(plugin) = &mut config.auth_info.exec {
        let mut paths: Vec<_> = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/opt/homebrew/share/google-cloud-sdk/bin",
            "/usr/local/share/google-cloud-sdk/bin",
        ]
        .into_iter()
        .map(std::path::PathBuf::from)
        .collect();
        if let Some(home) = std::env::var_os("HOME") {
            let home = std::path::PathBuf::from(home);
            paths.extend([home.join(".local/bin"), home.join("google-cloud-sdk/bin")]);
        }
        add_plugin_paths(plugin, std::env::var_os("PATH").as_deref(), paths);
    }
    let plugin = config
        .auth_info
        .exec
        .as_ref()
        .and_then(|item| item.command.clone());
    // Building the client can run an exec credential plugin synchronously.
    // Await it off the runtime so the UI can leave a slow sign-in.
    let task = tokio::task::spawn_blocking(move || Client::try_from(config));
    tokio::time::timeout(AUTH_TIMEOUT, task)
        .await
        .map_err(|_| {
            Error::coded(
                "kubeAuthTimeout",
                "Kubernetes sign-in did not finish in time",
                [
                    ("context", context.to_owned()),
                    ("seconds", AUTH_TIMEOUT.as_secs().to_string()),
                ],
            )
        })?
        .map_err(|_| status_error(context, 0))?
        .map_err(|error| match error {
            kube::Error::Auth(error) => auth_error(context, plugin.as_deref(), &error),
            other => request_error(context, other),
        })
}

#[cfg(any(test, target_os = "macos"))]
fn add_plugin_paths(
    plugin: &mut kube::config::ExecConfig,
    inherited: Option<&std::ffi::OsStr>,
    desktop_paths: Vec<std::path::PathBuf>,
) {
    let env = plugin.env.get_or_insert_with(Vec::new);
    if env
        .iter()
        .any(|entry| entry.get("name").is_some_and(|name| name == "PATH"))
    {
        return;
    }
    let mut paths: Vec<_> = inherited
        .into_iter()
        .flat_map(std::env::split_paths)
        .collect();
    paths.extend(desktop_paths);
    if let Ok(path) = std::env::join_paths(paths)
        && let Ok(path) = path.into_string()
    {
        env.push(std::collections::HashMap::from([
            ("name".into(), "PATH".into()),
            ("value".into(), path),
        ]));
    }
}

pub(crate) fn api(client: Client, target: &PodTarget) -> Api<Pod> {
    Api::namespaced(client, &target.namespace)
}

fn stopped(context: &str, code: &'static str, text: &str) -> Error {
    Error::coded(code, text, [("context", context.to_owned())])
}

pub(crate) fn transport_error(context: &str) -> Error {
    stopped(
        context,
        "kubeUnreachable",
        "could not reach the Kubernetes cluster",
    )
}

fn status_error(context: &str, code: u16) -> Error {
    match code {
        401 => stopped(
            context,
            "kubeCredentials",
            "Kubernetes credentials were rejected or expired",
        ),
        403 => stopped(
            context,
            "kubeForbidden",
            "the Kubernetes API did not grant access",
        ),
        404 => stopped(
            context,
            "kubeNotFound",
            "the Kubernetes resource is no longer available",
        ),
        _ => stopped(
            context,
            "kubeRequest",
            "the Kubernetes API could not complete the request",
        ),
    }
}

fn request_error(context: &str, error: kube::Error) -> Error {
    match error {
        kube::Error::Api(status) => status_error(context, status.code),
        kube::Error::Auth(error) => auth_error(context, None, &error),
        kube::Error::Service(error) => error.downcast_ref::<kube::client::AuthError>().map_or_else(
            || transport_error(context),
            |error| auth_error(context, None, error),
        ),
        kube::Error::UpgradeConnection(kube::client::UpgradeConnectionError::ProtocolSwitch(
            code,
        )) => status_error(context, code.as_u16()),
        kube::Error::HyperError(_) | kube::Error::ReadEvents(_) => transport_error(context),
        kube::Error::InferKubeconfig(_) | kube::Error::RustlsTls(_) => config_error(),
        _ => status_error(context, 0),
    }
}

fn auth_error(context: &str, plugin: Option<&str>, error: &kube::client::AuthError) -> Error {
    if matches!(error, kube::client::AuthError::AuthExecStart(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
        return Error::coded(
            "kubePluginMissing",
            "could not find the Kubernetes credential plugin",
            [
                ("context", context.to_owned()),
                (
                    "plugin",
                    plugin.map_or_else(String::new, |name| format!(" ({name})")),
                ),
            ],
        );
    }
    status_error(context, 401)
}

async fn request<T>(context: &str, task: impl Future<Output = kube::Result<T>>) -> Result<T> {
    tokio::time::timeout(START_TIMEOUT, task)
        .await
        .map_err(|_| transport_error(context))?
        .map_err(|error| request_error(context, error))
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Namespaces {
        change: Change<String>,
    },
    Pods {
        change: Change<PodRow>,
    },
    Failure {
        scope: Scope,
        error: crate::error::Described,
    },
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Change<T> {
    Snapshot { items: Vec<T> },
    Applied { item: T },
    Deleted { name: String },
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Namespaces,
    Pods,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodRow {
    pub name: String,
    pub phase: String,
    pub containers: Vec<ContainerRow>,
    pub ports: Vec<u16>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerRow {
    pub name: String,
    pub image: String,
    pub running: bool,
}

fn pod_row(pod: Pod) -> PodRow {
    let name = pod.name_any();
    let status = pod.status.unwrap_or_default();
    let running = |name: &str| {
        [
            &status.container_statuses,
            &status.init_container_statuses,
            &status.ephemeral_container_statuses,
        ]
        .into_iter()
        .flatten()
        .flatten()
        .any(|c| {
            c.name == name
                && c.state
                    .as_ref()
                    .is_some_and(|state| state.running.is_some())
        })
    };
    let spec = pod.spec.unwrap_or_default();
    let mut ports: Vec<_> = spec
        .containers
        .iter()
        .chain(spec.init_containers.iter().flatten())
        .flat_map(|c| c.ports.iter().flatten())
        .filter(|port| port.protocol.as_deref().is_none_or(|p| p == "TCP"))
        .filter_map(|port| u16::try_from(port.container_port).ok().filter(|&p| p > 0))
        .collect();
    ports.sort_unstable();
    ports.dedup();
    let containers = spec
        .containers
        .into_iter()
        .chain(spec.init_containers.into_iter().flatten())
        .map(|c| ContainerRow {
            running: running(&c.name),
            name: c.name,
            image: c.image.unwrap_or_default(),
        })
        .chain(
            spec.ephemeral_containers
                .into_iter()
                .flatten()
                .map(|c| ContainerRow {
                    running: running(&c.name),
                    name: c.name,
                    image: c.image.unwrap_or_default(),
                }),
        )
        .collect();
    PodRow {
        name,
        phase: status.phase.unwrap_or_default(),
        containers,
        ports,
    }
}

pub async fn watch(
    context: &str,
    namespace: &str,
    sink: impl Fn(Event) + Send + Sync,
) -> Result<()> {
    if !namespace_name(namespace) {
        return Err(invalid_target());
    }
    let client =
        configured_client(kubeconfig().await?, context, Some(Duration::from_secs(75))).await?;
    let namespace_events = |change| sink(Event::Namespaces { change });
    let pod_events = |change| sink(Event::Pods { change });
    let failure = |scope, error: Error| {
        sink(Event::Failure {
            scope,
            error: error.describe(),
        })
    };
    tokio::join!(
        watch_list(
            context,
            Api::<Namespace>::all(client.clone()),
            |ns| ns.name_any(),
            namespace_events,
            |error| failure(Scope::Namespaces, error)
        ),
        watch_list(
            context,
            Api::<Pod>::namespaced(client, namespace),
            pod_row,
            pod_events,
            |error| failure(Scope::Pods, error)
        )
    );
    Ok(())
}

async fn watch_list<K, T>(
    context: &str,
    api: Api<K>,
    value: impl Fn(K) -> T,
    event: impl Fn(Change<T>),
    failure: impl Fn(Error),
) where
    K: Resource + serde::de::DeserializeOwned + Clone + Debug + Send + 'static,
{
    let stream = watcher::watcher(api, watcher::Config::default().timeout(60)).default_backoff();
    tokio::pin!(stream);
    let mut initial = Vec::new();
    loop {
        match stream.next().await {
            None => break,
            Some(Err(error)) => {
                let error = match error {
                    watcher::Error::InitialListFailed(error)
                    | watcher::Error::WatchStartFailed(error)
                    | watcher::Error::WatchFailed(error) => request_error(context, error),
                    watcher::Error::WatchError(status) => status_error(context, status.code),
                    watcher::Error::NoResourceVersion => status_error(context, 0),
                };
                let denied = matches!(
                    error.describe().code.as_str(),
                    "kubeForbidden" | "kubeCredentials" | "kubePluginMissing"
                );
                failure(error);
                // The independent namespace/pod watch may still be allowed.
                if denied {
                    break;
                }
            }
            Some(Ok(event_kind)) => match event_kind {
                watcher::Event::Init => initial.clear(),
                watcher::Event::InitApply(item) => initial.push(value(item)),
                watcher::Event::InitDone => event(Change::Snapshot {
                    items: std::mem::take(&mut initial),
                }),
                watcher::Event::Apply(item) => event(Change::Applied { item: value(item) }),
                watcher::Event::Delete(item) => event(Change::Deleted {
                    name: item.name_any(),
                }),
            },
        }
    }
}

fn missing_shell(message: Option<&str>) -> bool {
    message.is_some_and(|text| {
        text.contains("executable file not found") || text.contains("no such file or directory")
    })
}

/// Probe a shell with a short, noninteractive command. A missing executable
/// can be reported during the upgrade or on the exec status channel.
async fn has_shell(api: &Api<Pod>, target: &PodTarget, shell: &str) -> Result<bool> {
    let mut params = AttachParams::default().stdout(true);
    params.container.clone_from(&target.container);
    let process = tokio::time::timeout(
        START_TIMEOUT,
        api.exec(&target.pod, [shell, "-c", ":"], &params),
    )
    .await
    .map_err(|_| transport_error(&target.context))?;
    let mut process = match process {
        Ok(process) => process,
        Err(kube::Error::Api(status))
            if status.code >= 500 && missing_shell(Some(&status.message)) =>
        {
            return Ok(false);
        }
        Err(error) => return Err(request_error(&target.context, error)),
    };
    let status = process
        .take_status()
        .ok_or_else(|| transport_error(&target.context))?;
    let status = tokio::time::timeout(START_TIMEOUT, status)
        .await
        .map_err(|_| transport_error(&target.context))?
        .ok_or_else(|| transport_error(&target.context))?;
    if missing_shell(status.message.as_deref()) {
        return Ok(false);
    }
    Ok(status.status.as_deref() == Some("Success"))
}

pub(crate) async fn shell(target: &PodTarget) -> Result<(AttachedProcess, bool)> {
    target.validate()?;
    let api = api(connect(&target.context).await?, target);
    let bash = has_shell(&api, target, "bash").await?;
    if !bash && !has_shell(&api, target, "sh").await? {
        return Err(Error::coded(
            "kubeNoShell",
            "the container has neither bash nor sh",
            [(
                "name",
                target
                    .container
                    .clone()
                    .unwrap_or_else(|| target.pod.clone()),
            )],
        ));
    }
    let mut params = AttachParams::interactive_tty();
    params.container.clone_from(&target.container);
    let shell = if bash { "bash" } else { "sh" };
    let result = request(&target.context, api.exec(&target.pod, [shell], &params)).await?;
    Ok((result, bash))
}

pub(crate) async fn open_port(
    api: &Api<Pod>,
    target: &PodTarget,
    port: u16,
) -> Result<Portforwarder> {
    request(&target.context, api.portforward(&target.pod, &[port])).await
}

pub enum LogEvent {
    Ready,
    Output { bytes: Vec<u8> },
}

pub async fn logs(
    target: &PodTarget,
    previous: bool,
    sink: impl Fn(LogEvent) + Send,
) -> Result<()> {
    target.validate()?;
    let api = api(connect(&target.context).await?, target);
    let params = LogParams {
        container: target.container.clone(),
        follow: !previous,
        previous,
        tail_lines: Some(200),
        ..Default::default()
    };
    let stream = tokio::time::timeout(START_TIMEOUT, api.log_stream(&target.pod, &params))
        .await
        .map_err(|_| transport_error(&target.context))?;
    let mut stream = match stream {
        Err(kube::Error::Api(status)) if status.code == 400 && !previous => {
            return Err(Error::coded(
                "kubeCurrentLogs",
                "current logs are unavailable; try the previous run",
                [],
            ));
        }
        other => other.map_err(|error| request_error(&target.context, error))?,
    };
    sink(LogEvent::Ready);
    let mut buf = vec![0; 8192];
    loop {
        let n = stream
            .read(&mut buf)
            .await
            .map_err(|_| transport_error(&target.context))?;
        if n == 0 {
            return Ok(());
        }
        sink(LogEvent::Output {
            bytes: buf[..n].to_vec(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: &str = r#"
apiVersion: v1
kind: Config
current-context: production
clusters:
- name: west
  cluster:
    server: https://example.invalid:6443
    certificate-authority: ca.pem
contexts:
- name: production
  context: {cluster: west, user: plugin, namespace: metrics}
users:
- name: plugin
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1
      command: ./login
      args: [get-token]
      interactiveMode: Never
"#;
    const SECOND: &str = r#"
apiVersion: v1
kind: Config
current-context: scratch
contexts:
- name: production
  context: {cluster: other, namespace: ignored}
- name: scratch
  context: {cluster: other}
"#;

    #[test]
    fn contexts_merge_with_the_first_file_winning_and_omit_credentials() {
        let config = Kubeconfig::from_yaml(FIRST)
            .unwrap()
            .merge(Kubeconfig::from_yaml(SECOND).unwrap())
            .unwrap();
        let list = context_list(config);
        assert_eq!(list.current.as_deref(), Some("production"));
        assert_eq!(list.contexts[0].cluster, "west");
        assert_eq!(list.contexts[0].namespace, "metrics");
        assert_eq!(list.contexts[1].namespace, "default");
        assert!(!serde_json::to_string(&list).unwrap().contains("get-token"));
        assert!(Kubeconfig::from_yaml("not: [valid").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn relative_certificate_and_exec_paths_belong_to_their_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kube.yaml");
        std::fs::write(&path, FIRST).unwrap();
        let config = Kubeconfig::read_from(path).unwrap();
        let cluster = config.clusters[0].cluster.as_ref().unwrap();
        assert_eq!(
            std::path::Path::new(cluster.certificate_authority.as_ref().unwrap()),
            dir.path().join("ca.pem")
        );
        let exec = config.auth_infos[0]
            .auth_info
            .as_ref()
            .unwrap()
            .exec
            .as_ref()
            .unwrap();
        assert_eq!(
            std::path::Path::new(exec.command.as_ref().unwrap()),
            dir.path().join("./login")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn uses_an_exec_plugin_and_classifies_rejected_credentials() {
        use std::os::unix::fs::PermissionsExt;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kube.yaml");
        let kubeconfig = FIRST
            .replace("https://example.invalid:6443", &format!("http://{address}"))
            .replace("    certificate-authority: ca.pem\n", "");
        std::fs::write(&path, kubeconfig).unwrap();
        let command = dir.path().join("login");
        std::fs::write(&command, "#!/bin/sh\nprintf '%s' '{\"apiVersion\":\"client.authentication.k8s.io/v1\",\"kind\":\"ExecCredential\",\"status\":{\"token\":\"fixture-token\"}}'\n").unwrap();
        std::fs::set_permissions(command, std::fs::Permissions::from_mode(0o700)).unwrap();
        let client = configured_client(
            Kubeconfig::read_from(path).unwrap(),
            "production",
            Some(Duration::from_secs(5)),
        )
        .await
        .unwrap();
        let server = async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(socket.read_u8().await.unwrap());
                assert!(request.len() < 8192);
            }
            assert!(
                String::from_utf8_lossy(&request)
                    .to_lowercase()
                    .contains("authorization: bearer fixture-token")
            );
            let body = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","message":"never expose tokens","code":401}"#;
            let response = format!(
                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        };
        let read = async {
            let pods: Api<Pod> = Api::namespaced(client, "metrics");
            let error = request("production", pods.list(&Default::default()))
                .await
                .unwrap_err();
            assert_eq!(error.describe().code, "kubeCredentials");
            assert!(!error.to_string().contains("never expose"));
        };
        tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(server, read);
        })
        .await
        .unwrap();
    }

    #[test]
    fn invalid_targets_and_status_codes_are_distinct() {
        assert!(!namespace_name("some/../pods"));
        assert_eq!(status_error("dev", 403).describe().code, "kubeForbidden");
        assert_eq!(status_error("dev", 404).describe().code, "kubeNotFound");
        assert_eq!(transport_error("dev").describe().args["context"], "dev");
    }

    #[test]
    fn desktop_plugin_paths_follow_the_environment_and_respect_kubeconfig_overrides() {
        let inherited = std::env::join_paths(["system-bin", "user-bin"]).unwrap();
        let mut plugin = kube::config::ExecConfig::default();
        add_plugin_paths(&mut plugin, Some(&inherited), vec!["desktop-bin".into()]);
        let env = plugin.env.as_ref().unwrap();
        let paths: Vec<_> = std::env::split_paths(&env[0]["value"]).collect();
        assert_eq!(
            paths,
            ["system-bin", "user-bin", "desktop-bin"].map(std::path::PathBuf::from)
        );
        let existing = env.clone();
        add_plugin_paths(&mut plugin, None, vec!["ignored-bin".into()]);
        assert_eq!(plugin.env.unwrap(), existing);
        let missing = kube::client::AuthError::AuthExecStart(std::io::ErrorKind::NotFound.into());
        assert_eq!(
            auth_error("prod", Some("login"), &missing).describe().args["plugin"],
            " (login)"
        );
    }
}
