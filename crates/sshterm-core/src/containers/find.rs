//! Finding the engines of this computer without asking them: the Docker
//! CLI's contexts and the sockets they point at, the default socket,
//! Podman's rootless socket, a Podman machine.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{Endpoint, EngineKind, EngineSpec};

/// The engines on this computer.
pub(super) fn engines() -> Vec<EngineSpec> {
    let home = home();
    let docker_config = std::env::var_os("DOCKER_CONFIG")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join(".docker")));
    let place = Place {
        docker_cli: find_cli("docker", home.as_deref()),
        podman_cli: find_cli("podman", home.as_deref()),
        contexts: docker_config
            .as_deref()
            .map(read_contexts)
            .unwrap_or_default(),
        docker_host: std::env::var("DOCKER_HOST")
            .ok()
            .filter(|h| !h.trim().is_empty()),
        runtime_dir: runtime_dir(),
        desktop_installed: if cfg!(target_os = "macos") {
            Path::new("/Applications/Docker.app").is_dir()
        } else if cfg!(windows) {
            Path::new(r"C:\Program Files\Docker\Docker\Docker Desktop.exe").is_file()
        } else {
            false
        },
        home,
    };
    from_place(&place, &|path| resolve(Path::new(path)), &|path| {
        Path::new(path).exists()
    })
}

/// A Docker context, as the CLI keeps it (`~/.docker/contexts/meta/*/meta.json`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Context {
    pub name: String,
    pub host: String,
    /// It has TLS material: the API without TLS cannot reach it.
    pub tls: bool,
}

/// What engines are found from: what is installed, the contexts, the
/// variables. Kept apart from the disk so that tests can make one up.
#[derive(Debug, Default)]
pub(super) struct Place {
    pub docker_cli: Option<PathBuf>,
    pub podman_cli: Option<PathBuf>,
    pub contexts: Vec<Context>,
    pub docker_host: Option<String>,
    /// `$XDG_RUNTIME_DIR`, where rootless sockets are.
    pub runtime_dir: Option<PathBuf>,
    pub home: Option<PathBuf>,
    /// Docker Desktop is installed (its app, on macOS and Windows).
    pub desktop_installed: bool,
}

const DEFAULT_SOCKET: &str = if cfg!(windows) {
    "npipe:////./pipe/docker_engine"
} else {
    "unix:///var/run/docker.sock"
};

