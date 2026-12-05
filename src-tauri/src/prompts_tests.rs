//! The way of a question from the core to the page and of the answer back,
//! with the main window hidden (a tunnel started from the menu bar while the
//! window is closed, §18 "Keep the tunnels running"): the window comes back
//! before the question is sent, the answer reaches the one waiting, and a
//! question nobody waits for any more is withdrawn.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use sshterm_core::interaction::{AuthPromptKind, PromptField};
use tokio::sync::mpsc;

use super::*;

#[derive(Debug, Clone, PartialEq)]
enum Sent {
    /// The window was brought back; it had been hidden.
    Revealed {
        was_hidden: bool,
    },
    Question(Value),
    Closed(Uuid),
}

/// The main window and its page: hidden or in sight, and whether the page
/// can be reached at all.
struct Window {
    visible: AtomicBool,
    unreachable: AtomicBool,
    sent: Mutex<Vec<Sent>>,
    questions: mpsc::UnboundedSender<Value>,
}

/// What the window keeps: a handle shared with the test.
struct Shared(Arc<Window>);

impl Front for Shared {
    fn reveal(&self) {
        let was_hidden = !self.0.visible.swap(true, Ordering::SeqCst);
        self.0
            .sent
            .lock()
            .unwrap()
            .push(Sent::Revealed { was_hidden });
    }

    fn emit_question(&self, question: &Question) -> Result<(), String> {
        if self.0.unreachable.load(Ordering::SeqCst) {
            return Err("no window to show it in".into());
        }
        let question = serde_json::to_value(question).unwrap();
        self.0
            .sent
            .lock()
            .unwrap()
            .push(Sent::Question(question.clone()));
        let _ = self.0.questions.send(question);
        Ok(())
    }

    fn emit_closed(&self, id: Uuid) {
        self.0.sent.lock().unwrap().push(Sent::Closed(id));
    }
}

struct Setup {
    prompts: Arc<UiPrompts>,
    window: Arc<Window>,
    questions: mpsc::UnboundedReceiver<Value>,
}

impl Setup {
    /// With the main window hidden.
    fn hidden() -> Self {
        let (tx, questions) = mpsc::unbounded_channel();
        let window = Arc::new(Window {
            visible: AtomicBool::new(false),
            unreachable: AtomicBool::new(false),
            sent: Mutex::default(),
            questions: tx,
        });
        Self {
            prompts: Arc::new(UiPrompts::with_front(Box::new(Shared(window.clone())))),
            window,
            questions,
        }
    }

    /// The next question the page is shown, and its id.
    async fn next_question(&mut self) -> (Uuid, Value) {
        let question = tokio::time::timeout(Duration::from_secs(5), self.questions.recv())
            .await
            .expect("no question reached the page")
            .unwrap();
        let id = question["id"].as_str().unwrap().parse().unwrap();
        (id, question)
    }

    fn sent(&self) -> Vec<Sent> {
        self.window.sent.lock().unwrap().clone()
    }

    fn waiting(&self) -> usize {
        self.prompts.pending.lock().unwrap().len()
    }
}

fn host_key() -> HostKeyRequest {
    HostKeyRequest {
        host: "db.example.net".into(),
        port: 22,
        algorithm: "ssh-ed25519".into(),
        fingerprint: "SHA256:abc".into(),
        known_with_other_key: false,
    }
}

fn changed() -> HostKeyChangedRequest {
    HostKeyChangedRequest {
        host: "db.example.net".into(),
        port: 22,
        label: "db".into(),
        algorithm: "ssh-ed25519".into(),
        known_host_id: Uuid::new_v4(),
        saved_fingerprint: "SHA256:old".into(),
        saved_at: 0,
        offered_fingerprint: "SHA256:new".into(),
    }
}

fn password(question: Uuid, kind: AuthPromptKind, tries_left: u32) -> AuthPrompt {
    AuthPrompt {
        question,
        target: "deploy@db.example.net".into(),
        host: "db".into(),
        user: "deploy".into(),
        kind,
        tries_left: Some(tries_left),
        after_key: None,
        title: String::new(),
        instructions: String::new(),
        fields: vec![PromptField {
            label: "Password".into(),
            secret: true,
        }],
        can_remember: true,
        key_name: None,
        key_file: None,
    }
}

