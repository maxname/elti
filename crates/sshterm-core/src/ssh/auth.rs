//! Authentication, in the order OpenSSH users expect: the key saved for the
//! host, the saved password, the SSH agent, then whatever the server asks for
//! interactively.

use std::sync::Arc;

use russh::client::{AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{PrivateKeyWithHashAlg, decode_secret_key};
use russh::{MethodKind, MethodSet};

use super::SshContext;
use super::handler::ClientHandler;
use crate::error::{Error, Result};
use crate::interaction::{AuthPrompt, AuthPromptKind, PromptField};
use crate::model::Host;

const PASSWORD_ATTEMPTS: usize = 3;
/// Servers cut the connection after a few failed attempts (OpenSSH: 6), so an
/// agent holding many keys must not be allowed to use them all up.
#[cfg(unix)]
const MAX_AGENT_KEYS: usize = 4;

pub(super) async fn authenticate(
    handle: &mut Handle<ClientHandler>,
    host: &Host,
    ctx: &SshContext,
) -> Result<()> {
    let user = host.username.as_str();
    let target = format!("{user}@{}", host.address);

    // "none" never succeeds on a normal server, but the refusal lists the
    // methods that are worth trying.
    let mut methods = match handle.authenticate_none(user).await? {
        AuthResult::Success => return Ok(()),
        AuthResult::Failure {
            remaining_methods, ..
        } => remaining_methods,
    };

    if allows(&methods, MethodKind::PublicKey)
        && let Some(key) = host.key_id.and_then(|id| ctx.vault.key(id))
    {
        let private = decode_secret_key(&key.private_key, key.passphrase.as_deref())?;
        let hash = handle.best_supported_rsa_hash().await?.flatten();
        let key = PrivateKeyWithHashAlg::new(Arc::new(private), hash);
        match handle.authenticate_publickey(user, key).await? {
            AuthResult::Success => return Ok(()),
            AuthResult::Failure {
                remaining_methods, ..
            } => methods = remaining_methods,
        }
    }

    if allows(&methods, MethodKind::Password)
        && let Some(password) = host.password.as_deref()
    {
        match handle.authenticate_password(user, password).await? {
            AuthResult::Success => return Ok(()),
            AuthResult::Failure {
                remaining_methods, ..
            } => methods = remaining_methods,
        }
    }

    #[cfg(unix)]
    if ctx.settings.use_agent && allows(&methods, MethodKind::PublicKey) {
        match agent(handle, user).await {
            Some(AuthResult::Success) => return Ok(()),
            Some(AuthResult::Failure {
                remaining_methods, ..
            }) => methods = remaining_methods,
            None => {}
        }
    }

    if allows(&methods, MethodKind::KeyboardInteractive) {
        match keyboard_interactive(handle, &target, ctx).await? {
            None => return Ok(()),
            Some(remaining) => methods = remaining,
        }
    }

    if allows(&methods, MethodKind::Password) {
        for attempt in 0..PASSWORD_ATTEMPTS {
            let reply = ctx
                .interaction
                .prompt(AuthPrompt {
                    target: target.clone(),
                    kind: if attempt == 0 {
                        AuthPromptKind::Password
                    } else {
                        AuthPromptKind::PasswordAgain
                    },
                    title: "Password".into(),
                    instructions: if attempt == 0 {
                        String::new()
                    } else {
                        "That password was not accepted. Try again.".into()
                    },
                    fields: vec![PromptField {
                        label: "Password".into(),
                        secret: true,
                    }],
                    can_remember: true,
                })
                .await
                .ok_or(Error::Cancelled)?;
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
                    return Ok(());
                }
                AuthResult::Failure {
                    remaining_methods, ..
                } => {
                    if !allows(&remaining_methods, MethodKind::Password) {
                        break;
                    }
                }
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

/// Runs a keyboard-interactive exchange, relaying each round of questions to
/// the user. Returns `None` on success, or the methods still open on failure.
async fn keyboard_interactive(
    handle: &mut Handle<ClientHandler>,
    target: &str,
    ctx: &SshContext,
) -> Result<Option<MethodSet>> {
    let user = target.split('@').next().unwrap_or_default().to_string();
    let mut response = handle
        .authenticate_keyboard_interactive_start(user, None)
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
                    ctx.interaction
                        .prompt(AuthPrompt {
                            target: target.to_string(),
                            kind: AuthPromptKind::Server,
                            // Empty when the server gave the round no name:
                            // the app has its own word for it.
                            title: name,
                            instructions,
                            fields: prompts
                                .into_iter()
                                .map(|p| PromptField {
                                    label: p.prompt.trim().trim_end_matches(':').to_string(),
                                    secret: !p.echo,
                                })
                                .collect(),
                            can_remember: false,
                        })
                        .await
                        .ok_or(Error::Cancelled)?
                        .values
                };
                response = handle
                    .authenticate_keyboard_interactive_respond(answers)
                    .await?;
            }
        }
    }
}

/// Tries the keys held by the SSH agent, if one is running. `None` means there
/// was nothing to try.
#[cfg(unix)]
async fn agent(handle: &mut Handle<ClientHandler>, user: &str) -> Option<AuthResult> {
    use russh::keys::agent::AgentIdentity;
    use russh::keys::agent::client::AgentClient;

    let mut agent = AgentClient::connect_env().await.ok()?;
    let identities = agent.request_identities().await.ok()?;

    let mut last = None;
    let keys = identities
        .into_iter()
        .filter_map(|identity| match identity {
            AgentIdentity::PublicKey { key, .. } => Some(key),
            AgentIdentity::Certificate { .. } => None,
        });
    for key in keys.take(MAX_AGENT_KEYS) {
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
        match handle
            .authenticate_publickey_with(user, key, hash, &mut agent)
            .await
        {
            Ok(AuthResult::Success) => return Some(AuthResult::Success),
            Ok(failure) => last = Some(failure),
            Err(e) => log::debug!("ssh-agent could not sign: {e}"),
        }
    }
    last
}
