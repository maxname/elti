//! The core's questions (trust this host key? password?) as UI round trips.
//!
//! A question is emitted to the frontend as a `prompt` event carrying an id;
//! the dialog answers with the `prompt_answer` command and the waiting
//! connection attempt continues. A question nobody waits for any more (the
//! attempt was cancelled) is withdrawn with a `prompt-closed` event, so its
//! sheet closes.

use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sshterm_core::interaction::{
    AuthPrompt, HostKeyDecision, HostKeyRequest, Interaction, PromptReply,
};
use tauri::{AppHandle, Emitter};

use crate::reveal_main;
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Question {
    HostKey { id: Uuid, request: HostKeyRequest },
    Auth { id: Uuid, prompt: AuthPrompt },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Answer {
    HostKey {
        accept: bool,
        /// Whether an accepted key joins the known hosts; "Connect Once" says no.
        #[serde(default = "yes")]
        remember: bool,
    },
    /// `reply` is absent when the user cancelled.
    Auth { reply: Option<PromptReply> },
}

pub struct UiPrompts {
    app: AppHandle,
    pending: Mutex<HashMap<Uuid, oneshot::Sender<Answer>>>,
}

impl UiPrompts {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            pending: Mutex::default(),
        }
    }

    pub fn answer(&self, id: Uuid, answer: Answer) {
        let waiting = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        if let Some(waiting) = waiting {
            let _ = waiting.send(answer);
        }
    }

    /// `None` when the question could not be delivered or was dropped.
    async fn ask(&self, question: impl FnOnce(Uuid) -> Question) -> Option<Answer> {
        let id = Uuid::new_v4();
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);
        // The question is asked in the main window, which may be hidden (a
        // tunnel started from the menu bar).
        reveal_main(&self.app);
        if let Err(e) = self.app.emit("prompt", question(id)) {
            log::error!("cannot show a prompt: {e}");
            self.pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return None;
        }
        let _withdraw = Withdraw { prompts: self, id };
        rx.await.ok()
    }

    /// Forgets a question still waiting; true if there was one.
    fn forget(&self, id: Uuid) -> bool {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id)
            .is_some()
    }
}

/// Withdraws a question whose asker stopped waiting before it was answered.
struct Withdraw<'a> {
    prompts: &'a UiPrompts,
    id: Uuid,
}

impl Drop for Withdraw<'_> {
    fn drop(&mut self) {
        if self.prompts.forget(self.id) {
            let _ = self.prompts.app.emit("prompt-closed", self.id);
        }
    }
}

#[async_trait]
impl Interaction for UiPrompts {
    async fn confirm_host_key(&self, request: HostKeyRequest) -> HostKeyDecision {
        match self.ask(|id| Question::HostKey { id, request }).await {
            Some(Answer::HostKey {
                accept: true,
                remember: true,
            }) => HostKeyDecision::Trust,
            Some(Answer::HostKey {
                accept: true,
                remember: false,
            }) => HostKeyDecision::Once,
            _ => HostKeyDecision::Reject,
        }
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        match self.ask(|id| Question::Auth { id, prompt }).await {
            Some(Answer::Auth { reply }) => reply,
            _ => None,
        }
    }
}

fn yes() -> bool {
    true
}
