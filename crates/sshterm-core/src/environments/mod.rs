//! Environments: what a local terminal tab can run.
//!
//! Elti looks for them on this computer ([`Environments::discover`]): the
//! shells of `$SHELL` and `/etc/shells` on macOS and Linux; cmd, PowerShell,
//! the WSL distributions, Git Bash, MSYS2, Cygwin and the Visual Studio
//! prompts on Windows; `/system/bin/sh` on Android. iOS has none. Looking
//! runs in the background with a time limit on everything it starts, and is
//! kept until it is asked for again (Refresh).
//!
//! What is found becomes a profile ([`crate::model::Profile`]) the moment the
//! user changes anything about it; profiles of the user's own run a command.
//! Containers of Docker and Podman ([`crate::containers`]) are listed beside
//! them, each a profile too. [`list`] puts them together for the UI, and
//! [`launch_for`] says what to start for a shell or a command.

mod launch;
mod probe;
mod unix;
mod windows;

use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::containers::hosts::{self, HostLook, HostState, Sweep};
use crate::containers::{self, Container, EngineReport, Look};
use crate::model::{ContainerShell, EnvVar, Id, Profile, ProfileSource, now_ms};

pub use launch::{
    Launch, expand_value, find_program, launch_for, resolve_cwd, split_args, validate_env,
};
pub use windows::{VsInstance, parse_vswhere, wsl_names};

/// The groups the list is divided into.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    /// Shells of this computer: `$SHELL` and `/etc/shells`, cmd and
    /// PowerShell on Windows, `sh` on Android.
    Local,
    /// A distribution of the Windows Subsystem for Linux.
    Wsl,
    /// A developer prompt of an installation of Visual Studio.
    VisualStudio,
    /// Git Bash, MSYS2 and Cygwin on Windows.
    UnixTools,
    /// Profiles of the user's own.
    Custom,
    /// Containers of an engine: one group for each ([`ProfileView::engine`]).
    Container,
}

/// Something found on this computer that a terminal tab can run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// The same every time it is found: `shell:/bin/zsh`, `wsl:Ubuntu`,
    /// `pwsh:C:\Program Files\PowerShell\7\pwsh.exe`. Profiles keep it.
    pub key: String,
    pub group: Group,
    /// Names the group where the group alone does not: "Visual Studio 2022".
    pub group_label: Option<String>,
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
    /// `None` for the home folder.
    pub cwd: Option<String>,
    pub env: Vec<EnvVar>,
    pub version: Option<String>,
    /// Where Elti learnt of it: `$SHELL`, `/etc/shells`, `registry`,
    /// `wsl.exe --list`, `vswhere`.
    pub found_by: String,
    /// What new tabs open until the user chooses: the login shell, on
    /// Windows PowerShell 7 (or 5 when there is no 7).
    pub first_choice: bool,
    /// Hidden until the user shows it, and why (a code the UI words):
    /// `dockerDesktop` for the distributions Docker Desktop keeps for itself.
    pub hidden_why: Option<String>,
    /// For a WSL distribution: its WSL version, and whether `wsl.exe`
    /// without `-d` opens it.
    pub wsl: Option<WslInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WslInfo {
    pub version: Option<u32>,
    pub default: bool,
}

/// One look around this computer.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub found: Vec<Found>,
    /// When it was made, in milliseconds since the Unix epoch.
    pub checked_at: i64,
    /// `$SHELL` names a program that is not there (or cannot be run).
    pub login_missing: Option<String>,
}

/// What was found, kept until it is looked for again.
#[derive(Default)]
pub struct Environments {
    cached: Mutex<Option<Arc<Discovery>>>,
    /// One look at a time: a second caller waits for the first and takes
    /// what it found.
    looking: tokio::sync::Mutex<()>,
}

