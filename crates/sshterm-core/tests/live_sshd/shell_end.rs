//! How a shell on a real OpenSSH server ends, as the session reports it: a
//! shell killed by a signal has no exit status, and the connection is still
//! there, so the session ended without saying how. Nothing was lost.

use super::*;

/// How the session ended: the exit code, the error's code, whether it ended
/// without an exit status, and the signal that ended the shell.
async fn ending(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) -> (Option<u32>, Option<String>, bool, Option<String>) {
    timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed {
                    exit_code,
                    error,
                    without_status,
                    signal,
                }) => return (exit_code, error.map(|e| e.code), without_status, signal),
                Some(
                    TerminalEvent::Output(_)
                    | TerminalEvent::Note(_)
                    | TerminalEvent::Process { .. }
                    | TerminalEvent::Journal(_),
                ) => {}
                None => panic!("terminal vanished without a Closed event"),
            }
        }
    })
    .await
    .expect("terminal did not close")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_killed_by_a_signal_ended_without_an_exit_code_not_lost() {
    let Some(env) = Env::start().await else {
        return;
    };
    let ctx = env.core.ssh();
    let terminals = &env.core.terminals;

    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals
        .write(id, b"echo ready-$((1+1))\n".to_vec())
        .unwrap();
    expect_output(&mut events, "ready-2").await;

    // sshd reports the signal (exit-signal), never an exit status.
    terminals.write(id, b"kill -KILL $$\n".to_vec()).unwrap();
    assert_eq!(
        ending(&mut events).await,
        (None, None, true, Some("KILL".to_owned()))
    );

    // An exit with a code is still an exit with a code.
    let (sink, mut events) = collector();
    let id = terminals
        .open_ssh(&ctx, env.host, SIZE, sink, false)
        .await
        .unwrap();
    terminals.write(id, b"exit 4\n".to_vec()).unwrap();
    assert_eq!(ending(&mut events).await, (Some(4), None, false, None));
}
