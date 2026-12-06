//! Containers on hosts: what the script asks and how its answer is read, and
//! then against the SSH server of the tests, which runs commands for real
//! with a fake `docker` (and `sudo`) as the only ones on `PATH`.

use super::*;

#[test]
fn an_engine_on_a_host_is_named_by_the_host_and_the_program() {
    let host = Id::new_v4();
    let id = host_engine_id(host, EngineKind::Podman);
    assert_eq!(id, format!("ssh:{host}:podman"));
    assert_eq!(host_of_engine(&id), Some((host, EngineKind::Podman)));
    assert_eq!(host_of_engine("docker:desktop-linux"), None);
    assert_eq!(host_of_engine("ssh:not-an-id:docker"), None);
    assert_eq!(host_of_engine(&format!("ssh:{host}:lxc")), None);
    // A key splits at its first slash: an engine id has none.
    let key = super::super::container_key(&id, "compose:acme/api");
    assert_eq!(
        super::super::split_key(&key),
        Some((id.as_str(), "compose:acme/api"))
    );
}

#[test]
fn words_are_quoted_for_sh_only_where_they_need_it() {
    assert_eq!(quote("3f2a9c1be7d4"), "3f2a9c1be7d4");
    assert_eq!(quote("TERM=xterm-256color"), "TERM=xterm-256color");
    assert_eq!(quote("/srv/my app"), "'/srv/my app'");
    assert_eq!(quote(""), "''");
    assert_eq!(quote("it's"), "'it'\"'\"'s'");
}

#[test]
fn the_look_script_is_one_line_for_any_login_shell() {
    for sudo in [false, true] {
        let script = look_script(sudo);
        // Single quotes go around it, and csh takes no newline in them; fish
        // reads a backslash in them as an escape.
        assert!(!script.contains('\n'));
        assert!(!script.contains('\''));
        assert!(!script.contains('\\'));
        assert_eq!(script.contains("sudo -n $p ps"), sudo);
    }
    let command = in_sh(&look_script(false));
    assert!(command.starts_with("sh -c '"));
    assert!(command.contains("/usr/local/bin"));
}

#[test]
fn what_the_host_printed_is_read_engine_by_engine() {
    let printed = concat!(
        "@elti engine docker\n",
        "@elti version\n27.3.1\n",
        "@elti inspect\n",
        r#"[{"Id":"aaa","Name":"/api","State":{"Status":"running"},"Config":{"Image":"nginx:1.27"}}]"#,
        "\n@elti end\n",
        "@elti engine podman\n",
        "@elti failed\n",
        "Error: cannot connect to Podman socket\n",
        "@elti found yes\n",
    );
    let Some(Answer::Engines(found)) = parse_look(printed) else {
        panic!("no engines in {printed}");
    };
    assert_eq!(found.len(), 2);
    let (kind, listed) = &found[0];
    assert_eq!(*kind, EngineKind::Docker);
    let listing = listed.as_ref().unwrap();
    assert_eq!(listing.version.as_deref(), Some("27.3.1"));
    assert_eq!(listing.containers[0].name, "api");
    assert_eq!(found[1], (EngineKind::Podman, Err(Failure::NotRunning)));

    assert_eq!(parse_look("@elti found no\n"), Some(Answer::NoEngine));
    // No sh to run it: a Windows host.
    assert_eq!(parse_look(""), None);
    // An engine with no containers prints nothing to inspect.
    let Some(Answer::Engines(found)) = parse_look(
        "@elti engine docker\n@elti version\n27.3.1\n@elti inspect\n@elti end\n@elti found yes\n",
    ) else {
        panic!();
    };
    assert!(found[0].1.as_ref().unwrap().containers.is_empty());
}

#[test]
fn the_host_says_its_time_before_it_lists() {
    let script = look_script(false);
    assert!(script.find("@elti now").unwrap() < script.find(" ps ").unwrap());
    assert_eq!(
        host_clock("@elti now 1796392931\n@elti engine docker\n"),
        Some(1_796_392_931)
    );
    // A `date` that cannot say: followed from when it is asked, as before.
    assert_eq!(host_clock("@elti now \n@elti found no\n"), None);
    assert_eq!(host_clock("@elti found no\n"), None);
}