impl Environments {
    /// What is on this computer: as last found, or found anew when `again`
    /// or never looked for yet.
    pub async fn discover(&self, again: bool) -> Arc<Discovery> {
        let asked_at = now_ms();
        if !again && let Some(cached) = self.cached() {
            return cached;
        }
        let _one = self.looking.lock().await;
        // Someone else looked while this waited: that is fresh enough.
        if let Some(cached) = self.cached()
            && (!again || cached.checked_at >= asked_at)
        {
            return cached;
        }
        let discovery = tokio::task::spawn_blocking(discover_here)
            .await
            .unwrap_or_else(|_| Discovery {
                checked_at: now_ms(),
                ..Discovery::default()
            });
        let discovery = Arc::new(discovery);
        *self.cached.lock().unwrap_or_else(|e| e.into_inner()) = Some(discovery.clone());
        discovery
    }

    /// What was found last, without looking.
    pub fn cached(&self) -> Option<Arc<Discovery>> {
        self.cached
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

fn discover_here() -> Discovery {
    #[cfg(all(unix, not(any(target_os = "android", target_os = "ios"))))]
    let discovery = unix::discover();
    #[cfg(target_os = "android")]
    let discovery = Discovery {
        found: unix::android(),
        ..Discovery::default()
    };
    #[cfg(windows)]
    let discovery = windows::discover();
    // No shells to find on iOS.
    #[cfg(target_os = "ios")]
    let discovery = Discovery::default();
    Discovery {
        checked_at: now_ms(),
        ..discovery
    }
}

// ---- profiles -----------------------------------------------------------

/// The id of the profile of something found: the same on every look, so
/// that what the user changes about it finds it again.
pub fn found_id(key: &str) -> Id {
    use sha1::Digest;
    let digest = sha1::Sha1::digest(format!("elti-environment:{key}").as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_sha1_bytes(bytes).into_uuid()
}

/// A profile as the UI lists it: what was found with what the user changed
/// about it, or a profile of the user's own.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    pub id: Id,
    pub name: String,
    /// The name it was found under, when the user gave it another.
    pub found_name: Option<String>,
    /// `None` for a profile of the user's own.
    pub found_key: Option<String>,
    pub group: Group,
    pub group_label: Option<String>,
    pub program: String,
    /// As shown and as edited: the arguments of a found one joined with
    /// spaces (quoted where they have one).
    pub args: String,
    pub cwd: String,
    pub env: Vec<EnvVar>,
    pub version: Option<String>,
    pub found_by: Option<String>,
    pub hidden: bool,
    pub hidden_why: Option<String>,
    pub in_menu: bool,
    /// A found one that was not found on the last look: removed since.
    pub missing: bool,
    pub first_choice: bool,
    pub wsl: Option<WslInfo>,
    pub last_opened_at: Option<i64>,
    /// For a container: its engine ([`containers::EngineSpec::id`]).
    pub engine: Option<String>,
    pub container: Option<ContainerView>,
}

/// What a container profile follows and runs, and the container it finds.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerView {
    /// `compose:acme-api/api` or `name:redis`.
    pub target: String,
    /// The compose project and service it follows, if it follows one.
    pub project: Option<String>,
    pub service: Option<String>,
    /// The container now there for it; `None` when there is none.
    pub current: Option<Container>,
    pub shell: ContainerShell,
    /// Empty for the image's.
    pub user: String,
    pub root: bool,
}

/// An engine as the list shows it: what it is, whether it answered, and
/// how many containers it has.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineView {
    #[serde(flatten)]
    pub spec: containers::EngineSpec,
    pub version: Option<String>,
    pub problem: Option<containers::Problem>,
    pub running: usize,
    pub stopped: usize,
    /// What can be done to its containers ([`containers::actions_of`]).
    pub actions: Vec<containers::ContainerAction>,
    /// Its list is kept up by asking it again while it is on the screen:
    /// it tells of no changes itself ([`containers::asked_again`]).
    pub asked_again: bool,
    /// A shell in its containers runs as the container's own user only
    /// (Proxmox LXC: root).
    pub own_user_only: bool,
    /// What opens in one of its containers is its console, not a shell run
    /// in it (a Proxmox VM's serial console): no shell, user or folder is
    /// chosen ([`containers::is_console`]).
    pub console: bool,
}

