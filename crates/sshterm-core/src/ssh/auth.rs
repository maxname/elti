//! Authentication, in the order OpenSSH users expect: the key saved for the
//! host, the saved password, the SSH agent, then whatever the server asks for
//! interactively, then a password typed in.
//!
//! A key locked with a passphrase the vault does not keep is unlocked by
//! asking for it, once the server says it takes keys at all.

use std::sync::Arc;

use russh::client::{AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{PrivateKey, PrivateKeyWithHashAlg, decode_secret_key};
use russh::{MethodKind, MethodSet};

use super::SshContext;
use super::handler::ClientHandler;
use crate::error::{Error, Result};
use crate::interaction::{AuthPrompt, AuthPromptKind, Interaction, PromptField, PromptReply};
use crate::model::{Host, Id, SshKey};
use crate::vault::{UnlockOutcome, Unlocking, Vault, needs_passphrase, wait_for_unlock};

/// How many passwords the user may type before Elti gives up.
pub(crate) const PASSWORD_ATTEMPTS: u32 = 3;
/// Servers cut the connection after a few failed attempts (OpenSSH: 6), so an
/// agent holding many keys must not be allowed to use them all up.
#[cfg(unix)]
const MAX_AGENT_KEYS: usize = 4;

/// How signing in went: the steps of connecting name it as it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignedIn {
    /// The server let the user in without asking for anything.
    Nothing,
    /// With the vault key of this name.
    Key { name: String },
    /// With the password saved in the vault.
    SavedPassword,
    /// With a key from the SSH agent.
    Agent,
    /// With a password the user typed.
    Password,
    /// By answering the server's questions (keyboard-interactive), after it
    /// accepted the key named, if it did.
    Answers { after_key: Option<String> },
}

pub(super) async fn authenticate(
    handle: &mut Handle<ClientHandler>,
    host: &Host,
    ctx: &SshContext,
    saved_host: bool,
) -> Result<SignedIn> {
    let user = host.username.as_str();
    let who = Who {
        target: format!("{user}@{}", host.address),
        host: host.label.clone(),
        user: user.to_owned(),
    };

    // "none" never succeeds on a normal server, but the refusal lists the
    // methods that are worth trying.
    let mut methods = match handle.authenticate_none(user).await? {
        AuthResult::Success => return Ok(SignedIn::Nothing),
        AuthResult::Failure {
            remaining_methods, ..
        } => remaining_methods,
    };
    // A key the server took while it wants something more (partial success).
    let mut accepted: Option<String> = None;

    if allows(&methods, MethodKind::PublicKey)
        && let Some(key) = host.key_id.and_then(|id| ctx.vault.key(id))
    {
        let cert = key
            .certificate
            .as_deref()
            .map(russh::keys::Certificate::from_openssh)
            .transpose()
            .map_err(|_| Error::coded("keyCertificate", "invalid OpenSSH certificate", []))?;
        let result = if let Some(tag) = key.enclave_tag {
            #[cfg(target_vendor = "apple")]
            {
                let mut signer = crate::enclave::Signer(tag);
                match cert {
                    Some(cert) => {
                        handle
                            .authenticate_certificate_with(user, cert, None, &mut signer)
                            .await?
                    }
                    None => {
                        let public = russh::keys::PublicKey::from_openssh(&key.public_key)
                            .map_err(|_| {
                                Error::coded("enclaveUnavailable", "invalid enclave public key", [])
                            })?;
                        handle
                            .authenticate_publickey_with(user, public, None, &mut signer)
                            .await?
                    }
                }
            }
            #[cfg(not(target_vendor = "apple"))]
            {
                let _ = tag;
                return Err(Error::coded(
                    "enclaveUnavailable",
                    "requires the original Apple device",
                    [],
                ));
            }
        } else {
            let private = unlock_key(&key, &ctx.vault, &who, &*ctx.interaction).await?;
            match cert {
                Some(cert) => {
                    handle
                        .authenticate_openssh_cert(user, private, cert)
                        .await?
                }
                None => {
                    let hash = handle.best_supported_rsa_hash().await?.flatten();
                    handle
                        .authenticate_publickey(user, PrivateKeyWithHashAlg::new(private, hash))
                        .await?
                }
            }
        };
        match result {
            AuthResult::Success => return Ok(SignedIn::Key { name: key.name }),
            AuthResult::Failure {
                remaining_methods,
                partial_success,
            } => {
                if partial_success {
                    accepted = Some(key.name);
                }
                methods = remaining_methods;
            }
        }
    }

    // The saved password was turned down: the first question says so.
    let mut saved_refused = false;
    if allows(&methods, MethodKind::Password)
        && let Some(password) = host.password.as_deref()
    {
        match handle.authenticate_password(user, password).await? {
            AuthResult::Success => return Ok(SignedIn::SavedPassword),
            AuthResult::Failure {
                remaining_methods,
                partial_success,
            } => {
                saved_refused = !partial_success;
                methods = remaining_methods;
            }
        }
    }

    #[cfg(unix)]
    if accepted.is_none() && ctx.settings.use_agent && allows(&methods, MethodKind::PublicKey) {
        match agent(
            handle,
            &who,
            &*ctx.interaction,
            host.agent_socket.as_deref(),
        )
        .await
        {
            Some(AgentResult::Cancelled) => return Err(Error::Cancelled),
            Some(AgentResult::Success) => return Ok(SignedIn::Agent),
            Some(AgentResult::Partial { name, remaining }) => {
                accepted = Some(name);
                methods = remaining;
            }
            Some(AgentResult::Failure { remaining }) => methods = remaining,
            None => {}
        }
    }

    if allows(&methods, MethodKind::KeyboardInteractive) {
        match keyboard_interactive(handle, &who, accepted.clone(), &*ctx.interaction).await? {
            None => {
                return Ok(SignedIn::Answers {
                    after_key: accepted,
                });
            }
            Some(remaining) => methods = remaining,
        }
    }

    if allows(&methods, MethodKind::Password) {
        let mut question =
            PasswordQuestion::new(&*ctx.interaction, &who, saved_refused, saved_host);
        while let Some(reply) = question.ask().await? {
            let password = reply.values.into_iter().next().unwrap_or_default();
            match handle
                .authenticate_password(user, password.as_str())
                .await?
            {
                AuthResult::Success => {
                    if saved_host
                        && reply.remember
                        && let Err(e) = ctx.vault.set_host_password(host.id, Some(password))
                    {
                        log::warn!("could not save the password: {e}");
                    }
                    return Ok(SignedIn::Password);
                }
                AuthResult::Failure {
                    remaining_methods, ..
                } => question.refused(allows(&remaining_methods, MethodKind::Password)),
            }
        }
    }

    Err(Error::AuthFailed {
        user: user.to_string(),
        host: host.address.clone(),
    })
}

