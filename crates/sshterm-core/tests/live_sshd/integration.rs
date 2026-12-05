//! What a terminal tells the tab it is shown in: on a real OpenSSH server
//! the user's bash starts with Elti's hooks and says which folder it is in
//! and the Git branch there; on this computer the terminal names the
//! program in its foreground.

use super::*;

/// Output until `done` says it has what it wants, or the wait runs out.
async fn output_until(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
    done: impl Fn(&str) -> bool,
) -> String {
    let mut seen = String::new();
    let _ = timeout(WAIT, async {
        while let Some(event) = events.recv().await {
            match event {
                TerminalEvent::Output(bytes) => {
                    seen.push_str(&String::from_utf8_lossy(&bytes));
                    if done(&seen) {
                        return;
                    }
                }
                TerminalEvent::Closed { .. } => return,
                TerminalEvent::Note(_)
                | TerminalEvent::Process { .. }
                | TerminalEvent::Journal(_) => {}
            }
        }
    })
    .await;
    seen
}

/// A folder with a repository on `branch` in it, made without git.
fn repository(branch: &str) -> PathBuf {
    let repo = std::env::temp_dir().join(format!("elti tab {}", Id::new_v4()));
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::fs::create_dir_all(repo.join("src")).unwrap();
    std::fs::write(
        repo.join(".git/HEAD"),
        format!("ref: refs/heads/{branch}\n"),
    )
    .unwrap();
    repo
}

fn base64(text: &str) -> String {
    data_encoding::BASE64.encode(text.as_bytes())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_with_the_hooks_tells_its_folder_and_branch() {
    let Some(env) = Env::start().await else {
        return;
    };
    let repo = repository("feature/tab-title");
    let src = repo.join("src");
    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, true)
        .await
        .unwrap();
    // The first prompt: a mark, and the folder it is in.
    let first = output_until(&mut events, |seen| seen.contains("\x1b]133;A\x07")).await;
    assert!(
        first.contains("\x1b]7;file://"),
        "no folder at the first prompt: {first:?}"
    );

    // `cd` into a folder of the repository (a name with spaces), then a command.
    let cd = format!("cd '{}'\n", src.display());
    env.core.terminals.write(id, cd.into_bytes()).unwrap();
    let path = src.display().to_string().replace('%', "%25");
    let branch = format!(
        "\x1b]1337;SetUserVar=gitBranch={}\x07",
        base64("feature/tab-title")
    );
    let seen = output_until(&mut events, |seen| {
        seen.contains(&format!("{path}\x07")) && seen.contains(&branch)
    })
    .await;
    assert!(
        seen.contains(&format!("{path}\x07")),
        "no OSC 7 for {path}: {seen:?}"
    );
    assert!(seen.contains(&branch), "no branch: {seen:?}");
    // The command as bash runs it: `cd` may be a function of the user's.
    assert!(
        seen.contains("\x1b]133;C;elti=") && seen.contains(";cmdline_url="),
        "no command line: {seen:?}"
    );
    assert!(
        seen.contains("\x1b]133;D;0;elti="),
        "no end of the command: {seen:?}"
    );

    // A command that fails says so; nothing of the hooks shows as text.
    env.core
        .terminals
        .write(id, b"sh -c 'exit 7'; echo marker-$((6*7))\n".to_vec())
        .unwrap();
    let seen = output_until(&mut events, |seen| {
        seen.contains("marker-42") && seen.contains("133;A")
    })
    .await;
    // bash tells the first command of the line (its DEBUG trap sees one at a time).
    assert!(seen.contains(";cmdline_url=sh -c 'exit 7'"), "{seen:?}");
    for wrong in [
        "__elti",
        "command not found",
        "syntax error",
        "No such file",
    ] {
        assert!(
            !seen.contains(wrong) && !first.contains(wrong),
            "{wrong:?} in {first:?}{seen:?}"
        );
    }

    // Out of the repository, the branch is gone.
    env.core.terminals.write(id, b"cd /\n".to_vec()).unwrap();
    let gone = "\x1b]1337;SetUserVar=gitBranch=\x07";
    let seen = output_until(&mut events, |seen| seen.contains(gone)).await;
    assert!(seen.contains(gone), "{seen:?}");

    env.core.terminals.write(id, b"exit 4\n".to_vec()).unwrap();
    assert_eq!(expect_closed(&mut events).await, (Some(4), None));
    let _ = std::fs::remove_dir_all(repo);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_setting_or_for_a_host_that_turned_it_off_the_shell_is_plain() {
    let Some(env) = Env::start().await else {
        return;
    };
    // Turned off in the settings.
    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, false)
        .await
        .unwrap();
    env.core
        .terminals
        .write(id, b"echo plain-$((40+2))\n".to_vec())
        .unwrap();
    let seen = output_until(&mut events, |seen| seen.contains("plain-42")).await;
    assert!(
        seen.contains("plain-42") && !seen.contains("133;"),
        "{seen:?}"
    );
    env.core.terminals.close(id);

    // Turned off for the host.
    let saved = env.core.vault.host(env.host).unwrap();
    env.core
        .vault
        .save_host(HostInput {
            id: Some(saved.id),
            label: saved.label,
            address: saved.address,
            port: saved.port,
            username: saved.username,
            password: SecretChange::Keep,
            key_id: saved.key_id,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: Some(false),
            journal: None,
            persistent_session: None,
            monitor_off: None,
            transport: None,
        })
        .unwrap();
    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, true)
        .await
        .unwrap();
    env.core
        .terminals
        .write(id, b"echo plain-$((40+3))\n".to_vec())
        .unwrap();
    let seen = output_until(&mut events, |seen| seen.contains("plain-43")).await;
    assert!(
        seen.contains("plain-43") && !seen.contains("133;"),
        "{seen:?}"
    );
    env.core.terminals.close(id);
}