/// Every profile, for the Environments screen, the + menu and the palette.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentList {
    pub profiles: Vec<ProfileView>,
    /// What a new local tab opens; `None` when there is nothing to open.
    pub default_profile: Option<Id>,
    pub checked_at: i64,
    pub login_missing: Option<String>,
    /// The container engines found, in the order they are listed.
    pub engines: Vec<EngineView>,
    /// The first look for containers is still going.
    pub looking_for_containers: bool,
    pub containers_checked_at: Option<i64>,
    /// The saved hosts whose containers are listed, or could be: looked
    /// at, being looked at, or not yet. Their engines are in `engines`.
    pub hosts: Vec<HostLook>,
    /// Look on Hosts, while it is under way.
    pub sweep: Option<Sweep>,
}

/// What is known of the containers on the saved hosts.
#[derive(Debug, Clone, Default)]
pub struct OnHosts {
    pub hosts: Vec<HostLook>,
    pub sweep: Option<Sweep>,
}

/// The found environments with what the user changed about them, then the
/// profiles of the user's own, in the order they were made. A found one the
/// user changed but that was not found this time stays, marked missing, so
/// that it can be hidden or forgotten.
pub fn list(
    discovery: &Discovery,
    look: Option<&Look>,
    on_hosts: &OnHosts,
    profiles: &[Profile],
    default: Option<Id>,
) -> EnvironmentList {
    let looking_for_containers = look.is_none();
    let containers_checked_at = look.map(|l| l.checked_at);
    // The engines of the hosts go with those of this computer.
    let merged;
    let look = if on_hosts.hosts.iter().all(|h| h.engines.is_empty()) {
        look
    } else {
        let mut engines = look.map(|l| l.engines.clone()).unwrap_or_default();
        for host in &on_hosts.hosts {
            engines.extend(host.engines.iter().map(|e| {
                let mut e = e.clone();
                e.spec.name.clone_from(&host.label);
                e
            }));
        }
        merged = Look {
            engines,
            checked_at: look.map_or(0, |l| l.checked_at),
            ticket: 0,
        };
        Some(&merged)
    };
    let mut out = Vec::new();
    for found in &discovery.found {
        let id = found_id(&found.key);
        let kept = profiles.iter().find(|p| p.id == id);
        out.push(found_view(found, kept, false));
    }
    // Containers, as their engines listed them; a profile changed about one
    // shows what was changed.
    for report in look.map(|l| l.engines.as_slice()).unwrap_or_default() {
        for container in &report.containers {
            let target = container.target();
            let key = containers::container_key(&report.spec.id, &target);
            let id = found_id(&key);
            if out.iter().any(|p: &ProfileView| p.id == id) {
                continue;
            }
            // Of a stopped and a running one for the same service, the running one.
            let current = look
                .and_then(|l| l.container(&report.spec.id, &target))
                .unwrap_or(container);
            let kept = profiles.iter().find(|p| p.id == id);
            out.push(container_view(
                id,
                Some(key),
                report,
                &target,
                Some(current),
                kept,
                false,
            ));
        }
    }
    for profile in profiles {
        match &profile.source {
            ProfileSource::Found { key } if key.starts_with(containers::KEY_PREFIX) => {
                if out.iter().any(|p| p.id == profile.id) {
                    continue;
                }
                let Some((engine, target)) = containers::split_key(key) else {
                    continue;
                };
                out.push(gone_container(
                    profile,
                    Some(key.clone()),
                    engine,
                    target,
                    look,
                    on_hosts,
                ));
            }
            ProfileSource::Container { engine, target, .. } => {
                if out.iter().any(|p| p.id == profile.id) {
                    continue;
                }
                let found_key = containers::container_key(engine, target);
                let found = (found_id(&found_key) == profile.id).then_some(found_key);
                match look.and_then(|l| Some((l.engine(engine)?, l.container(engine, target)?))) {
                    Some((report, current)) => out.push(container_view(
                        profile.id,
                        found,
                        report,
                        target,
                        Some(current),
                        Some(profile),
                        false,
                    )),
                    None => out.push(gone_container(
                        profile, found, engine, target, look, on_hosts,
                    )),
                }
            }
            ProfileSource::Found { key } => {
                if discovery.found.iter().any(|f| &f.key == key) {
                    continue;
                }
                // Removed since it was changed: what is known of it is its key.
                let gone = Found {
                    key: key.clone(),
                    group: group_of_key(key),
                    group_label: None,
                    name: name_of_key(key),
                    program: program_of_key(key),
                    args: Vec::new(),
                    cwd: None,
                    env: Vec::new(),
                    version: None,
                    found_by: String::new(),
                    first_choice: false,
                    hidden_why: None,
                    wsl: None,
                };
                out.push(found_view(&gone, Some(profile), true));
            }
            ProfileSource::Command {
                program,
                args,
                cwd,
                env,
            } => out.push(ProfileView {
                id: profile.id,
                name: profile.name.clone(),
                found_name: None,
                found_key: None,
                group: Group::Custom,
                group_label: None,
                program: program.clone(),
                args: args.clone(),
                cwd: cwd.clone(),
                env: env.clone(),
                version: None,
                found_by: None,
                hidden: profile.hidden.unwrap_or(false),
                hidden_why: None,
                in_menu: profile.in_menu,
                missing: false,
                first_choice: false,
                wsl: None,
                last_opened_at: profile.last_opened_at,
                engine: None,
                container: None,
            }),
        }
    }
    let default_profile = default
        .filter(|id| out.iter().any(|p| p.id == *id && !p.missing))
        .or_else(|| first_choice(&out));
    let engines = look
        .map(|l| l.engines.iter().map(engine_view).collect())
        .unwrap_or_default();
    EnvironmentList {
        profiles: out,
        default_profile,
        checked_at: discovery.checked_at,
        login_missing: discovery.login_missing.clone(),
        engines,
        looking_for_containers,
        containers_checked_at,
        hosts: on_hosts.hosts.clone(),
        sweep: on_hosts.sweep,
    }
}