/// The engines a place has. `resolve` says what file a socket path is in
/// the end (through links), so that one engine reached two ways is listed
/// once; `exists` whether a socket is there.
pub(super) fn from_place(
    place: &Place,
    resolve: &dyn Fn(&str) -> String,
    exists: &dyn Fn(&str) -> bool,
) -> Vec<EngineSpec> {
    let mut out: Vec<EngineSpec> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    // Podman first: a Docker context or socket that is Podman's is listed as Podman.
    if let Some(podman) = &place.podman_cli {
        let rootless = place
            .runtime_dir
            .as_ref()
            .map(|dir| dir.join("podman").join("podman.sock").display().to_string());
        match rootless.filter(|s| exists(s)) {
            Some(socket) if cfg!(target_os = "linux") => {
                seen.push(resolve(&socket));
                out.push(EngineSpec {
                    id: "podman:rootless".into(),
                    kind: EngineKind::Podman,
                    name: "Podman".into(),
                    context: None,
                    connection: None,
                    endpoint: Endpoint::Api {
                        address: format!("unix://{socket}"),
                    },
                    socket: Some(socket),
                    rootless: true,
                    machine: false,
                    cli: Some(podman.clone()),
                    start_with: None,
                    desktop: false,
                    host: None,
                    sudo: false,
                });
            }
            _ => {
                // No socket to ask: the command line asks for us. On macOS
                // and Windows that reaches the Podman machine.
                let machine = !cfg!(target_os = "linux");
                if let Some(socket) = place
                    .runtime_dir
                    .as_ref()
                    .map(|d| d.join("podman").join("podman.sock"))
                {
                    seen.push(resolve(&socket.display().to_string()));
                }
                out.push(EngineSpec {
                    id: if machine {
                        "podman:machine"
                    } else {
                        "podman:rootless"
                    }
                    .into(),
                    kind: EngineKind::Podman,
                    name: "Podman".into(),
                    context: None,
                    connection: None,
                    endpoint: Endpoint::Cli,
                    socket: None,
                    rootless: !machine,
                    machine,
                    cli: Some(podman.clone()),
                    start_with: machine.then(|| "podman machine start".into()),
                    desktop: false,
                    host: None,
                    sudo: false,
                });
            }
        }
    }

    // Named contexts first, so that an engine reached by a name and by the
    // default socket is listed by its name; then the default context:
    // DOCKER_HOST, or the platform's socket.
    let default_host = place
        .docker_host
        .clone()
        .unwrap_or_else(|| DEFAULT_SOCKET.into());
    let mut contexts: Vec<Context> = place
        .contexts
        .iter()
        .filter(|c| c.name != "default")
        .cloned()
        .collect();
    contexts.push(Context {
        name: "default".into(),
        host: default_host,
        tls: false,
    });

    for context in &contexts {
        let socket = socket_of(&context.host);
        let resolved = socket.as_deref().map(resolve);
        if resolved.as_ref().is_some_and(|r| seen.contains(r)) {
            continue;
        }
        let is_default = context.name == "default";
        // Whether the socket or named pipe is there to be asked.
        let present = socket
            .clone()
            .or_else(|| pipe_of(&context.host))
            .is_some_and(|path| exists(&path));
        // The default socket where nothing is installed is no engine.
        if is_default && place.docker_cli.is_none() && !present {
            continue;
        }
        // Docker Desktop's own context is the default one, reached by name:
        // a default socket that is not there, or a named pipe (which cannot
        // be resolved to tell whose it is), is Docker Desktop's.
        if is_default
            && cfg!(any(target_os = "macos", windows))
            && contexts.iter().any(|c| is_desktop_context(&c.name))
            && (!present || socket.is_none())
        {
            continue;
        }
        let over_api = !context.tls
            && (context.host.starts_with("unix://")
                || context.host.starts_with("npipe://")
                || context.host.starts_with("tcp://")
                || context.host.starts_with("http://"));
        if !over_api && place.docker_cli.is_none() {
            continue;
        }
        let desktop = is_desktop_context(&context.name)
            || (is_default
                && place.desktop_installed
                && context.host == DEFAULT_SOCKET
                && cfg!(windows))
            || resolved
                .as_deref()
                .zip(place.home.as_ref())
                .is_some_and(|(r, home)| {
                    Path::new(r).starts_with(home.join(".docker").join("run"))
                });
        let (name, start_with) = name_of_context(&context.name, desktop, socket.as_deref());
        if let Some(resolved) = resolved {
            seen.push(resolved);
        }
        out.push(EngineSpec {
            id: format!("docker:{}", context.name),
            kind: EngineKind::Docker,
            name,
            context: Some(context.name.clone()),
            connection: None,
            endpoint: if over_api {
                Endpoint::Api {
                    address: context.host.clone(),
                }
            } else {
                Endpoint::Cli
            },
            rootless: socket.as_deref().is_some_and(|s| s.contains("/run/user/")),
            socket,
            machine: false,
            cli: place.docker_cli.clone(),
            start_with,
            desktop,
            host: None,
            sudo: false,
        });
    }
    // Docker Desktop first, as the mockups have it, then the default
    // context and the others by name; Podman last.
    out.sort_by_key(|e| {
        (
            e.kind == EngineKind::Podman,
            !e.desktop,
            e.context.as_deref() != Some("default"),
            e.context.clone(),
        )
    });
    out
}

fn is_desktop_context(name: &str) -> bool {
    matches!(name, "desktop-linux" | "desktop-windows")
}