fn answer(json: Value) -> Answer {
    serde_json::from_value(json).unwrap()
}

#[tokio::test]
async fn a_question_brings_the_hidden_window_back_first_and_its_answer_comes_home() {
    let mut setup = Setup::hidden();
    let asking = tokio::spawn({
        let prompts = setup.prompts.clone();
        async move { prompts.confirm_host_key(host_key()).await }
    });

    let (id, question) = setup.next_question().await;
    assert_eq!(question["kind"], "hostKey");
    assert_eq!(question["request"]["fingerprint"], "SHA256:abc");
    // In sight before the question is put to it.
    assert_eq!(setup.sent()[0], Sent::Revealed { was_hidden: true });
    assert!(matches!(setup.sent()[1], Sent::Question(_)));

    setup.prompts.answer(
        id,
        answer(json!({ "kind": "hostKey", "accept": true, "remember": true })),
    );
    assert_eq!(asking.await.unwrap(), HostKeyDecision::Trust);
    assert_eq!(setup.waiting(), 0);
    // Answered, so nothing to withdraw.
    assert!(!setup.sent().iter().any(|s| matches!(s, Sent::Closed(_))));
}

#[tokio::test]
async fn host_key_answers_mean_trust_connect_once_or_reject() {
    for (reply, decision) in [
        // Without `remember` the key is trusted and saved, as the button says.
        (
            json!({ "kind": "hostKey", "accept": true }),
            HostKeyDecision::Trust,
        ),
        (
            json!({ "kind": "hostKey", "accept": true, "remember": false }),
            HostKeyDecision::Once,
        ),
        (
            json!({ "kind": "hostKey", "accept": false }),
            HostKeyDecision::Reject,
        ),
        // An answer to some other question is no yes.
        (
            json!({ "kind": "hostKeyChanged", "replace": true }),
            HostKeyDecision::Reject,
        ),
    ] {
        let mut setup = Setup::hidden();
        let asking = tokio::spawn({
            let prompts = setup.prompts.clone();
            async move { prompts.confirm_host_key(host_key()).await }
        });
        let (id, _) = setup.next_question().await;
        setup.prompts.answer(id, answer(reply.clone()));
        assert_eq!(asking.await.unwrap(), decision, "{reply}");
    }
}

#[tokio::test]
async fn a_changed_key_is_replaced_only_when_the_page_says_so() {
    for (reply, decision) in [
        (
            json!({ "kind": "hostKeyChanged", "replace": true }),
            HostKeyChangedDecision::Replace,
        ),
        (
            json!({ "kind": "hostKeyChanged", "replace": false }),
            HostKeyChangedDecision::Disconnect,
        ),
        (
            json!({ "kind": "hostKey", "accept": true }),
            HostKeyChangedDecision::Disconnect,
        ),
    ] {
        let mut setup = Setup::hidden();
        let asking = tokio::spawn({
            let prompts = setup.prompts.clone();
            async move { prompts.host_key_changed(changed()).await }
        });
        let (id, question) = setup.next_question().await;
        assert_eq!(question["kind"], "hostKeyChanged");
        setup.prompts.answer(id, answer(reply.clone()));
        assert_eq!(asking.await.unwrap(), decision, "{reply}");
    }
}