#[test]
fn bash_answers_are_read_by_engine_and_container() {
    let found = parse_bash(
        "@elti bash ssh:x:docker aaa elti-bash-yes\n@elti bash ssh:x:docker bbb elti-bash-no\n@elti bash ssh:x:docker ccc \nnoise\n",
    );
    assert_eq!(
        found,
        [
            ("ssh:x:docker".to_owned(), "aaa".to_owned(), true),
            ("ssh:x:docker".to_owned(), "bbb".to_owned(), false),
        ]
    );
}

fn saved_host(sudo: bool) -> Host {
    Host {
        id: Id::new_v4(),
        label: "staging-api".into(),
        address: "10.0.0.5".into(),
        port: 22,
        username: "deploy".into(),
        password: None,
        key_id: None,
        group_id: None,
        jump_host_id: None,
        tags: vec![],
        color: None,
        agent_access: false,
        forward_agent: false,
        agent_socket: None,
        containers_sudo: sudo,
        shell_integration: true,
        journal: false,
        monitor_off: false,
        transport: Default::default(),
        persistent_session: Default::default(),
        last_connected_at: None,
        updated_at: 0,
    }
}

#[test]
fn what_helps_on_a_host_names_its_user_and_its_way_of_starting_docker() {
    let host = saved_host(false);
    let docker = host_engine(&host, EngineKind::Docker);
    let denied = host_problem(&docker, &Failure::NoAccess, &host);
    assert_eq!(denied.reason.code, "hostNoAccessGroup");
    assert_eq!(denied.reason.args["host"], "staging-api");
    assert_eq!(denied.reason.args["user"], "deploy");
    assert_eq!(
        denied.actions[0],
        EngineAction::CopyCommand {
            command: "sudo usermod -aG docker deploy".into()
        }
    );
    let down = host_problem(&docker, &Failure::NotRunning, &host);
    assert_eq!(down.reason.code, "hostEngineNotRunning");
    assert_eq!(down.reason.args["start"], "sudo systemctl start docker");
    let sudo = host_problem(&docker, &Failure::SudoRefused, &host);
    assert_eq!(sudo.reason.code, "hostSudoRefused");
    // Podman has no group to join: the engine's own words.
    let podman = host_engine(&host, EngineKind::Podman);
    assert_eq!(
        host_problem(&podman, &Failure::NoAccess, &host).reason.code,
        "engineNoAccess"
    );
}

#[test]
fn a_shell_in_a_container_on_a_host_is_docker_exec_with_sudo_where_allowed() {
    let host = saved_host(true);
    let spec = host_engine(&host, EngineKind::Docker);
    assert!(spec.sudo);
    let shell = super::super::bash_then_sh(None).0;
    let command = exec_command(&spec, "3f2a9c1be7d4", "0", "/srv/my app", &shell);
    assert!(command.starts_with("sh -c '"), "{command}");
    assert!(
        command.contains("exec sudo -n docker exec -it -e TERM=xterm-256color"),
        "{command}"
    );
    assert!(command.contains("-u 0"), "{command}");
    assert!(command.contains("/srv/my app"), "{command}");
    // A socket is never forwarded: it is the host's own command line.
    assert!(!command.contains("DOCKER_HOST"));
    let plain = exec_command(
        &host_engine(&saved_host(false), EngineKind::Podman),
        "x",
        "",
        "",
        &["sh".into()],
    );
    assert!(plain.contains("exec podman exec -it"), "{plain}");
    assert!(!plain.contains("sudo"));
}

#[cfg(unix)]
mod on_a_server {
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::Duration;

    use tokio::sync::mpsc;

    use super::*;
    use crate::containers::KILLED_WITH_ITS_CONTAINER;
    use crate::model::{HostInput, SecretChange};
    use crate::ssh::test_server::{Client, Script, Seen, TestServer};
    use crate::terminal::{TerminalEvent, TerminalSink, TerminalSize};

    const WAIT: Duration = Duration::from_secs(15);
    const SIZE: TerminalSize = TerminalSize { cols: 80, rows: 24 };