fn allows(methods: &MethodSet, kind: MethodKind) -> bool {
    methods.contains(&kind)
}

/// Whom the questions are about.
struct Who {
    /// `user@address`.
    target: String,
    /// The vault's name for the host.
    host: String,
    user: String,
}

impl Who {
    fn prompt(&self, question: Id, kind: AuthPromptKind) -> AuthPrompt {
        AuthPrompt {
            question,
            target: self.target.clone(),
            host: self.host.clone(),
            user: self.user.clone(),
            kind,
            tries_left: None,
            after_key: None,
            title: String::new(),
            instructions: String::new(),
            fields: Vec::new(),
            can_remember: false,
            key_name: None,
            key_file: None,
        }
    }
}

/// One question put to the user, in as many rounds as it takes. However
/// signing in ends (in, out of tries, cancelled, the connection gone), the
/// question is closed when this is dropped, if it was ever asked.
struct Asking<'a> {
    interaction: &'a dyn Interaction,
    id: Id,
    asked: bool,
}

impl<'a> Asking<'a> {
    fn new(interaction: &'a dyn Interaction) -> Self {
        Self {
            interaction,
            id: Id::new_v4(),
            asked: false,
        }
    }

    /// `None` when the user cancelled.
    async fn ask(&mut self, prompt: AuthPrompt) -> Option<PromptReply> {
        self.asked = true;
        self.interaction.prompt(prompt).await
    }
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        if self.asked {
            self.interaction.prompt_closed(self.id);
        }
    }
}

/// The password, asked for up to [`PASSWORD_ATTEMPTS`] times as one
/// question: after a refusal the same question comes again, saying so and
/// how many tries are left.
struct PasswordQuestion<'a> {
    asking: Asking<'a>,
    prompt: AuthPrompt,
    tries_left: u32,
    refused: bool,
}

impl<'a> PasswordQuestion<'a> {
    /// `refused`: a password was turned down already (the saved one).
    fn new(interaction: &'a dyn Interaction, who: &Who, refused: bool, can_remember: bool) -> Self {
        let asking = Asking::new(interaction);
        let mut prompt = who.prompt(asking.id, AuthPromptKind::Password);
        prompt.fields = vec![PromptField {
            label: "Password".into(),
            secret: true,
        }];
        prompt.can_remember = can_remember;
        Self {
            asking,
            prompt,
            tries_left: PASSWORD_ATTEMPTS,
            refused,
        }
    }

    /// The next password to try, or `None` when no tries are left.
    /// [`Error::Cancelled`] when the user would rather not.
    async fn ask(&mut self) -> Result<Option<PromptReply>> {
        if self.tries_left == 0 {
            return Ok(None);
        }
        let mut prompt = self.prompt.clone();
        prompt.kind = if self.refused {
            AuthPromptKind::PasswordAgain
        } else {
            AuthPromptKind::Password
        };
        prompt.tries_left = Some(self.tries_left);
        prompt.title = format!("Password for {} on {}", prompt.user, prompt.host);
        if self.refused {
            prompt.instructions = format!(
                "The server did not accept that password. {} left.",
                tries(self.tries_left)
            );
        }
        let reply = self.asking.ask(prompt).await.ok_or(Error::Cancelled)?;
        self.tries_left -= 1;
        Ok(Some(reply))
    }

    /// The server turned the last password down; `again`: whether it still
    /// takes passwords at all.
    fn refused(&mut self, again: bool) {
        self.refused = true;
        if !again {
            self.tries_left = 0;
        }
    }
}

/// "2 tries", in English for whoever cannot read the kind and count.
fn tries(count: u32) -> String {
    match count {
        1 => "1 try".to_owned(),
        n => format!("{n} tries"),
    }
}