/// The name a context is listed under, and what starts it where Elti knows.
fn name_of_context(context: &str, desktop: bool, socket: Option<&str>) -> (String, Option<String>) {
    if desktop {
        return ("Docker Desktop".into(), None);
    }
    let lower = context.to_ascii_lowercase();
    if lower == "default" {
        let start = if socket.is_some_and(|s| s.contains("/run/user/")) {
            "systemctl --user start docker"
        } else {
            "sudo systemctl start docker"
        };
        return (
            "Docker".into(),
            cfg!(target_os = "linux").then(|| start.into()),
        );
    }
    if lower == "orbstack" {
        return ("OrbStack".into(), Some("orb start".into()));
    }
    if lower == "rancher-desktop" {
        return ("Rancher Desktop".into(), None);
    }
    if lower == "colima" {
        return (context.into(), Some("colima start".into()));
    }
    if let Some(profile) = lower.strip_prefix("colima-") {
        return (context.into(), Some(format!("colima start {profile}")));
    }
    if lower == "rootless" {
        return (
            "Docker (rootless)".into(),
            Some("systemctl --user start docker".into()),
        );
    }
    (context.into(), None)
}

/// The socket file of a host: `unix:///var/run/docker.sock` → `/var/run/docker.sock`.
fn socket_of(host: &str) -> Option<String> {
    host.strip_prefix("unix://").map(str::to_owned)
}

/// The path of a named pipe: `npipe:////./pipe/docker_engine` → `\\.\pipe\docker_engine`.
fn pipe_of(host: &str) -> Option<String> {
    let (_, name) = host.strip_prefix("npipe://")?.split_once("pipe/")?;
    Some(format!(r"\\.\pipe\{name}"))
}

