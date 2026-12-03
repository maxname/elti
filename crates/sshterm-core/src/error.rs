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

    #[error("sftp: {0}")]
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
