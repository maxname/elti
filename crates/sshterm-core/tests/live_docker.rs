//! Containers against the Docker of this computer: listed, followed, a
//! shell opened in one through the PTY, the banner when it stops under the
//! shell. Docker must be running and usable by this user; without it these
//! tests say so and pass, or fail when `ELTI_REQUIRE_DOCKER` is set (CI on
//! Linux sets it: the GitHub runner has Docker).

#![cfg(unix)]

use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use sshterm_core::environments::{EnvironmentList, ProfileView};
use sshterm_core::interaction::{
    AuthPrompt, HostKeyDecision, HostKeyRequest, Interaction, PromptReply,
};
use sshterm_core::model::{ContainerShell, Id, ProfileInput, ProfileSource};
use sshterm_core::terminal::{TerminalEvent, TerminalSink, TerminalSize};
use sshterm_core::vault::keystore::MemoryKeyStore;
use sshterm_core::{Core, CoreConfig};
use tokio::sync::mpsc;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(60);
/// Small images: one without bash, one with it.
const NO_BASH: &str = "alpine:3.20";
const WITH_BASH: &str = "bash:5.2-alpine3.20";
const SIZE: TerminalSize = TerminalSize {
    cols: 100,
    rows: 30,
};

/// Whether Docker answers here; when not, says so, or fails when
/// `ELTI_REQUIRE_DOCKER` is set.
fn docker_available() -> bool {
    let answers = Command::new("docker")
        .args(["version", "--format", "{{.Server.Version}}"])
        .output()
        .is_ok_and(|o| o.status.success());
    if answers {
        return true;
    }
    let required =
        std::env::var_os("ELTI_REQUIRE_DOCKER").is_some_and(|v| !v.is_empty() && v != "0");
    assert!(
        !required,
        "Docker does not answer, and ELTI_REQUIRE_DOCKER says these tests must not be skipped"
    );
    let _ = writeln!(
        std::io::stderr(),
        "skipped: Docker does not answer here; start it, or set ELTI_REQUIRE_DOCKER=1 to make this a failure"
    );
    false
}

