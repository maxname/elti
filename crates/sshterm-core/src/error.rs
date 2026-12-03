//! Error type shared by the whole core.

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0} not found")]
    NotFound(&'static str),

    /// Bad input or a state the user can fix. The message is shown as is.
    #[error("{0}")]
    Invalid(String),

    #[error("vault: {0}")]
    Vault(String),

    /// A change was attempted on a vault opened with
    /// [`crate::vault::Vault::open_read_only`].
    #[error("the vault is open read-only here: make this change in Elti")]
    ReadOnly,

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

impl Error {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::Invalid(message.into())
    }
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
    fn a_refusal_reads_once_in_the_servers_words() {
        let denied = status(StatusCode::PermissionDenied, "Permission denied");
        assert_eq!(denied.to_string(), "Permission denied");
        let silent = status(StatusCode::NoSuchFile, "");
        assert_eq!(silent.to_string(), "No such file");
        assert_eq!(Error::Sftp(SftpError::Timeout).to_string(), "sftp: Timeout");
    }
}
