//! Containers on a saved host, against a real OpenSSH server and the Docker
//! of this computer, reached over SSH as a host would be: looked at while a
//! session to it is open and followed from then on, looked at on request, a
//! shell in one by `docker exec -it` over SSH, and the banner when it stops
//! under the shell. These need Docker too; without it they say so and pass,
//! or fail when `ELTI_REQUIRE_DOCKER` is set (CI on Linux sets it).

use std::process::Command;

use sshterm_core::environments::{EnvironmentList, ProfileView};

use super::*;

/// The small image these run, pulled by CI beforehand; it has no bash.
const IMAGE: &str = "alpine:3.20";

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
    tag: String,
}

impl Made {
    fn new() -> Self {
        Self {
            tag: Id::new_v4().simple().to_string()[..10].to_owned(),
        }
    }

    /// Runs a container named `elti-host-<tag>-<name>`; returns its name.
    fn run(&self, name: &str) -> String {
        let name = format!("elti-host-{}-{name}", self.tag);
        let label = format!("elti-live={}", self.tag);
        docker(&[
            "run", "-d", "--name", &name, "--label", &label, IMAGE, "sleep", "600",
        ]);
        name
    }
}

impl Drop for Made {
    fn drop(&mut self) {
        let filter = format!("label=elti-live={}", self.tag);
        let ids = docker(&["ps", "-aq", "--filter", &filter]);
        if !ids.is_empty() {
            let mut args = vec!["rm", "-f"];
            args.extend(ids.lines());
            let _ = Command::new("docker").args(&args).output();
        }
    }
}

/// Asks for the list until `found` finds what it waits for in it.
async fn list_until<T>(core: &Core, mut found: impl FnMut(&EnvironmentList) -> Option<T>) -> T {
    let mut last = None;
    let got = timeout(Duration::from_secs(60), async {
        loop {
            let list = core.environments(false).await.unwrap();
            if let Some(it) = found(&list) {
                return it;
            }
            last = Some(format!(
                "{:?}\n{:?}\n{:#?}",
                list.hosts,
                list.engines,
                list.profiles
                    .iter()
                    .filter(|p| p.engine.is_some())
                    .map(|p| (&p.name, &p.program, &p.engine, p.missing))
                    .collect::<Vec<_>>()
            ));
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await;
    got.unwrap_or_else(|_| {
        panic!(
            "the list never showed it; last:\n{}",
            last.unwrap_or_default()
        )
    })
}

/// The profile of the container named `name` on the Docker of `host`.
fn on_host<'a>(list: &'a EnvironmentList, host: Id, name: &str) -> Option<&'a ProfileView> {
    let engine = format!("ssh:{host}:docker");
    list.profiles.iter().find(|p| {
        p.engine.as_deref() == Some(engine.as_str())
            && p.container
                .as_ref()
                .and_then(|c| c.current.as_ref())
                .is_some_and(|c| c.name == name)
    })
}

/// Reads the terminal until `needle` shows up; the notes seen on the way.
async fn notes_until(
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

#[tokio::test(flavor = "multi_thread")]
async fn containers_on_a_host_are_looked_at_while_a_session_is_open_and_followed() {
    if !docker_available() {
        return;
    }
    let Some(env) = Env::start().await else {
        return;
    };
    let made = Made::new();
    let first = made.run("db");

    // Not looked at before anything is asked of the host.
    let list = env.core.environments(false).await.unwrap();
    assert!(on_host(&list, env.host, &first).is_none());

    // A session to it: its containers are listed, without asking.
    let (sink, mut events) = collector();
    let shell = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, false)
        .await
        .unwrap();
    core_says_ready(&env, shell, &mut events).await;
    let db = list_until(&env.core, |list| on_host(list, env.host, &first).cloned()).await;
    assert_eq!(db.group_label.as_deref(), Some("local"));
    let list = env.core.environments(false).await.unwrap();
    let engine = list
        .engines
        .iter()
        .find(|e| e.spec.host == Some(env.host))
        .expect("the host's Docker is listed");
    assert!(engine.problem.is_none(), "{:?}", engine.problem);
    assert!(engine.version.is_some());
    let look = list.hosts.iter().find(|h| h.host == env.host).unwrap();
    assert!(look.session);

    // One started there from the outside shows up by itself: the engine's
    // events are followed over the session's connection.
    let second = made.run("cache");
    list_until(&env.core, |list| {
        on_host(list, env.host, &second).map(|_| ())
    })
    .await;
    env.core.terminals.close(shell);
}

/// Waits until the shell of `terminal` answers.
async fn core_says_ready(
    env: &Env,
    terminal: Id,
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) {
    env.core
        .terminals
        .write(terminal, b"echo sess=$((40+2))\n".to_vec())
        .unwrap();
    expect_output(events, "sess=42").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_in_a_container_on_a_host_says_when_it_stopped_and_starts_it_again() {
    if !docker_available() {
        return;
    }
    let Some(env) = Env::start().await else {
        return;
    };
    let made = Made::new();
    let name = made.run("api");

    // Looked at because the user asked (the host's Look Again).
    env.core.look_on_host(env.host).unwrap();
    // Found to have no bash (asked in the background): sh.
    let api = list_until(&env.core, |list| {
        on_host(list, env.host, &name)
            .filter(|p| p.program == "sh")
            .cloned()
    })
    .await;

    // A shell there, by docker exec -it over SSH: sh, with the note first.
    let (sink, mut events) = collector();
    let terminal = env
        .core
        .open_environment(Some(api.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    env.core
        .terminals
        .write(terminal, b"echo in=$(hostname) answer=$((6*7))\n".to_vec())
        .unwrap();
    let notes = notes_until(&mut events, "answer=42").await;
    assert_eq!(notes, ["noBash"]);

    // Stopped under the shell: the banner, with the code and why.
    docker(&["kill", &name]);
    let closed = timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed { error, .. }) => return error,
                Some(_) => {}
                None => panic!("the terminal went without a Closed event"),
            }
        }
    })
    .await
    .expect("the terminal did not close")
    .expect("the stop is told");
    assert_eq!(closed.code, "containerStopped");
    assert_eq!(closed.args["code"], "137");
    assert_eq!(closed.args["why"], "killed");

    // Opening it now is refused; Start and Reopen starts it over SSH.
    list_until(&env.core, |list| {
        on_host(list, env.host, &name)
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
    let refused = env
        .core
        .open_environment(Some(api.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap_err();
    assert_eq!(refused.describe().code, "containerNotRunning");
    env.core.start_container(api.id).await.unwrap();
    assert_eq!(
        docker(&["inspect", "--format", "{{.State.Running}}", &name]),
        "true"
    );
}