    /// A `docker` that answers from the files in `state/`: a container per
    /// `state/c/<id>.json`, `state/mode` to be denied or down, `state/bash-<id>`
    /// for one with bash. Every call is noted in `state/calls`. With
    /// `state/hold`, `ps` notes in `state/listed` that it has listed, then
    /// waits for `state/go` before it answers (or until the folder is gone,
    /// a test that ended early). In a shell by `exec -it`, `stop` stops
    /// the container; `stop-late` too, but the engine says so only once
    /// it is waited on (`wait`, which notes `state/waiting-<id>` while it
    /// waits); `killed` ends the shell alone as killed. `events --since` tells first what
    /// `state/events` has from then on (`<seconds> <event>` a line).
    const FAKE_DOCKER: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/calls"
mode=$(cat "$d/mode" 2>/dev/null)
case "$mode" in
  denied) echo "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: dial unix /var/run/docker.sock: connect: permission denied" >&2; exit 1 ;;
  down) echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1 ;;
esac
case "$1" in
  ps) listed=$(ls "$d/c" | sed 's/[.]json$//')
    if [ -f "$d/hold" ]; then : > "$d/listed"; while [ ! -f "$d/go" ] && [ -d "$d" ]; do sleep 0.02; done; fi
    echo "WARN[0000] The cgroupv2 manager is set to systemd but there is no systemd user session available" >&2
    echo "$listed" ;;
  version) echo 27.3.1 ;;
  inspect) shift; sep=""; miss=0; printf '['
    for a in "$@"; do
      if [ -f "$d/c/$a.json" ]; then printf '%s' "$sep"; cat "$d/c/$a.json"; sep=","
      else echo "Error: No such object: $a" >&2; miss=1; fi
    done
    echo ']'; exit $miss ;;
  start) sed 's/"exited"/"running"/' "$d/c/$2.json" > "$d/tmp" && mv "$d/tmp" "$d/c/$2.json"; echo "$2" ;;
  wait) : > "$d/waiting-$2"; trap 'rm -f "$d/waiting-$2"; exit 143' TERM
    while [ -d "$d" ]; do
      if [ -f "$d/stopping-$2" ]; then rm "$d/stopping-$2"
        sed -e 's/"running"/"exited"/' -e 's/"ExitCode":0/"ExitCode":137/' "$d/c/$2.json" > "$d/tmp" && mv "$d/tmp" "$d/c/$2.json"
        rm -f "$d/waiting-$2"; echo 137; exit 0; fi
      if ! grep -q '"running"' "$d/c/$2.json"; then rm -f "$d/waiting-$2"; echo 0; exit 0; fi
      sleep 0.05
    done ;;
  events) if [ "$2" = --since ] && [ -f "$d/events" ]; then
      while read -r at line; do [ "$at" -ge "$3" ] && echo "$line"; done < "$d/events"; fi
    sleep 60 ;;
  exec) shift
    if [ "$1" = "-it" ]; then shift
      while [ $# -gt 0 ]; do
        case "$1" in -e|-u|-w) echo "$1 $2" >> "$d/exec-args"; shift 2 ;; *) break ;; esac
      done
      id=$1; shift; echo "inside $id: $*"
      read line
      case "$line" in
        stop-late*) : > "$d/stopping-$id"; exit 137 ;;
        killed*) exit 137 ;;
        stop*) sed -e 's/"running"/"exited"/' -e 's/"ExitCode":0/"ExitCode":137/' "$d/c/$id.json" > "$d/tmp" && mv "$d/tmp" "$d/c/$id.json"; exit 137 ;;
        *) exit 0 ;;
      esac
    else
      if [ -f "$d/bash-$1" ]; then echo elti-bash-yes; else echo elti-bash-no; fi
    fi ;;
esac
"##;

    /// A `sudo -n` that runs what it is given, or wants a password.
    const FAKE_SUDO: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/sudo"