fn engine_view(report: &EngineReport) -> EngineView {
    let running = report.containers.iter().filter(|c| c.running()).count();
    EngineView {
        spec: report.spec.clone(),
        version: report.version.clone(),
        problem: report.problem.clone(),
        running,
        stopped: report.containers.len() - running,
        actions: containers::actions_of(&report.spec).to_vec(),
        asked_again: containers::asked_again(&report.spec),
        own_user_only: !containers::takes_user(&report.spec),
        console: containers::is_console(&report.spec),
    }
}

/// A container profile with the container there for it (`current`), or none.
fn container_view(
    id: Id,
    found_key: Option<String>,
    report: &EngineReport,
    target: &str,
    current: Option<&Container>,
    kept: Option<&Profile>,
    missing: bool,
) -> ProfileView {
    let (shell, user, root, cwd) = match kept.map(|p| &p.source) {
        Some(ProfileSource::Container {
            shell,
            user,
            root,
            cwd,
            ..
        }) => (shell.clone(), user.clone(), *root, cwd.clone()),
        _ => (
            ContainerShell::BashThenSh,
            String::new(),
            false,
            String::new(),
        ),
    };
    let found_name = current
        .map(|c| c.name.clone())
        .unwrap_or_else(|| containers::name_of_target(target));
    let renamed = kept.map(|p| p.name.trim()).filter(|name| !name.is_empty());
    let program = match &shell {
        // A console is no program of the profile's choosing.
        _ if containers::is_console(&report.spec) => String::new(),
        ContainerShell::BashThenSh if current.and_then(|c| c.has_bash) == Some(false) => {
            "sh".into()
        }
        ContainerShell::BashThenSh => "bash".into(),
        ContainerShell::Sh => "sh".into(),
        ContainerShell::Other { command } => command.clone(),
    };
    let compose = containers::compose_of_target(target);
    ProfileView {
        id,
        name: renamed.unwrap_or(&found_name).to_owned(),
        found_name: renamed.map(|_| found_name.clone()),
        found_key,
        group: Group::Container,
        group_label: Some(report.spec.name.clone()),
        program,
        args: String::new(),
        cwd,
        env: Vec::new(),
        version: None,
        found_by: Some(report.spec.name.clone()),
        hidden: kept.and_then(|p| p.hidden).unwrap_or(false),
        hidden_why: None,
        in_menu: kept.is_none_or(|p| p.in_menu),
        missing,
        first_choice: false,
        wsl: None,
        last_opened_at: kept.and_then(|p| p.last_opened_at),
        engine: Some(report.spec.id.clone()),
        container: Some(ContainerView {
            target: target.to_owned(),
            project: compose.as_ref().map(|c| c.0.clone()),
            service: compose.map(|c| c.1),
            current: current.cloned(),
            shell,
            user,
            root,
        }),
    }
}

