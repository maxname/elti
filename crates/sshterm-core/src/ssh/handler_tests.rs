//! The host key check: Connect Once, a host known under another kind of
//! key, and a host that proves itself with a certificate.

use russh::client::Handler as _;
use russh::keys::{Algorithm, PrivateKey};

use super::*;
use crate::ssh::test_server::{Client, Script, TestServer, certificate, fingerprint};

const HOST: &str = "127.0.0.1";
const PORT: u16 = 2222;

fn handler(client: &Client) -> ClientHandler {
    ClientHandler {
        host: HOST.into(),
        port: PORT,
        label: "test".into(),
        vault: client.ctx.vault.clone(),
        interaction: client.ctx.interaction.clone(),
        forwards: RemoteForwards::default(),
        new_host_key: NewHostKey::Ask,
        agent: AgentGate::default(),
        server: Default::default(),
    }
}

fn new_key() -> PrivateKey {
    PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()
}

async fn check(client: &Client, offered: impl Into<PublicKeyOrCertificate>) -> Result<bool, Error> {
    handler(client).check_server_key(&offered.into()).await
}

fn decide(client: &Client, decision: HostKeyDecision) {
    *client.person.host_key.lock().unwrap() = decision;
}

fn questions(client: &Client) -> Vec<HostKeyRequest> {
    client.person.host_keys.lock().unwrap().clone()
}

fn saved(client: &Client) -> Vec<(String, String)> {
    client
        .vault()
        .known_hosts_for(HOST, PORT)
        .into_iter()
        .map(|k| (k.algorithm, k.fingerprint))
        .collect()
}

#[tokio::test]
async fn connect_once_lets_in_and_writes_nothing_down() {
    let client = Client::new();
    let key = new_key().public_key().clone();
    decide(&client, HostKeyDecision::Once);

    assert!(check(&client, key.clone()).await.unwrap());
    assert!(saved(&client).is_empty());

    // So the next connection asks again, about the same key.
    assert!(check(&client, key.clone()).await.unwrap());
    let asked = questions(&client);
    assert_eq!(asked.len(), 2);
    assert!(asked.iter().all(|q| q.fingerprint == fingerprint(&key)));
    assert!(asked.iter().all(|q| !q.known_with_other_key));
}

#[tokio::test]
async fn a_trusted_key_is_saved_and_a_rejected_one_is_not() {
    let client = Client::new();
    let key = new_key().public_key().clone();

    decide(&client, HostKeyDecision::Reject);
    let result = check(&client, key.clone()).await;
    assert!(
        matches!(&result, Err(Error::HostKeyRejected { host, port }) if host == HOST && *port == PORT),
        "{result:?}"
    );
    assert!(saved(&client).is_empty());

    decide(&client, HostKeyDecision::Trust);
    assert!(check(&client, key.clone()).await.unwrap());
    assert_eq!(saved(&client), [("ssh-ed25519".into(), fingerprint(&key))]);
    let entry = &client.vault().known_hosts_for(HOST, PORT)[0];
    assert_eq!(entry.public_key, key.to_openssh().unwrap());

    // Known now: passes without a question.
    assert!(check(&client, key).await.unwrap());
    assert_eq!(questions(&client).len(), 2);
}

#[tokio::test]
async fn a_host_known_by_another_kind_of_key_says_so() {
    let client = Client::new();
    // What OpenSSH saved for the host: an RSA key.
    client
        .vault()
        .add_known_host(
            HOST,
            PORT,
            "ssh-rsa".into(),
            "SHA256:rsa".into(),
            String::new(),
        )
        .unwrap();
    // The same address on another port is another host.
    client
        .vault()
        .add_known_host(
            HOST,
            PORT + 1,
            "ssh-ed25519".into(),
            "SHA256:x".into(),
            String::new(),
        )
        .unwrap();

    let key = new_key().public_key().clone();
    assert!(check(&client, key.clone()).await.unwrap());
    let asked = questions(&client);
    assert_eq!(asked.len(), 1);
    assert!(asked[0].known_with_other_key);
    assert_eq!(asked[0].algorithm, "ssh-ed25519");
    // It is a new key, not a changed one: nothing about a change was asked,
    // and both are kept.
    assert!(client.person.changes.lock().unwrap().is_empty());
    assert_eq!(
        saved(&client),
        [
            ("ssh-rsa".into(), "SHA256:rsa".into()),
            ("ssh-ed25519".into(), fingerprint(&key)),
        ]
    );
}

#[tokio::test]
async fn a_certificate_is_pinned_by_the_key_it_certifies() {
    let client = Client::new();
    let host_key = new_key().public_key().clone();
    let ca = new_key();

    assert!(check(&client, certificate(&host_key, &ca)).await.unwrap());
    // Asked about, and saved as, the key itself: no authority is trusted.
    let asked = questions(&client);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].fingerprint, fingerprint(&host_key));
    assert_eq!(asked[0].algorithm, "ssh-ed25519");
    assert_eq!(
        saved(&client),
        [("ssh-ed25519".into(), fingerprint(&host_key))]
    );

    // The bare key, or the key under a certificate from anyone, is the
    // same host.
    assert!(check(&client, host_key.clone()).await.unwrap());
    assert!(
        check(&client, certificate(&host_key, &new_key()))
            .await
            .unwrap()
    );
    assert_eq!(questions(&client).len(), 1);

    // A certificate from the same authority for another key is a changed
    // key, whatever signed it.
    let other = new_key().public_key().clone();
    let result = check(&client, certificate(&other, &ca)).await;
    assert!(
        matches!(result, Err(Error::HostKeyChanged { .. })),
        "{result:?}"
    );
    let changes = client.person.changes.lock().unwrap().clone();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].saved_fingerprint, fingerprint(&host_key));
    assert_eq!(changes[0].offered_fingerprint, fingerprint(&other));
}

#[tokio::test]
async fn a_server_that_proves_itself_with_a_certificate_is_known_by_its_key() {
    // Elti does not ask servers for certificates; a client that does gets
    // one from this server, and the check pins the key inside it.
    let ca = new_key();
    let server = TestServer::start_with(Script::open(), Some(&ca)).await;
    let client = Client::new();

    let preferred = russh::Preferred {
        host_key_certificates: std::borrow::Cow::Owned(vec![Algorithm::Ed25519]),
        ..Default::default()
    };
    let config = Arc::new(client::Config {
        preferred,
        ..Default::default()
    });
    let mut asking = handler(&client);
    asking.port = server.port;
    let socket = TcpStream::connect((HOST, server.port)).await.unwrap();
    let _handle = client::connect_stream(config, socket, asking)
        .await
        .unwrap();

    // Elti's own connection then finds the bare key known.
    let mut plain = handler(&client);
    plain.port = server.port;
    let socket = TcpStream::connect((HOST, server.port)).await.unwrap();
    let _handle = client::connect_stream(Arc::new(client::Config::default()), socket, plain)
        .await
        .unwrap();

    let asked = questions(&client);
    assert_eq!(asked.len(), 1, "{asked:?}");
    assert_eq!(asked[0].fingerprint, fingerprint(&server.host_key));
}