/// The private half of the host's key, ready to sign: read from the vault or
/// from its file, and unlocked with the saved passphrase, with the key kept
/// unlocked since the user typed it, or with a passphrase asked for now. A
/// saved passphrase that no longer opens the key is asked for again.
async fn unlock_key(
    key: &SshKey,
    vault: &Vault,
    who: &Who,
    interaction: &dyn Interaction,
) -> Result<Arc<PrivateKey>> {
    if let Some(private) = vault.unlocked_key(key.id) {
        return Ok(private);
    }
    let text = key.private_text()?;
    match decode_secret_key(&text, None) {
        Ok(private) => return checked(key, private),
        Err(e) if !needs_passphrase(&text, &e) => return Err(e.into()),
        Err(_) => {}
    }
    if let Some(saved) = key.passphrase.clone() {
        match decode(&text, saved).await {
            Ok(private) => return checked(key, private),
            Err(e) => log::warn!("the saved passphrase of {} did not open it: {e}", key.name),
        }
    }

    // One question for every sign-in that needs this key now.
    loop {
        match vault.unlocking(key.id) {
            Unlocking::Unlocked(private) => return Ok(private),
            Unlocking::Wait(answer) => match wait_for_unlock(answer).await {
                Some(UnlockOutcome::Unlocked(private)) => return Ok(private),
                Some(UnlockOutcome::Cancelled) => return Err(Error::Cancelled),
                Some(UnlockOutcome::Failed(message)) => return Err(Error::Invalid(message)),
                // The sign-in asking went away unanswered: ask in its place.
                None => continue,
            },
            Unlocking::Ask(flight) => {
                // Saved by a sign-in that asked while this one was on its way,
                // after this one read the key: no need to ask again.
                if let Some(saved) = vault.key(key.id).and_then(|k| k.passphrase)
                    && key.passphrase.as_ref() != Some(&saved)
                    && let Ok(private) = decode(&text, saved).await
                {
                    let private = checked(key, private)?;
                    flight.finish(UnlockOutcome::Unlocked(private.clone()));
                    return Ok(private);
                }
                let result = ask_passphrase(key, &text, vault, who, interaction).await;
                match &result {
                    Ok(private) => flight.finish(UnlockOutcome::Unlocked(private.clone())),
                    Err(Error::Cancelled) => flight.finish(UnlockOutcome::Cancelled),
                    Err(Error::Invalid(message)) => {
                        flight.finish(UnlockOutcome::Failed(message.clone()))
                    }
                    // Nothing to hand on: the waiting sign-ins try for themselves.
                    Err(_) => drop(flight),
                }
                return result;
            }
        }
    }
}

/// Asks for the passphrase of `key` until it opens the key, and saves it or
/// keeps the key unlocked as the user chose.
async fn ask_passphrase(
    key: &SshKey,
    text: &str,
    vault: &Vault,
    who: &Who,
    interaction: &dyn Interaction,
) -> Result<Arc<PrivateKey>> {
    let mut question = PassphraseQuestion::new(interaction, who, key);
    loop {
        let reply = question.ask().await?;
        let passphrase = reply.values.into_iter().next().unwrap_or_default();
        let private = match decode(text, passphrase.clone()).await {
            Ok(private) => checked(key, private)?,
            Err(_) => {
                question.refused();
                continue;
            }
        };
        if reply.remember {
            if let Err(e) = vault.set_key_passphrase(key.id, Some(passphrase)) {
                log::warn!("could not save the passphrase: {e}");
                vault.keep_unlocked(key.id, private.clone());
            }
        } else {
            // A saved passphrase that no longer opens the key is forgotten,
            // so that it is not tried in vain at every sign-in.
            if key.passphrase.is_some()
                && let Err(e) = vault.set_key_passphrase(key.id, None)
            {
                log::warn!("could not forget the old passphrase: {e}");
            }
            if reply.keep {
                vault.keep_unlocked(key.id, private.clone());
            }
        }
        return Ok(private);
    }
}

/// Decrypting a key is slow on purpose (bcrypt for OpenSSH keys), so it runs
/// off the connection's thread.
async fn decode(text: &str, passphrase: String) -> Result<PrivateKey> {
    let text = text.to_owned();
    tokio::task::spawn_blocking(move || decode_secret_key(&text, Some(&passphrase)))
        .await
        .map_err(|e| Error::invalid(format!("could not unlock the key: {e}")))?
        .map_err(Error::from)
}

fn checked(key: &SshKey, private: PrivateKey) -> Result<Arc<PrivateKey>> {
    key.check_private(&private)?;
    Ok(Arc::new(private))
}

/// The passphrase of a key, asked for as one question until it unlocks the
/// key or the user gives up: a wrong one is checked here, not by the server,
/// so there is no count of tries.
struct PassphraseQuestion<'a> {
    asking: Asking<'a>,
    prompt: AuthPrompt,
    refused: bool,
}

impl<'a> PassphraseQuestion<'a> {
    fn new(interaction: &'a dyn Interaction, who: &Who, key: &SshKey) -> Self {
        let asking = Asking::new(interaction);
        let mut prompt = who.prompt(asking.id, AuthPromptKind::Passphrase);
        prompt.fields = vec![PromptField {
            label: "Passphrase".into(),
            secret: true,
        }];
        prompt.can_remember = true;
        prompt.key_name = Some(key.name.clone());
        prompt.key_file = key.file.clone();
        prompt.title = format!("Passphrase for the key {}", key.name);
        Self {
            asking,
            prompt,
            refused: false,
        }
    }

    /// The next passphrase to try. [`Error::Cancelled`] when the user would rather not.
    async fn ask(&mut self) -> Result<PromptReply> {
        let mut prompt = self.prompt.clone();
        if self.refused {
            prompt.kind = AuthPromptKind::PassphraseAgain;
            prompt.instructions = "That passphrase does not unlock the key.".into();
        }
        self.asking.ask(prompt).await.ok_or(Error::Cancelled)
    }

