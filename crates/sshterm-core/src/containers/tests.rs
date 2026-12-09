//! Containers with a fake engine: what is listed, what follows events, what
//! a stopped engine says, what a shell in a container runs.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::json;
use tokio::sync::mpsc;

use super::said::{BASH_PROBE, bash_answer, changes_list};
use super::*;
use crate::environments::{self, Discovery, Group};
use crate::model::{ContainerShell, Profile, ProfileSource};

pub(crate) fn spec(id: &str, name: &str) -> EngineSpec {
    EngineSpec {
        id: id.into(),
        kind: if id.starts_with("podman") {
            EngineKind::Podman
        } else {
            EngineKind::Docker
        },
        name: name.into(),
        context: id.strip_prefix("docker:").map(str::to_owned),
        connection: None,
        socket: Some("/var/run/docker.sock".into()),
        rootless: false,
        machine: false,
        endpoint: Endpoint::Cli,
        cli: Some("/usr/bin/docker".into()),
        start_with: None,
        desktop: false,
        host: None,
        sudo: false,
    }
}

pub(crate) fn container(id: &str, name: &str, state: ContainerState) -> Container {
    Container {
        id: id.into(),
        name: name.into(),
        image: "postgres:16-alpine".into(),
        state,
        exit_code: (state == ContainerState::Exited).then_some(0),
        oom_killed: false,
        restarts: 0,
        started_at: Some(1_000),
        finished_at: None,
        ports: vec!["5432→5432".into()],
        compose: None,
        user: String::new(),
        workdir: String::new(),
        has_bash: None,
        addresses: Vec::new(),
        lock: None,
        by_id: false,
        vm: None,
    }
}

fn composed(id: &str, project: &str, service: &str) -> Container {
    let mut c = container(
        id,
        &format!("{project}-{service}-1"),
        ContainerState::Running,
    );
    c.compose = Some(Compose {
        project: project.into(),
        service: service.into(),
        number: 1,
    });
    c
}

/// An engine that says what the test tells it to.
#[derive(Default)]
pub(crate) struct Fake {
    specs: Mutex<Vec<EngineSpec>>,
    lists: Mutex<HashMap<String, std::result::Result<Listing, Failure>>>,
    bash: Mutex<HashMap<String, bool>>,
    events: Mutex<HashMap<String, mpsc::Sender<()>>>,
    started: Mutex<Vec<String>>,
    /// Containers whose stop the engine has yet to put down: said to run
    /// until waited on, stopped (killed) then.
    stopping: Mutex<Vec<String>>,
    /// What changed, by engine, with when (seconds since the Unix epoch):
    /// told again to a watcher that asks from before then.
    told: Mutex<Vec<(String, i64)>>,
    /// A container that starts once the next listing has been taken, and
    /// before it is answered.
    after_listing: Mutex<Option<Container>>,
    pub listed: AtomicUsize,
    pub probed: AtomicUsize,
    pub waited: AtomicUsize,
}

impl Fake {
    pub fn engine(&self, spec: EngineSpec, listing: std::result::Result<Listing, Failure>) {
        self.lists.lock().unwrap().insert(spec.id.clone(), listing);
        let mut specs = self.specs.lock().unwrap();
        specs.retain(|s| s.id != spec.id);
        specs.push(spec);
    }

    pub fn set(&self, engine: &str, listing: std::result::Result<Listing, Failure>) {
        self.lists.lock().unwrap().insert(engine.into(), listing);
    }

    pub fn has_bash_in(&self, container: &str, has: bool) {
        self.bash.lock().unwrap().insert(container.into(), has);
    }

    /// Tells the engine's watcher that something happened.
    pub async fn event(&self, engine: &str) -> bool {
        let sender = self.events.lock().unwrap().get(engine).cloned();
        match sender {
            Some(sender) => sender.send(()).await.is_ok(),
            None => false,
        }
    }

    pub fn watched(&self, engine: &str) -> bool {
        self.events.lock().unwrap().contains_key(engine)
    }

    /// The container stopped, and the engine has not put it down yet: it
    /// says it runs until it is waited on.
    pub fn stopping(&self, container: &str) {
        self.stopping.lock().unwrap().push(container.into());
    }

    /// `container` starts while the engine is being listed, after the
    /// listing was taken: the next listing does not have it.
    pub fn starts_after_listing(&self, container: Container) {
        *self.after_listing.lock().unwrap() = Some(container);
    }
}

pub(crate) fn listing(containers: Vec<Container>) -> std::result::Result<Listing, Failure> {
    Ok(Listing {
        version: Some("27.3.1".into()),
        containers,
    })
}

#[async_trait]
impl Engines for Fake {
    fn find(&self) -> Vec<EngineSpec> {
        self.specs.lock().unwrap().clone()
    }

