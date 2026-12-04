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
            Error::Key(error) => key_code(error),
            Error::Sftp(error) => sftp_code(error),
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
        E::Keys(key) => return key_code(key),
        // A jump host that could not open the way on: why, as the server
        // said it. "Connect failed" is the next host refusing or not answering.
        E::ChannelOpenFailure(why) => match why {
            russh::ChannelOpenFailure::ConnectFailed => "ssh.channelRefused",
            russh::ChannelOpenFailure::AdministrativelyProhibited => "ssh.channelProhibited",
            _ => "ssh.channelFailed",
        },
        E::Disconnect | E::HUP | E::SendError | E::RecvError => "ssh.disconnected",
        E::ConnectionTimeout | E::Elapsed(_) => "ssh.timeout",
        E::KeepaliveTimeout | E::InactivityTimeout => "ssh.keepalive",
        E::NoAuthMethod | E::UnsupportedAuthMethod => "ssh.noAuthMethod",
        E::Kex | E::KexInit | E::NoCommonAlgo { .. } | E::UnknownAlgo => "ssh.kex",
        E::WrongServerSig | E::DecryptionError | E::StrictKeyExchangeViolation { .. } => {
            "ssh.integrity"
        }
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
        K::StorageFull => "io.diskFull",
        K::QuotaExceeded => "io.quotaExceeded",
        K::ReadOnlyFilesystem => "io.readOnlyFilesystem",
        K::IsADirectory => "io.isDirectory",
        K::NotADirectory => "io.notDirectory",
        K::DirectoryNotEmpty => "io.directoryNotEmpty",
        K::FileTooLarge => "io.fileTooLarge",
        K::InvalidFilename => "io.invalidFilename",
        K::UnexpectedEof => "io.unexpectedEof",
        _ => "io.other",
    };
    (code.into(), vec![("detail", error.to_string())])
}

/// Keys the library could not use, by what is wrong with them.
fn key_code(error: &russh::keys::Error) -> (String, Vec<(&'static str, String)>) {
    use russh::keys::Error as E;
    let code = match error {
        E::IO(io) => return io_code(io),
        E::KeyIsEncrypted => "key.encrypted",
        E::UnsupportedKeyType { .. } | E::UnknownAlgorithm(_) => "key.unsupported",
        E::CouldNotReadKey | E::KeyIsCorrupt => "key.unreadable",
        E::AgentProtocolError | E::AgentFailure | E::BadAuthSock => "key.agent",
        _ => "key.other",
    };
    (code.into(), vec![("detail", error.to_string())])
}

/// A file request the server turned down, by the status it gave, with its
/// own words beside: OpenSSH says "Failure" for a full disk or quota.
fn sftp_code(error: &russh_sftp::client::error::Error) -> (String, Vec<(&'static str, String)>) {
    use russh_sftp::client::error::Error as SftpError;
    use russh_sftp::protocol::StatusCode as S;
    let code = match error {
        SftpError::Status(status) => match status.status_code {
            S::NoSuchFile => "sftp.noSuchFile",
            S::PermissionDenied => "sftp.permissionDenied",
            S::OpUnsupported => "sftp.unsupported",
            S::NoConnection | S::ConnectionLost => "sftp.connectionLost",
            S::Eof => "sftp.endOfFile",
            S::Failure | S::BadMessage | S::Ok => "sftp.failure",
        },
        SftpError::Timeout => "sftp.timeout",
        SftpError::Limited(_) => "sftp.limited",
        SftpError::IO(_) | SftpError::UnexpectedPacket | SftpError::UnexpectedBehavior(_) => {
            "sftp.other"
        }
    };
    (code.into(), vec![("detail", sftp_message(error))])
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
    fn library_errors_are_sorted_into_codes_with_the_detail_beside() {
        use std::io::{Error as Io, ErrorKind as K};
        let code = |error: Error| error.describe().code;

        // A full disk and a used-up quota say so, not "os error 28".
        assert_eq!(code(Io::from(K::StorageFull).into()), "io.diskFull");
        assert_eq!(code(Io::from(K::QuotaExceeded).into()), "io.quotaExceeded");
        assert_eq!(
            code(Io::from(K::ReadOnlyFilesystem).into()),
            "io.readOnlyFilesystem"
        );
        assert_eq!(code(Io::from(K::AddrInUse).into()), "io.addressInUse");
        assert_eq!(code(Io::from(K::Unsupported).into()), "io.other");
        // The system's own words stay beside, for the log and the command line.
        #[cfg(unix)]
        {
            let described = Error::Io(Io::from_raw_os_error(13)).describe();
            assert_eq!(described.code, "io.permissionDenied");
            assert!(described.args["detail"].contains("os error 13"));
        }

        // A jump host that could not reach the next one, and why.
        let channel = |why| code(Error::Ssh(russh::Error::ChannelOpenFailure(why)));
        assert_eq!(
            channel(russh::ChannelOpenFailure::ConnectFailed),
            "ssh.channelRefused"
        );
        assert_eq!(
            channel(russh::ChannelOpenFailure::AdministrativelyProhibited),
            "ssh.channelProhibited"
        );
        assert_eq!(
            channel(russh::ChannelOpenFailure::ResourceShortage),
            "ssh.channelFailed"
        );
        assert_eq!(code(Error::Ssh(russh::Error::HUP)), "ssh.disconnected");
        assert_eq!(
            code(Error::Ssh(russh::Error::WrongServerSig)),
            "ssh.integrity"
        );
        // An I/O error underneath the library is told as one.
        let refused = russh::Error::IO(Io::from(K::ConnectionRefused));
        assert_eq!(code(Error::Ssh(refused)), "io.connectionRefused");

        assert_eq!(
            code(Error::Key(russh::keys::Error::KeyIsEncrypted)),
            "key.encrypted"
        );
        assert_eq!(
            code(Error::Key(russh::keys::Error::KeyIsCorrupt)),
            "key.unreadable"
        );
        let unreadable = russh::keys::Error::IO(Io::from(K::NotFound));
        assert_eq!(code(Error::Key(unreadable)), "io.notFound");
    }

    #[test]
    fn a_file_request_turned_down_has_a_code_for_its_status() {
        let described = status(StatusCode::PermissionDenied, "Permission denied").describe();
        assert_eq!(described.code, "sftp.permissionDenied");
        assert_eq!(described.args["detail"], "Permission denied");
        assert_eq!(
            status(StatusCode::NoSuchFile, "").describe().code,
            "sftp.noSuchFile"
        );
        // OpenSSH answers a full disk or a used-up quota with "Failure".
        let failure = status(StatusCode::Failure, "Failure").describe();
        assert_eq!(failure.code, "sftp.failure");
        assert_eq!(failure.args["detail"], "Failure");
        assert_eq!(
            status(StatusCode::ConnectionLost, "").describe().code,
            "sftp.connectionLost"
        );
        assert_eq!(
            Error::Sftp(SftpError::Timeout).describe().code,
            "sftp.timeout"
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
