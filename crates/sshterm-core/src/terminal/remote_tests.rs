//! A remote shell against a server that can be made to end it any way: the
//! terminal's size from the start and on resize, an exit code, a channel
//! closed without one, a connection dropped, and calls that come for a
//! session that is not (or no longer) open.

use std::time::Duration;

use tokio::sync::mpsc;

use super::super::TerminalManager;
use super::*;
use crate::ssh::test_server::{Client, Script, Seen, TestServer};

const WAIT: Duration = Duration::from_secs(10);

fn collector() -> (TerminalSink, mpsc::UnboundedReceiver<TerminalEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    (
        Arc::new(move |event| {
            let _ = tx.send(event);
        }),
        rx,
    )
}

/// The output until the session ends, and how it ended: the exit code, the
/// error's code, whether it ended without an exit status, and the signal
/// that ended the shell.
async fn until_closed(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) -> (String, Option<u32>, Option<String>, bool, Option<String>) {
    let mut output = String::new();
    tokio::time::timeout(WAIT, async {
        loop {
            match events.recv().await.expect("no Closed event") {
                TerminalEvent::Output(bytes) => output.push_str(&String::from_utf8_lossy(&bytes)),
                TerminalEvent::Note(_)
                | TerminalEvent::Process { .. }
                | TerminalEvent::Journal(_) => {}
                TerminalEvent::Closed {
                    exit_code,
                    error,
                    without_status,
                    signal,
                } => {
                    return (
                        output,
                        exit_code,
                        error.map(|e| e.code),
                        without_status,
                        signal,
                    );
                }
            }
        }
    })
    .await
    .expect("the session did not end")
}