    fn refused(&mut self) {
        self.refused = true;
    }
}

/// What a server sends to be shown: its words as they are, without the
/// control characters that could make them look like something else (a
/// terminal escape, a line written over).
fn server_words(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect::<String>()
        .trim()
        .to_owned()
}

/// Runs keyboard-interactive, relaying each round of questions to the user as
/// one question. Answers the server turns down are asked for again, as one
/// question that says so and how many tries are left, up to
/// [`PASSWORD_ATTEMPTS`] times, as OpenSSH does: the server may stop sooner
/// by no longer offering the method. Returns `None` on success, or the
/// methods still open on failure.
async fn keyboard_interactive(
    handle: &mut Handle<ClientHandler>,
    who: &Who,
    after_key: Option<String>,
    interaction: &dyn Interaction,
) -> Result<Option<MethodSet>> {
    let mut asking = Asking::new(interaction);
    let mut tries_left = PASSWORD_ATTEMPTS;
    let mut refused = false;
    loop {
        // Whether this try put anything to the user.
        let mut asked = false;
        let mut response = handle
            .authenticate_keyboard_interactive_start(who.user.clone(), None)
            .await?;
        let (remaining, partial) = loop {
            match response {
                KeyboardInteractiveAuthResponse::Success => return Ok(None),
                KeyboardInteractiveAuthResponse::Failure {
                    remaining_methods,
                    partial_success,
                } => break (remaining_methods, partial_success),
                KeyboardInteractiveAuthResponse::InfoRequest {
                    name,
                    instructions,
                    prompts,
                } => {
                    // Servers may send rounds without questions; those are
                    // answered with nothing and must not bother the user.
                    let answers = if prompts.is_empty() {
                        Vec::new()
                    } else {
                        // The first round of a try after a refusal says so.
                        let kind = if refused && !asked {
                            AuthPromptKind::ServerAgain
                        } else {
                            AuthPromptKind::Server
                        };
                        let mut prompt = who.prompt(asking.id, kind);
                        if !asked {
                            prompt.tries_left = Some(tries_left);
                        }
                        prompt.after_key = after_key.clone();
                        // Empty when the server gave the round no name.
                        prompt.title = server_words(&name);
                        prompt.instructions = server_words(&instructions);
                        prompt.fields = prompts
                            .into_iter()
                            .map(|p| PromptField {
                                label: server_words(&p.prompt),
                                secret: !p.echo,
                            })
                            .collect();
                        let count = prompt.fields.len();
                        let mut values = asking.ask(prompt).await.ok_or(Error::Cancelled)?.values;
                        asked = true;
                        // The server wants exactly one answer per question.
                        values.resize(count, String::new());
                        values
                    };
                    response = handle
                        .authenticate_keyboard_interactive_respond(answers)
                        .await?;
                }
            }
        };
        if asked {
            tries_left -= 1;
        }
        // Another try only for answers the user gave and the server turned
        // down, while it still takes them and tries are left. A try that
        // asked nothing would only fail the same way again.
        let again = asked
            && !partial
            && tries_left > 0
            && allows(&remaining, MethodKind::KeyboardInteractive);
        if !again {
            return Ok(Some(remaining));
        }
        refused = true;
    }
}

#[cfg(unix)]
enum AgentResult {
    Cancelled,
    Success,
    /// The server took the key and wants something more.
    Partial {
        name: String,
        remaining: MethodSet,
    },
    Failure {
        remaining: MethodSet,
    },
}

/// Tries the keys held by the SSH agent, if one is running. `None` means there
/// was nothing to try.
#[cfg(unix)]
async fn agent(
    handle: &mut Handle<ClientHandler>,
    who: &Who,
    interaction: &dyn Interaction,
    socket: Option<&str>,
) -> Option<AgentResult> {
    use russh::keys::HashAlg;
    use russh::keys::agent::AgentIdentity;

    let client = match socket {
        Some(path) => russh::keys::agent::client::AgentClient::connect_uds(path)
            .await
            .ok()?,
        None => connect_agent().await?,
    };
    let mut agent = TouchSigner {
        client,
        who,
        interaction,
        cancelled: false,
    };
    let user = who.user.as_str();
    let identities = agent.client.request_identities().await.ok()?;

    let mut last = None;
    let mut identities = identities;
    // OpenSSH agents list the underlying key before its certificate.
    identities.sort_by_key(|id| !matches!(id, AgentIdentity::Certificate { .. }));
    for identity in identities.into_iter().take(MAX_AGENT_KEYS) {
        let key = identity.public_key();
        let hash = if key.algorithm().is_rsa() {
            handle
                .best_supported_rsa_hash()
                .await
                .ok()
                .flatten()
                .flatten()
        } else {
            None
        };
        let name = match identity.comment().trim() {
            "" => key.fingerprint(HashAlg::Sha256).to_string(),
            comment => comment.to_owned(),
        };
        let result = match identity {
            AgentIdentity::Certificate { certificate, .. } => {
                handle
                    .authenticate_certificate_with(user, certificate, hash, &mut agent)
                    .await
            }
            AgentIdentity::PublicKey { key, .. } => {
                handle
                    .authenticate_publickey_with(user, key, hash, &mut agent)
                    .await
            }
        };
        match result {
            Ok(AuthResult::Success) => return Some(AgentResult::Success),
            Ok(AuthResult::Failure {
                remaining_methods,
                partial_success: true,
            }) => {
                return Some(AgentResult::Partial {
                    name,
                    remaining: remaining_methods,
                });
            }
            Ok(AuthResult::Failure {
                remaining_methods, ..
            }) => {
                last = Some(AgentResult::Failure {
                    remaining: remaining_methods,
                })
            }
            Err(_) if agent.cancelled => return Some(AgentResult::Cancelled),
            Err(e) => log::debug!("ssh-agent could not sign: {e}"),
        }
    }
    last
}

