//! Signing in against a server that lists the methods it is told to: the
//! order the ways in are tried in, the server's rounds of questions (empty
//! ones among them), a key that is only a first step, refusals and Cancel.

use std::sync::Arc;

use russh::MethodKind;
use russh::client;
use russh::keys::PublicKey;
use tokio::net::TcpStream;

use super::*;
use crate::ssh::handler::{AgentGate, ClientHandler, RemoteForwards};
use crate::ssh::test_server::{Client, Round, Script, Seen, TestServer, fingerprint};

const PUBLICKEY: MethodKind = MethodKind::PublicKey;
const PASSWORD: MethodKind = MethodKind::Password;
const QUESTIONS: MethodKind = MethodKind::KeyboardInteractive;

/// Connects to the host as a session would, and signs in.
async fn sign_in(client: &Client, host_id: Id) -> Result<SignedIn> {
    let host = client.vault().host(host_id).unwrap();
    let handler = ClientHandler {
        host: host.address.clone(),
        port: host.port,
        label: host.label.clone(),
        vault: client.ctx.vault.clone(),
        interaction: client.ctx.interaction.clone(),
        forwards: RemoteForwards::default(),
        new_host_key: client.ctx.settings.new_host_key,
        agent: AgentGate::default(),
        server: Default::default(),
    };
    let socket = TcpStream::connect(("127.0.0.1", host.port)).await?;
    let mut handle =
        client::connect_stream(Arc::new(client::Config::default()), socket, handler).await?;
    authenticate(&mut handle, &host, &client.ctx, true).await
}

/// A key in the vault, and its public half.
fn vault_key(client: &Client, name: &str) -> (Id, PublicKey) {
    let key = client.vault().generate_key(name.into()).unwrap();
    (key.id, PublicKey::from_openssh(&key.public_key).unwrap())
}

fn kinds(client: &Client) -> Vec<(AuthPromptKind, Option<u32>)> {
    client
        .person
        .asked()
        .iter()
        .map(|p| (p.kind, p.tries_left))
        .collect()
}

fn answers(values: &[&str]) -> Seen {
    Seen::Answers(values.iter().map(|v| (*v).to_owned()).collect())
}

fn is_auth(seen: &Seen) -> bool {
    matches!(
        seen,
        Seen::None | Seen::Key(_) | Seen::Password(_) | Seen::Questions | Seen::Answers(_)
    )
}

fn refused(result: Result<SignedIn>) {
    assert!(
        matches!(result, Err(Error::AuthFailed { .. })),
        "expected a refusal, got {result:?}"
    );
}

#[tokio::test]
async fn the_ways_in_come_in_order_key_saved_password_questions_typed_password() {
    let client = Client::new();
    let (key_id, key) = vault_key(&client, "laptop");
    let server = TestServer::start(Script {
        methods: vec![PUBLICKEY, PASSWORD, QUESTIONS],
        password: Some("typed".into()),
        rounds: vec![Round::asking(&[("Code: ", false)])],
        answers: vec!["right code".into()],
        // One wrong answer and the server is done with questions.
        answers_allowed: 1,
        ..Script::default()
    })
    .await;
    let host = client.host(&server, Some(key_id), Some("saved"));
    client.person.answering(&[&["wrong code"], &["typed"]]);

    assert_eq!(sign_in(&client, host).await.unwrap(), SignedIn::Password);
    assert_eq!(
        server.seen_where(is_auth),
        [
            Seen::None,
            Seen::Key(fingerprint(&key)),
            Seen::Password("saved".into()),
            Seen::Questions,
            answers(&["wrong code"]),
            Seen::Password("typed".into()),
        ]
    );
    // The saved password was turned down: the question says so from the
    // start, with all three tries still to go.
    assert_eq!(
        kinds(&client),
        [
            (AuthPromptKind::Server, Some(3)),
            (AuthPromptKind::PasswordAgain, Some(3)),
        ]
    );
    // Two questions, each closed once it was over.
    let asked = client.person.asked();
    assert_ne!(asked[0].question, asked[1].question);
    assert_eq!(
        *client.person.closed.lock().unwrap(),
        [asked[0].question, asked[1].question]
    );
}