async fn until_seen(server: &TestServer, wanted: Seen) {
    for _ in 0..500 {
        if server.seen().contains(&wanted) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the server never saw {wanted:?}: {:?}", server.seen());
}

struct Shell {
    server: TestServer,
    // Keeps the vault for as long as the session runs.
    _client: Client,
    manager: Arc<TerminalManager>,
    id: TerminalId,
    events: mpsc::UnboundedReceiver<TerminalEvent>,
}

async fn shell(size: TerminalSize) -> Shell {
    let server = TestServer::start(Script::open()).await;
    let client = Client::new();
    let host = client.host(&server, None, None);
    let manager = Arc::new(TerminalManager::default());
    let (sink, events) = collector();
    let id = manager
        .open_ssh(&client.ctx, host, size, sink, false)
        .await
        .unwrap();
    Shell {
        server,
        _client: client,
        manager,
        id,
        events,
    }
}

#[tokio::test]
async fn the_terminal_has_its_size_from_the_start_and_resizes_reach_the_server() {
    let mut shell = shell(TerminalSize {
        cols: 132,
        rows: 43,
    })
    .await;
    until_seen(&shell.server, Seen::Shell).await;
    // The size went with the request for a terminal, before the shell.
    let pty = shell
        .server
        .seen()
        .iter()
        .position(|s| {
            *s == Seen::Pty {
                cols: 132,
                rows: 43,
            }
        })
        .expect("a terminal of the size asked for");
    let started = shell.server.seen().iter().position(|s| *s == Seen::Shell);
    assert!(Some(pty) < started);

    shell
        .manager
        .resize(shell.id, TerminalSize { cols: 80, rows: 24 })
        .unwrap();
    until_seen(&shell.server, Seen::Resize { cols: 80, rows: 24 }).await;

    shell.manager.write(shell.id, b"exit 3\n".to_vec()).unwrap();
    let (_, exit_code, error, without_status, _) = until_closed(&mut shell.events).await;
    assert_eq!((exit_code, error, without_status), (Some(3), None, false));
    assert_eq!(shell.manager.count(), 0);
}

#[tokio::test]
async fn a_dropped_connection_ends_the_session_and_says_so() {
    let mut shell = shell(TerminalSize { cols: 80, rows: 24 }).await;
    until_seen(&shell.server, Seen::Shell).await;

    shell.server.cut();
    let (_, exit_code, error, without_status, _) = until_closed(&mut shell.events).await;
    assert_eq!(exit_code, None);
    assert_eq!(error.as_deref(), Some("terminalConnectionLost"));
    // Lost, not ended: the app tries again.
    assert!(!without_status);
    // The session is gone: what comes for it now finds nothing.
    assert_eq!(shell.manager.count(), 0);
    assert!(
        shell
            .manager
            .resize(shell.id, TerminalSize { cols: 1, rows: 1 })
            .is_err()
    );
}

#[tokio::test]
async fn a_session_the_server_closes_without_an_exit_code_ended_and_nothing_was_lost() {
    let mut shell = shell(TerminalSize { cols: 80, rows: 24 }).await;
    until_seen(&shell.server, Seen::Shell).await;

    // The server closes the channel and says nothing of how the shell
    // ended; the connection stays up.
    shell.manager.write(shell.id, b"drop\n".to_vec()).unwrap();
    let (_, exit_code, error, without_status, _) = until_closed(&mut shell.events).await;
    assert_eq!((exit_code, error), (None, None));
    assert!(without_status);
    assert_eq!(shell.manager.count(), 0);
}

#[tokio::test]
async fn a_shell_ended_by_a_signal_says_which_and_nothing_was_lost() {
    let mut shell = shell(TerminalSize { cols: 80, rows: 24 }).await;
    until_seen(&shell.server, Seen::Shell).await;

    shell
        .manager
        .write(shell.id, b"signal KILL\n".to_vec())
        .unwrap();
    let (_, exit_code, error, without_status, signal) = until_closed(&mut shell.events).await;
    assert_eq!((exit_code, error), (None, None));
    assert!(without_status);
    assert_eq!(signal.as_deref(), Some("KILL"));
}

#[tokio::test]
async fn a_server_going_down_that_closes_the_session_first_lost_the_connection() {
    // As a server being shut down may: the channel closes, and the server
    // stops listening before the socket goes. A ping goes unanswered.
    let mut shell = shell(TerminalSize { cols: 80, rows: 24 }).await;
    until_seen(&shell.server, Seen::Shell).await;

    shell.manager.write(shell.id, b"hang\n".to_vec()).unwrap();
    let started = tokio::time::Instant::now();
    let (_, exit_code, error, without_status, signal) = until_closed(&mut shell.events).await;
    assert_eq!(
        (exit_code, error.as_deref(), without_status, signal),
        (None, Some("terminalConnectionLost"), false, None)
    );
    // It was given the time to answer.
    assert!(started.elapsed() >= STILL_THERE_WITHIN);
}

#[tokio::test]
async fn closing_the_session_is_no_error() {
    let mut shell = shell(TerminalSize { cols: 80, rows: 24 }).await;
    until_seen(&shell.server, Seen::Shell).await;

    shell.manager.close(shell.id);
    let (_, exit_code, error, without_status, _) = until_closed(&mut shell.events).await;
    assert_eq!((exit_code, error, without_status), (None, None, false));
    assert_eq!(shell.manager.count(), 0);
    // Closed twice is still closed.
    shell.manager.close(shell.id);
}

#[test]
fn input_and_resizes_for_a_session_not_open_are_refused_by_name() {
    // A resize that comes before the session is open (the terminal laid out
    // before the connection is up) has no session to go to: it is refused,
    // not kept, and the session starts with the size it is opened with.
    let manager = TerminalManager::default();
    let id = TerminalId::new_v4();
    for result in [
        manager.resize(id, TerminalSize { cols: 80, rows: 24 }),
        manager.write(id, b"ls\n".to_vec()),
    ] {
        let error = result.unwrap_err();
        assert!(
            matches!(error, crate::Error::NotFound("terminal session")),
            "{error:?}"
        );
        assert_eq!(error.describe().code, "notFound.terminalSession");
    }
    manager.close(id);
}
