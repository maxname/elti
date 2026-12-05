//! Persistent sessions (Host › Persistent session) against a real sshd:
//! tmux and screen go on through a dropped TCP connection and come back
//! with what ran in them; Mosh starts its server over SSH and talks to it
//! over UDP; what cannot work is refused with a reason.

use sshterm_core::model::PersistentSession;
use sshterm_core::terminal::persistent;

use super::*;

/// Whether `program` is here (the sshd these tests start runs on this
/// computer, so the host has it too). Without it the test skips and says
/// so, or fails when `ELTI_REQUIRE_SSHD` is set: CI installs tmux, screen
/// and mosh.
fn needs(program: &str) -> bool {
    if persistent::find_local(program, std::env::var_os("PATH")).is_some() {
        return true;
    }
    let required = std::env::var_os("ELTI_REQUIRE_SSHD").is_some_and(|v| !v.is_empty() && v != "0");
    assert!(
        !required,
        "{program} not found, and ELTI_REQUIRE_SSHD says these tests must not be skipped"
    );
    let _ = writeln!(
        std::io::stderr(),
        "skipped: {program} not found; install it, or set ELTI_REQUIRE_SSHD=1 to make this a failure"
    );
    false
}

/// A host like the test's own, at `port`, with its persistent session set.
fn persistent_host(env: &Env, label: &str, port: u16, kind: PersistentSession) -> Id {
    let target = env.core.vault.host(env.host).unwrap();
    env.core
        .vault
        .save_host(HostInput {
            id: None,
            label: label.into(),
            address: "127.0.0.1".into(),
            port,
            username: target.username,
            password: SecretChange::Keep,
            key_id: target.key_id,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            containers_sudo: None,
            persistent_session: Some(kind),
            shell_integration: None,
            journal: None,
            agent_socket: None,
            monitor_off: None,
            transport: None,
        })
        .unwrap()
        .id
}

/// A session name of this test's own: the tests share the user's tmux
/// server and screen folder with whatever else runs.
fn session_name() -> String {
    format!("elti-test-{}", &Uuid::new_v4().simple().to_string()[..8])
}

/// Ends the session `name` when the test does, however it ends.
struct Leftover {
    kind: PersistentSession,
    name: String,
}