#[tokio::test]
async fn the_key_saved_for_the_host_is_enough_and_nothing_else_is_tried() {
    let client = Client::new();
    let (key_id, key) = vault_key(&client, "laptop");
    let server = TestServer::start(Script {
        methods: vec![PUBLICKEY, PASSWORD, QUESTIONS],
        key: Some(key.clone()),
        ..Script::default()
    })
    .await;
    let host = client.host(&server, Some(key_id), Some("saved"));

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Key {
            name: "laptop".into()
        }
    );
    assert_eq!(
        server.seen_where(is_auth),
        [Seen::None, Seen::Key(fingerprint(&key))]
    );
    assert!(client.person.asked().is_empty());
}

#[tokio::test]
async fn a_saved_password_signs_in_without_a_question() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![PASSWORD, QUESTIONS],
        password: Some("saved".into()),
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, Some("saved"));

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::SavedPassword
    );
    assert!(client.person.asked().is_empty());
    assert!(client.person.closed.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_key_or_password_the_server_does_not_take_is_never_sent() {
    let client = Client::new();
    let (key_id, _) = vault_key(&client, "laptop");
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS],
        rounds: vec![Round::asking(&[("Code: ", false)])],
        answers: vec!["42".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, Some(key_id), Some("saved"));
    client.person.answering(&[&["42"]]);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers { after_key: None }
    );
    assert_eq!(
        server.seen_where(is_auth),
        [Seen::None, Seen::Questions, answers(&["42"])]
    );
}

#[tokio::test]
async fn rounds_without_questions_are_answered_with_nothing_and_never_shown() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS],
        rounds: vec![
            Round::empty(),
            Round {
                name: "Two-step sign-in".into(),
                instructions: "Your name, then the code from the app.".into(),
                prompts: vec![("Name: ".into(), true), ("Code: ".into(), false)],
            },
            Round::empty(),
        ],
        answers: vec!["me".into(), "42".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);
    client.person.answering(&[&["me", "42"]]);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers { after_key: None }
    );
    assert_eq!(
        server.seen_where(is_auth),
        [
            Seen::None,
            Seen::Questions,
            answers(&[]),
            answers(&["me", "42"]),
            answers(&[]),
        ]
    );
    // One question for the one round with something to ask.
    let asked = client.person.asked();
    assert_eq!(asked.len(), 1);
    let question = &asked[0];
    assert_eq!(question.kind, AuthPromptKind::Server);
    assert_eq!(question.title, "Two-step sign-in");
    assert_eq!(
        question.instructions,
        "Your name, then the code from the app."
    );
    let fields: Vec<_> = question
        .fields
        .iter()
        .map(|f| (f.label.as_str(), f.secret))
        .collect();
    assert_eq!(fields, [("Name:", false), ("Code:", true)]);
    assert_eq!(*client.person.closed.lock().unwrap(), [question.question]);
}

#[tokio::test]
async fn only_empty_rounds_sign_in_without_asking_anything() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS],
        rounds: vec![Round::empty(), Round::empty()],
        answers: vec![],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers { after_key: None }
    );
    assert!(client.person.asked().is_empty());
    // Never asked, so never closed either.
    assert!(client.person.closed.lock().unwrap().is_empty());
}