/// Only show the touch request once the server actually wants a signature.
#[cfg(unix)]
struct TouchSigner<'a> {
    client: russh::keys::agent::client::AgentClient<tokio::net::UnixStream>,
    who: &'a Who,
    interaction: &'a dyn Interaction,
    cancelled: bool,
}

#[cfg(unix)]
impl russh::Signer for TouchSigner<'_> {
    type Error = russh::AgentAuthError;
    async fn auth_sign(
        &mut self,
        key: &russh::keys::agent::AgentIdentity,
        hash: Option<russh::keys::HashAlg>,
        data: Vec<u8>,
    ) -> std::result::Result<Vec<u8>, Self::Error> {
        let sign = self.client.sign_request(key, hash, data);
        if !matches!(
            key.public_key().algorithm(),
            russh::keys::Algorithm::SkEd25519 | russh::keys::Algorithm::SkEcdsaSha2NistP256
        ) {
            return Ok(sign.await?);
        }
        let mut asking = Asking::new(self.interaction);
        let prompt = self.who.prompt(asking.id, AuthPromptKind::Touch);
        tokio::select! {
            result = sign => Ok(result?),
            _ = asking.ask(prompt) => {
                self.cancelled = true;
                Err(russh::keys::Error::AgentFailure.into())
            }
        }
    }
}

/// The SSH agent of this session (`SSH_AUTH_SOCK`), if one runs.
#[cfg(all(unix, not(test)))]
async fn connect_agent() -> Option<russh::keys::agent::client::AgentClient<tokio::net::UnixStream>>
{
    russh::keys::agent::client::AgentClient::connect_env()
        .await
        .ok()
}

// In unit tests, only an agent a test started itself, and only for that
// test: whatever agent the machine running them has stays out of them.
#[cfg(all(unix, test))]
tokio::task_local! {
    pub(super) static TEST_AGENT: std::path::PathBuf;
}

#[cfg(all(unix, test))]
async fn connect_agent() -> Option<russh::keys::agent::client::AgentClient<tokio::net::UnixStream>>
{
    let path = TEST_AGENT.try_with(Clone::clone).ok()?;
    russh::keys::agent::client::AgentClient::connect_uds(path)
        .await
        .ok()
}

