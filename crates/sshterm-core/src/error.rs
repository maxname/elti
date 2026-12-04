//! Error type shared by the whole core.
//!
//! Every error has an English message (what the command line prints) and a
//! stable code with named values ([`Error::describe`]): the app finds its
//! own words for it by the code, in the language it is set to, and falls back
//! to the message for a code it does not know.

use std::collections::BTreeMap;
use std::fmt;

use serde::Serialize;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0} not found")]
    NotFound(&'static str),

    /// Bad input or a state the user can fix.
    #[error("{0}")]
    Invalid(Message),

    #[error("vault: {0}")]
    Vault(String),

    /// A change was attempted on a vault opened with
    /// [`crate::vault::Vault::open_read_only`].
    #[error("the vault is open read-only here: make this change in Elti")]
    ReadOnly,

    /// The vault is locked ([`crate::vault::Vault::lock`]): in the app until
    /// the user unlocks it, and beside it (the `elti` command line) for as
    /// long as the app keeps it locked.
    #[error("the vault is locked in Elti: unlock it there, then try again")]
    Locked,

    #[error(
        "the host key of {host}:{port} has changed (known {expected}, offered {actual}). \
         If this is expected, remove the old entry in Known Hosts and reconnect."
    )]
    HostKeyChanged {
        host: String,
        port: u16,
        expected: String,
        actual: String,
    },

    #[error("the host key of {host}:{port} was not accepted")]
    HostKeyRejected { host: String, port: u16 },

    #[error("authentication failed for {user}@{host}")]
    AuthFailed { user: String, host: String },

    #[error("connection to {0} timed out")]
    Timeout(String),

    #[error("cancelled")]
    Cancelled,

    #[error("{0} is not available on this platform")]
    Unsupported(&'static str),

    #[error(transparent)]
    Ssh(#[from] russh::Error),

    #[error("key: {0}")]
    Key(#[from] russh::keys::Error),

    #[error("{}", sftp_message(.0))]
    Sftp(#[from] russh_sftp::client::error::Error),

    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error("serialization: {0}")]
    Json(#[from] serde_json::Error),
}

/// The words of an [`Error::Invalid`]: the English text, and the code and
/// values to say it in another language. Code `invalid` has no translation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    pub code: &'static str,
    pub args: Vec<(&'static str, String)>,
    pub text: String,
    /// The error underneath, whose translation stands for `{{reason}}`.
    pub cause: Option<Box<Described>>,
}

impl fmt::Display for Message {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

impl Error {
    /// A message without a code: it is shown in English whatever the language.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::coded("invalid", message, [])
    }

    /// A message the app can translate: `code` names it, `args` are the
    /// values its translation puts in, `text` is the English.
    pub fn coded<const N: usize>(
        code: &'static str,
        text: impl Into<String>,
        args: [(&'static str, String); N],
    ) -> Self {
        Self::Invalid(Message {
            code,
            args: args.into(),
            text: text.into(),
            cause: None,
        })
    }

    /// The same message, saying that `cause` is why: a translation puts the
    /// cause in its own words where the English has the `reason` value.
    pub fn because(mut self, cause: &Error) -> Self {
        if let Error::Invalid(message) = &mut self {
            message.cause = Some(Box::new(cause.describe()));
        }
        self
    }

    /// The code and values the app translates this error by, with the English
    /// message as the fallback.
    pub fn describe(&self) -> Described {
        let cause = match self {
            Error::Invalid(message) => message.cause.clone(),
            _ => None,
        };
        let (code, args): (String, Vec<(&str, String)>) = match self {
            Error::NotFound(what) => (format!("notFound.{}", camel(what)), vec![]),
            Error::Invalid(message) => (message.code.to_owned(), message.args.clone()),
            Error::Vault(detail) => ("vault".into(), vec![("detail", detail.clone())]),
            Error::ReadOnly => ("readOnly".into(), vec![]),
            Error::Locked => ("locked".into(), vec![]),
            Error::HostKeyChanged {
                host,
                port,
                expected,
                actual,
            } => (
                "hostKeyChanged".into(),
                vec![
                    ("host", host.clone()),
                    ("port", port.to_string()),
                    ("expected", expected.clone()),
                    ("actual", actual.clone()),
                ],
            ),
            Error::HostKeyRejected { host, port } => (
                "hostKeyRejected".into(),
                vec![("host", host.clone()), ("port", port.to_string())],
            ),
            Error::AuthFailed { user, host } => (
                "authFailed".into(),
                vec![("user", user.clone()), ("host", host.clone())],
            ),
            Error::Timeout(target) => ("timeout".into(), vec![("target", target.clone())]),
            Error::Cancelled => ("cancelled".into(), vec![]),
            Error::Unsupported(what) => (format!("unsupported.{}", camel(what)), vec![]),
            Error::Ssh(error) => ssh_code(error),
            Error::Key(error) => ("key".into(), vec![("detail", error.to_string())]),
            Error::Sftp(_) => ("sftp".into(), vec![]),
            Error::Io(error) => io_code(error),
            Error::Json(error) => ("json".into(), vec![("detail", error.to_string())]),
        };
        Described {
            code,
            args: args
                .into_iter()
                .map(|(name, value)| (name.to_owned(), value))
                .collect(),
            message: self.to_string(),
            cause,
        }
    }
}

/// An error as it crosses to the app: see [`Error::describe`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Described {
    pub code: String,
    pub args: BTreeMap<String, String>,
    /// In English: for the command line, and for a code the app does not know.
    pub message: String,
    /// The error underneath: said in its own words where the translation has
    /// `{{reason}}`, instead of the English reason.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cause: Option<Box<Described>>,
}

impl Described {
    /// A message without a code, shown as it is.
    pub fn plain(message: impl Into<String>) -> Self {
        Self {
            code: "invalid".into(),
            args: BTreeMap::new(),
            message: message.into(),
            cause: None,
        }
    }
}

impl fmt::Display for Described {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<&Error> for Described {
    fn from(error: &Error) -> Self {
        error.describe()
    }
}

impl From<Error> for Described {
    fn from(error: Error) -> Self {
        error.describe()
    }
}

impl From<String> for Described {
    fn from(message: String) -> Self {
        Self::plain(message)
    }
}

impl From<&str> for Described {
    fn from(message: &str) -> Self {
        Self::plain(message)
    }
}

/// "port forwarding rule" -> "portForwardingRule", "SFTP session" -> "sftpSession".
fn camel(words: &str) -> String {
    let mut out = String::new();
    for (index, word) in words.split_whitespace().enumerate() {
        let word = word.to_lowercase();
        if index == 0 {
            out.push_str(&word);
        } else {
            let mut letters = word.chars();
            if let Some(first) = letters.next() {
                out.extend(first.to_uppercase());
                out.push_str(letters.as_str());
            }
        }
    }
    out
}

fn ssh_code(error: &russh::Error) -> (String, Vec<(&'static str, String)>) {
    use russh::Error as E;
    let code = match error {
        E::IO(io) => return io_code(io),
        E::Disconnect | E::HUP => "ssh.disconnected",
        E::ConnectionTimeout | E::Elapsed(_) => "ssh.timeout",
        E::KeepaliveTimeout | E::InactivityTimeout => "ssh.keepalive",
        E::NoAuthMethod | E::UnsupportedAuthMethod => "ssh.noAuthMethod",
        E::Kex | E::KexInit | E::NoCommonAlgo { .. } | E::UnknownAlgo => "ssh.kex",
        E::Version => "ssh.version",
        E::RequestDenied => "ssh.requestDenied",
        _ => "ssh.other",
    };
    (code.into(), vec![("detail", error.to_string())])
}

fn io_code(error: &std::io::Error) -> (String, Vec<(&'static str, String)>) {
    use std::io::ErrorKind as K;
    let code = match error.kind() {
        K::ConnectionRefused => "io.connectionRefused",
        K::ConnectionReset | K::ConnectionAborted | K::BrokenPipe => "io.connectionReset",
        K::TimedOut => "io.timedOut",
        K::HostUnreachable => "io.hostUnreachable",
        K::NetworkUnreachable | K::NetworkDown => "io.networkUnreachable",
        K::AddrInUse => "io.addressInUse",
        K::AddrNotAvailable => "io.addressNotAvailable",
        K::PermissionDenied => "io.permissionDenied",
        K::NotFound => "io.notFound",
        K::AlreadyExists => "io.alreadyExists",
        _ => "io.other",
    };
    (code.into(), vec![("detail", error.to_string())])
}

/// A request the server turned down is told in the server's own words
/// ("Permission denied"): the library would put the status code in front,
/// which OpenSSH words the same, so people read the reason twice.
fn sftp_message(error: &russh_sftp::client::error::Error) -> String {
    use russh_sftp::client::error::Error as SftpError;
    match error {
        SftpError::Status(status) if !status.error_message.is_empty() => {
            status.error_message.clone()
        }
        SftpError::Status(status) => status.status_code.to_string(),
        other => format!("sftp: {other}"),
    }
}

#[cfg(test)]
mod tests {
    use russh_sftp::client::error::Error as SftpError;
    use russh_sftp::protocol::{Status, StatusCode};

    use super::Error;

    fn status(code: StatusCode, message: &str) -> Error {
        Error::Sftp(SftpError::Status(Status {
            id: 1,
            status_code: code,
            error_message: message.into(),
            language_tag: "en".into(),
        }))
    }

    #[test]
    fn errors_carry_a_code_to_translate_by_and_the_english_beside_it() {
        let described = Error::NotFound("port forwarding rule").describe();
        assert_eq!(described.code, "notFound.portForwardingRule");
        assert_eq!(described.message, "port forwarding rule not found");

        let described = Error::AuthFailed {
            user: "deploy".into(),
            host: "web-01".into(),
        }
        .describe();
        assert_eq!(described.code, "authFailed");
        assert_eq!(described.args["user"], "deploy");
        assert_eq!(described.args["host"], "web-01");
        assert_eq!(described.message, "authentication failed for deploy@web-01");

        let refused = std::io::Error::from(std::io::ErrorKind::ConnectionRefused);
        assert_eq!(Error::Io(refused).describe().code, "io.connectionRefused");

        let coded = Error::coded(
            "portRange",
            "port must be between 1 and 65535",
            [("port", "0".into())],
        );
        assert_eq!(coded.to_string(), "port must be between 1 and 65535");
        let described = coded.describe();
        assert_eq!(described.code, "portRange");
        assert_eq!(described.args["port"], "0");

        assert_eq!(Error::invalid("as is").describe().code, "invalid");
        assert_eq!(
            Error::Unsupported("a local terminal").describe().code,
            "unsupported.aLocalTerminal"
        );
    }

    #[test]
    fn a_refusal_reads_once_in_the_servers_words() {
        let denied = status(StatusCode::PermissionDenied, "Permission denied");
        assert_eq!(denied.to_string(), "Permission denied");
        let silent = status(StatusCode::NoSuchFile, "");
        assert_eq!(silent.to_string(), "No such file");
        assert_eq!(Error::Sftp(SftpError::Timeout).to_string(), "sftp: Timeout");
    }
}