#[tokio::test]
async fn every_question_gets_exactly_one_answer() {
    // A reply short of answers is made up with empty ones; one with too
    // many loses the rest. The server counts.
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS],
        rounds: vec![
            Round::asking(&[("Name: ", true), ("Code: ", false)]),
            Round::asking(&[("PIN: ", false)]),
        ],
        answers: vec!["me".into(), String::new(), "1234".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);
    client.person.answering(&[&["me"], &["1234", "extra"]]);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers { after_key: None }
    );
    assert_eq!(
        server.seen_where(|s| matches!(s, Seen::Answers(_))),
        [answers(&["me", ""]), answers(&["1234"])]
    );
    // Two rounds, one question: the sheet stays open between them.
    let asked = client.person.asked();
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[0].question, asked[1].question);
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_key_that_is_only_the_first_step_is_named_beside_the_questions() {
    // AuthenticationMethods publickey,keyboard-interactive.
    let client = Client::new();
    let (key_id, key) = vault_key(&client, "laptop");
    let server = TestServer::start(Script {
        methods: vec![PUBLICKEY],
        key: Some(key.clone()),
        after_key: Some(vec![QUESTIONS]),
        rounds: vec![Round::asking(&[("Verification code: ", false)])],
        answers: vec!["123456".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, Some(key_id), None);
    client.person.answering(&[&["123456"]]);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers {
            after_key: Some("laptop".into())
        }
    );
    assert_eq!(
        client.person.asked()[0].after_key.as_deref(),
        Some("laptop")
    );
    assert_eq!(
        server.seen_where(is_auth),
        [
            Seen::None,
            Seen::Key(fingerprint(&key)),
            Seen::Questions,
            answers(&["123456"]),
        ]
    );
}

fn code_server(answers_allowed: usize) -> Script {
    Script {
        methods: vec![QUESTIONS],
        rounds: vec![Round::asking(&[("Code: ", false)])],
        answers: vec!["42".into()],
        answers_allowed,
        ..Script::default()
    }
}

#[tokio::test]
async fn a_wrong_answer_is_asked_again_in_the_same_question_saying_so() {
    let client = Client::new();
    let server = TestServer::start(code_server(usize::MAX)).await;
    let host = client.host(&server, None, None);
    client.person.answering(&[&["41"], &["42"]]);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers { after_key: None }
    );
    assert_eq!(
        kinds(&client),
        [
            (AuthPromptKind::Server, Some(3)),
            (AuthPromptKind::ServerAgain, Some(2)),
        ]
    );
    // The same question both times (the sheet stays and flinches), the
    // server's words with it, closed once at the end.
    let asked = client.person.asked();
    assert_eq!(asked[0].question, asked[1].question);
    assert_eq!(asked[1].fields[0].label, "Code:");
    assert_eq!(*client.person.closed.lock().unwrap(), [asked[0].question]);
    assert_eq!(
        server.seen_where(is_auth),
        [
            Seen::None,
            Seen::Questions,
            answers(&["41"]),
            Seen::Questions,
            answers(&["42"]),
        ]
    );
}

#[tokio::test]
async fn three_wrong_answers_and_the_question_gives_up() {
    let client = Client::new();
    let server = TestServer::start(code_server(usize::MAX)).await;
    let host = client.host(&server, None, None);
    client.person.answering(&[&["1"], &["2"], &["3"], &["42"]]);

    refused(sign_in(&client, host).await);
    assert_eq!(
        kinds(&client),
        [
            (AuthPromptKind::Server, Some(3)),
            (AuthPromptKind::ServerAgain, Some(2)),
            (AuthPromptKind::ServerAgain, Some(1)),
        ]
    );
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
    assert_eq!(
        server.seen_where(|s| matches!(s, Seen::Answers(_))).len(),
        3
    );
}