    async fn list(&self, engine: &EngineSpec) -> std::result::Result<Listing, Failure> {
        self.listed.fetch_add(1, Ordering::SeqCst);
        let taken = self
            .lists
            .lock()
            .unwrap()
            .get(&engine.id)
            .cloned()
            .unwrap_or(Err(Failure::NotRunning));
        if let Some(started) = self.after_listing.lock().unwrap().take() {
            if let Some(Ok(listing)) = self.lists.lock().unwrap().get_mut(&engine.id) {
                listing.containers.push(started);
            }
            self.told
                .lock()
                .unwrap()
                .push((engine.id.clone(), now_ms() / 1000));
        }
        taken
    }

    async fn has_bash(&self, _: &EngineSpec, container: &str) -> Option<bool> {
        self.probed.fetch_add(1, Ordering::SeqCst);
        self.bash.lock().unwrap().get(container).copied()
    }

    async fn inspect(&self, engine: &EngineSpec, container: &str) -> Inspected {
        match self.lists.lock().unwrap().get(&engine.id) {
            Some(Ok(listing)) => Ok(listing
                .containers
                .iter()
                .find(|c| c.id == container)
                .cloned()),
            Some(Err(failure)) => Err(failure.clone()),
            None => Err(Failure::NotRunning),
        }
    }

    async fn start(&self, engine: &EngineSpec, container: &str) -> Result<()> {
        self.started.lock().unwrap().push(container.into());
        if let Some(Ok(listing)) = self.lists.lock().unwrap().get_mut(&engine.id) {
            for c in listing.containers.iter_mut().filter(|c| c.id == container) {
                c.state = ContainerState::Running;
            }
        }
        Ok(())
    }

    async fn watch(&self, engine: &EngineSpec, since: i64) -> Option<mpsc::Receiver<()>> {
        let (tx, rx) = mpsc::channel(8);
        // As an engine does: what changed from `since` on first.
        let told = self.told.lock().unwrap().clone();
        for _ in told
            .iter()
            .filter(|(id, at)| *id == engine.id && *at >= since)
        {
            let _ = tx.try_send(());
        }
        self.events.lock().unwrap().insert(engine.id.clone(), tx);
        Some(rx)
    }

    async fn stopped(&self, engine: &EngineSpec, container: &str) {
        self.waited.fetch_add(1, Ordering::SeqCst);
        let stopping = {
            let mut stopping = self.stopping.lock().unwrap();
            let at = stopping.iter().position(|c| c == container);
            at.map(|at| stopping.remove(at)).is_some()
        };
        if !stopping {
            // Still running, and it goes on running: no answer.
            return std::future::pending().await;
        }
        if let Some(Ok(listing)) = self.lists.lock().unwrap().get_mut(&engine.id) {
            for c in listing.containers.iter_mut().filter(|c| c.id == container) {
                c.state = ContainerState::Exited;
                c.exit_code = Some(137);
            }
        }
    }
}

/// Waits (in paused time) until `done` says so, for at most a minute.
async fn until(mut done: impl FnMut() -> bool) {
    for _ in 0..600 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("it did not happen");
}

// ---- what inspect says ----------------------------------------------------

#[test]
fn a_docker_container_is_read_from_inspect() {
    let value = json!({
        "Id": "3f2a9c1be7d4aa",
        "Name": "/acme-api-api-1",
        "RestartCount": 2,
        "State": {
            "Status": "exited", "Running": false, "Restarting": false, "OOMKilled": true,
            "ExitCode": 137,
            "StartedAt": "2026-12-04T08:47:00.123456789Z",
            "FinishedAt": "2026-12-04T14:02:11Z"
        },
        "Config": {
            "Image": "ghcr.io/acme/api:dev", "User": "node", "WorkingDir": "/app",
            "Labels": {
                "com.docker.compose.project": "acme-api",
                "com.docker.compose.service": "api",
                "com.docker.compose.container-number": "1"
            }
        },
        "Image": "sha256:abc",
        "NetworkSettings": { "Ports": {
            "3000/tcp": [{"HostIp": "0.0.0.0", "HostPort": "3000"}, {"HostIp": "::", "HostPort": "3000"}],
            "9229/tcp": null,
            "53/udp": [{"HostIp": "0.0.0.0", "HostPort": "5353"}]
        }}
    });
    let c = from_inspect(&value).unwrap();
    assert_eq!(c.name, "acme-api-api-1");
    assert_eq!(c.image, "ghcr.io/acme/api:dev");
    assert_eq!(c.state, ContainerState::Exited);
    assert_eq!(c.exit_code, Some(137));
    assert!(c.oom_killed);
    assert_eq!(c.restarts, 2);
    assert_eq!(c.user, "node");
    assert_eq!(c.workdir, "/app");
    assert_eq!(c.ports, ["5353→53/udp", "3000→3000", "9229"]);
    assert_eq!(c.target(), "compose:acme-api/api");
    assert_eq!(c.started_at, parse_time("2026-12-04T08:47:00.123Z"));
    assert_eq!(c.finished_at, Some(1_796_392_931_000));
    // A container with no ID is no container.
    assert!(from_inspect(&json!({"Name": "/x"})).is_none());
}