#[tokio::test]
async fn a_password_asked_again_comes_under_the_same_id_until_it_is_closed() {
    let mut setup = Setup::hidden();
    let question = Uuid::new_v4();

    for (round, (kind, tries)) in [
        (AuthPromptKind::Password, 3),
        (AuthPromptKind::PasswordAgain, 2),
    ]
    .into_iter()
    .enumerate()
    {
        let asking = tokio::spawn({
            let prompts = setup.prompts.clone();
            async move { prompts.prompt(password(question, kind, tries)).await }
        });
        let (id, shown) = setup.next_question().await;
        assert_eq!(id, question, "round {round}");
        assert_eq!(shown["kind"], "auth");
        assert_eq!(shown["prompt"]["triesLeft"], tries);
        setup.prompts.answer(
            id,
            answer(json!({ "kind": "auth", "reply": { "values": [format!("try {round}")], "remember": round == 1 } })),
        );
        let reply = asking.await.unwrap().expect("a reply");
        assert_eq!(reply.values, [format!("try {round}")]);
        assert_eq!(reply.remember, round == 1);
    }
    // The window was brought back for the first round; by the second it was
    // in sight already.
    let reveals: Vec<_> = setup
        .sent()
        .into_iter()
        .filter(|s| matches!(s, Sent::Revealed { .. }))
        .collect();
    assert_eq!(
        reveals,
        [
            Sent::Revealed { was_hidden: true },
            Sent::Revealed { was_hidden: false },
        ]
    );

    // Over: the sheet is told to close.
    setup.prompts.prompt_closed(question);
    assert_eq!(setup.sent().last(), Some(&Sent::Closed(question)));
}

#[tokio::test]
async fn cancel_on_the_page_is_no_reply() {
    let mut setup = Setup::hidden();
    let asking = tokio::spawn({
        let prompts = setup.prompts.clone();
        async move {
            prompts
                .prompt(password(Uuid::new_v4(), AuthPromptKind::Password, 3))
                .await
        }
    });
    let (id, _) = setup.next_question().await;
    setup
        .prompts
        .answer(id, answer(json!({ "kind": "auth", "reply": null })));
    assert!(asking.await.unwrap().is_none());
}

#[tokio::test]
async fn a_question_the_page_cannot_be_shown_is_turned_down_not_left_waiting() {
    let setup = Setup::hidden();
    setup.window.unreachable.store(true, Ordering::SeqCst);

    assert_eq!(
        setup.prompts.confirm_host_key(host_key()).await,
        HostKeyDecision::Reject
    );
    assert_eq!(
        setup.prompts.host_key_changed(changed()).await,
        HostKeyChangedDecision::Disconnect
    );
    assert!(
        setup
            .prompts
            .prompt(password(Uuid::new_v4(), AuthPromptKind::Password, 3))
            .await
            .is_none()
    );
    assert_eq!(setup.waiting(), 0);
}

#[tokio::test]
async fn a_question_given_up_on_is_withdrawn_from_the_page_and_a_late_answer_is_ignored() {
    let mut setup = Setup::hidden();
    let asking = tokio::spawn({
        let prompts = setup.prompts.clone();
        async move { prompts.confirm_host_key(host_key()).await }
    });
    let (id, _) = setup.next_question().await;

    // The attempt is cancelled (Stop on a starting tunnel, the tab closed).
    asking.abort();
    let _ = asking.await;
    assert_eq!(setup.sent().last(), Some(&Sent::Closed(id)));
    assert_eq!(setup.waiting(), 0);

    // The sheet's button pressed a moment too late: nothing happens.
    setup
        .prompts
        .answer(id, answer(json!({ "kind": "hostKey", "accept": true })));
    let closed = setup
        .sent()
        .iter()
        .filter(|s| matches!(s, Sent::Closed(_)))
        .count();
    assert_eq!(closed, 1);
}

#[tokio::test]
async fn questions_waiting_side_by_side_get_their_own_answers() {
    // Two tunnels started together from the menu bar, both asking.
    let mut setup = Setup::hidden();
    let first = tokio::spawn({
        let prompts = setup.prompts.clone();
        async move { prompts.confirm_host_key(host_key()).await }
    });
    let (first_id, _) = setup.next_question().await;
    let second = tokio::spawn({
        let prompts = setup.prompts.clone();
        async move { prompts.host_key_changed(changed()).await }
    });
    let (second_id, _) = setup.next_question().await;
    assert_ne!(first_id, second_id);
    assert_eq!(setup.waiting(), 2);

    // Answered the other way round.
    setup.prompts.answer(
        second_id,
        answer(json!({ "kind": "hostKeyChanged", "replace": true })),
    );
    setup.prompts.answer(
        first_id,
        answer(json!({ "kind": "hostKey", "accept": false })),
    );
    assert_eq!(second.await.unwrap(), HostKeyChangedDecision::Replace);
    assert_eq!(first.await.unwrap(), HostKeyDecision::Reject);
}
