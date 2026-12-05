//! The command journal (Host › Journal) against a real OpenSSH server and
//! the user's bash with Elti's hooks: each command with when it started and
//! ended, its exit code and folder; nothing typed while echo was off; marks
//! printed by a program not taken for commands; beside the recording when
//! the session is recorded.

use sshterm_core::journal::{self, Entry};

use super::*;

/// A host like the test's own, with the journal on or off.
fn journal_host(env: &Env, label: &str, on: Option<bool>) -> Id {
    let target = env.core.vault.host(env.host).unwrap();
    env.core
        .vault
        .save_host(HostInput {
            id: None,
            label: label.into(),
            address: "127.0.0.1".into(),
            port: env.port,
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
            shell_integration: None,
            journal: on,
            persistent_session: None,
            agent_socket: None,
            monitor_off: None,
            transport: None,
        })
        .unwrap()
        .id
}

/// What a session said until `done` holds for the journal's entries (the
/// latest of each), or the wait runs out: its output, and the entries.
async fn until(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
    seen: &mut (String, Vec<Entry>),
    done: impl Fn(&str, &[Entry]) -> bool,
) {
    let _ = timeout(WAIT, async {
        while !done(&seen.0, &seen.1) {
            match events.recv().await {
                Some(TerminalEvent::Output(bytes)) => {
                    seen.0.push_str(&String::from_utf8_lossy(&bytes))
                }
                Some(TerminalEvent::Journal(entry)) => {
                    match seen.1.iter_mut().find(|e| e.id == entry.id) {
                        Some(old) => *old = entry,
                        None => seen.1.push(entry),
                    }
                }
                Some(TerminalEvent::Closed { .. }) | None => return,
                Some(_) => {}
            }
        }
    })
    .await;
}

fn ended<'a>(entries: &'a [Entry], command: &str) -> Option<&'a Entry> {
    entries
        .iter()
        .find(|e| e.command == command && e.ended_at.is_some())
}

