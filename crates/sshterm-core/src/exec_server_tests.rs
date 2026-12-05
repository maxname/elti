//! One command without a terminal, against a server that can write any
//! amount, never answer, or drop the connection mid-command.

use std::time::{Duration, Instant};

use super::*;
use crate::ssh::test_server::{Client, Script, TestServer, pattern};

async fn connected() -> (TestServer, Client, SshClient) {
    let server = TestServer::start(Script::open()).await;
    let client = Client::new();
    let host = client.host(&server, None, None);
    let ssh = SshClient::connect(&client.ctx, host).await.unwrap();
    (server, client, ssh)
}

/// Runs `command`; returns how it ended and what came on stdout and stderr.
async fn run_collecting(
    ssh: &SshClient,
    command: &str,
    limit: Option<Duration>,
) -> (Result<ExecStatus>, Vec<u8>, Vec<u8>) {
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let status = run(ssh, command, limit, |stream, bytes| match stream {
        Stream::Stdout => stdout.extend_from_slice(bytes),
        Stream::Stderr => stderr.extend_from_slice(bytes),
    })
    .await;
    (status, stdout, stderr)
}

#[tokio::test]
async fn megabytes_of_output_arrive_whole_and_in_order() {
    let (_server, _client, ssh) = connected().await;
    // Many times the channel's window: what is read is let through again.
    const LEN: usize = 6 * 1024 * 1024 + 13;
    let (status, stdout, stderr) = run_collecting(
        &ssh,
        &format!("output {LEN}"),
        Some(Duration::from_secs(60)),
    )
    .await;
    let status = status.unwrap();
    assert_eq!(status.exit_code, Some(0));
    assert!(!status.timed_out);
    assert_eq!(stdout.len(), LEN);
    assert!(stdout == pattern(0, LEN), "a byte out of place");
    assert_eq!(stderr, b"done on stderr\n");
}

#[tokio::test]
async fn no_output_at_all_is_an_empty_result() {
    let (_server, _client, ssh) = connected().await;
    let (status, stdout, stderr) = run_collecting(&ssh, "true", None).await;
    assert_eq!(status.unwrap().exit_code, Some(0));
    assert!(stdout.is_empty() && stderr.is_empty());
}

#[tokio::test]
async fn a_command_that_never_ends_is_cut_off_at_its_limit() {
    let (_server, _client, ssh) = connected().await;
    let started = Instant::now();
    let (status, _, _) = run_collecting(&ssh, "silent", Some(Duration::from_millis(300))).await;
    let status = status.unwrap();
    assert!(status.timed_out);
    assert_eq!((status.exit_code, status.signal), (None, None));
    assert!(started.elapsed() >= Duration::from_millis(300));
    assert!(started.elapsed() < Duration::from_secs(5));

    // Only the channel was given up: the connection runs the next one.
    let (status, _, _) = run_collecting(&ssh, "true", Some(Duration::from_secs(10))).await;
    assert_eq!(status.unwrap().exit_code, Some(0));
}

#[tokio::test]
async fn a_connection_dropped_mid_command_is_said_so() {
    let (_server, _client, ssh) = connected().await;
    let (status, _, _) = run_collecting(&ssh, "cut", Some(Duration::from_secs(10))).await;
    let error = status.unwrap_err();
    assert_eq!(error.describe().code, "commandConnectionLost", "{error:?}");
}