/// A container profile with no container for it now: removed (missing), or
/// its engine did not answer (then it is not called missing: it may well
/// be there).
fn gone_container(
    profile: &Profile,
    found_key: Option<String>,
    engine: &str,
    target: &str,
    look: Option<&Look>,
    on_hosts: &OnHosts,
) -> ProfileView {
    let report = look.and_then(|l| l.engine(engine));
    let on_host = hosts::host_of_engine(engine);
    let host = on_host.and_then(|(id, _)| on_hosts.hosts.iter().find(|h| h.host == id));
    let answered = report.is_some_and(|r| r.problem.is_none());
    let placeholder;
    let report = match report {
        Some(report) => report,
        None => {
            placeholder = EngineReport {
                spec: containers::EngineSpec {
                    id: engine.to_owned(),
                    kind: match on_host {
                        Some((_, kind)) => kind,
                        None if engine.starts_with("podman:") => containers::EngineKind::Podman,
                        None => containers::EngineKind::Docker,
                    },
                    name: match (host, on_host) {
                        (Some(host), _) => host.label.clone(),
                        // A host no longer saved.
                        (None, Some((_, kind))) => kind.product().to_owned(),
                        (None, None) => engine
                            .split_once(':')
                            .map_or(engine, |(_, name)| name)
                            .to_owned(),
                    },
                    context: None,
                    connection: None,
                    socket: None,
                    rootless: false,
                    machine: false,
                    endpoint: containers::Endpoint::Cli,
                    cli: None,
                    start_with: None,
                    desktop: false,
                    host: on_host.map(|(id, _)| id),
                    sudo: false,
                },
                version: None,
                problem: None,
                containers: Vec::new(),
            };
            &placeholder
        }
    };
    // An engine no longer found at all: the profile's container is gone with
    // it. On a host, only once the host was looked at, and not for a host
    // no longer saved (its profile says so of itself).
    let not_found = look.and_then(|l| l.engine(engine)).is_none();
    let missing = answered
        || match on_host {
            Some(_) => {
                not_found
                    && host.is_some_and(|h| {
                        matches!(
                            h.state,
                            HostState::Looked { .. } | HostState::NoEngine { .. }
                        )
                    })
            }
            None => look.is_some() && not_found,
        };
    container_view(
        profile.id,
        found_key,
        report,
        target,
        None,
        Some(profile),
        missing,
    )
}

/// What new tabs open until the user chooses: the one found as the first
/// choice, or else the first one shown.
fn first_choice(profiles: &[ProfileView]) -> Option<Id> {
    profiles
        .iter()
        .find(|p| p.first_choice && !p.hidden && !p.missing)
        // A container is opened when chosen, never by itself.
        .or_else(|| {
            profiles
                .iter()
                .find(|p| !p.hidden && !p.missing && p.group != Group::Container)
        })
        .map(|p| p.id)
}

fn found_view(found: &Found, kept: Option<&Profile>, missing: bool) -> ProfileView {
    let renamed = kept.map(|p| p.name.trim()).filter(|name| !name.is_empty());
    ProfileView {
        id: found_id(&found.key),
        name: renamed.unwrap_or(&found.name).to_owned(),
        found_name: renamed.map(|_| found.name.clone()),
        found_key: Some(found.key.clone()),
        group: found.group,
        group_label: found.group_label.clone(),
        program: found.program.clone(),
        args: launch::join_args(&found.args),
        cwd: found.cwd.clone().unwrap_or_default(),
        env: found.env.clone(),
        version: found.version.clone(),
        found_by: (!found.found_by.is_empty()).then(|| found.found_by.clone()),
        hidden: kept
            .and_then(|p| p.hidden)
            .unwrap_or(found.hidden_why.is_some()),
        hidden_why: found.hidden_why.clone(),
        in_menu: kept.is_none_or(|p| p.in_menu),
        missing,
        first_choice: found.first_choice,
        wsl: found.wsl.clone(),
        last_opened_at: kept.and_then(|p| p.last_opened_at),
        engine: None,
        container: None,
    }
}

