//! Questions the core cannot answer on its own.
//!
//! Connecting may need a person: to accept an unknown host key, to type a
//! password or a one-time code. The core asks through this trait and waits; the
//! shell shows whatever fits its platform (a dialog on desktop, a sheet on iOS).

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyRequest {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    /// The host is already known under a different key type, so this is an
    /// additional key rather than a first contact.
    pub known_with_other_key: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptField {
    pub label: String,
    /// Hide the input (passwords, codes the server marks as no-echo).
    pub secret: bool,
}

/// What an [`AuthPrompt`] asks for, so that the app can word it in its own
/// language; the English `title` and labels come with it all the same.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthPromptKind {
    /// The account's password.
    Password,
    /// The password again, after the last one was not accepted.
    PasswordAgain,
    /// The server's own questions (keyboard-interactive): its words are shown as they are.
    Server,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthPrompt {
    /// `user@host` the prompt is for.
    pub target: String,
    pub kind: AuthPromptKind,
    /// For [`AuthPromptKind::Server`], the server's name for the round, if it gave one.
    pub title: String,
    pub instructions: String,
    pub fields: Vec<PromptField>,
    /// Whether offering "remember" makes sense (true for a plain password).
    pub can_remember: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptReply {
    /// One value per field, in order.
    pub values: Vec<String>,
    #[serde(default)]
    pub remember: bool,
}

/// What to do with a host key that is not in the vault yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyDecision {
    /// Do not connect.
    Reject,
    /// Connect this time, without adding the key to the known hosts: the
    /// next connection asks again.
    Once,
    /// Connect, and keep the key among the known hosts.
    Trust,
}

#[async_trait]
pub trait Interaction: Send + Sync + 'static {
    /// Asks whether to trust a host key that is not in the vault yet.
    async fn confirm_host_key(&self, request: HostKeyRequest) -> HostKeyDecision;

    /// Asks for credentials. `None` means the user cancelled.
    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply>;
}