fn docker(args: &[&str]) -> String {
    let output = Command::new("docker")
        .args(args)
        .output()
        .expect("docker runs");
    assert!(
        output.status.success(),
        "docker {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

/// Containers made for one test, removed when it ends however it ends.
struct Made {
    label: String,
    project: String,
}

impl Made {
    fn new() -> Self {
        let tag = Id::new_v4().simple().to_string()[..10].to_owned();
        Self {
            label: format!("elti-live={tag}"),
            project: format!("elti-live-{tag}"),
        }
    }

    /// A container of compose service `service` of this test's project.
    fn service(&self, service: &str, image: &str, extra: &[&str]) -> String {
        let project = format!("com.docker.compose.project={}", self.project);
        let service_label = format!("com.docker.compose.service={service}");
        let name = format!("{}-{service}-1", self.project);
        let mut args = vec![
            "run",
            "-d",
            "--name",
            &name,
            "--label",
            &self.label,
            "--label",
            &project,
            "--label",
            &service_label,
        ];
        args.extend_from_slice(extra);
        args.extend_from_slice(&[image, "sleep", "600"]);
        docker(&args)
    }
}

impl Drop for Made {
    fn drop(&mut self) {
        let filter = format!("label={}", self.label);
        let ids = docker(&["ps", "-aq", "--filter", &filter]);
        if !ids.is_empty() {
            let mut args = vec!["rm", "-f"];
            args.extend(ids.lines());
            let _ = Command::new("docker").args(&args).output();
        }
    }
}

struct Nobody;

#[async_trait]
impl Interaction for Nobody {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        HostKeyDecision::Reject
    }
    async fn prompt(&self, _: AuthPrompt) -> Option<PromptReply> {
        None
    }
}

fn core() -> (Core, PathBuf) {
    let data_dir = std::env::temp_dir().join(format!("elti-docker-{}", Id::new_v4()));
    let core = Core::new(CoreConfig {
        data_dir: data_dir.clone(),
        keystore: Box::new(MemoryKeyStore::default()),
        interaction: Arc::new(Nobody),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .unwrap();
    (core, data_dir)
}

/// Asks for the list until `found` finds what it waits for in it.
async fn list_until<T>(core: &Core, mut found: impl FnMut(&EnvironmentList) -> Option<T>) -> T {
    let list = timeout(WAIT, async {
        loop {
            let list = core.environments(false).await.unwrap();
            if let Some(it) = found(&list) {
                return it;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await;
    list.expect("the list never showed it")
}

fn service<'a>(list: &'a EnvironmentList, project: &str, service: &str) -> Option<&'a ProfileView> {
    list.profiles.iter().find(|p| {
        p.container.as_ref().is_some_and(|c| {
            c.project.as_deref() == Some(project) && c.service.as_deref() == Some(service)
        })
    })
}

fn collector() -> (TerminalSink, mpsc::UnboundedReceiver<TerminalEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let sink: TerminalSink = Arc::new(move |event| {
        let _ = tx.send(event);
    });
    (sink, rx)
}

/// Reads the terminal until `needle` shows up; the notes seen on the way.
async fn expect_output(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
    needle: &str,
) -> Vec<String> {
    let mut seen = String::new();
    let mut notes = Vec::new();
    let found = timeout(WAIT, async {
        while let Some(event) = events.recv().await {
            match event {
                TerminalEvent::Output(bytes) => {
                    seen.push_str(&String::from_utf8_lossy(&bytes));
                    if seen.contains(needle) {
                        return true;
                    }
                }
                TerminalEvent::Note(note) => notes.push(note.code),
                TerminalEvent::Process { .. } | TerminalEvent::Journal(_) => {}
                TerminalEvent::Closed {
                    exit_code, error, ..
                } => {
                    panic!("closed ({exit_code:?}, {error:?}) before {needle:?}; saw {seen:?}")
                }
            }
        }
        false
    })
    .await;
    assert_eq!(found, Ok(true), "never saw {needle:?}; saw {seen:?}");
    notes
}

async fn closed(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) -> (Option<u32>, Option<sshterm_core::error::Described>) {
    timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed {
                    exit_code, error, ..
                }) => return (exit_code, error),
                Some(_) => {}
                None => panic!("the terminal went without a Closed event"),
            }
        }
    })
    .await
    .expect("the terminal did not close")
}