#[cfg(test)]
#[path = "auth_server_tests.rs"]
mod server_tests;

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use async_trait::async_trait;

    use super::*;
    use crate::interaction::{HostKeyDecision, HostKeyRequest};

    /// Gives the replies it holds, in order, and notes what it was asked.
    #[derive(Default)]
    struct Person {
        replies: Mutex<VecDeque<Option<PromptReply>>>,
        asked: Mutex<Vec<AuthPrompt>>,
        closed: Mutex<Vec<Id>>,
    }

    impl Person {
        fn typing(passwords: &[&str]) -> Self {
            let person = Self::default();
            person
                .replies
                .lock()
                .unwrap()
                .extend(passwords.iter().map(|p| {
                    Some(PromptReply {
                        values: vec![(*p).to_owned()],
                        remember: false,
                        keep: false,
                    })
                }));
            person
        }
    }

    #[async_trait]
    impl Interaction for Person {
        async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
            HostKeyDecision::Reject
        }
        async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
            self.asked.lock().unwrap().push(prompt);
            self.replies.lock().unwrap().pop_front().flatten()
        }
        fn prompt_closed(&self, question: Id) {
            self.closed.lock().unwrap().push(question);
        }
    }

    fn who() -> Who {
        Who {
            target: "admin@192.0.2.40".into(),
            host: "nas".into(),
            user: "admin".into(),
        }
    }

    /// Runs the password question against a server that takes `right` and,
    /// while `takes_passwords` says so, keeps taking passwords. Returns
    /// whether the user got in.
    async fn sign_in(
        person: &Person,
        saved_refused: bool,
        right: &str,
        takes_passwords: impl Fn(usize) -> bool,
    ) -> Result<bool> {
        let mut question = PasswordQuestion::new(person, &who(), saved_refused, true);
        let mut tried = 0;
        while let Some(reply) = question.ask().await? {
            if reply.values[0] == right {
                return Ok(true);
            }
            tried += 1;
            question.refused(takes_passwords(tried));
        }
        Ok(false)
    }

    fn tries_left(person: &Person) -> Vec<(AuthPromptKind, Option<u32>)> {
        person
            .asked
            .lock()
            .unwrap()
            .iter()
            .map(|p| (p.kind, p.tries_left))
            .collect()
    }

    #[tokio::test]
    async fn three_wrong_passwords_and_the_question_gives_up() {
        let person = Person::typing(&["a", "b", "c", "never asked"]);
        assert!(!sign_in(&person, false, "right", |_| true).await.unwrap());
        assert_eq!(
            tries_left(&person),
            [
                (AuthPromptKind::Password, Some(3)),
                (AuthPromptKind::PasswordAgain, Some(2)),
                (AuthPromptKind::PasswordAgain, Some(1)),
            ]
        );
        let asked = person.asked.lock().unwrap();
        // One question in three rounds, closed once at the end.
        let question = asked[0].question;
        assert!(asked.iter().all(|p| p.question == question));
        assert_eq!(*person.closed.lock().unwrap(), [question]);
        assert_eq!(asked[0].title, "Password for admin on nas");
        assert_eq!(asked[0].instructions, "");
        assert_eq!(
            asked[1].instructions,
            "The server did not accept that password. 2 tries left."
        );
        assert_eq!(
            asked[2].instructions,
            "The server did not accept that password. 1 try left."
        );
        assert!(
            asked
                .iter()
                .all(|p| p.can_remember && p.fields.len() == 1 && p.fields[0].secret)
        );
    }

    #[tokio::test]
    async fn the_right_password_ends_the_question() {
        let person = Person::typing(&["wrong", "right"]);
        assert!(sign_in(&person, false, "right", |_| true).await.unwrap());
        assert_eq!(
            tries_left(&person),
            [
                (AuthPromptKind::Password, Some(3)),
                (AuthPromptKind::PasswordAgain, Some(2)),
            ]
        );
        assert_eq!(person.closed.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_refused_saved_password_is_said_at_once() {
        let person = Person::typing(&["right"]);
        assert!(sign_in(&person, true, "right", |_| true).await.unwrap());
        assert_eq!(
            tries_left(&person),
            [(AuthPromptKind::PasswordAgain, Some(3))]
        );
    }

    #[tokio::test]
    async fn a_server_done_with_passwords_ends_the_question_early() {
        let person = Person::typing(&["a", "b", "c"]);
        assert!(
            !sign_in(&person, false, "right", |tried| tried < 2)
                .await
                .unwrap()
        );
        assert_eq!(person.asked.lock().unwrap().len(), 2);
        assert_eq!(person.closed.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn cancelling_ends_signing_in_and_closes_the_question() {
        let person = Person::typing(&["wrong"]);
        person.replies.lock().unwrap().push_back(None);
        let result = sign_in(&person, false, "right", |_| true).await;
        assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
        assert_eq!(person.asked.lock().unwrap().len(), 2);
        assert_eq!(person.closed.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_question_never_asked_is_never_closed() {
        let person = Person::default();
        drop(PasswordQuestion::new(&person, &who(), false, true));
        assert!(person.closed.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_quick_connection_does_not_offer_to_remember_a_password() {
        let person = Person::default();
        let mut question = PasswordQuestion::new(&person, &who(), false, false);
        assert!(matches!(question.ask().await, Err(Error::Cancelled)));
        assert!(!person.asked.lock().unwrap()[0].can_remember);
    }

    #[test]
    fn the_servers_words_lose_their_control_characters() {
        assert_eq!(
            server_words("  Verification code:\u{1b}[2J\r\n\tnext\u{7}  "),
            "Verification code:[2J\n\tnext"
        );
        assert_eq!(server_words(""), "");
        let long = "x".repeat(10_000);
        assert_eq!(server_words(&long), long);
    }

    // ---- the passphrase of a key -------------------------------------------

    use russh::keys::ssh_key::LineEnding;
    use russh::keys::{Algorithm, HashAlg};

    use crate::model::KeyImport;
    use crate::vault::keystore::MemoryKeyStore;
    use crate::vault::lock::LockEvent;

    fn reply(passphrase: &str, remember: bool, keep: bool) -> Option<PromptReply> {
        Some(PromptReply {
            values: vec![passphrase.to_owned()],
            remember,
            keep,
        })
    }

    impl Person {
        fn replying(replies: Vec<Option<PromptReply>>) -> Self {
            let person = Self::default();
            person.replies.lock().unwrap().extend(replies);
            person
        }

        fn kinds(&self) -> Vec<AuthPromptKind> {
            self.asked.lock().unwrap().iter().map(|p| p.kind).collect()
        }
    }

    /// A vault in a folder of its own, with a key locked with "correct
    /// horse" whose passphrase it does not keep; kept in a file with `file`.
    struct Locked {
        dir: std::path::PathBuf,
        vault: Vault,
        key: Id,
        fingerprint: String,
    }

    impl Locked {
        fn new(file: bool) -> Self {
            let dir = std::env::temp_dir().join(format!("sshterm-auth-{}", Id::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
            let mut rng = rand::rng();
            let private = PrivateKey::random(&mut rng, Algorithm::Ed25519).unwrap();
            let text = private
                .encrypt(&mut rng, "correct horse")
                .unwrap()
                .to_openssh(LineEnding::LF)
                .unwrap()
                .to_string();
            let path = dir.join("id_ed25519");
            std::fs::write(&path, &text).unwrap();
            let view = vault
                .import_key(KeyImport {
                    name: "homelab".into(),
                    private_key: text,
                    passphrase: None,
                    save_passphrase: true,
                    file: file.then(|| path.display().to_string()),
                })
                .unwrap();
            Self {
                dir,
                vault,
                key: view.id,
                fingerprint: view.fingerprint,
            }
        }

        async fn unlock(&self, person: &Person) -> Result<Arc<PrivateKey>> {
            self.unlock_with(person).await
        }

        async fn unlock_with(&self, interaction: &dyn Interaction) -> Result<Arc<PrivateKey>> {
            let key = self.vault.key(self.key).unwrap();
            unlock_key(&key, &self.vault, &who(), interaction).await
        }

        fn opens(&self, private: &PrivateKey) -> bool {
            private
                .public_key()
                .fingerprint(HashAlg::Sha256)
                .to_string()
                == self.fingerprint
        }
    }

    impl Drop for Locked {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[tokio::test]
    async fn a_locked_key_asks_until_the_passphrase_opens_it() {
        let locked = Locked::new(true);
        let person = Person::replying(vec![
            reply("wrong", false, false),
            reply("", false, false),
            reply("correct horse", false, false),
        ]);
        let private = locked.unlock(&person).await.unwrap();
        assert!(locked.opens(&private));
        assert_eq!(
            person.kinds(),
            [
                AuthPromptKind::Passphrase,
                AuthPromptKind::PassphraseAgain,
                AuthPromptKind::PassphraseAgain,
            ]
        );
        let asked = person.asked.lock().unwrap().clone();
        let question = asked[0].question;
        assert!(asked.iter().all(|p| p.question == question));
        assert_eq!(*person.closed.lock().unwrap(), [question]);
        assert_eq!(asked[0].title, "Passphrase for the key homelab");
        assert_eq!(asked[0].key_name.as_deref(), Some("homelab"));
        assert!(
            asked[0]
                .key_file
                .as_deref()
                .unwrap()
                .ends_with("id_ed25519")
        );
        assert_eq!(asked[0].tries_left, None);
        assert_eq!(asked[0].instructions, "");
        assert_eq!(
            asked[1].instructions,
            "That passphrase does not unlock the key."
        );
        assert!(asked.iter().all(|p| p.can_remember && p.fields[0].secret));

        // Neither saved nor kept: the next sign-in asks again.
        assert_eq!(locked.vault.key(locked.key).unwrap().passphrase, None);
        let again = Person::replying(vec![reply("correct horse", false, false)]);
        locked.unlock(&again).await.unwrap();
        assert_eq!(again.kinds(), [AuthPromptKind::Passphrase]);
    }

    #[tokio::test]
    async fn kept_unlocked_it_is_not_asked_for_again_until_the_vault_locks() {
        let locked = Locked::new(true);
        let person = Person::replying(vec![reply("correct horse", false, true)]);
        locked.unlock(&person).await.unwrap();
        let quiet = Person::default();
        let private = locked.unlock(&quiet).await.unwrap();
        assert!(locked.opens(&private));
        assert!(quiet.asked.lock().unwrap().is_empty());
        // Kept in memory only.
        assert_eq!(locked.vault.key(locked.key).unwrap().passphrase, None);

        locked.vault.lock(LockEvent::Manual).unwrap();
        locked.vault.unlock(LockEvent::Password).unwrap();
        let asked = Person::replying(vec![reply("correct horse", false, false)]);
        locked.unlock(&asked).await.unwrap();
        assert_eq!(asked.kinds(), [AuthPromptKind::Passphrase]);
    }

    #[tokio::test]
    async fn a_saved_passphrase_is_not_asked_for_and_a_stale_one_is() {
        let locked = Locked::new(false);
        let person = Person::replying(vec![reply("correct horse", true, false)]);
        locked.unlock(&person).await.unwrap();
        let key = locked.vault.key(locked.key).unwrap();
        assert_eq!(key.passphrase.as_deref(), Some("correct horse"));
        assert_eq!(person.asked.lock().unwrap()[0].key_file, None);
        let quiet = Person::default();
        locked.unlock(&quiet).await.unwrap();
        assert!(quiet.asked.lock().unwrap().is_empty());

        // The key's passphrase changed since it was saved: asked, plainly.
        locked
            .vault
            .set_key_passphrase(locked.key, Some("old".into()))
            .unwrap();
        let asked = Person::replying(vec![reply("correct horse", false, false)]);
        locked.unlock(&asked).await.unwrap();
        assert_eq!(asked.kinds(), [AuthPromptKind::Passphrase]);
        // Not saved again: the stale one is gone rather than tried each time.
        assert_eq!(locked.vault.key(locked.key).unwrap().passphrase, None);
    }

    #[tokio::test]
    async fn cancelling_the_passphrase_ends_signing_in() {
        let locked = Locked::new(true);
        let person = Person::replying(vec![reply("wrong", false, true), None]);
        let result = locked.unlock(&person).await;
        assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
        assert_eq!(person.closed.lock().unwrap().len(), 1);
        assert!(locked.vault.unlocked_key(locked.key).is_none());
    }

    #[tokio::test]
    async fn a_key_file_that_is_gone_or_another_key_is_said_so_without_asking() {
        let locked = Locked::new(true);
        let file = locked.dir.join("id_ed25519");
        let other = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        std::fs::write(&file, other.to_openssh(LineEnding::LF).unwrap().as_bytes()).unwrap();
        let person = Person::default();
        let error = locked.unlock(&person).await.unwrap_err();
        assert_eq!(error.describe().code, "keyFileChanged");

        std::fs::remove_file(&file).unwrap();
        let error = locked.unlock(&person).await.unwrap_err();
        assert_eq!(error.describe().code, "keyFileUnreadable");
        assert!(person.asked.lock().unwrap().is_empty());
    }

    // ---- several sign-ins with one locked key ------------------------------

    /// A person who answers only once let to, so that every sign-in has
    /// come to the question before the first answer.
    struct Slow {
        person: Person,
        go: tokio::sync::Semaphore,
    }

    impl Slow {
        fn new(person: Person) -> Self {
            Self {
                person,
                go: tokio::sync::Semaphore::new(0),
            }
        }

        /// Lets every question through, once the sign-ins are all waiting.
        async fn answer(&self) {
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
            self.go.add_permits(100);
        }
    }

    #[async_trait]
    impl Interaction for Slow {
        async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
            HostKeyDecision::Reject
        }
        async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
            self.go.acquire().await.unwrap().forget();
            self.person.prompt(prompt).await
        }
        fn prompt_closed(&self, question: Id) {
            self.person.prompt_closed(question);
        }
    }

    #[tokio::test]
    async fn three_sign_ins_with_one_locked_key_ask_once() {
        let locked = Locked::new(true);
        let slow = Slow::new(Person::replying(vec![reply("correct horse", false, false)]));
        let (a, b, c, ()) = tokio::join!(
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            slow.answer(),
        );
        let (a, b, c) = (a.unwrap(), b.unwrap(), c.unwrap());
        assert!(locked.opens(&a));
        assert!(Arc::ptr_eq(&a, &b) && Arc::ptr_eq(&a, &c));
        assert_eq!(slow.person.kinds(), [AuthPromptKind::Passphrase]);
        assert_eq!(slow.person.closed.lock().unwrap().len(), 1);

        // Not kept: the waiting sign-ins used it once, and the next one asks.
        assert!(locked.vault.unlocked_key(locked.key).is_none());
        let next = Person::replying(vec![reply("correct horse", false, false)]);
        locked.unlock(&next).await.unwrap();
        assert_eq!(next.kinds(), [AuthPromptKind::Passphrase]);
    }

    #[tokio::test]
    async fn a_wrong_passphrase_is_asked_again_in_the_one_question_for_all() {
        let locked = Locked::new(false);
        let slow = Slow::new(Person::replying(vec![
            reply("wrong", false, true),
            reply("correct horse", false, true),
        ]));
        let (a, b, c, ()) = tokio::join!(
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            slow.answer(),
        );
        assert!(a.is_ok() && b.is_ok() && c.is_ok());
        assert_eq!(
            slow.person.kinds(),
            [AuthPromptKind::Passphrase, AuthPromptKind::PassphraseAgain]
        );
        let asked = slow.person.asked.lock().unwrap().clone();
        assert_eq!(asked[0].question, asked[1].question);
        // Kept until Elti quits: the next sign-in does not ask.
        let quiet = Person::default();
        locked.unlock(&quiet).await.unwrap();
        assert!(quiet.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancelling_the_one_question_stops_every_sign_in_waiting_for_it() {
        let locked = Locked::new(true);
        let slow = Slow::new(Person::replying(vec![None]));
        let (a, b, c, ()) = tokio::join!(
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            slow.answer(),
        );
        for result in [a, b, c] {
            assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
        }
        assert_eq!(slow.person.kinds(), [AuthPromptKind::Passphrase]);
        assert_eq!(slow.person.closed.lock().unwrap().len(), 1);
        // Over: the next sign-in asks anew.
        let next = Person::replying(vec![reply("correct horse", false, false)]);
        locked.unlock(&next).await.unwrap();
        assert_eq!(next.kinds(), [AuthPromptKind::Passphrase]);
    }

    #[tokio::test]
    async fn when_the_sign_in_asking_goes_away_another_asks_in_its_place() {
        let locked = Locked::new(true);
        let slow = Slow::new(Person::replying(vec![reply("correct horse", false, false)]));
        let release = async {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            slow.go.add_permits(100);
        };
        let (gone, b, c, ()) = tokio::join!(
            tokio::time::timeout(
                std::time::Duration::from_millis(50),
                locked.unlock_with(&slow)
            ),
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            release,
        );
        assert!(gone.is_err(), "the first sign-in was given up on");
        let (b, c) = (b.unwrap(), c.unwrap());
        assert!(Arc::ptr_eq(&b, &c));
        // The question of the one gone was withdrawn; one more was asked.
        assert_eq!(slow.person.kinds(), [AuthPromptKind::Passphrase]);
        assert_eq!(slow.person.closed.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_sign_in_that_read_the_key_before_the_passphrase_was_saved_does_not_ask() {
        let locked = Locked::new(true);
        // Read before another sign-in asked and saved the passphrase.
        let before = locked.vault.key(locked.key).unwrap();
        let person = Person::replying(vec![reply("correct horse", true, false)]);
        locked.unlock(&person).await.unwrap();
        assert!(locked.vault.unlocked_key(locked.key).is_none());

        let quiet = Person::default();
        let private = unlock_key(&before, &locked.vault, &who(), &quiet)
            .await
            .unwrap();
        assert!(locked.opens(&private));
        assert!(quiet.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn three_sign_ins_that_save_the_passphrase_ask_once() {
        let locked = Locked::new(true);
        let slow = Slow::new(Person::replying(vec![reply("correct horse", true, false)]));
        let (a, b, c, ()) = tokio::join!(
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            locked.unlock_with(&slow),
            slow.answer(),
        );
        assert!(a.is_ok() && b.is_ok() && c.is_ok());
        assert_eq!(slow.person.kinds(), [AuthPromptKind::Passphrase]);
        let quiet = Person::default();
        locked.unlock(&quiet).await.unwrap();
        assert!(quiet.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_key_without_a_passphrase_opens_at_once() {
        let dir = std::env::temp_dir().join(format!("sshterm-auth-{}", Id::new_v4()));
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let view = vault.generate_key("plain".into()).unwrap();
        let person = Person::default();
        let key = vault.key(view.id).unwrap();
        unlock_key(&key, &vault, &who(), &person).await.unwrap();
        assert!(person.asked.lock().unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