fn group_of_key(key: &str) -> Group {
    match key.split_once(':').map(|(kind, _)| kind) {
        Some("wsl") => Group::Wsl,
        Some("vs") => Group::VisualStudio,
        Some("git" | "msys2" | "cygwin") => Group::UnixTools,
        _ => Group::Local,
    }
}

fn program_of_key(key: &str) -> String {
    match key.split_once(':') {
        Some(("shell" | "pwsh" | "powershell" | "cmd" | "git" | "cygwin", path)) => path.to_owned(),
        _ => String::new(),
    }
}

fn name_of_key(key: &str) -> String {
    let rest = key.split_once(':').map_or(key, |(_, rest)| rest);
    let base = rest.rsplit(['/', '\\']).next().unwrap_or(rest);
    if base.is_empty() { rest } else { base }.to_owned()
}

/// What to do with the shell chosen in Settings › General before there were
/// profiles ([`crate::settings::GeneralSettings::local_shell`]).
#[derive(Debug, Clone)]
pub enum CarryOver {
    /// No shell was chosen: the login shell stays what new tabs open.
    Nothing,
    /// It is one of the shells found: that one becomes the default.
    Found(Id),
    /// It was not found: a profile of the user's own runs it, as the
    /// setting did (as a login shell), and becomes the default.
    Custom(Profile),
}

