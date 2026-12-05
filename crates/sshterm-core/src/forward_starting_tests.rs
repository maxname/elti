//! Stopping a rule while it is starting: a host key question nobody answers
//! keeps it starting, and Stop (or quitting) must still end it.

use std::sync::atomic::Ordering;
use std::time::Duration;

use super::*;
use crate::interaction::HostKeyDecision;
use crate::model::ForwardInput;
use crate::ssh::test_server::{Client, Script, TestServer};

type Seen = Arc<Mutex<Vec<ForwardStatus>>>;

fn manager() -> (Arc<ForwardManager>, Seen) {
    let seen: Seen = Arc::default();
    let sink = seen.clone();
    let manager = Arc::new(ForwardManager::new(Arc::new(move |_, status| {
        sink.lock().unwrap().push(status);
    })));
    (manager, seen)
}

/// A local forward through `server`, on a port the test holds itself for
/// as long as the returned listener lives: no other test is handed it, and
/// a start that gets as far as listening finds it taken.
fn rule(client: &Client, server: &TestServer) -> (Id, std::net::TcpListener) {
    let host = client.host(server, None, None);
    let held = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = held.local_addr().unwrap().port();
    let id = client
        .vault()
        .save_forward(ForwardInput {
            id: None,
            label: "db".into(),
            host_id: host,
            kind: ForwardKind::Local,
            kubernetes: None,
            bind_address: "127.0.0.1".into(),
            bind_port: port,
            dest_host: "127.0.0.1".into(),
            dest_port: 5432,
            start_on_launch: false,
        })
        .unwrap()
        .id;
    (id, held)
}

/// A server that lets anyone in, and someone who never answers whether to
/// trust its key.
async fn stalled() -> (TestServer, Client) {
    let server = TestServer::start(Script::open()).await;
    let client = Client::new();
    client.person.stall.store(true, Ordering::SeqCst);
    (server, client)
}

async fn until_asked(client: &Client) {
    for _ in 0..500 {
        if !client.person.host_keys.lock().unwrap().is_empty() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the host key was never asked about");
}

fn state(manager: &ForwardManager, id: Id) -> Option<ForwardStatus> {
    manager.statuses().remove(&id)
}

#[tokio::test]
async fn stop_ends_a_rule_that_is_still_starting() {
    let (server, client) = stalled().await;
    let (id, _port) = rule(&client, &server);
    let (manager, seen) = manager();

    let starting = tokio::spawn({
        let manager = manager.clone();
        let ctx = client.ctx.clone();
        async move { manager.start(&ctx, id).await }
    });
    until_asked(&client).await;
    assert_eq!(state(&manager, id), Some(ForwardStatus::Starting));

    manager.stop(id);
    let result = tokio::time::timeout(Duration::from_secs(5), starting)
        .await
        .expect("the start did not end")
        .unwrap();
    assert!(result.is_ok(), "stopping is not a failure: {result:?}");
    assert_eq!(state(&manager, id), Some(ForwardStatus::Stopped));
    assert_eq!(
        *seen.lock().unwrap(),
        [ForwardStatus::Starting, ForwardStatus::Stopped]
    );
    // Nothing was trusted on the way out.
    assert!(
        client
            .vault()
            .known_hosts_for("127.0.0.1", server.port)
            .is_empty()
    );

    // It starts again as usual once someone answers: on past the question
    // this time, as far as the port (which the test holds, so it is taken).
    client.person.stall.store(false, Ordering::SeqCst);
    *client.person.host_key.lock().unwrap() = HostKeyDecision::Trust;
    let error = manager.start(&client.ctx, id).await.unwrap_err();
    assert!(error.describe().code.starts_with("portInUse"), "{error:?}");
    assert!(matches!(
        state(&manager, id),
        Some(ForwardStatus::Failed { .. })
    ));
    assert_eq!(client.person.host_keys.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn quitting_stops_rules_that_are_starting_too() {
    let (server, client) = stalled().await;
    let (id, _port) = rule(&client, &server);
    let (manager, _) = manager();

    let starting = tokio::spawn({
        let manager = manager.clone();
        let ctx = client.ctx.clone();
        async move { manager.start(&ctx, id).await }
    });
    until_asked(&client).await;

    manager.stop_all();
    tokio::time::timeout(Duration::from_secs(5), starting)
        .await
        .expect("the start did not end")
        .unwrap()
        .unwrap();
    assert!(manager.wait_stopped(Duration::from_secs(1)).await);
    assert_eq!(state(&manager, id), Some(ForwardStatus::Stopped));
}

#[tokio::test]
async fn a_second_start_while_starting_changes_nothing() {
    let (server, client) = stalled().await;
    let (id, _port) = rule(&client, &server);
    let (manager, seen) = manager();

    let starting = tokio::spawn({
        let manager = manager.clone();
        let ctx = client.ctx.clone();
        async move { manager.start(&ctx, id).await }
    });
    until_asked(&client).await;

    // Start pressed again (or the palette's toggle): the same attempt goes
    // on, and Stop still reaches it.
    manager.start(&client.ctx, id).await.unwrap();
    assert_eq!(client.person.host_keys.lock().unwrap().len(), 1);
    manager.stop(id);
    tokio::time::timeout(Duration::from_secs(5), starting)
        .await
        .expect("the start did not end")
        .unwrap()
        .unwrap();
    assert_eq!(
        *seen.lock().unwrap(),
        [ForwardStatus::Starting, ForwardStatus::Stopped]
    );
}
