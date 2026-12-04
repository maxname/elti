//! Where the vault's master key lives.
//!
//! The vault file itself is portable; only this 32-byte key is tied to the
//! device. On macOS and iOS it goes to the Keychain, on Windows to the
//! Credential Manager, on Linux to the Secret Service (GNOME Keyring, KWallet;
//! all three through the `keyring` crate), so adding a platform
//! means adding a `KeyStore`, not touching the vault.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{Error, Result};
use crate::vault::crypto::{KEY_LEN, MasterKey};

/// What the desktop builds are installed as. Their data directory carries
/// this name, and so does the vault key's entry in the OS credential store.
/// Changing it would leave an existing vault behind.
pub const APP_IDENTIFIER: &str = "dev.sshterm.app";
const MASTER_KEY_ACCOUNT: &str = "vault-master-key";
const KEY_FILE: &str = "master.key";

/// Where a desktop build keeps its vault and the vault's master key, given
/// the app's per-user data directory. Every shell that opens the user's vault
/// goes through here, so that they all find the same one.
///
/// Release builds keep the key in the OS credential store. Development builds
/// (`dev`) use a key file and a separate vault instead: an unsigned binary
/// changes identity on every rebuild, and the Keychain would ask for the
/// login password each time.
pub fn desktop_storage(app_data: &Path, dev: bool) -> (PathBuf, Box<dyn KeyStore>) {
    if dev {
        let dir = app_data.join("dev");
        let keystore = key_file_in(&dir);
        (dir, Box::new(keystore))
    } else {
        let keystore = OsKeyStore::new(APP_IDENTIFIER, MASTER_KEY_ACCOUNT);
        (app_data.to_path_buf(), Box::new(keystore))
    }
}

/// The key store of a vault directory that carries its own key file.
pub fn key_file_in(dir: &Path) -> FileKeyStore {
    FileKeyStore::new(dir.join(KEY_FILE))
}

pub trait KeyStore: Send + Sync {
    fn load(&self) -> Result<Option<MasterKey>>;
    fn store(&self, key: &MasterKey) -> Result<()>;
}

fn to_key(bytes: &[u8]) -> Result<MasterKey> {
    bytes.try_into().map_err(|_| {
        Error::coded(
            "masterKeyDamaged",
            format!(
                "vault: master key has {} bytes, expected {KEY_LEN}",
                bytes.len()
            ),
            [],
        )
    })
}

/// The system's credential store would not answer: its own words are all
/// there is to say why. On Linux the store is a program of its own (GNOME
/// Keyring, KWallet) that may not be running at all, which gets its own words.
fn key_store_failed(error: keyring::Error) -> Error {
    let detail = error.to_string();
    let code = match &error {
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_)
            if cfg!(target_os = "linux") =>
        {
            "keyStoreMissing"
        }
        _ => "keyStoreFailed",
    };
    Error::coded(
        code,
        format!("vault: system key store: {detail}"),
        [("detail", detail)],
    )
}

/// The operating system's credential store.
pub struct OsKeyStore {
    service: String,
    account: String,
}

impl OsKeyStore {
    pub fn new(service: impl Into<String>, account: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            account: account.into(),
        }
    }

    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, &self.account).map_err(key_store_failed)
    }
}

impl KeyStore for OsKeyStore {
    fn load(&self) -> Result<Option<MasterKey>> {
        match self.entry()?.get_secret() {
            Ok(bytes) => to_key(&bytes).map(Some),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(key_store_failed(e)),
        }
    }

    fn store(&self, key: &MasterKey) -> Result<()> {
        self.entry()?.set_secret(key).map_err(key_store_failed)
    }
}

/// Master key in a file next to the vault, readable by the owner only.
///
/// Meant for development builds: an unsigned binary changes on every rebuild
/// and macOS would ask for the Keychain password each time. It protects
/// against nothing an attacker with file access could not already do.
pub struct FileKeyStore {
    path: PathBuf,
}

impl FileKeyStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }
}

impl KeyStore for FileKeyStore {
    fn load(&self) -> Result<Option<MasterKey>> {
        match std::fs::read(&self.path) {
            Ok(bytes) => to_key(&bytes).map(Some),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn store(&self, key: &MasterKey) -> Result<()> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        super::write_private(&self.path, key)
    }
}

/// Keeps the key in memory. For tests.
#[derive(Default)]
pub struct MemoryKeyStore(Mutex<Option<MasterKey>>);

impl KeyStore for MemoryKeyStore {
    fn load(&self) -> Result<Option<MasterKey>> {
        Ok(*self.0.lock().unwrap())
    }

    fn store(&self, key: &MasterKey) -> Result<()> {
        *self.0.lock().unwrap() = Some(*key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Writes to the real credential store, so it only runs when asked for:
    /// `cargo test -p sshterm-core --lib -- --ignored os_key_store`.
    #[test]
    #[ignore = "touches the system credential store"]
    fn os_key_store_round_trip() {
        let store = OsKeyStore::new("dev.sshterm.test", "round-trip");
        let _ = store.entry().unwrap().delete_credential();
        assert!(store.load().unwrap().is_none());

        let key: MasterKey = [7; KEY_LEN];
        store.store(&key).unwrap();
        assert_eq!(store.load().unwrap(), Some(key));

        store.entry().unwrap().delete_credential().unwrap();
        assert!(store.load().unwrap().is_none());
    }
}