/// The contexts the Docker CLI keeps under `config` (`~/.docker`).
pub(super) fn read_contexts(config: &Path) -> Vec<Context> {
    let meta = config.join("contexts").join("meta");
    let Ok(entries) = std::fs::read_dir(&meta) else {
        return Vec::new();
    };
    let mut out: Vec<Context> = entries
        .flatten()
        .filter_map(|entry| {
            let text = std::fs::read_to_string(entry.path().join("meta.json")).ok()?;
            let mut context = parse_context(&text)?;
            context.tls = config
                .join("contexts")
                .join("tls")
                .join(entry.file_name())
                .join("docker")
                .is_dir();
            Some(context)
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// A context from its `meta.json`.
pub(super) fn parse_context(text: &str) -> Option<Context> {
    let value: Value = serde_json::from_str(text).ok()?;
    let name = value["Name"].as_str()?.trim().to_owned();
    let docker = &value["Endpoints"]["docker"];
    let host = docker["Host"].as_str()?.trim().to_owned();
    if name.is_empty() || host.is_empty() {
        return None;
    }
    Some(Context {
        name,
        host,
        tls: false,
    })
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|h| !h.as_os_str().is_empty())
}

fn runtime_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    #[cfg(target_os = "linux")]
    {
        // SAFETY: getuid cannot fail and touches nothing.
        let uid = unsafe { libc_getuid() };
        let dir = PathBuf::from(format!("/run/user/{uid}"));
        if dir.is_dir() {
            return Some(dir);
        }
    }
    None
}

#[cfg(target_os = "linux")]
unsafe extern "C" {
    #[link_name = "getuid"]
    fn libc_getuid() -> u32;
}

/// What file a path is in the end: through links, even one that points at
/// a file not there now (Docker Desktop's socket while it is not running).
fn resolve(path: &Path) -> String {
    if let Ok(real) = std::fs::canonicalize(path) {
        return real.display().to_string();
    }
    match std::fs::read_link(path) {
        Ok(target) if target.is_absolute() => target.display().to_string(),
        Ok(target) => path
            .parent()
            .map(|dir| dir.join(&target))
            .unwrap_or(target)
            .display()
            .to_string(),
        Err(_) => path.display().to_string(),
    }
}

/// The engine's command line: on `PATH`, or where its installers put it
/// (an app started from the Finder has a short `PATH`).
fn find_cli(program: &str, home: Option<&Path>) -> Option<PathBuf> {
    let windows = cfg!(windows);
    if let Some(found) =
        crate::environments::find_program(program, std::env::var_os("PATH"), windows)
    {
        return Some(found);
    }
    let mut places: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        places
            .extend(["/usr/local/bin", "/opt/homebrew/bin", "/opt/podman/bin"].map(PathBuf::from));
        places.push(PathBuf::from(
            "/Applications/Docker.app/Contents/Resources/bin",
        ));
        if let Some(home) = home {
            places.extend([".docker/bin", ".orbstack/bin", ".rd/bin"].map(|p| home.join(p)));
        }
    } else if windows {
        places.push(PathBuf::from(
            r"C:\Program Files\Docker\Docker\resources\bin",
        ));
        places.push(PathBuf::from(r"C:\Program Files\RedHat\Podman"));
    } else {
        places.extend(["/usr/bin", "/usr/local/bin", "/bin"].map(PathBuf::from));
        if let Some(home) = home {
            places.push(home.join("bin"));
            places.push(home.join(".local/bin"));
        }
    }
    let joined = std::env::join_paths(places).ok()?;
    crate::environments::find_program(program, Some(joined), windows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> Place {
        Place {
            docker_cli: Some("/usr/bin/docker".into()),
            home: Some("/home/dev".into()),
            ..Place::default()
        }
    }

    fn same(path: &str) -> String {
        path.to_owned()
    }

    #[test]
    fn a_context_is_read_from_its_meta_file() {
        let text = r#"{"Name":"colima","Metadata":{"Description":"colima"},"Endpoints":{"docker":{"Host":"unix:///Users/dev/.colima/default/docker.sock","SkipTLSVerify":false}}}"#;
        assert_eq!(
            parse_context(text),
            Some(Context {
                name: "colima".into(),
                host: "unix:///Users/dev/.colima/default/docker.sock".into(),
                tls: false,
            })
        );
        assert_eq!(parse_context("{}"), None);
        assert_eq!(parse_context("not json"), None);
    }

    #[test]
    fn the_contexts_on_disk_are_read_with_their_tls() {
        let dir = std::env::temp_dir().join(format!("elti-contexts-{}", uuid::Uuid::new_v4()));
        for (hash, name, host) in [
            ("aa", "colima", "unix:///x/colima.sock"),
            ("bb", "remote", "tcp://build.example.org:2376"),
        ] {
            let at = dir.join("contexts/meta").join(hash);
            std::fs::create_dir_all(&at).unwrap();
            std::fs::write(
                at.join("meta.json"),
                format!(r#"{{"Name":"{name}","Endpoints":{{"docker":{{"Host":"{host}"}}}}}}"#),
            )
            .unwrap();
        }
        std::fs::create_dir_all(dir.join("contexts/tls/bb/docker")).unwrap();
        let contexts = read_contexts(&dir);
        assert_eq!(contexts.len(), 2);
        assert!(!contexts[0].tls);
        assert!(contexts[1].tls);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn on_linux_the_default_socket_and_rootless_podman() {
        let mut place = place();
        place.podman_cli = Some("/usr/bin/podman".into());
        place.runtime_dir = Some("/run/user/1000".into());
        let found = from_place(&place, &same, &|_| true);
        let ids: Vec<_> = found.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, ["docker:default", "podman:rootless"]);
        assert_eq!(found[0].name, "Docker");
        assert_eq!(found[0].socket.as_deref(), Some("/var/run/docker.sock"));
        assert_eq!(
            found[0].start_with.as_deref(),
            Some("sudo systemctl start docker")
        );
        assert_eq!(
            found[1].endpoint,
            Endpoint::Api {
                address: "unix:///run/user/1000/podman/podman.sock".into()
            }
        );
        assert!(found[1].rootless);
        // No socket for Podman: its command line.
        let found = from_place(&place, &same, &|path| path == "/var/run/docker.sock");
        assert_eq!(found[1].endpoint, Endpoint::Cli);
        assert_eq!(found[1].cli_args(), Vec::<String>::new());
    }

    #[test]
    fn nothing_installed_is_no_engine() {
        let place = Place::default();
        assert!(from_place(&place, &same, &|_| false).is_empty());
        // A socket (or, on Windows, a named pipe) without the CLI is an
        // engine still: Elti lists it.
        assert_eq!(from_place(&place, &same, &|_| true).len(), 1);
        assert_eq!(
            pipe_of("npipe:////./pipe/docker_engine").as_deref(),
            Some(r"\\.\pipe\docker_engine")
        );
        assert_eq!(pipe_of("unix:///var/run/docker.sock"), None);
    }

    #[test]
    fn one_engine_reached_two_ways_is_listed_once() {
        let mut place = place();
        place.contexts = vec![
            Context {
                name: "desktop-linux".into(),
                host: "unix:///home/dev/.docker/run/docker.sock".into(),
                tls: false,
            },
            Context {
                name: "colima".into(),
                host: "unix:///home/dev/.colima/default/docker.sock".into(),
                tls: false,
            },
        ];
        // /var/run/docker.sock is a link to Docker Desktop's socket.
        let resolve = |path: &str| {
            if path == "/var/run/docker.sock" {
                "/home/dev/.docker/run/docker.sock".to_owned()
            } else {
                path.to_owned()
            }
        };
        let found = from_place(&place, &resolve, &|_| true);
        let names: Vec<_> = found
            .iter()
            .map(|e| (e.id.as_str(), e.name.as_str()))
            .collect();
        assert_eq!(
            names,
            [
                ("docker:desktop-linux", "Docker Desktop"),
                ("docker:colima", "colima")
            ]
        );
        assert!(found[0].desktop);
        assert_eq!(found[1].start_with.as_deref(), Some("colima start"));
        assert_eq!(found[1].cli_args(), ["--context", "colima"]);

        // Docker Desktop on Windows: its context and the default pipe are one engine.
        let mut place = Place {
            docker_cli: Some("docker".into()),
            ..Place::default()
        };
        place.contexts = vec![Context {
            name: "desktop-linux".into(),
            host: "npipe:////./pipe/dockerDesktopLinuxEngine".into(),
            tls: false,
        }];
        place.docker_host = Some("npipe:////./pipe/docker_engine".into());
        let found = from_place(&place, &same, &|_| true);
        let ids: Vec<_> = found.iter().map(|e| e.id.as_str()).collect();
        if cfg!(any(target_os = "macos", windows)) {
            assert_eq!(ids, ["docker:desktop-linux"]);
        }
    }

    #[test]
    fn a_context_over_ssh_or_tls_goes_through_the_command_line() {
        let mut place = place();
        place.contexts = vec![
            Context {
                name: "build".into(),
                host: "ssh://dev@build.example.org".into(),
                tls: false,
            },
            Context {
                name: "secure".into(),
                host: "tcp://build.example.org:2376".into(),
                tls: true,
            },
        ];
        let found = from_place(&place, &same, &|_| false);
        let cli: Vec<_> = found
            .iter()
            .filter(|e| e.endpoint == Endpoint::Cli)
            .map(|e| e.id.as_str())
            .collect();
        assert_eq!(cli, ["docker:build", "docker:secure"]);
        // Without the CLI they cannot be reached at all.
        place.docker_cli = None;
        assert!(
            from_place(&place, &same, &|_| false)
                .iter()
                .all(|e| e.endpoint != Endpoint::Cli)
        );
    }

    #[test]
    fn docker_host_is_the_default_context() {
        let mut place = place();
        place.docker_host = Some("unix:///run/user/1000/docker.sock".into());
        let found = from_place(&place, &same, &|_| true);
        assert_eq!(
            found[0].socket.as_deref(),
            Some("/run/user/1000/docker.sock")
        );
        assert!(found[0].rootless);
    }
}