#[tokio::test]
async fn a_server_done_with_questions_ends_the_tries_early() {
    let client = Client::new();
    let server = TestServer::start(code_server(1)).await;
    let host = client.host(&server, None, None);
    client.person.answering(&[&["41"], &["42"]]);

    refused(sign_in(&client, host).await);
    assert_eq!(kinds(&client), [(AuthPromptKind::Server, Some(3))]);
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn after_a_refusal_only_the_first_round_says_so() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS],
        rounds: vec![
            Round::asking(&[("Name: ", true)]),
            Round::asking(&[("Code: ", false)]),
        ],
        answers: vec!["me".into(), "42".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);
    client
        .person
        .answering(&[&["me"], &["41"], &["me"], &["42"]]);

    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::Answers { after_key: None }
    );
    assert_eq!(
        kinds(&client),
        [
            (AuthPromptKind::Server, Some(3)),
            (AuthPromptKind::Server, None),
            (AuthPromptKind::ServerAgain, Some(2)),
            (AuthPromptKind::Server, None),
        ]
    );
}

#[tokio::test]
async fn a_refusal_after_rounds_with_nothing_to_ask_is_not_tried_again() {
    // Nothing was put to the user, so another try would fail the same way.
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS],
        rounds: vec![Round::empty()],
        answers: vec!["never given".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);

    refused(sign_in(&client, host).await);
    assert!(client.person.asked().is_empty());
    assert_eq!(server.seen_where(|s| *s == Seen::Questions).len(), 1);
}

#[tokio::test]
async fn cancelling_a_question_asked_again_stops_signing_in() {
    let client = Client::new();
    let server = TestServer::start(code_server(usize::MAX)).await;
    let host = client.host(&server, None, None);
    // One wrong answer, then Cancel.
    client.person.answering(&[&["41"]]);

    let result = sign_in(&client, host).await;
    assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
    assert_eq!(client.person.asked().len(), 2);
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn cancelling_the_servers_questions_stops_signing_in() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![QUESTIONS, PASSWORD],
        rounds: vec![Round::asking(&[("Code: ", false)])],
        answers: vec!["42".into()],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);
    // Nothing to answer with: Cancel.

    let result = sign_in(&client, host).await;
    assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
    // Cancel is not a wrong answer: no password question follows, and the
    // server heard nothing.
    assert_eq!(client.person.asked().len(), 1);
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
    assert!(
        server
            .seen_where(|s| matches!(s, Seen::Answers(_)))
            .is_empty()
    );
}

#[tokio::test]
async fn three_typed_passwords_and_the_server_has_the_last_word() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![PASSWORD],
        password: Some("right".into()),
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);
    client
        .person
        .answering(&[&["a"], &["b"], &["c"], &["right"]]);

    refused(sign_in(&client, host).await);
    assert_eq!(
        server.seen_where(|s| matches!(s, Seen::Password(_))),
        [
            Seen::Password("a".into()),
            Seen::Password("b".into()),
            Seen::Password("c".into()),
        ]
    );
    assert_eq!(
        kinds(&client),
        [
            (AuthPromptKind::Password, Some(3)),
            (AuthPromptKind::PasswordAgain, Some(2)),
            (AuthPromptKind::PasswordAgain, Some(1)),
        ]
    );
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_server_that_stops_taking_passwords_ends_the_tries_early() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![PASSWORD],
        password: Some("right".into()),
        passwords_allowed: 1,
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);
    client.person.answering(&[&["a"], &["right"]]);

    refused(sign_in(&client, host).await);
    assert_eq!(client.person.asked().len(), 1);
    assert_eq!(client.person.closed.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_typed_password_is_saved_only_when_asked_to() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![PASSWORD],
        password: Some("right".into()),
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, None);

    client.person.answering(&[&["right"]]);
    assert_eq!(sign_in(&client, host).await.unwrap(), SignedIn::Password);
    assert_eq!(client.vault().host(host).unwrap().password, None);

    client
        .person
        .replies
        .lock()
        .unwrap()
        .push_back(Some(PromptReply {
            values: vec!["right".into()],
            remember: true,
            keep: false,
        }));
    assert_eq!(sign_in(&client, host).await.unwrap(), SignedIn::Password);
    assert_eq!(
        client.vault().host(host).unwrap().password.as_deref(),
        Some("right")
    );

    // Next time it is the saved one, and nobody is asked.
    assert_eq!(
        sign_in(&client, host).await.unwrap(),
        SignedIn::SavedPassword
    );
    assert_eq!(client.person.asked().len(), 2);
}

