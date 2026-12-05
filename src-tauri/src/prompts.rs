//! The core's questions (trust this host key? the key changed? password?) as
//! UI round trips.
//!
//! A question is emitted to the frontend as a `prompt` event carrying an id;
//! the dialog answers with the `prompt_answer` command and the waiting
//! connection attempt continues. A password or the server's questions may
//! come again under the same id (refused, the next round): the sheet stays
//! open and shows what changed, until a `prompt-closed` event says the
//! question is over. A question nobody waits for any more (the attempt was
//! cancelled) is withdrawn the same way.

use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sshterm_core::interaction::{
    AuthPrompt, HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision, HostKeyRequest,
    Interaction, PromptReply,
};
use tauri::{AppHandle, Emitter};

use crate::reveal_main;
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Question {
    HostKey {
        id: Uuid,
        request: HostKeyRequest,
    },
    HostKeyChanged {
        id: Uuid,
        request: HostKeyChangedRequest,
    },
    Auth {
        id: Uuid,
        prompt: AuthPrompt,
    },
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
    /// `replace`: put the presented key in place of the saved one; otherwise disconnect.
    HostKeyChanged { replace: bool },
    /// `reply` is absent when the user cancelled.
    Auth { reply: Option<PromptReply> },
}

/// Where the questions go: the main window's page.
trait Front: Send + Sync {
    /// Brings the main window back if it is hidden or in the Dock.
    fn reveal(&self);
    fn emit_question(&self, question: &Question) -> Result<(), String>;
    fn emit_closed(&self, id: Uuid);
}

impl Front for AppHandle {
    fn reveal(&self) {
        reveal_main(self);
    }

    fn emit_question(&self, question: &Question) -> Result<(), String> {
        self.emit("prompt", question).map_err(|e| e.to_string())
    }

    fn emit_closed(&self, id: Uuid) {
        let _ = self.emit("prompt-closed", id);
    }
}

pub struct UiPrompts {
    front: Box<dyn Front>,
    pending: Mutex<HashMap<Uuid, oneshot::Sender<Answer>>>,
}

impl UiPrompts {
    pub fn new(app: AppHandle) -> Self {
        Self::with_front(Box::new(app))
    }

    fn with_front(front: Box<dyn Front>) -> Self {
        Self {
            front,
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

    /// `None` when the question could not be delivered or was dropped. `id`
    /// is the question's own, or a new one.
    async fn ask(&self, id: Uuid, question: impl FnOnce(Uuid) -> Question) -> Option<Answer> {
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);
        // The question is asked in the main window, which may be hidden (a
        // tunnel started from the menu bar).
        self.front.reveal();
        if let Err(e) = self.front.emit_question(&question(id)) {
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
            self.prompts.front.emit_closed(self.id);
        }
    }
}

#[async_trait]
impl Interaction for UiPrompts {
    async fn confirm_host_key(&self, request: HostKeyRequest) -> HostKeyDecision {
        match self
            .ask(Uuid::new_v4(), |id| Question::HostKey { id, request })
            .await
        {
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

    async fn host_key_changed(&self, request: HostKeyChangedRequest) -> HostKeyChangedDecision {
        match self
            .ask(Uuid::new_v4(), |id| Question::HostKeyChanged {
                id,
                request,
            })
            .await
        {
            Some(Answer::HostKeyChanged { replace: true }) => HostKeyChangedDecision::Replace,
            _ => HostKeyChangedDecision::Disconnect,
        }
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        match self
            .ask(prompt.question, |id| Question::Auth { id, prompt })
            .await
        {
            Some(Answer::Auth { reply }) => reply,
            _ => None,
        }
    }

    fn prompt_closed(&self, question: Uuid) {
        self.forget(question);
        self.front.emit_closed(question);
    }
}

fn yes() -> bool {
    true
}

#[cfg(test)]
#[path = "prompts_tests.rs"]
mod tests;