#[test]
fn a_podman_container_is_read_from_inspect() {
    let value = json!({
        "Id": "9e1c", "Name": "toolbox", "ImageName": "registry.fedoraproject.org/fedora-toolbox:41",
        "Image": "e1f2",
        "State": { "Status": "configured", "ExitCode": 0, "StartedAt": "0001-01-01T00:00:00Z",
                   "FinishedAt": "2026-12-04T10:02:11.5+01:00" },
        "Config": { "Image": "", "Labels": null, "User": "", "WorkingDir": "/" }
    });
    let c = from_inspect(&value).unwrap();
    assert_eq!(c.name, "toolbox");
    assert_eq!(c.image, "registry.fedoraproject.org/fedora-toolbox:41");
    assert_eq!(c.state, ContainerState::Created);
    assert_eq!(c.exit_code, None);
    assert_eq!(c.started_at, None);
    assert_eq!(c.finished_at, Some(1_796_374_931_500));
    assert_eq!(c.target(), "name:toolbox");
    assert!(c.ports.is_empty());
}

#[test]
fn times_are_read_as_engines_write_them() {
    assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
    assert_eq!(parse_time("1970-01-01T01:00:00+01:00"), Some(0));
    assert_eq!(parse_time("2000-02-29T12:00:00.9Z"), Some(951_825_600_900));
    assert_eq!(parse_time("0001-01-01T00:00:00Z"), None);
    assert_eq!(parse_time("yesterday"), None);
    assert_eq!(parse_time("2026-13-01T00:00:00Z"), None);
    assert_eq!(parse_time("2026-12-04T09:02:11"), None);
}

#[test]
fn a_service_with_several_containers_keeps_each_apart() {
    let mut second = composed("b", "acme", "worker");
    second.compose.as_mut().unwrap().number = 2;
    assert_eq!(
        composed("a", "acme", "worker").target(),
        "compose:acme/worker"
    );
    assert_eq!(second.target(), "compose:acme/worker#2");
    assert_eq!(
        compose_of_target("compose:acme/worker#2"),
        Some(("acme".into(), "worker".into()))
    );
    assert_eq!(name_of_target("compose:acme/worker"), "worker");
    assert_eq!(name_of_target("name:redis"), "redis");
    let key = container_key("docker:desktop-linux", "compose:acme/worker");
    assert_eq!(key, "container:docker:desktop-linux/compose:acme/worker");
    assert_eq!(
        split_key(&key),
        Some(("docker:desktop-linux", "compose:acme/worker"))
    );
}

#[test]
fn bash_is_told_by_what_the_probe_prints_not_by_its_exit_code() {
    assert_eq!(bash_answer("elti-bash-yes\n"), Some(true));
    assert_eq!(bash_answer("elti-bash-no\n"), Some(false));
    // No sh to run the probe: nothing is known.
    assert_eq!(
        bash_answer("OCI runtime exec failed: exec: \"sh\": executable file not found"),
        None
    );
    assert!(BASH_PROBE.contains("command -v bash"));
}

#[test]
fn what_exec_does_inside_a_container_does_not_list_again() {
    assert!(changes_list("start"));
    assert!(changes_list("die"));
    assert!(changes_list("destroy"));
    assert!(!changes_list("exec_create: sh -c command -v bash"));
    assert!(!changes_list("exec_die"));
    assert!(!changes_list("health_status: healthy"));
    assert!(!changes_list("attach"));
}

