//! The unlock password: where the system has nothing to unlock the vault
//! with (Touch ID or the account password on macOS), the vault asks for a
//! password of its own. Only an Argon2id hash of it is kept, inside the vault.

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::vault::crypto::{self, KdfParams};

/// Fewer characters than this are refused for the unlock password and for
/// the password of an export.
pub const MIN_PASSWORD_CHARS: usize = 8;

/// What a password is checked against: a salt, the costs and the hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordCheck {
    /// Hex.
    salt: String,
    params: KdfParams,
    /// Hex.
    hash: String,
}

impl PasswordCheck {
    pub fn new(password: &str) -> Result<Self> {
        Self::with_params(password, KdfParams::DEFAULT)
    }

    pub(crate) fn with_params(password: &str, params: KdfParams) -> Result<Self> {
        require_length(password, "unlockPasswordShort")?;
        let salt: [u8; 16] = crypto::random_bytes();
        let hash = crypto::derive_key(password, &salt, params)?;
        Ok(Self {
            salt: hex(&salt),
            params,
            hash: hex(hash.as_ref()),
        })
    }

    /// Whether `password` is the one this was made from.
    pub fn matches(&self, password: &str) -> bool {
        let (Some(salt), Some(expected)) = (unhex(&self.salt), unhex(&self.hash)) else {
            return false;
        };
        match crypto::derive_key(password, &salt, self.params) {
            Ok(hash) => crypto::same_bytes(hash.as_ref(), &expected),
            Err(_) => false,
        }
    }
}

/// Refuses a password too short for an export, as [`crate::vault::Vault::export`] would.
pub fn require_export_password(password: &str) -> Result<()> {
    require_length(password, "backupPasswordShort")
}

/// Refuses a password shorter than [`MIN_PASSWORD_CHARS`] with `code`.
pub(crate) fn require_length(password: &str, code: &'static str) -> Result<()> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(Error::coded(
            code,
            format!("the password needs at least {MIN_PASSWORD_CHARS} characters"),
            [("min", MIN_PASSWORD_CHARS.to_string())],
        ));
    }
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUICK: KdfParams = KdfParams {
        memory: 64,
        iterations: 1,
        parallelism: 1,
    };

    #[test]
    fn a_password_matches_itself_only() {
        let check = PasswordCheck::with_params("correct horse", QUICK).unwrap();
        assert!(check.matches("correct horse"));
        assert!(!check.matches("correct horse "));
        assert!(!check.matches(""));
        // The same password makes a different record each time (the salt).
        let again = PasswordCheck::with_params("correct horse", QUICK).unwrap();
        assert_ne!(check, again);
        assert!(again.matches("correct horse"));

        // Kept as JSON and read back.
        let json = serde_json::to_string(&check).unwrap();
        assert!(!json.contains("correct"), "{json}");
        let read: PasswordCheck = serde_json::from_str(&json).unwrap();
        assert!(read.matches("correct horse"));
    }

    #[test]
    fn short_passwords_are_refused_by_characters_not_bytes() {
        let short = PasswordCheck::with_params("1234567", QUICK).unwrap_err();
        assert_eq!(short.describe().code, "unlockPasswordShort");
        assert_eq!(short.describe().args["min"], "8");
        // Eight Cyrillic letters are sixteen bytes and eight characters: enough.
        assert!(PasswordCheck::with_params("пароль12", QUICK).is_ok());
        assert!(PasswordCheck::with_params("парольй", QUICK).is_err());
    }

    #[test]
    fn a_damaged_record_matches_nothing() {
        let mut check = PasswordCheck::with_params("correct horse", QUICK).unwrap();
        check.salt = "zz".into();
        assert!(!check.matches("correct horse"));
        assert_eq!(unhex("abc"), None);
        assert_eq!(unhex("0aff"), Some(vec![0x0a, 0xff]));
    }
}
