//! Putting a public key into `authorized_keys` on a host: what `ssh-copy-id`
//! does, over a connection the core already knows how to make.
//!
//! The work is one POSIX shell script handed to `sh`, so the user's login
//! shell (fish, csh) does not matter as long as it can start `sh`. The key
//! goes in once: a line that already carries the same key, whatever its
//! comment, counts as there. A new `.ssh` folder and file are made private;
//! existing ones keep the permissions they have.

use std::time::Duration;

use serde::Serialize;

use crate::error::{Error, Result};
use crate::exec::{self, Stream};
use crate::ssh::SshClient;

/// Where `authorized_keys` lives on an ordinary Unix host.
pub const DEFAULT_SSH_DIR: &str = "$HOME/.ssh";

/// Long enough for a slow host; the script itself is instant.
const LIMIT: Duration = Duration::from_secs(30);

/// What installing a key found on the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Installed {
    /// The key was added.
    Added,
    /// The key was there already; nothing was changed.
    AlreadyThere,
}

/// Adds `public_key` (one `authorized_keys` line) to `authorized_keys` in
/// `ssh_dir` on the host behind `client`. `ssh_dir` is expanded by the shell
/// there: [`DEFAULT_SSH_DIR`] means the user's own.
pub async fn install(client: &SshClient, public_key: &str, ssh_dir: &str) -> Result<Installed> {
    let script = script(public_key, ssh_dir)?;
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let status = exec::run(client, &script, Some(LIMIT), |stream, bytes| match stream {
        Stream::Stdout => out.extend_from_slice(bytes),
        Stream::Stderr => err.extend_from_slice(bytes),
    })
    .await?;

    let said = String::from_utf8_lossy(&out);
    match (status.exit_code, said.trim()) {
        (Some(0), "added") => Ok(Installed::Added),
        (Some(0), "there") => Ok(Installed::AlreadyThere),
        _ if status.timed_out => Err(Error::coded(
            "keyInstallTimeout",
            format!(
                "{} did not finish adding the key in {} s",
                client.target,
                LIMIT.as_secs()
            ),
            [
                ("target", client.target.clone()),
                ("seconds", LIMIT.as_secs().to_string()),
            ],
        )),
        _ => {
            let reason = String::from_utf8_lossy(&err).trim().to_string();
            let target = client.target.clone();
            Err(if reason.is_empty() {
                Error::coded(
                    "keyInstallFailed",
                    format!("{target} could not add the key"),
                    [("target", target)],
                )
            } else {
                Error::coded(
                    "keyInstallFailedWhy",
                    format!("{target} could not add the key: {reason}"),
                    [("target", target), ("reason", reason)],
                )
            })
        }
    }
}

/// The command line that does the work. The key is checked rather than
/// quoted: its type and body can only be what a public key is made of, and
/// anything unusual in its comment is replaced, so nothing in it can reach
/// the shell as syntax.
fn script(public_key: &str, ssh_dir: &str) -> Result<String> {
    let mut fields = public_key.split_whitespace();
    let (Some(kind), Some(body)) = (fields.next(), fields.next()) else {
        return Err(Error::coded("notPublicKey", "this is not a public key", []));
    };
    let kind_ok = kind
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '@'));
    let body_ok = body
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '='));
    if !kind_ok || !body_ok {
        return Err(Error::coded("notPublicKey", "this is not a public key", []));
    }
    let comment: String = fields
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric()
                || matches!(c, ' ' | '@' | '.' | '_' | '-' | '+' | ':' | ',')
            {
                c
            } else {
                '_'
            }
        })
        .collect();
    let line = if comment.is_empty() {
        format!("{kind} {body}")
    } else {
        format!("{kind} {body} {comment}")
    };
    if ssh_dir.contains(['"', '\'', '`', '\\', '\n']) {
        return Err(Error::coded(
            "authorizedKeysFolder",
            "the folder for authorized_keys cannot be used",
            [],
        ));
    }

    // One line, so that any login shell can pass it on to sh unchanged.
    let steps = [
        "umask 077".to_string(),
        format!("d=\"{ssh_dir}\""),
        "f=\"$d/authorized_keys\"".to_string(),
        "mkdir -p \"$d\" || exit 1".to_string(),
        format!("if [ -f \"$f\" ] && grep -qF \"{kind} {body}\" \"$f\"; then echo there; exit 0; fi"),
        // A last line without its line break would run into the new one.
        "if [ -s \"$f\" ] && [ -n \"$(tail -c 1 \"$f\")\" ]; then echo >> \"$f\" || exit 1; fi".to_string(),
        format!("echo \"{line}\" >> \"$f\" || exit 1"),
        "if command -v restorecon >/dev/null 2>&1; then restorecon -F \"$d\" \"$f\" >/dev/null 2>&1; fi".to_string(),
        "echo added".to_string(),
    ];
    Ok(format!("sh -c '{}'", steps.join("; ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPk4Wm7QxT2cVb9LzN1sRy5HdGa8JoUe3XiC6tYkB0Mf";

    #[test]
    fn a_key_goes_in_as_one_line_with_a_safe_comment() {
        let plain = script(&format!("{KEY} deploy@laptop"), DEFAULT_SSH_DIR).unwrap();
        assert!(plain.starts_with("sh -c '") && plain.ends_with('\''));
        assert_eq!(plain.matches('\'').count(), 2, "{plain}");
        assert!(!plain.contains('\n'));
        assert!(plain.contains(&format!("echo \"{KEY} deploy@laptop\"")));
        assert!(plain.contains(&format!("grep -qF \"{KEY}\"")));

        let odd = script(
            &format!("{KEY} it's $(rm -rf ~) `x` \"q\""),
            DEFAULT_SSH_DIR,
        )
        .unwrap();
        assert_eq!(odd.matches('\'').count(), 2, "{odd}");
        assert!(!odd.contains("$(rm") && !odd.contains('`'));
    }

    #[test]
    fn what_is_not_a_public_key_is_refused() {
        assert!(script("ssh-ed25519", DEFAULT_SSH_DIR).is_err());
        assert!(script("ssh-ed25519 AAAA'; rm -rf ~", DEFAULT_SSH_DIR).is_err());
        assert!(script("ssh-ed25519$(x) AAAA", DEFAULT_SSH_DIR).is_err());
        assert!(script(KEY, "/tmp/it's").is_err());
    }
}