pub fn carry_over(shell: &str, discovery: &Discovery) -> CarryOver {
    let shell = shell.trim();
    if shell.is_empty() {
        return CarryOver::Nothing;
    }
    let same = |found: &Found| {
        found.program == shell
            || std::fs::canonicalize(&found.program)
                .ok()
                .zip(std::fs::canonicalize(shell).ok())
                .is_some_and(|(a, b)| a == b)
    };
    // A shell that is found once per program: the first is the one listed.
    if let Some(found) = discovery.found.iter().find(|f| f.program == shell) {
        return CarryOver::Found(found_id(&found.key));
    }
    if let Some(found) = discovery.found.iter().find(|f| same(f)) {
        return CarryOver::Found(found_id(&found.key));
    }
    CarryOver::Custom(Profile {
        id: Id::new_v4(),
        name: name_of_key(shell),
        source: ProfileSource::Command {
            program: shell.to_owned(),
            args: if cfg!(windows) {
                String::new()
            } else {
                "-l".into()
            },
            cwd: String::new(),
            env: Vec::new(),
        },
        hidden: None,
        in_menu: true,
        last_opened_at: None,
        updated_at: now_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn shell(path: &str, first: bool) -> Found {
        Found {
            key: format!("shell:{path}"),
            group: Group::Local,
            group_label: None,
            name: name_of_key(path),
            program: path.into(),
            args: vec!["-l".into()],
            cwd: None,
            env: Vec::new(),
            version: None,
            found_by: "/etc/shells".into(),
            first_choice: first,
            hidden_why: None,
            wsl: None,
        }
    }

    fn found(list: Vec<Found>) -> Discovery {
        Discovery {
            found: list,
            checked_at: 5,
            login_missing: None,
        }
    }

    fn kept(key: &str) -> Profile {
        Profile {
            id: found_id(key),
            name: String::new(),
            source: ProfileSource::Found { key: key.into() },
            hidden: None,
            in_menu: true,
            last_opened_at: None,
            updated_at: 1,
        }
    }

    #[test]
    fn a_found_profile_has_the_same_id_on_every_look() {
        assert_eq!(found_id("shell:/bin/zsh"), found_id("shell:/bin/zsh"));
        assert_ne!(found_id("shell:/bin/zsh"), found_id("shell:/bin/bash"));
    }

    #[test]
    fn the_list_puts_what_the_user_changed_over_what_was_found() {
        let discovery = found(vec![shell("/bin/zsh", true), shell("/bin/bash", false)]);
        let mut renamed = kept("shell:/bin/bash");
        renamed.name = "Bash at work".into();
        renamed.hidden = Some(true);
        renamed.last_opened_at = Some(9);
        let custom = Profile {
            id: Id::new_v4(),
            name: "acme-api".into(),
            source: ProfileSource::Command {
                program: "/bin/zsh".into(),
                args: "--login".into(),
                cwd: "~/projects/acme-api".into(),
                env: vec![EnvVar {
                    name: "RUST_LOG".into(),
                    value: "debug".into(),
                }],
            },
            hidden: None,
            in_menu: false,
            last_opened_at: None,
            updated_at: 2,
        };
        let listed = list(
            &discovery,
            None,
            &OnHosts::default(),
            &[renamed, custom.clone()],
            None,
        );
        let names: Vec<_> = listed.profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["zsh", "Bash at work", "acme-api"]);
        let bash = &listed.profiles[1];
        assert_eq!(bash.found_name.as_deref(), Some("bash"));
        assert!(bash.hidden);
        assert_eq!(bash.last_opened_at, Some(9));
        assert_eq!(bash.args, "-l");
        let mine = &listed.profiles[2];
        assert_eq!(mine.group, Group::Custom);
        assert!(!mine.in_menu);
        assert_eq!(mine.cwd, "~/projects/acme-api");
        // Nothing chosen: the login shell.
        assert_eq!(listed.default_profile, Some(found_id("shell:/bin/zsh")));
        // Chosen: that one.
        let listed = list(
            &discovery,
            None,
            &OnHosts::default(),
            std::slice::from_ref(&custom),
            Some(custom.id),
        );
        assert_eq!(listed.default_profile, Some(custom.id));
    }

    #[test]
    fn a_shell_removed_since_stays_listed_as_missing_and_is_not_the_default() {
        let discovery = found(vec![shell("/bin/zsh", true)]);
        let gone = kept("shell:/opt/homebrew/bin/fish");
        let listed = list(
            &discovery,
            None,
            &OnHosts::default(),
            std::slice::from_ref(&gone),
            Some(gone.id),
        );
        let fish = &listed.profiles[1];
        assert!(fish.missing);
        assert_eq!(fish.name, "fish");
        assert_eq!(fish.program, "/opt/homebrew/bin/fish");
        assert_eq!(listed.default_profile, Some(found_id("shell:/bin/zsh")));
    }

    #[test]
    fn what_docker_desktop_keeps_for_itself_is_hidden_until_shown() {
        let mut distro = shell("x", false);
        distro.key = "wsl:docker-desktop".into();
        distro.hidden_why = Some("dockerDesktop".into());
        let discovery = found(vec![distro]);
        assert!(list(&discovery, None, &OnHosts::default(), &[], None).profiles[0].hidden);
        // Hidden ones are not opened by default either.
        assert_eq!(
            list(&discovery, None, &OnHosts::default(), &[], None).default_profile,
            None
        );
        let mut shown = kept("wsl:docker-desktop");
        shown.hidden = Some(false);
        assert!(!list(&discovery, None, &OnHosts::default(), &[shown], None).profiles[0].hidden);
    }

    #[test]
    fn the_shell_chosen_in_settings_becomes_the_default_profile() {
        let discovery = found(vec![shell("/bin/zsh", true), shell("/bin/bash", false)]);
        assert!(matches!(carry_over("", &discovery), CarryOver::Nothing));
        assert!(matches!(carry_over("   ", &discovery), CarryOver::Nothing));
        assert!(matches!(
            carry_over(" /bin/bash ", &discovery),
            CarryOver::Found(id) if id == found_id("shell:/bin/bash")
        ));
        match carry_over("/opt/elsewhere/xonsh", &discovery) {
            CarryOver::Custom(profile) => {
                assert_eq!(profile.name, "xonsh");
                match profile.source {
                    ProfileSource::Command { program, .. } => {
                        assert_eq!(program, "/opt/elsewhere/xonsh")
                    }
                    other => panic!("{other:?}"),
                }
            }
            other => panic!("{other:?}"),
        }
    }
}