/// A server that runs a command of its own for every session
/// (`ForceCommand`), one that notes each run in a file: `then` is what it
/// does after that.
async fn forced(env: &mut Env, then: &str) -> PathBuf {
    let runs = env.dir.join("runs");
    let script = env.dir.join("forced.sh");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\necho run >> '{}'\necho forced-ran\n{then}\n",
            runs.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    env.restart_with(&format!("ForceCommand {}\n", script.display()))
        .await;
    runs
}

fn runs(file: &Path) -> usize {
    std::fs::read_to_string(file)
        .unwrap_or_default()
        .lines()
        .count()
}

/// With shell integration on, a server's forced command runs once for a
/// session, as for the plain shell: Elti runs nothing else there, neither
/// to learn the shell nor to look at the host's containers.
#[tokio::test(flavor = "multi_thread")]
async fn a_forced_command_runs_once_for_a_session() {
    let Some(mut env) = Env::start().await else {
        return;
    };
    // A wrapper that hands the session to a shell of its choosing.
    let file = forced(&mut env, "exec /bin/sh -i").await;
    let (sink, mut events) = collector();
    let id = env
        .core
        .terminals
        .open_ssh(&env.core.ssh(), env.host, SIZE, sink, true)
        .await
        .unwrap();
    let seen = output_until(&mut events, |seen| seen.contains("forced-ran")).await;
    assert!(seen.contains("forced-ran"), "{seen:?}");
    env.core
        .terminals
        .write(id, b"echo still-$((40+2))\n".to_vec())
        .unwrap();
    let seen = output_until(&mut events, |seen| seen.contains("still-42")).await;
    assert!(seen.contains("still-42"), "{seen:?}");
    // Long enough for anything Elti does when a session opens; and the
    // host's monitor, which samples over the session's connection, does
    // not use this one.
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(env.core.monitor_host(env.host).await.is_none());
    assert_eq!(runs(&file), 1, "the forced command ran more than once");
    env.core.terminals.write(id, b"exit\n".to_vec()).unwrap();
    expect_closed(&mut events).await;
    assert_eq!(runs(&file), 1);
}

/// A forced command that does its work and ends: run once, and the next
/// session to the host is the plain one, which runs it once again (one
/// run for each session).
#[tokio::test(flavor = "multi_thread")]
async fn a_forced_command_that_ends_runs_once_and_the_host_goes_plain() {
    let Some(mut env) = Env::start().await else {
        return;
    };
    let file = forced(&mut env, "exit 0").await;
    for session in 1..=2 {
        let (sink, mut events) = collector();
        env.core
            .terminals
            .open_ssh(&env.core.ssh(), env.host, SIZE, sink, true)
            .await
            .unwrap();
        let seen = output_until(&mut events, |_| false).await;
        assert!(seen.contains("forced-ran"), "{seen:?}");
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(runs(&file), session, "session {session}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_local_terminal_names_the_program_in_its_foreground() {
    let (core, data_dir) = local_core();
    let folder = std::env::temp_dir().canonicalize().unwrap();
    let (sink, mut events) = collector();
    let id = core
        .terminals
        .open_local(SIZE, Some(folder.clone()), sink)
        .unwrap();
    // What it says, until `want` (or the wait runs out).
    let mut until = async |want: Option<&str>| {
        timeout(WAIT, async {
            while let Some(event) = events.recv().await {
                if let TerminalEvent::Process { program, cwd } = event
                    && program.as_deref() == want
                {
                    return cwd;
                }
            }
            None
        })
        .await
        .unwrap_or_else(|_| panic!("never saw {want:?}"))
    };
    assert_eq!(
        until(None).await.as_deref(),
        Some(folder.as_path()),
        "the shell's folder"
    );
    core.terminals.write(id, b"sleep 30\n".to_vec()).unwrap();
    until(Some("sleep")).await;
    core.terminals.write(id, b"\x03".to_vec()).unwrap();
    until(None).await;
    core.terminals.write(id, b"exit\n".to_vec()).unwrap();
    let _ = std::fs::remove_dir_all(data_dir);
}