#[tokio::test]
async fn nothing_in_common_with_the_server_is_a_refusal_without_a_question() {
    let client = Client::new();
    let server = TestServer::start(Script {
        methods: vec![PUBLICKEY],
        ..Script::default()
    })
    .await;
    let host = client.host(&server, None, Some("saved"));

    refused(sign_in(&client, host).await);
    assert!(client.person.asked().is_empty());
    assert_eq!(server.seen_where(is_auth), [Seen::None]);
}

// ---- the SSH agent -----------------------------------------------------------

#[cfg(unix)]
mod agent {
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};

    use russh::keys::agent::client::AgentClient;
    use russh::keys::{Algorithm, PrivateKey};

    use super::*;

    /// An `ssh-agent` of the test's own, holding `count` keys in the order
    /// they were added. `None` (and a note why) where there is no
    /// `ssh-agent` to run.
    struct Agent {
        child: Child,
        dir: PathBuf,
        socket: PathBuf,
        keys: Vec<PublicKey>,
    }

    impl Agent {
        async fn holding(count: usize) -> Option<Self> {
            let dir = std::env::temp_dir().join(format!("elti-agent-{}", Id::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let socket = dir.join("agent.sock");
            let child = match Command::new("ssh-agent")
                .arg("-D")
                .arg("-a")
                .arg(&socket)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(child) => child,
                Err(e) => {
                    use std::io::Write;
                    let _ = writeln!(std::io::stderr(), "skipped: no ssh-agent to run ({e})");
                    let _ = std::fs::remove_dir_all(&dir);
                    return None;
                }
            };
            let mut agent = Self {
                child,
                dir,
                socket,
                keys: Vec::new(),
            };
            let mut client = agent.connect().await;
            for _ in 0..count {
                let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
                client.add_identity(&key, &[]).await.unwrap();
                agent.keys.push(key.public_key().clone());
            }
            Some(agent)
        }

        async fn connect(&self) -> AgentClient<tokio::net::UnixStream> {
            for _ in 0..200 {
                if let Ok(client) = AgentClient::connect_uds(&self.socket).await {
                    return client;
                }
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            }
            panic!("ssh-agent did not start")
        }

        fn socket(&self) -> &Path {
            &self.socket
        }
    }

    impl Drop for Agent {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn with_agent(client: &mut Client) {
        client.ctx.settings.use_agent = true;
    }

    async fn sign_in_with(agent: &Agent, client: &Client, host: Id) -> Result<SignedIn> {
        TEST_AGENT
            .scope(agent.socket().to_owned(), sign_in(client, host))
            .await
    }

    #[tokio::test]
    async fn the_agent_comes_after_the_saved_password_and_before_the_questions() {
        let Some(agent) = Agent::holding(1).await else {
            return;
        };
        let mut client = Client::new();
        with_agent(&mut client);
        let (key_id, key) = vault_key(&client, "laptop");
        let server = TestServer::start(Script {
            methods: vec![PUBLICKEY, PASSWORD, QUESTIONS],
            rounds: vec![Round::asking(&[("Code: ", false)])],
            answers: vec!["42".into()],
            ..Script::default()
        })
        .await;
        let host = client.host(&server, Some(key_id), Some("saved"));
        client.person.answering(&[&["42"]]);

        assert_eq!(
            sign_in_with(&agent, &client, host).await.unwrap(),
            SignedIn::Answers { after_key: None }
        );
        assert_eq!(
            server.seen_where(is_auth),
            [
                Seen::None,
                Seen::Key(fingerprint(&key)),
                Seen::Password("saved".into()),
                Seen::Key(fingerprint(&agent.keys[0])),
                Seen::Questions,
                answers(&["42"]),
            ]
        );
    }

    #[tokio::test]
    async fn an_agent_holding_many_keys_offers_only_the_first_few() {
        // OpenSSH cuts the connection after six failed attempts: an agent
        // must not use them all up before the password is asked for.
        let Some(agent) = Agent::holding(MAX_AGENT_KEYS + 3).await else {
            return;
        };
        let mut client = Client::new();
        with_agent(&mut client);
        let server = TestServer::start(Script {
            methods: vec![PUBLICKEY, PASSWORD],
            password: Some("right".into()),
            ..Script::default()
        })
        .await;
        let host = client.host(&server, None, None);
        client.person.answering(&[&["right"]]);

        assert_eq!(
            sign_in_with(&agent, &client, host).await.unwrap(),
            SignedIn::Password
        );
        let offered: Vec<Seen> = agent.keys[..MAX_AGENT_KEYS]
            .iter()
            .map(|key| Seen::Key(fingerprint(key)))
            .collect();
        assert_eq!(
            server.seen_where(|s| matches!(s, Seen::Key(_))),
            offered,
            "the first {MAX_AGENT_KEYS} keys, in the agent's order"
        );
        // The password question starts afresh: the agent's keys are not
        // passwords turned down.
        assert_eq!(kinds(&client), [(AuthPromptKind::Password, Some(3))]);
    }

    #[tokio::test]
    async fn a_key_in_the_agent_the_server_takes_signs_in() {
        let Some(agent) = Agent::holding(3).await else {
            return;
        };
        let mut client = Client::new();
        with_agent(&mut client);
        let server = TestServer::start(Script {
            methods: vec![PUBLICKEY, PASSWORD],
            key: Some(agent.keys[1].clone()),
            ..Script::default()
        })
        .await;
        let host = client.host(&server, None, None);

        assert_eq!(
            sign_in_with(&agent, &client, host).await.unwrap(),
            SignedIn::Agent
        );
        assert_eq!(
            server.seen_where(|s| matches!(s, Seen::Key(_))),
            [
                Seen::Key(fingerprint(&agent.keys[0])),
                Seen::Key(fingerprint(&agent.keys[1])),
            ]
        );
        assert!(client.person.asked().is_empty());
    }

    #[tokio::test]
    async fn the_agent_is_left_alone_when_the_settings_say_so() {
        let Some(agent) = Agent::holding(2).await else {
            return;
        };
        let client = Client::new();
        let server = TestServer::start(Script {
            methods: vec![PUBLICKEY, PASSWORD],
            key: Some(agent.keys[0].clone()),
            password: Some("right".into()),
            ..Script::default()
        })
        .await;
        let host = client.host(&server, None, None);
        client.person.answering(&[&["right"]]);

        assert_eq!(
            sign_in_with(&agent, &client, host).await.unwrap(),
            SignedIn::Password
        );
        assert!(server.seen_where(|s| matches!(s, Seen::Key(_))).is_empty());
    }

    #[tokio::test]
    async fn after_a_key_that_was_only_a_first_step_the_agent_is_not_tried() {
        let Some(agent) = Agent::holding(1).await else {
            return;
        };
        let mut client = Client::new();
        with_agent(&mut client);
        let (key_id, key) = vault_key(&client, "laptop");
        let server = TestServer::start(Script {
            methods: vec![PUBLICKEY],
            key: Some(key.clone()),
            after_key: Some(vec![PUBLICKEY, QUESTIONS]),
            rounds: vec![Round::asking(&[("Code: ", false)])],
            answers: vec!["42".into()],
            ..Script::default()
        })
        .await;
        let host = client.host(&server, Some(key_id), None);
        client.person.answering(&[&["42"]]);

        assert_eq!(
            sign_in_with(&agent, &client, host).await.unwrap(),
            SignedIn::Answers {
                after_key: Some("laptop".into())
            }
        );
        assert_eq!(
            server.seen_where(|s| matches!(s, Seen::Key(_))),
            [Seen::Key(fingerprint(&key))]
        );
    }
}