#[tokio::test(flavor = "multi_thread")]
async fn the_journal_keeps_each_command_and_nothing_typed_without_echo() {
    let Some(env) = Env::start().await else {
        return;
    };
    let host = journal_host(&env, "journal", Some(true));
    let (sink, mut events) = collector();
    let terminals = &env.core.terminals;
    let id = terminals
        .open_ssh(&env.core.ssh(), host, SIZE, sink, true)
        .await
        .unwrap();
    let mut seen = (String::new(), Vec::new());
    until(&mut events, &mut seen, |out, _| {
        out.contains("\x1b]133;A\x07")
    })
    .await;
    assert!(
        seen.0.contains("\x1b]133;A\x07"),
        "no prompt with the hooks: {:?}",
        seen.0
    );

    let lines = [
        ("cd /tmp", Some(0)),
        ("sh -c 'exit 3'", Some(3)),
        // The secret goes in with echo off: bash reads it, no hook sees it.
        // One simple command a line: where history leaves a line out
        // (erasedups, ignorespace), bash's hook has only the first of a line.
        ("read -rs secret", Some(0)),
        ("echo \"got ${#secret}\"", Some(0)),
        // A program printing the marks, without the session's token.
        (
            r"printf '\033]133;D;0\007\033]133;A\007\033]133;C;cmdline_url=forged-command\007'",
            Some(0),
        ),
    ];
    for (line, _) in lines {
        terminals
            .write(id, format!("{line}\n").into_bytes())
            .unwrap();
        if line.starts_with("read") {
            until(&mut events, &mut seen, |_, entries| {
                entries.iter().any(|e| e.command == line)
            })
            .await;
            terminals.write(id, b"hunter2-secret\n".to_vec()).unwrap();
        }
        until(&mut events, &mut seen, |_, entries| {
            ended(entries, line).is_some()
        })
        .await;
    }
    assert!(seen.0.contains("got 14"), "{:?}", seen.0);

    terminals.write(id, b"exit\n".to_vec()).unwrap();
    until(&mut events, &mut seen, |_, entries| {
        ended(entries, "exit").is_some()
    })
    .await;
    let _ = expect_closed(&mut events).await;

    let entries = &seen.1;
    let commands: Vec<_> = entries.iter().map(|e| e.command.as_str()).collect();
    let mut expected: Vec<_> = lines.iter().map(|(line, _)| *line).collect();
    expected.push("exit");
    assert_eq!(commands, expected, "{entries:#?}");
    for (line, code) in lines {
        let entry = ended(entries, line).unwrap();
        assert_eq!(entry.exit_code, code, "{entry:?}");
        assert!(entry.ended_at.unwrap() >= entry.started_at);
        assert_eq!(entry.host, "journal");
    }
    // Where each started: the folder the shell said at the prompt before it.
    assert_ne!(entries[0].folder.as_deref(), Some("/tmp"));
    assert!(
        entries[1..]
            .iter()
            .all(|e| e.folder.as_deref() == Some("/tmp")),
        "{entries:#?}"
    );
    // `exit` ends the session under it: no code.
    assert_eq!(ended(entries, "exit").unwrap().exit_code, None);

    // The file says the same, privately, in Elti's folder for journals.
    let path = PathBuf::from(entries[0].file.clone().expect("no file"));
    assert_eq!(
        path.parent(),
        Some(env.dir.join("data").join("journals").as_path())
    );
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(
        !text.contains("hunter2"),
        "a secret typed without echo is in the journal"
    );
    assert!(!seen.1.iter().any(|e| e.command.contains("hunter2")));
    assert!(!commands.contains(&"forged-command"));
    let read = journal::read(&path).unwrap();
    assert_eq!(&read, entries);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    // Exported as both formats, every command is there.
    let csv = env.dir.join("journal.csv");
    journal::export(entries, &csv).unwrap();
    let csv = std::fs::read_to_string(csv).unwrap();
    assert_eq!(csv.lines().count(), 1 + entries.len(), "{csv}");
    assert!(csv.contains("sh -c 'exit 3'"), "{csv}");
    let json = env.dir.join("journal.json");
    journal::export(entries, &json).unwrap();
    let json: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(json).unwrap()).unwrap();
    assert_eq!(json[1]["exitCode"], 3);
    assert_eq!(json[1]["folder"], "/tmp");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_session_keeps_its_journal_beside_the_recording() {
    let Some(env) = Env::start().await else {
        return;
    };
    let host = journal_host(&env, "recorded", Some(true));
    let folder = env.dir.join("casts");
    std::fs::create_dir(&folder).unwrap();
    let (sink, mut events) = collector();
    let terminals = &env.core.terminals;
    let id = terminals
        .open_ssh_recorded(
            &env.core.ssh(),
            host,
            SIZE,
            sink,
            true,
            Some(folder.clone()),
        )
        .await
        .unwrap();
    let mut seen = (String::new(), Vec::new());
    until(&mut events, &mut seen, |out, _| {
        out.contains("\x1b]133;A\x07")
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let line = "echo journal-$((40+2))";
    terminals
        .write(id, format!("{line}\n").into_bytes())
        .unwrap();
    until(&mut events, &mut seen, |_, entries| {
        ended(entries, line).is_some()
    })
    .await;
    let entry = ended(&seen.1, line).expect("no entry").clone();

    // Beside the recording, by its name; the moment is in the recording.
    let cast = entry.cast.clone().expect("no moment in the recording");
    let cast_path = PathBuf::from(&cast.path);
    let journal_path = PathBuf::from(entry.file.clone().unwrap());
    assert_eq!(journal_path.parent(), Some(folder.as_path()));
    let prefix = journal_path
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_suffix(journal::SUFFIX)
        .unwrap()
        .to_owned();
    assert!(
        cast_path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with(&prefix),
        "{cast_path:?} {prefix}"
    );
    assert!(cast.at > 0.2, "{cast:?}");
    // Read while still being written, the recording has the command's output after the moment.
    let playback =
        serde_json::to_value(sshterm_core::recording::read(&cast_path).unwrap()).unwrap();
    let after: String = playback["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e[0].as_f64().unwrap() >= cast.at - 0.05)
        .map(|e| e[2].as_str().unwrap().to_owned())
        .collect();
    assert!(after.contains("journal-42"), "{after:?}");
    assert!(!env.dir.join("data").join("journals").exists());

    terminals.close(id);
    let _ = expect_closed(&mut events).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_setting_or_the_hooks_there_is_no_journal() {
    let Some(env) = Env::start().await else {
        return;
    };
    let terminals = &env.core.terminals;
    // The host's setting left as it is for a new host: off.
    let off = journal_host(&env, "off", None);
    assert!(!env.core.vault.host(off).unwrap().journal);
    let on = journal_host(&env, "on", Some(true));
    for (host, integrate) in [(off, true), (on, false)] {
        let (sink, mut events) = collector();
        let id = terminals
            .open_ssh(&env.core.ssh(), host, SIZE, sink, integrate)
            .await
            .unwrap();
        terminals
            .write(id, b"true; echo done-$((5*5))\n".to_vec())
            .unwrap();
        let mut seen = (String::new(), Vec::new());
        until(&mut events, &mut seen, |out, _| out.contains("done-25")).await;
        assert!(seen.0.contains("done-25"), "{:?}", seen.0);
        terminals.write(id, b"exit\n".to_vec()).unwrap();
        until(&mut events, &mut seen, |_, _| false).await;
        assert!(seen.1.is_empty(), "{:?}", seen.1);
    }
    assert!(!env.dir.join("data").join("journals").exists());
}
