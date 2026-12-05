//! Questions the core cannot answer on its own.
//!
//! Connecting may need a person: to accept an unknown host key, to decide
//! about a host key that changed, to type a password or a one-time code. The
//! core asks through this trait and waits; the shell shows whatever fits its
//! platform (a dialog on desktop, a sheet on iOS).

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::model::Id;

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

/// A host answered with a different key than the one saved for it in Known
/// Hosts, of the same type. Nothing has been sent to the server yet.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyChangedRequest {
    /// The address the key is saved under.
    pub host: String,
    pub port: u16,
    /// The vault's name for the host.
    pub label: String,
    pub algorithm: String,
    /// The Known Hosts entry that holds the saved key.
    pub known_host_id: Id,
    pub saved_fingerprint: String,
    /// When the saved key was trusted, in milliseconds since the Unix epoch.
    pub saved_at: i64,
    /// The fingerprint of the key the server presents now.
    pub offered_fingerprint: String,
}

/// What to do about a host key that is not the saved one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyChangedDecision {
    /// Do not connect; the saved key stays.
    Disconnect,
    /// Put the presented key in place of the saved one and connect.
    Replace,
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
    /// Waiting for a FIDO authenticator; the only UI action is cancel.
    Touch,
    /// The account's password.
    Password,
    /// The password again, after the last one was not accepted.
    PasswordAgain,
    /// The server's own questions (keyboard-interactive): its words are shown as they are.
    Server,
    /// The server's questions again, after it turned the last answers down;
    /// `tries_left` says how many tries remain.
    ServerAgain,
    /// The passphrase that unlocks the host's key, which the vault does not keep.
    Passphrase,
    /// The passphrase again, after the last one did not unlock the key.
    PassphraseAgain,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthPrompt {
    /// The same for every round of one question: a password asked again
    /// after a refusal, the next round of the server's questions. The app
    /// keeps one sheet open for it until [`Interaction::prompt_closed`].
    pub question: Id,
    /// `user@host` the prompt is for.
    pub target: String,
    /// The vault's name for the host.
    pub host: String,
    pub user: String,
    pub kind: AuthPromptKind,
    /// For a password, and the first round of each try at the server's
    /// questions: how many tries are left, this one included.
    pub tries_left: Option<u32>,
    /// For the server's questions: the key it accepted before asking (its
    /// name in the vault, or the agent's comment for it), when it asks for
    /// more than a key.
    pub after_key: Option<String>,
    /// For [`AuthPromptKind::Server`], the server's name for the round, if it gave one.
    pub title: String,
    pub instructions: String,
    pub fields: Vec<PromptField>,
    /// Whether offering "remember" makes sense (true for a plain password).
    pub can_remember: bool,
    /// For a passphrase: the vault's name for the key it unlocks.
    pub key_name: Option<String>,
    /// For a passphrase: the file the key is read from, when the vault does
    /// not keep the key itself.
    pub key_file: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptReply {
    /// One value per field, in order.
    pub values: Vec<String>,
    #[serde(default)]
    pub remember: bool,
    /// For a passphrase that is not to be saved: keep the key unlocked in
    /// memory until Elti quits or the vault locks, instead of asking again.
    #[serde(default)]
    pub keep: bool,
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

    /// Asks what to do about a host key that differs from the saved one.
    /// Whoever cannot ask a person keeps the saved key and does not connect.
    async fn host_key_changed(&self, _request: HostKeyChangedRequest) -> HostKeyChangedDecision {
        HostKeyChangedDecision::Disconnect
    }

    /// Asks for credentials. `None` means the user cancelled. A question
    /// asked again under the same [`AuthPrompt::question`] is the same one,
    /// with what changed since (a refusal, the next round).
    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply>;

    /// The question is over: signed in, given up, or the attempt ended. Its
    /// sheet, still open while the server checked the answer, closes.
    fn prompt_closed(&self, _question: Id) {}
}