impl Drop for Leftover {
    fn drop(&mut self) {
        let (program, args): (&str, Vec<String>) = match self.kind {
            PersistentSession::Tmux => (
                "tmux",
                vec![
                    "kill-session".into(),
                    "-t".into(),
                    format!("={}", self.name),
                ],
            ),
            _ => (
                "screen",
                vec!["-S".into(), self.name.clone(), "-X".into(), "quit".into()],
            ),
        };
        let _ = Command::new(program)
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// The connection drops under a shell attached to tmux or screen: the
/// session goes on on the host, the inspector lists it, and the terminal
/// opened again with the same name comes back to the screen as it was,
/// with the output of what ran while the connection was down.
async fn goes_on_through_a_dropped_connection(kind: PersistentSession, program: &str) {
    let Some(env) = Env::start().await else {
        return;
    };
    if !needs(program) {
        return;
    }
    let relay = Relay::start(env.port).await;
    let host = persistent_host(&env, program, relay.port, kind);
    let name = session_name();
    let _leftover = Leftover {
        kind,
        name: name.clone(),
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;

    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh_session(&ctx, host, SIZE, sink, false, Some(name.clone()), None)
        .await
        .unwrap();
    terminals
        .write(id, b"echo before-$((40+2))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "before-42").await;

    // Still running when the connection goes, and done before it is back.
    terminals
        .write(id, b"sleep 2; echo during-$((50+5))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "sleep 2;").await;
    relay.cut_up_after(1);
    // The next bytes up do not get through: the connection is cut there.
    terminals.write(id, b" ".to_vec()).unwrap();
    let (code, error) = expect_closed(&mut events).await;
    assert_eq!(code, None);
    assert!(
        error.as_deref().is_some_and(|e| e.contains("was lost")),
        "{error:?}"
    );
    relay.heal();

    // On the host it goes on, detached.
    let listed = env.core.persistent_sessions(host).await.unwrap();
    let ours = listed.iter().find(|s| s.name == name);
    assert!(ours.is_some(), "{name} is not among {listed:?}");

    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh_session(&ctx, host, SIZE, sink, false, Some(name.clone()), None)
        .await
        .unwrap();
    expect_output(&mut events, "before-42").await;
    expect_output(&mut events, "during-55").await;
    let listed = env.core.persistent_sessions(host).await.unwrap();
    assert!(
        listed.iter().any(|s| s.name == name && s.attached),
        "{name} is not attached in {listed:?}"
    );

    // Leaving the shell in it ends the session, and the terminal with it.
    terminals.write(id, b"exit\n".to_vec()).unwrap();
    assert_eq!(expect_closed(&mut events).await, (Some(0), None));
    let listed = env.core.persistent_sessions(host).await.unwrap();
    assert!(!listed.iter().any(|s| s.name == name), "{listed:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tmux_session_goes_on_through_a_dropped_connection() {
    goes_on_through_a_dropped_connection(PersistentSession::Tmux, "tmux").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_screen_session_goes_on_through_a_dropped_connection() {
    goes_on_through_a_dropped_connection(PersistentSession::Screen, "screen").await;
}

/// Mosh: the server is started over Elti's SSH connection, then this
/// computer's mosh-client talks to it over UDP. Closing the terminal tells
/// the server to go too.
#[tokio::test(flavor = "multi_thread")]
async fn mosh_starts_its_server_over_ssh_and_talks_to_it_over_udp() {
    let Some(env) = Env::start().await else {
        return;
    };
    if !needs("mosh-client") || !needs("mosh-server") {
        return;
    }
    let host = persistent_host(&env, "mosh", env.port, PersistentSession::Mosh);
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;

    // Recorded from the first byte, as a plain shell would be.
    let casts = env.dir.join("casts");
    std::fs::create_dir(&casts).unwrap();
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh_session(&ctx, host, SIZE, sink, false, None, Some(casts.clone()))
        .await
        .unwrap();
    terminals
        .write(id, b"echo mosh-$((40+2))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "mosh-42").await;
    // Elti's own SSH connection is not kept: Mosh needs it only to start.
    assert!(env.core.terminals.connection(host).is_none());

    terminals.write(id, b"exit\n".to_vec()).unwrap();
    assert_eq!(expect_closed(&mut events).await, (Some(0), None));
    let recorded: String = std::fs::read_dir(&casts)
        .unwrap()
        .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
        .collect();
    assert!(recorded.contains("mosh-42"), "{recorded}");

    // Closed from here, the server is told to go rather than left waiting.
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh_session(&ctx, host, SIZE, sink, false, None, None)
        .await
        .unwrap();
    let saved = env.dir.join("ppid");
    terminals
        .write(
            id,
            format!("echo $PPID > '{}'; echo saved-$((1+1))\n", saved.display()).into_bytes(),
        )
        .unwrap();
    expect_output(&mut events, "saved-2").await;
    let server: u32 = std::fs::read_to_string(&saved)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    terminals.close(id);
    let _ = expect_closed(&mut events).await;
    let gone = timeout(WAIT, async {
        while Path::new(&format!("/proc/{server}")).exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    assert!(
        gone.is_ok(),
        "mosh-server {server} still runs after the close"
    );
}

/// What cannot work is said before anything is started: a name tmux would
/// read as something else, a program the host does not have, Mosh through
/// a jump host, a client this computer does not have.
#[tokio::test(flavor = "multi_thread")]
async fn persistent_sessions_that_cannot_work_say_why() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;
    let code = |result: sshterm_core::error::Result<_>| match result {
        Ok(_) => panic!("it opened"),
        Err(error) => error.describe().code,
    };

    let tmux = persistent_host(&env, "tmux", env.port, PersistentSession::Tmux);
    let (sink, _events) = collector();
    let refused = terminals
        .open_ssh_session(&ctx, tmux, SIZE, sink, false, Some("a.b".into()), None)
        .await;
    assert_eq!(code(refused), "persistentNameInvalid");

    let client = SshClient::connect(&ctx, env.host).await.unwrap();
    let missing = persistent::check_on_host(&client, "elti-no-such-tool").await;
    let missing = missing.unwrap_err().describe();
    assert_eq!(missing.code, "persistentMissingOnHost");
    assert_eq!(missing.args["tool"], "elti-no-such-tool");
    client.disconnect().await;

    let behind = persistent_host(&env, "behind", env.port, PersistentSession::Mosh);
    let mut input = HostInput {
        id: Some(behind),
        label: "behind".into(),
        address: "127.0.0.1".into(),
        port: env.port,
        username: std::env::var("USER").unwrap(),
        password: SecretChange::Keep,
        key_id: env.core.vault.host(env.host).unwrap().key_id,
        group_id: None,
        jump_host_id: Some(env.host),
        tags: vec![],
        color: None,
        agent_access: false,
        forward_agent: None,
        containers_sudo: None,
        persistent_session: None,
        shell_integration: None,
        journal: None,
        agent_socket: None,
        monitor_off: None,
        transport: None,
    };
    env.core.vault.save_host(input.clone()).unwrap();
    let (sink, _events) = collector();
    let refused = terminals
        .open_ssh_session(&ctx, behind, SIZE, sink, false, None, None)
        .await;
    assert_eq!(code(refused), "persistentThroughJump");

    // Left out, the setting stays as it was; Off turns it off.
    assert_eq!(
        env.core.vault.host(behind).unwrap().persistent_session,
        PersistentSession::Mosh
    );
    input.persistent_session = Some(PersistentSession::Off);
    env.core.vault.save_host(input).unwrap();
    assert_eq!(
        env.core.vault.host(behind).unwrap().persistent_session,
        PersistentSession::Off
    );

    if persistent::find_local("et", std::env::var_os("PATH")).is_none() {
        let et = persistent_host(&env, "et", env.port, PersistentSession::EternalTerminal);
        let (sink, _events) = collector();
        let refused = terminals
            .open_ssh_session(&ctx, et, SIZE, sink, false, None, None)
            .await;
        // Said with how to get it on this kind of computer.
        let said = code(refused);
        assert!(said.starts_with("etMissing"), "{said}");
    }

    // Off, Mosh and ET keep no sessions on the host to list.
    assert!(
        env.core
            .persistent_sessions(env.host)
            .await
            .unwrap()
            .is_empty()
    );
}
