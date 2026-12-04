//! Authentication, in the order OpenSSH users expect: the key saved for the
//! host, the saved password, the SSH agent, then whatever the server asks for
//! interactively, then a password typed in.

use std::sync::Arc;

use russh::client::{AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{PrivateKeyWithHashAlg, decode_secret_key};
use russh::{MethodKind, MethodSet};

use super::SshContext;
use super::handler::ClientHandler;
use crate::error::{Error, Result};
use crate::interaction::{AuthPrompt, AuthPromptKind, Interaction, PromptField, PromptReply};
use crate::model::{Host, Id};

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
        let private = decode_secret_key(&key.private_key, key.passphrase.as_deref())?;
        let hash = handle.best_supported_rsa_hash().await?.flatten();
        let signer = PrivateKeyWithHashAlg::new(Arc::new(private), hash);
        match handle.authenticate_publickey(user, signer).await? {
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
        match agent(handle, user).await {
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
        let mut question = PasswordQuestion::new(&*ctx.interaction, &who, saved_refused);
        while let Some(reply) = question.ask().await? {
            let password = reply.values.into_iter().next().unwrap_or_default();
            match handle
                .authenticate_password(user, password.as_str())
                .await?
            {
                AuthResult::Success => {
                    if reply.remember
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
    fn new(interaction: &'a dyn Interaction, who: &Who, refused: bool) -> Self {
        let asking = Asking::new(interaction);
        let mut prompt = who.prompt(asking.id, AuthPromptKind::Password);
        prompt.fields = vec![PromptField {
            label: "Password".into(),
            secret: true,
        }];
        prompt.can_remember = true;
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

/// Runs a keyboard-interactive exchange, relaying each round of questions to
/// the user as one question. Returns `None` on success, or the methods still
/// open on failure.
async fn keyboard_interactive(
    handle: &mut Handle<ClientHandler>,
    who: &Who,
    after_key: Option<String>,
    interaction: &dyn Interaction,
) -> Result<Option<MethodSet>> {
    let mut asking = Asking::new(interaction);
    let mut response = handle
        .authenticate_keyboard_interactive_start(who.user.clone(), None)
        .await?;
    loop {
        match response {
            KeyboardInteractiveAuthResponse::Success => return Ok(None),
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods, ..
            } => {
                return Ok(Some(remaining_methods));
            }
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
                    let mut prompt = who.prompt(asking.id, AuthPromptKind::Server);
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
                    // The server wants exactly one answer per question.
                    values.resize(count, String::new());
                    values
                };
                response = handle
                    .authenticate_keyboard_interactive_respond(answers)
                    .await?;
            }
        }
    }
}

#[cfg(unix)]
enum AgentResult {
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
async fn agent(handle: &mut Handle<ClientHandler>, user: &str) -> Option<AgentResult> {
    use russh::keys::HashAlg;
    use russh::keys::agent::AgentIdentity;
    use russh::keys::agent::client::AgentClient;

    let mut agent = AgentClient::connect_env().await.ok()?;
    let identities = agent.request_identities().await.ok()?;

    let mut last = None;
    let keys = identities
        .into_iter()
        .filter_map(|identity| match identity {
            AgentIdentity::PublicKey { key, comment } => Some((key, comment)),
            AgentIdentity::Certificate { .. } => None,
        });
    for (key, comment) in keys.take(MAX_AGENT_KEYS) {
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
        let name = match comment.trim() {
            "" => key.fingerprint(HashAlg::Sha256).to_string(),
            comment => comment.to_owned(),
        };
        match handle
            .authenticate_publickey_with(user, key, hash, &mut agent)
            .await
        {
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
            Err(e) => log::debug!("ssh-agent could not sign: {e}"),
        }
    }
    last
}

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
        let mut question = PasswordQuestion::new(person, &who(), saved_refused);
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
        drop(PasswordQuestion::new(&person, &who(), false));
        assert!(person.closed.lock().unwrap().is_empty());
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
}