#[test]
fn the_command_line_says_what_is_wrong_with_the_engine() {
    use super::said::{classify, event_changes_list, parse_inspect};
    assert_eq!(
        classify(
            "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock"
        ),
        Failure::NoAccess
    );
    assert_eq!(
        classify(
            "Cannot connect to the Docker daemon at unix:///Users/dev/.colima/default/docker.sock. Is the docker daemon running?"
        ),
        Failure::NotRunning
    );
    assert_eq!(
        classify(
            "Error: unable to connect to Podman socket: ...\nmake sure podman machine start has run"
        ),
        Failure::NotRunning
    );
    assert_eq!(
        classify("Error: something odd\nmore"),
        Failure::Failed("something odd".into())
    );
    assert!(event_changes_list(
        r#"{"status":"start","id":"x","Type":"container","Action":"start"}"#
    ));
    assert!(
        event_changes_list(r#"{"ID":"x","Name":"toolbox","Status":"died","Type":"container"}"#)
            == changes_list("died")
    );
    assert!(event_changes_list(
        r#"{"Status":"remove","Type":"container"}"#
    ));
    assert!(!event_changes_list(
        r#"{"Action":"exec_start: bash","Type":"container"}"#
    ));
    assert!(!event_changes_list("not json"));
    let listed = parse_inspect(br#"[{"Id":"a","Name":"/one","State":{"Status":"running"},"Config":{"Image":"alpine"}},{"Name":"/no-id"}]"#);
    assert_eq!(listed.len(), 1);
    assert!(listed[0].running());
    assert!(parse_inspect(b"").is_empty());
}

// ---- what an engine that does not answer says ----------------------------

#[test]
fn each_failure_carries_what_helps() {
    let mut desktop = spec("docker:desktop-linux", "Docker Desktop");
    desktop.desktop = true;
    let p = problem(&desktop, &Failure::NotRunning);
    assert_eq!(p.reason.code, "dockerDesktopNotRunning");
    assert_eq!(p.actions, [EngineAction::OpenDockerDesktop]);

    let mut colima = spec("docker:colima", "colima");
    colima.start_with = Some("colima start".into());
    let p = problem(&colima, &Failure::NotRunning);
    assert_eq!(p.reason.code, "engineNotRunningStart");
    assert_eq!(p.reason.args["start"], "colima start");
    assert_eq!(p.reason.args["name"], "colima");
    assert_eq!(p.actions, [EngineAction::TryAgain]);

    let p = problem(&spec("docker:default", "Docker"), &Failure::NoAccess);
    if cfg!(target_os = "linux") {
        assert_eq!(p.reason.code, "engineNoAccessGroup");
        assert_eq!(p.reason.args["path"], "/var/run/docker.sock");
        assert_eq!(
            p.actions,
            [
                EngineAction::CopyCommand {
                    command: "sudo usermod -aG docker $USER".into()
                },
                EngineAction::TryAgain
            ]
        );
    } else {
        assert_eq!(p.reason.code, "engineNoAccess");
    }
    assert_eq!(
        problem(&spec("podman:rootless", "Podman"), &Failure::NoAccess)
            .reason
            .code,
        "engineNoAccess"
    );
    assert_eq!(
        problem(&colima, &Failure::NotAnswering).reason.code,
        "engineNotAnswering"
    );
    let p = problem(&colima, &Failure::Failed("odd".into()));
    assert_eq!(p.reason.code, "engineFailed");
    assert_eq!(p.reason.args["reason"], "odd");
}

// ---- the manager ------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn the_engines_are_listed_and_one_that_fails_says_why() {
    let fake = Arc::new(Fake::default());
    fake.engine(
        spec("docker:desktop-linux", "Docker Desktop"),
        listing(vec![container("a", "redis", ContainerState::Running)]),
    );
    fake.engine(spec("docker:colima", "colima"), Err(Failure::NotRunning));
    let containers = Containers::new(fake.clone());
    let look = containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(look.engines.len(), 2);
    assert_eq!(look.engines[0].containers[0].name, "redis");
    assert_eq!(look.engines[0].version.as_deref(), Some("27.3.1"));
    assert!(look.engines[0].problem.is_none());
    assert_eq!(
        look.engines[1].problem.as_ref().unwrap().reason.code,
        "engineNotRunning"
    );
    // Kept: asked again only with `again`.
    let before = fake.listed.load(Ordering::SeqCst);
    containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(fake.listed.load(Ordering::SeqCst), before);
    containers.look(true, Duration::from_secs(5)).await.unwrap();
    assert!(fake.listed.load(Ordering::SeqCst) > before);
}

#[tokio::test(start_paused = true)]
async fn an_event_of_the_engine_lists_it_again_by_itself() {
    let fake = Arc::new(Fake::default());
    fake.engine(spec("docker:default", "Docker"), listing(vec![]));
    let containers = Containers::new(fake.clone());
    let changes = Arc::new(AtomicUsize::new(0));
    let counted = changes.clone();
    containers.on_change(move || {
        counted.fetch_add(1, Ordering::SeqCst);
    });
    containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    until(|| fake.watched("docker:default")).await;
    let after_look = changes.load(Ordering::SeqCst);

    // A container starts: the engine tells, Elti lists again and says so.
    fake.set(
        "docker:default",
        listing(vec![container("b", "api", ContainerState::Running)]),
    );
    assert!(fake.event("docker:default").await);
    until(|| {
        containers
            .cached()
            .is_some_and(|l| l.engines[0].containers.len() == 1)
    })
    .await;
    until(|| changes.load(Ordering::SeqCst) > after_look).await;

    // An event that changes nothing is not news.
    let now = changes.load(Ordering::SeqCst);
    fake.event("docker:default").await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(changes.load(Ordering::SeqCst), now);
}

#[tokio::test(start_paused = true)]
async fn a_container_started_while_the_engine_was_listed_is_not_missed() {
    let fake = Arc::new(Fake::default());
    fake.engine(
        spec("docker:default", "Docker"),
        listing(vec![container("a", "db", ContainerState::Running)]),
    );
    // It starts after the listing was taken, before the engine is asked
    // for its events: only the events from the listing's start tell it.
    fake.starts_after_listing(container("b", "api", ContainerState::Running));
    let containers = Containers::new(fake.clone());
    let look = containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(look.engines[0].containers.len(), 1, "taken before it");
    until(|| {
        containers
            .cached()
            .is_some_and(|l| l.engines[0].containers.len() == 2)
    })
    .await;
    // Listed once more for it, and no more.
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(fake.listed.load(Ordering::SeqCst), 2);
}

#[tokio::test(start_paused = true)]
async fn an_engine_that_was_not_running_is_noticed_when_it_starts() {
    let fake = Arc::new(Fake::default());
    fake.engine(spec("docker:colima", "colima"), Err(Failure::NotRunning));
    let containers = Containers::new(fake.clone());
    let look = containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    assert!(look.engines[0].problem.is_some());
    fake.set(
        "docker:colima",
        listing(vec![container("c", "web", ContainerState::Running)]),
    );
    until(|| {
        containers
            .cached()
            .is_some_and(|l| l.engines[0].problem.is_none() && l.engines[0].containers.len() == 1)
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn running_containers_are_asked_for_bash_once() {
    let fake = Arc::new(Fake::default());
    fake.engine(
        spec("docker:default", "Docker"),
        listing(vec![
            container("with", "api", ContainerState::Running),
            container("without", "postgres", ContainerState::Running),
            container("off", "migrate", ContainerState::Exited),
        ]),
    );
    fake.has_bash_in("with", true);
    fake.has_bash_in("without", false);
    let containers = Containers::new(fake.clone());
    containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    until(|| {
        containers.cached().is_some_and(|l| {
            let c = &l.engines[0].containers;
            c[0].has_bash == Some(true) && c[1].has_bash == Some(false)
        })
    })
    .await;
    // A stopped one is not asked: there is nothing to ask with.
    assert_eq!(
        containers.cached().unwrap().engines[0].containers[2].has_bash,
        None
    );
    assert_eq!(fake.probed.load(Ordering::SeqCst), 2);
    // Looked at again, the answers are kept, not asked for again.
    let look = containers.look(true, Duration::from_secs(5)).await.unwrap();
    assert_eq!(look.engines[0].containers[0].has_bash, Some(true));
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(fake.probed.load(Ordering::SeqCst), 2);
}

#[tokio::test(start_paused = true)]
async fn a_slow_first_look_does_not_hold_up_the_list() {
    struct Slow;
    #[async_trait]
    impl Engines for Slow {
        fn find(&self) -> Vec<EngineSpec> {
            vec![spec("docker:desktop-linux", "Docker Desktop")]
        }
        async fn list(&self, _: &EngineSpec) -> std::result::Result<Listing, Failure> {
            tokio::time::sleep(Duration::from_secs(5)).await;
            listing(vec![])
        }
        async fn has_bash(&self, _: &EngineSpec, _: &str) -> Option<bool> {
            None
        }
        async fn inspect(&self, _: &EngineSpec, _: &str) -> Inspected {
            Err(Failure::NotAnswering)
        }
        async fn start(&self, _: &EngineSpec, _: &str) -> Result<()> {
            Ok(())
        }
        async fn watch(&self, _: &EngineSpec, _: i64) -> Option<mpsc::Receiver<()>> {
            None
        }
    }
    let containers = Containers::new(Arc::new(Slow));
    assert!(
        containers
            .look(false, Duration::from_millis(500))
            .await
            .is_none()
    );
    until(|| containers.cached().is_some()).await;
    // One that never answers is told as such, not waited for for ever.
    struct Never;
    #[async_trait]
    impl Engines for Never {
        fn find(&self) -> Vec<EngineSpec> {
            vec![spec("docker:default", "Docker")]
        }
        async fn list(&self, _: &EngineSpec) -> std::result::Result<Listing, Failure> {
            std::future::pending().await
        }
        async fn has_bash(&self, _: &EngineSpec, _: &str) -> Option<bool> {
            None
        }
        async fn inspect(&self, _: &EngineSpec, _: &str) -> Inspected {
            Err(Failure::NotAnswering)
        }
        async fn start(&self, _: &EngineSpec, _: &str) -> Result<()> {
            Ok(())
        }
        async fn watch(&self, _: &EngineSpec, _: i64) -> Option<mpsc::Receiver<()>> {
            None
        }
    }
    let containers = Containers::new(Arc::new(Never));
    let look = containers
        .look(false, Duration::from_secs(30))
        .await
        .unwrap();
    assert_eq!(
        look.engines[0].problem.as_ref().unwrap().reason.code,
        "engineNotAnswering"
    );
}

#[tokio::test(start_paused = true)]
async fn starting_a_container_lists_it_running_at_once() {
    let fake = Arc::new(Fake::default());
    fake.engine(
        spec("docker:default", "Docker"),
        listing(vec![container("off", "api", ContainerState::Exited)]),
    );
    let containers = Containers::new(fake.clone());
    let look = containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    containers
        .start(&look.engines[0].spec, "off")
        .await
        .unwrap();
    assert_eq!(fake.started.lock().unwrap().as_slice(), ["off"]);
    assert!(containers.cached().unwrap().engines[0].containers[0].running());
}

#[tokio::test]
async fn no_engines_is_an_empty_look() {
    let containers = Containers::new(Arc::new(NoEngines));
    let look = containers
        .look(false, Duration::from_secs(5))
        .await
        .unwrap();
    assert!(look.engines.is_empty());
}

// ---- profiles of containers ---------------------------------------------------

fn look_of(engines: Vec<EngineReport>) -> Look {
    Look {
        engines,
        checked_at: 7,
        ticket: 1,
    }
}

fn report(spec: EngineSpec, containers: Vec<Container>) -> EngineReport {
    EngineReport {
        spec,
        version: Some("27.3.1".into()),
        problem: None,
        containers,
    }
}

fn container_profile(id: crate::model::Id, engine: &str, target: &str) -> Profile {
    Profile {
        id,
        name: String::new(),
        source: ProfileSource::Container {
            engine: engine.into(),
            target: target.into(),
            shell: ContainerShell::Sh,
            user: "postgres".into(),
            root: false,
            cwd: "/var/lib/postgresql".into(),
        },
        hidden: None,
        in_menu: true,
        last_opened_at: Some(5),
        updated_at: 1,
    }
}

#[test]
fn a_rebuilt_container_keeps_its_profile() {
    let engine = "docker:desktop-linux";
    let before = look_of(vec![report(
        spec(engine, "Docker Desktop"),
        vec![composed("old-id", "acme-api", "db")],
    )]);
    let listed = environments::list(
        &Discovery::default(),
        Some(&before),
        &environments::OnHosts::default(),
        &[],
        None,
    );
    let db = &listed.profiles[0];
    assert_eq!(db.group, Group::Container);
    assert_eq!(db.name, "acme-api-db-1");
    assert_eq!(db.engine.as_deref(), Some(engine));
    assert_eq!(db.group_label.as_deref(), Some("Docker Desktop"));
    let view = db.container.as_ref().unwrap();
    assert_eq!(view.service.as_deref(), Some("db"));
    assert_eq!(view.project.as_deref(), Some("acme-api"));
    assert_eq!(view.shell, ContainerShell::BashThenSh);
    assert_eq!(db.program, "bash");
    // The user changes how it opens...
    let mut kept = container_profile(db.id, engine, "compose:acme-api/db");
    kept.name = "Database".into();
    // ...and the container is made anew, with another ID and name.
    let mut rebuilt = composed("new-id", "acme-api", "db");
    rebuilt.name = "acme-api-db-2".into();
    rebuilt.has_bash = Some(false);
    let after = look_of(vec![report(spec(engine, "Docker Desktop"), vec![rebuilt])]);
    let listed = environments::list(
        &Discovery::default(),
        Some(&after),
        &environments::OnHosts::default(),
        std::slice::from_ref(&kept),
        None,
    );
    assert_eq!(listed.profiles.len(), 1);
    let db = &listed.profiles[0];
    assert_eq!(db.id, kept.id);
    assert_eq!(db.name, "Database");
    assert_eq!(db.found_name.as_deref(), Some("acme-api-db-2"));
    assert_eq!(db.program, "sh");
    assert_eq!(db.cwd, "/var/lib/postgresql");
    assert_eq!(db.last_opened_at, Some(5));
    let view = db.container.as_ref().unwrap();
    assert_eq!(view.user, "postgres");
    assert_eq!(view.current.as_ref().unwrap().id, "new-id");
    assert!(!db.missing);
}

#[test]
fn a_profile_whose_container_went_is_missing_unless_its_engine_is_down() {
    let engine = "docker:colima";
    let kept = container_profile(crate::model::Id::new_v4(), engine, "name:redis");
    // The engine answered, without it: gone.
    let up = look_of(vec![report(spec(engine, "colima"), vec![])]);
    let listed = environments::list(
        &Discovery::default(),
        Some(&up),
        &environments::OnHosts::default(),
        std::slice::from_ref(&kept),
        None,
    );
    assert!(listed.profiles[0].missing);
    assert_eq!(listed.profiles[0].name, "redis");
    // The engine did not answer: it may well be there.
    let mut down = report(spec(engine, "colima"), vec![]);
    down.problem = Some(problem(&down.spec, &Failure::NotRunning));
    let listed = environments::list(
        &Discovery::default(),
        Some(&look_of(vec![down])),
        &environments::OnHosts::default(),
        std::slice::from_ref(&kept),
        None,
    );
    assert!(!listed.profiles[0].missing);
    assert_eq!(
        listed.engines[0].problem.as_ref().unwrap().reason.code,
        "engineNotRunning"
    );
    // Still looking: neither.
    let listed = environments::list(
        &Discovery::default(),
        None,
        &environments::OnHosts::default(),
        std::slice::from_ref(&kept),
        None,
    );
    assert!(!listed.profiles[0].missing);
    assert!(listed.looking_for_containers);
}

#[test]
fn a_second_profile_for_one_container_stands_beside_the_found_one() {
    let engine = "docker:default";
    let look = look_of(vec![report(
        spec(engine, "Docker"),
        vec![
            container("r", "redis", ContainerState::Running),
            container("m", "migrate", ContainerState::Exited),
        ],
    )]);
    let mut as_root = container_profile(crate::model::Id::new_v4(), engine, "name:redis");
    as_root.name = "redis as root".into();
    if let ProfileSource::Container { root, .. } = &mut as_root.source {
        *root = true;
    }
    let listed = environments::list(
        &Discovery::default(),
        Some(&look),
        &environments::OnHosts::default(),
        std::slice::from_ref(&as_root),
        None,
    );
    let names: Vec<_> = listed.profiles.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, ["redis", "migrate", "redis as root"]);
    assert!(listed.profiles[2].container.as_ref().unwrap().root);
    assert!(listed.profiles[2].found_key.is_none());
    assert_eq!(listed.engines[0].running, 1);
    assert_eq!(listed.engines[0].stopped, 1);
    // A container is never what new tabs open by itself.
    assert_eq!(listed.default_profile, None);
}

// ---- a shell in a container -----------------------------------------------------

#[test]
fn a_shell_runs_through_exec_with_the_user_and_folder() {
    let mut engine = spec("docker:colima", "colima");
    let home = std::env::temp_dir();
    let launch = exec_launch(
        &engine,
        "3f2a",
        "api",
        "node",
        "/app",
        &["bash".into()],
        &home,
    )
    .unwrap();
    assert_eq!(launch.program, PathBuf::from("/usr/bin/docker"));
    assert_eq!(
        launch.args,
        [
            "--context",
            "colima",
            "exec",
            "-it",
            "-e",
            "TERM=xterm-256color",
            "-e",
            "COLORTERM=truecolor",
            "-u",
            "node",
            "-w",
            "/app",
            "3f2a",
            "bash"
        ]
    );
    assert_eq!(launch.cwd, home);
    // The image's user and folder: nothing said.
    let launch = exec_launch(&engine, "3f2a", "api", " ", "", &["sh".into()], &home).unwrap();
    assert!(!launch.args.contains(&"-u".to_owned()));
    assert!(!launch.args.contains(&"-w".to_owned()));
    engine.cli = None;
    let refused = exec_launch(&engine, "3f2a", "api", "", "", &["sh".into()], &home).unwrap_err();
    assert_eq!(refused.describe().code, "containerCliMissing");
    let podman = spec("podman:rootless", "Podman");
    assert!(podman.cli_args().is_empty());
}

#[test]
fn bash_then_sh_says_when_it_opened_sh() {
    assert_eq!(bash_then_sh(Some(true)), (vec!["bash".to_owned()], false));
    assert_eq!(bash_then_sh(Some(false)), (vec!["sh".to_owned()], true));
    let (unknown, said) = bash_then_sh(None);
    assert_eq!(unknown[..2], ["sh".to_owned(), "-c".to_owned()]);
    assert!(!said);
}

#[test]
fn a_container_that_stopped_under_the_shell_is_told_with_its_exit_code() {
    let running = container("a", "api-dev", ContainerState::Running);
    assert_eq!(
        stopped_under("api-dev", "Docker Desktop", &Ok(Some(running))),
        None
    );
    let mut killed = container("a", "api-dev", ContainerState::Exited);
    killed.exit_code = Some(137);
    killed.finished_at = Some(1_796_392_931_000);
    let told = stopped_under("api-dev", "Docker Desktop", &Ok(Some(killed.clone()))).unwrap();
    assert_eq!(told.code, "containerStopped");
    assert_eq!(told.args["code"], "137");
    assert_eq!(told.args["why"], "killed");
    assert_eq!(told.args["at"], "1796392931000");
    killed.oom_killed = true;
    assert_eq!(
        stopped_under("api-dev", "Docker Desktop", &Ok(Some(killed)))
            .unwrap()
            .args["why"],
        "oom"
    );
    assert_eq!(stop_reason(Some(143), false), "terminated");
    assert_eq!(stop_reason(Some(0), false), "done");
    assert_eq!(stop_reason(Some(2), false), "failed");
    assert_eq!(
        stopped_under("api-dev", "Docker Desktop", &Ok(None))
            .unwrap()
            .code,
        "containerRemoved"
    );
}

#[tokio::test(start_paused = true)]
async fn a_container_whose_stop_comes_after_its_shells_end_is_still_told_stopped() {
    let fake = Arc::new(Fake::default());
    let engine = spec("docker:default", "Docker");
    fake.engine(
        engine.clone(),
        listing(vec![
            container("a", "api-dev", ContainerState::Running),
            container("b", "worker", ContainerState::Running),
        ]),
    );
    let containers = Containers::new(fake.clone());

    // The shell was killed as its container stopped, and the engine says
    // so only after the shell's end: it is waited for, not missed.
    fake.stopping("a");
    let started = tokio::time::Instant::now();
    let now = containers
        .inspect_ended(&engine, "a", Some(KILLED_WITH_ITS_CONTAINER))
        .await;
    let told = stopped_under("api-dev", "Docker", &now).expect("the stop is told");
    assert_eq!(told.code, "containerStopped");
    assert_eq!(told.args["code"], "137");
    assert_eq!(fake.waited.load(Ordering::SeqCst), 1);
    assert!(started.elapsed() < STOP_TOLD_WITHIN, "waited out a timer");

    // A shell that ended by itself (`exit`, or `exit 130` after Ctrl-C) in
    // a running container: no stop to wait for.
    for code in [Some(0), Some(130)] {
        let now = containers.inspect_ended(&engine, "b", code).await;
        assert_eq!(stopped_under("worker", "Docker", &now), None);
    }
    assert_eq!(fake.waited.load(Ordering::SeqCst), 1);

    // Killed alone (its container runs on): told as the shell's own end,
    // after at most STOP_TOLD_WITHIN.
    let started = tokio::time::Instant::now();
    let now = containers
        .inspect_ended(&engine, "b", Some(KILLED_WITH_ITS_CONTAINER))
        .await;
    assert_eq!(stopped_under("worker", "Docker", &now), None);
    assert_eq!(started.elapsed(), STOP_TOLD_WITHIN);
    assert_eq!(fake.waited.load(Ordering::SeqCst), 2);
}

#[test]
fn an_engine_that_stopped_answering_is_not_told_as_a_removed_container() {
    // Docker Desktop quit: every exec ends, and the container may well be there.
    for failure in [
        Failure::NotRunning,
        Failure::NotAnswering,
        Failure::NoAccess,
    ] {
        let told = stopped_under("api-dev", "Docker Desktop", &Err(failure)).unwrap();
        assert_eq!(told.code, "containerEngineLost");
        assert_eq!(told.args["engine"], "Docker Desktop");
        assert_eq!(told.args["name"], "api-dev");
    }
}

#[test]
fn the_command_line_tells_a_container_not_there_from_an_engine_not_answering() {
    assert!(said::no_such_container("Error: No such object: 3f2a"));
    assert!(said::no_such_container(
        "Error response from daemon: No such container: 3f2a"
    ));
    assert!(said::no_such_container("Error: no such container 3f2a"));
    assert!(!said::no_such_container(
        "Cannot connect to the Docker daemon"
    ));
    assert!(!said::no_such_container("no such file or directory"));
}

#[tokio::test]
async fn the_manager_says_an_engine_that_does_not_answer_rather_than_gone() {
    let fake = Arc::new(Fake::default());
    let engine = spec("docker:desktop-linux", "Docker Desktop");
    fake.engine(engine.clone(), listing(vec![]));
    let manager = Containers::new(fake.clone());
    assert_eq!(manager.inspect(&engine, "nope").await, Ok(None));
    fake.set(&engine.id, Err(Failure::NotRunning));
    assert_eq!(
        manager.inspect(&engine, "nope").await,
        Err(Failure::NotRunning)
    );
}