if [ -f "$d/sudo-password" ]; then echo "sudo: a password is required" >&2; exit 1; fi
[ "$1" = "-n" ] && shift
exec "$@"
"##;

    /// The tools the fakes and the script use.
    const TOOLS: &[&str] = &[
        "sh", "cat", "dirname", "ls", "sed", "mv", "rm", "sleep", "grep", "head", "date",
    ];

    /// A directory that is all there is on `PATH`: the tools, a fake
    /// `docker` (unless `docker` is false) and `sudo`, and their state.
    struct Bin {
        dir: PathBuf,
    }

    impl Bin {
        fn new(docker: bool) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let dir = std::env::temp_dir().join(format!("elti-fake-docker-{}", Id::new_v4()));
            std::fs::create_dir_all(dir.join("state/c")).unwrap();
            for tool in TOOLS {
                let found = std::process::Command::new("/bin/sh")
                    .args(["-c", &format!("command -v {tool}")])
                    .output()
                    .unwrap();
                let path = String::from_utf8_lossy(&found.stdout).trim().to_owned();
                assert!(!path.is_empty(), "{tool} is not on this computer");
                std::os::unix::fs::symlink(path, dir.join(tool)).unwrap();
            }
            let mut fakes = vec![("sudo", FAKE_SUDO)];
            if docker {
                fakes.push(("docker", FAKE_DOCKER));
            }
            for (name, text) in fakes {
                let path = dir.join(name);
                std::fs::write(&path, text).unwrap();
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            Self { dir }
        }

        fn state(&self) -> PathBuf {
            self.dir.join("state")
        }

        /// A container, running or not.
        fn container(&self, id: &str, name: &str, running: bool, bash: bool) {
            let status = if running { "running" } else { "exited" };
            let json = format!(
                r#"{{"Id":"{id}","Name":"/{name}","State":{{"Status":"{status}","ExitCode":0,"OOMKilled":false,"StartedAt":"2026-12-05T08:47:00Z","FinishedAt":"2026-12-05T09:00:00Z"}},"Config":{{"Image":"ghcr.io/acme/{name}:1.42","User":"node","WorkingDir":"/app","Labels":{{"com.docker.compose.project":"acme","com.docker.compose.service":"{name}"}}}},"RestartCount":0,"NetworkSettings":{{"Ports":{{}}}}}}"#
            );
            std::fs::write(self.state().join(format!("c/{id}.json")), json).unwrap();
            if bash {
                std::fs::write(self.state().join(format!("bash-{id}")), "").unwrap();
            }
        }

        /// The engine tells that something happened to a container, now.
        fn told(&self, action: &str) {
            use std::io::Write;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs();
            let mut events = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.state().join("events"))
                .unwrap();
            writeln!(
                events,
                r#"{now} {{"Type":"container","Action":"{action}"}}"#
            )
            .unwrap();
        }

        fn set(&self, file: &str, text: &str) {
            std::fs::write(self.state().join(file), text).unwrap();
        }

        fn read(&self, file: &str) -> String {
            std::fs::read_to_string(self.state().join(file)).unwrap_or_default()
        }
    }

    impl Drop for Bin {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    struct Setup {
        bin: Bin,
        server: TestServer,
        client: Client,
        terminals: Arc<TerminalManager>,
        hosts: Arc<HostContainers>,
        host: Id,
        changes: mpsc::UnboundedReceiver<()>,
    }

    async fn setup(docker: bool) -> Setup {
        let bin = Bin::new(docker);
        let server = TestServer::start(Script {
            path: Some(bin.dir.clone()),
            ..Script::open()
        })
        .await;
        let client = Client::new();
        let host = client.host(&server, None, None);
        let terminals: Arc<TerminalManager> = Arc::default();
        let ctx = client.ctx.clone();
        let hosts = HostContainers::new(
            client.ctx.vault.clone(),
            terminals.clone(),
            move || ctx.clone(),
            None,
        );
        let seen = Arc::downgrade(&hosts);
        terminals.on_connected(move |host| {
            if let Some(hosts) = seen.upgrade() {
                hosts.session_opened(host);
            }
        });
        let (tx, changes) = mpsc::unbounded_channel();
        hosts.on_change(move || {
            let _ = tx.send(());
        });
        Setup {
            bin,
            server,
            client,
            terminals,
            hosts,
            host,
            changes,
        }
    }

    fn sink() -> (TerminalSink, mpsc::UnboundedReceiver<TerminalEvent>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
            rx,
        )
    }

    impl Setup {
        fn look(&self) -> Option<HostLook> {
            self.hosts
                .snapshot(&[self.host])
                .into_iter()
                .find(|h| h.host == self.host)
        }

        /// Waits until the host's look passes `ready`.
        async fn until(&mut self, ready: impl Fn(&HostLook) -> bool) -> HostLook {
            tokio::time::timeout(WAIT, async {
                loop {
                    if let Some(look) = self.look().filter(|l| ready(l)) {
                        return look;
                    }
                    tokio::select! {
                        _ = self.changes.recv() => {}
                        () = tokio::time::sleep(Duration::from_millis(50)) => {}
                    }
                }
            })
            .await
            .unwrap_or_else(|_| panic!("the host never got there: {:?}", self.look()))
        }

        async fn looked(&mut self) -> HostLook {
            self.until(|l| !matches!(l.state, HostState::NotLooked | HostState::Looking))
                .await
        }

        fn execs(&self) -> usize {
            self.server.seen_where(|s| matches!(s, Seen::Exec(_))).len()
        }

        fn sudo(&self, on: bool) {
            let saved = self.client.vault().host(self.host).unwrap();
            self.client
                .vault()
                .save_host(HostInput {
                    id: Some(saved.id),
                    label: saved.label,
                    address: saved.address,
                    port: saved.port,
                    username: saved.username,
                    password: SecretChange::Keep,
                    key_id: None,
                    group_id: None,
                    jump_host_id: None,
                    tags: vec![],
                    color: None,
                    agent_access: false,
                    forward_agent: None,
                    agent_socket: None,
                    containers_sudo: Some(on),
                    shell_integration: None,
                    journal: None,
                    monitor_off: None,
                    transport: None,
                    persistent_session: None,
                })
                .unwrap();
        }
    }

    async fn output_until(events: &mut mpsc::UnboundedReceiver<TerminalEvent>, wanted: &str) {
        let mut seen = String::new();
        tokio::time::timeout(WAIT, async {
            while !seen.contains(wanted) {
                match events.recv().await {
                    Some(TerminalEvent::Output(bytes)) => {
                        seen.push_str(&String::from_utf8_lossy(&bytes));
                    }
                    Some(TerminalEvent::Note(_)) => {}
                    other => panic!("{other:?} before {wanted:?}; output: {seen}"),
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("no {wanted:?} in {seen:?}"));
    }

    fn engine_of(look: &HostLook) -> &EngineReport {
        look.engines
            .iter()
            .find(|e| e.spec.kind == EngineKind::Docker)
            .expect("Docker on the host")
    }

    #[tokio::test]
    async fn a_session_to_a_host_lists_its_containers_over_that_session() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.bin.container("bbb222", "worker", false, false);
        s.bin.container("ccc333", "pg", true, false);
        assert!(s.look().unwrap().state == HostState::NotLooked);

        let (sink, _events) = sink();
        let _shell = s
            .terminals
            .open_ssh(&s.client.ctx, s.host, SIZE, sink, false)
            .await
            .unwrap();
        let look = s.looked().await;
        assert!(matches!(look.state, HostState::Looked { .. }), "{look:?}");
        assert!(look.session);
        let docker = engine_of(&look);
        assert_eq!(docker.version.as_deref(), Some("27.3.1"));
        assert!(docker.problem.is_none());
        assert_eq!(docker.spec.host, Some(s.host));
        assert_eq!(docker.spec.id, host_engine_id(s.host, EngineKind::Docker));
        let mut names: Vec<_> = docker.containers.iter().map(|c| c.name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, ["api", "pg", "worker"]);
        // Over the session's connection: no second one was made for it.
        assert_eq!(s.server.connections(), 1);
        // A warning ps printed beside its IDs is not asked about as one.
        let calls = s.bin.read("calls");
        let inspect = calls.lines().find(|l| l.starts_with("inspect")).unwrap();
        assert_eq!(inspect, "inspect aaa111 bbb222 ccc333", "{calls}");

        // The running ones are asked whether they have bash.
        let look = s
            .until(|l| {
                l.engines
                    .iter()
                    .flat_map(|e| &e.containers)
                    .filter(|c| c.running())
                    .all(|c| c.has_bash.is_some())
            })
            .await;
        let bash: Vec<_> = engine_of(&look)
            .containers
            .iter()
            .map(|c| (c.name.as_str(), c.has_bash))
            .collect();
        assert!(bash.contains(&("api", Some(true))), "{bash:?}");
        assert!(bash.contains(&("pg", Some(false))), "{bash:?}");
        assert!(bash.contains(&("worker", None)), "{bash:?}");
    }

    #[tokio::test]
    async fn a_container_started_while_a_host_was_listed_is_not_missed() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.bin.set("hold", "");
        let (sink, _events) = sink();
        let _shell = s
            .terminals
            .open_ssh(&s.client.ctx, s.host, SIZE, sink, false)
            .await
            .unwrap();
        tokio::time::timeout(WAIT, async {
            while !s.bin.state().join("listed").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("never listed");
        // Started once `ps` has listed, before the engine is asked for its
        // events: only the events from the look's own start tell it.
        s.bin.container("bbb222", "worker", true, false);
        s.bin.told("start");
        s.bin.set("go", "");
        let look = s
            .until(|l| {
                matches!(l.state, HostState::Looked { .. })
                    && l.engines.iter().any(|e| e.containers.len() == 2)
            })
            .await;
        assert!(look.session);
        let calls = s.bin.read("calls");
        assert!(calls.contains("events --since "), "{calls}");
        // Listed by the look, then once more for what the engine told.
        let lists = calls.lines().filter(|l| l.starts_with("ps")).count();
        assert_eq!(lists, 2, "{calls}");
    }

    #[tokio::test]
    async fn asking_for_a_host_without_a_session_connects_and_says_what_helps() {
        let mut s = setup(true).await;
        s.bin.set("mode", "denied");
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        assert!(!look.session);
        let docker = engine_of(&look);
        let problem = docker.problem.as_ref().expect("no access");
        assert_eq!(problem.reason.code, "hostNoAccessGroup");
        // The user of that host, as saved.
        assert_eq!(
            problem.actions[0],
            EngineAction::CopyCommand {
                command: "sudo usermod -aG docker tester".into()
            }
        );
        // The connection made for it is closed again.
        assert_eq!(s.server.connections(), 1);
        tokio::time::timeout(WAIT, async {
            while s.terminals.hosts_open().contains(&s.host) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();

        // Docker not running there.
        s.bin.set("mode", "down");
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| {
                l.engines
                    .first()
                    .and_then(|e| e.problem.as_ref())
                    .map(|p| p.reason.code.as_str())
                    == Some("hostEngineNotRunning")
            })
            .await;
        assert!(matches!(look.state, HostState::Looked { .. }));
    }

    #[tokio::test]
    async fn sudo_n_is_used_only_where_the_user_allowed_it_and_a_password_is_said() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.hosts.look_on(s.host);
        s.looked().await;
        assert!(s.bin.read("sudo").is_empty(), "sudo without being allowed");

        s.sudo(true);
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| l.engines.first().is_some_and(|e| e.spec.sudo))
            .await;
        assert!(engine_of(&look).problem.is_none());
        assert!(
            s.bin.read("sudo").contains("-n docker ps"),
            "{}",
            s.bin.read("sudo")
        );

        s.bin.set("sudo-password", "");
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| l.engines.first().is_some_and(|e| e.problem.is_some()))
            .await;
        assert_eq!(
            engine_of(&look).problem.as_ref().unwrap().reason.code,
            "hostSudoRefused"
        );
    }

    #[tokio::test]
    async fn a_host_without_docker_or_podman_is_not_looked_at_again_until_asked() {
        // Where Docker is installed for real, the script would find it.
        if [
            "/usr/local/bin/docker",
            "/opt/homebrew/bin/docker",
            "/snap/bin/docker",
            "/usr/local/bin/podman",
            "/opt/homebrew/bin/podman",
        ]
        .iter()
        .any(|p| Path::new(p).exists())
        {
            return;
        }
        let s = setup(false).await;
        let file = s.bin.dir.join("memory.json");
        let remembering = HostContainers::new(
            s.client.ctx.vault.clone(),
            s.terminals.clone(),
            {
                let ctx = s.client.ctx.clone();
                move || ctx.clone()
            },
            Some(file.clone()),
        );
        remembering.look_on(s.host);
        tokio::time::timeout(WAIT, async {
            while !matches!(
                remembering.snapshot(&[s.host]).first().map(|h| &h.state),
                Some(HostState::NoEngine { .. })
            ) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("never found that there is no engine");
        assert!(file.exists());

        // A later run: a session to the host does not ask it by itself, and
        // the host is not listed for nothing.
        let later = HostContainers::new(
            s.client.ctx.vault.clone(),
            s.terminals.clone(),
            {
                let ctx = s.client.ctx.clone();
                move || ctx.clone()
            },
            Some(file),
        );
        let before = s.execs();
        later.session_opened(s.host);
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(
            s.execs(),
            before,
            "a host with no engine was asked by itself"
        );
        assert!(
            later.snapshot(&[]).is_empty(),
            "listed, though it has nothing"
        );

        // Asked, it is looked at again.
        later.look_on(s.host);
        tokio::time::timeout(WAIT, async {
            while s.execs() == before {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("not asked when the user asked");
    }

    #[tokio::test]
    async fn a_shell_in_a_container_on_a_host_says_when_the_container_stopped() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = engine_of(&look).spec.clone();
        let command = exec_command(&spec, "aaa111", "0", "/app", &["bash".into()]);
        let check = s
            .hosts
            .end_check(spec, "aaa111".into(), "api".into(), "staging-api".into());
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, Some(check))
            .await
            .unwrap();
        // A terminal of its own size, and docker exec -it of the container.
        output_until(&mut events, "inside aaa111: bash").await;
        // A container's tab is not a session to the host: nothing else is
        // asked over it, and the host is not called followed for it.
        assert!(s.terminals.connection(s.host).is_none());
        assert!(s.terminals.hosts_open().is_empty());
        assert!(s.server.seen().contains(&Seen::Pty { cols: 80, rows: 24 }));
        let args = s.bin.read("exec-args");
        assert!(args.contains("-e TERM=xterm-256color"), "{args}");
        assert!(args.contains("-u 0") && args.contains("-w /app"), "{args}");

        s.terminals.write(id, b"stop\n".to_vec()).unwrap();
        let closed = tokio::time::timeout(WAIT, async {
            loop {
                match events.recv().await {
                    Some(TerminalEvent::Closed {
                        exit_code, error, ..
                    }) => return (exit_code, error),
                    Some(_) => {}
                    None => panic!("no end"),
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(closed.0, Some(137));
        let error = closed.1.expect("why it ended");
        assert_eq!(error.code, "containerStopped");
        assert_eq!(error.args["code"], "137");
        assert_eq!(error.args["why"], "killed");
        assert_eq!(error.args["name"], "api");

        // The list says it at once, though nothing follows the engine there.
        let now = s.hosts.reports();
        let api = &now[0].containers[0];
        assert!(!api.running() && api.exit_code == Some(137));
        assert_eq!(api.has_bash, Some(true), "what was known of bash is kept");
    }

    /// A shell in container aaa111 on the host, by `docker exec -it`, told
    /// when the container stopped; `typed` is written into it once it runs.
    /// The exit code, the reason given, and how long the end took.
    async fn host_shell_ended(
        s: &mut Setup,
        typed: &str,
    ) -> (Option<u32>, Option<Described>, Duration) {
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = engine_of(&look).spec.clone();
        let command = exec_command(&spec, "aaa111", "0", "/app", &["bash".into()]);
        let check = s
            .hosts
            .end_check(spec, "aaa111".into(), "api".into(), "staging-api".into());
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, Some(check))
            .await
            .unwrap();
        output_until(&mut events, "inside aaa111: bash").await;
        let typed_at = std::time::Instant::now();
        s.terminals
            .write(id, format!("{typed}\n").into_bytes())
            .unwrap();
        tokio::time::timeout(WAIT, async {
            loop {
                match events.recv().await {
                    Some(TerminalEvent::Closed {
                        exit_code, error, ..
                    }) => return (exit_code, error, typed_at.elapsed()),
                    Some(_) => {}
                    None => panic!("no end"),
                }
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_container_whose_stop_the_host_tells_late_is_still_told_stopped() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        // The shell ends killed while the engine still says it runs.
        let (code, error, took) = host_shell_ended(&mut s, "stop-late").await;
        assert_eq!(code, Some(KILLED_WITH_ITS_CONTAINER));
        let error = error.expect("the stop is told");
        assert_eq!(error.code, "containerStopped");
        assert_eq!(error.args["code"], "137");
        assert!(s.bin.read("calls").contains("wait aaa111"));
        assert!(took < STOP_TOLD_WITHIN, "waited out the bound: {took:?}");
    }

    #[tokio::test]
    async fn a_shell_killed_alone_on_a_host_leaves_nothing_waiting_there() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        let (code, error, took) = host_shell_ended(&mut s, "killed").await;
        assert_eq!(code, Some(KILLED_WITH_ITS_CONTAINER));
        // It runs on: the shell's own end, told after at most the bound.
        assert_eq!(error, None);
        assert!(took >= STOP_TOLD_WITHIN, "{took:?}");
        // The host ended its `wait` itself.
        tokio::time::timeout(WAIT, async {
            while s.bin.state().join("waiting-aaa111").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("a wait was left running on the host");
        // An exit of its own (0, or 130 after Ctrl-C) waits for nothing.
        let calls = s.bin.read("calls");
        let (code, error, _) = host_shell_ended(&mut s, "bye").await;
        assert_eq!((code, error), (Some(0), None));
        assert_eq!(
            s.bin.read("calls").matches("wait ").count(),
            calls.matches("wait ").count()
        );
    }

    #[tokio::test]
    async fn asked_while_it_is_being_looked_at_a_host_is_looked_at_again() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.bin.set("hold", "");
        s.hosts.look_on(s.host);
        s.until(|l| l.state == HostState::Looking).await;
        // Not merely called: `ps` has listed, and waits to answer.
        tokio::time::timeout(WAIT, async {
            while !s.bin.state().join("listed").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("never listed");
        // A change on the host comes after that look listed: so, asked
        // meanwhile, the host is looked at once more when it is done.
        s.bin.container("bbb222", "worker", true, false);
        s.hosts.look_on(s.host);
        // Answered only once that ask is left for the look under way, so it
        // is that look that takes it up, not a fresh one after it.
        tokio::time::timeout(WAIT, async {
            while !lock(&s.hosts.state).again.contains_key(&s.host) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the second ask was never left for the look under way");
        s.bin.set("go", "");
        let look = s
            .until(|l| {
                matches!(l.state, HostState::Looked { .. })
                    && l.engines.iter().any(|e| e.containers.len() == 2)
            })
            .await;
        assert!(engine_of(&look).problem.is_none());
        let lists = s
            .bin
            .read("calls")
            .lines()
            .filter(|l| l.starts_with("ps"))
            .count();
        assert_eq!(lists, 2, "asked twice, so looked twice, and no more");
    }

    #[tokio::test]
    async fn start_runs_docker_start_on_the_host_and_lists_it_again() {
        let mut s = setup(true).await;
        s.bin.container("bbb222", "worker", false, false);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = engine_of(&look).spec.clone();
        assert!(!engine_of(&look).containers[0].running());
        s.hosts.start(&spec, "bbb222").await.unwrap();
        assert!(s.bin.read("calls").contains("start bbb222"));
        // Listed as running at once, though no session follows the host.
        assert!(s.hosts.reports()[0].containers[0].running());
        let now = s.hosts.inspect(&spec, "bbb222").await.unwrap().unwrap();
        assert!(now.running());
        assert_eq!(s.hosts.inspect(&spec, "gone").await, Ok(None));
    }

    #[tokio::test]
    async fn look_on_hosts_asks_every_host_and_cancel_stops_it() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, false);
        // The first host's key is known from a look before.
        s.hosts.look_on(s.host);
        s.looked().await;
        // A second host that never gets past its host key: someone who
        // walked away from the question.
        let stalled = TestServer::start(Script::open()).await;
        let other = s.client.host(&stalled, None, None);
        s.client
            .person
            .stall
            .store(true, std::sync::atomic::Ordering::SeqCst);
        s.hosts.sweep_all();
        assert_eq!(s.hosts.sweep().map(|w| w.total), Some(2));
        // Started again while it runs: the same one.
        s.hosts.sweep_all();
        tokio::time::timeout(WAIT, async {
            while s.hosts.sweep().map(|w| w.done) != Some(1) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the first host was not done");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            s.hosts.sweep(),
            Some(Sweep { done: 1, total: 2 }),
            "done while a host waits on a question"
        );
        s.hosts.cancel_sweep();
        tokio::time::timeout(WAIT, async {
            while s.hosts.sweep().is_some() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("Cancel did not stop it");
        // The question was withdrawn, and the host is as it was.
        let snapshot = s.hosts.snapshot(&[other]);
        let left = snapshot.iter().find(|h| h.host == other).unwrap();
        assert_eq!(left.state, HostState::NotLooked);
        // Both hosts' keys were asked about: the second never answered.
        assert_eq!(s.client.person.host_keys.lock().unwrap().len(), 2);
        drop(stalled);
    }
}