#[tokio::test(flavor = "multi_thread")]
async fn containers_are_listed_followed_and_keep_their_profile_when_made_anew() {
    if !docker_available() {
        return;
    }
    let made = Made::new();
    let (core, data_dir) = core();
    let first_id = made.service("db", NO_BASH, &[]);
    core.environments(true).await.unwrap();
    // The list waits only so long for the first look (CONTAINERS_WAIT); one
    // that takes longer (under load) says it is still looking, and is done
    // later. What the engines said is read once it is done.
    let list = list_until(&core, |list| {
        (!list.looking_for_containers).then(|| list.clone())
    })
    .await;
    let engine = list
        .engines
        .iter()
        .find(|e| {
            e.problem.is_none() && e.spec.kind == sshterm_core::containers::EngineKind::Docker
        })
        .unwrap_or_else(|| panic!("no Docker engine answered: {:?}", list.engines));
    assert!(engine.version.is_some());

    // Listed, running, and found to have no bash (asked in the background).
    let db = list_until(&core, |list| {
        service(list, &made.project, "db")
            .filter(|p| {
                p.container
                    .as_ref()
                    .and_then(|c| c.current.as_ref())
                    .and_then(|c| c.has_bash)
                    == Some(false)
            })
            .cloned()
    })
    .await;
    assert_eq!(db.program, "sh");
    let current = db.container.as_ref().unwrap().current.clone().unwrap();
    assert_eq!(current.id, first_id);
    assert_eq!(current.image, NO_BASH);

    // A container started from the outside shows up by itself: no Refresh.
    made.service("cache", NO_BASH, &[]);
    list_until(&core, |list| {
        service(list, &made.project, "cache").map(|_| ())
    })
    .await;

    // Made anew for the same service: the same profile, the new container.
    docker(&["rm", "-f", &first_id]);
    let second_id = made.service("db", NO_BASH, &[]);
    let again = list_until(&core, |list| {
        service(list, &made.project, "db")
            .filter(|p| {
                p.container
                    .as_ref()
                    .and_then(|c| c.current.as_ref())
                    .is_some_and(|c| c.id == second_id)
            })
            .cloned()
    })
    .await;
    assert_eq!(again.id, db.id);
    let _ = std::fs::remove_dir_all(data_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_opens_in_a_container_and_says_when_it_had_to_be_sh() {
    if !docker_available() {
        return;
    }
    let made = Made::new();
    let (core, data_dir) = core();
    made.service("db", NO_BASH, &[]);
    made.service("api", WITH_BASH, &["-w", "/usr/local"]);
    core.environments(true).await.unwrap();

    // No bash: sh, and the note before anything else.
    let db = list_until(&core, |list| service(list, &made.project, "db").cloned()).await;
    let (sink, mut events) = collector();
    let terminal = core
        .open_environment(Some(db.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    core.terminals
        .write(terminal, b"echo answer=$((6*7))\n".to_vec())
        .unwrap();
    let notes = expect_output(&mut events, "answer=42").await;
    assert_eq!(notes, ["noBash"]);
    core.terminals.write(terminal, b"exit\n".to_vec()).unwrap();
    let (code, error) = closed(&mut events).await;
    assert_eq!((code, error), (Some(0), None));

    // bash where there is one, as root, in the folder the profile says.
    let api = list_until(&core, |list| service(list, &made.project, "api").cloned()).await;
    core.vault
        .save_profile(ProfileInput {
            id: Some(api.id),
            name: String::new(),
            source: Some(ProfileSource::Container {
                engine: api.engine.clone().unwrap(),
                target: api.container.as_ref().unwrap().target.clone(),
                shell: ContainerShell::BashThenSh,
                user: "nobody".into(),
                root: true,
                cwd: "/tmp".into(),
            }),
            hidden: None,
            in_menu: true,
            make_default: false,
        })
        .unwrap();
    let (sink, mut events) = collector();
    let terminal = core
        .open_environment(Some(api.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    core.terminals
        .write(
            terminal,
            b"echo \"in=$(pwd) uid=$(id -u) shell=$BASH_VERSION\"\n".to_vec(),
        )
        .unwrap();
    let notes = expect_output(&mut events, "in=/tmp uid=0 shell=5.2").await;
    assert!(notes.is_empty(), "{notes:?}");
    core.terminals.close(terminal);
    let _ = std::fs::remove_dir_all(data_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_container_that_stops_under_the_shell_is_told_and_can_be_started_again() {
    if !docker_available() {
        return;
    }
    let made = Made::new();
    let (core, data_dir) = core();
    let id = made.service("api", WITH_BASH, &[]);
    core.environments(true).await.unwrap();
    let api = list_until(&core, |list| service(list, &made.project, "api").cloned()).await;
    let (sink, mut events) = collector();
    let terminal = core
        .open_environment(Some(api.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    core.terminals
        .write(terminal, b"echo ready\n".to_vec())
        .unwrap();
    expect_output(&mut events, "ready").await;
    docker(&["kill", &id]);
    let (_, error) = closed(&mut events).await;
    let error = error.expect("the stop is told");
    assert_eq!(error.code, "containerStopped");
    assert_eq!(error.args["code"], "137");
    assert_eq!(error.args["why"], "killed");

    // Opening it now is refused, and Start and Reopen starts it.
    list_until(&core, |list| {
        service(list, &made.project, "api")
            .filter(|p| {
                p.container
                    .as_ref()
                    .and_then(|c| c.current.as_ref())
                    .is_some_and(|c| !c.running())
            })
            .map(|_| ())
    })
    .await;
    let (sink, _events) = collector();
    let refused = core
        .open_environment(Some(api.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap_err();
    assert_eq!(refused.describe().code, "containerNotRunning");
    core.start_container(api.id).await.unwrap();
    assert_eq!(
        docker(&["inspect", "--format", "{{.State.Running}}", &id]),
        "true"
    );
    let (sink, mut events) = collector();
    let terminal = core
        .open_environment(Some(api.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    core.terminals
        .write(terminal, b"echo back\n".to_vec())
        .unwrap();
    expect_output(&mut events, "back").await;
    core.terminals.close(terminal);
    let _ = std::fs::remove_dir_all(data_dir);
}
