//! Where the vault's master key lives.
//!
//! The vault file itself is portable; only this 32-byte key is tied to the
//! device. On macOS it goes to the Keychain, on Windows to the Credential
//! Manager and on Linux to the Secret Service (GNOME Keyring, KWallet; all
//! three through the `keyring` crate); on iOS to the Keychain as an
//! item that never leaves this device ([`KeychainKeyStore`]); on Android it is
//! sealed by a key that the Android Keystore keeps and never hands out
//! ([`SealedKeyStore`], with the sealing done by the app). Adding a platform
//! means adding a `KeyStore`, not touching the vault.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{Error, Result};
use crate::vault::crypto::{KEY_LEN, MasterKey};

/// What the desktop builds are installed as. Their data directory carries
/// this name, and so does the vault key's entry in the OS credential store.
/// Changing it would leave an existing vault behind.
pub const APP_IDENTIFIER: &str = "dev.sshterm.app";
/// What the phone builds are installed as (tauri.ios.conf.json,
/// tauri.android.conf.json): the name of their key's Keychain item.
pub const MOBILE_IDENTIFIER: &str = "sh.elti.app";
pub const MASTER_KEY_ACCOUNT: &str = "vault-master-key";
const KEY_FILE: &str = "master.key";
/// The master key as the Android Keystore sealed it, beside the vault.
pub const SEALED_KEY_FILE: &str = "master.key.sealed";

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
    /// Forgets the key. Nothing kept is not an error. The vault's own key is
    /// never deleted (its vault would be lost with it); the sync key is,
    /// when sync is turned off ([`crate::sync`]).
    fn delete(&self) -> Result<()>;
}

/// The account of the sync key in the system's credential store, beside
/// the vault's master key: a key of its own, so that the storage sync goes
/// through never sees the vault's key, and the vault's key never opens what
/// is in that storage.
pub const SYNC_KEY_ACCOUNT: &str = "sync-key";
const SYNC_KEY_FILE: &str = "sync.key";
/// The sync key as the Android Keystore sealed it, beside the vault.
pub const SEALED_SYNC_KEY_FILE: &str = "sync.key.sealed";

/// Where a desktop build keeps its sync key: the same store as the vault's
/// master key ([`desktop_storage`]), under its own name.
pub fn desktop_sync_keystore(app_data: &Path, dev: bool) -> Box<dyn KeyStore> {
    if dev {
        Box::new(FileKeyStore::new(app_data.join("dev").join(SYNC_KEY_FILE)))
    } else {
        Box::new(OsKeyStore::new(APP_IDENTIFIER, SYNC_KEY_ACCOUNT))
    }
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
/// there is to say why.
fn key_store_failed(error: impl std::fmt::Display) -> Error {
    key_store_error("keyStoreFailed", error.to_string())
}

/// The same for the `keyring` stores. On Linux the store is a program of its
/// own (GNOME Keyring, KWallet) that may not be running at all, which gets
/// its own words.
fn os_store_failed(error: keyring::Error) -> Error {
    let code = match &error {
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_)
            if cfg!(target_os = "linux") =>
        {
            "keyStoreMissing"
        }
        _ => "keyStoreFailed",
    };
    key_store_error(code, error.to_string())
}

fn key_store_error(code: &'static str, detail: String) -> Error {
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

    pub fn load_secret(&self) -> Result<Option<Vec<u8>>> {
        match self.entry()?.get_secret() {
            Ok(bytes) => Ok(Some(bytes)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(os_store_failed(error)),
        }
    }

    pub fn store_secret(&self, bytes: &[u8]) -> Result<()> {
        self.entry()?.set_secret(bytes).map_err(os_store_failed)
    }

    pub fn delete_secret(&self) -> Result<()> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(os_store_failed(error)),
        }
    }

    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, &self.account).map_err(os_store_failed)
    }
}

impl KeyStore for OsKeyStore {
    fn load(&self) -> Result<Option<MasterKey>> {
        match self.entry()?.get_secret() {
            Ok(bytes) => to_key(&bytes).map(Some),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(os_store_failed(e)),
        }
    }

    fn store(&self, key: &MasterKey) -> Result<()> {
        self.entry()?.set_secret(key).map_err(os_store_failed)
    }

    fn delete(&self) -> Result<()> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(os_store_failed(e)),
        }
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

    fn delete(&self) -> Result<()> {
        remove_if_there(&self.path)
    }
}

fn remove_if_there(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Seals and opens a key with a secret that the system keeps and never
/// hands out. On Android the app does it with an AES key in the Android
/// Keystore (src-tauri/src/mobile); the tests, with a fake. An error is the
/// system's own words.
pub trait Sealer: Send + Sync {
    fn seal(&self, plain: &[u8]) -> std::result::Result<Vec<u8>, String>;
    fn open(&self, sealed: &[u8]) -> std::result::Result<Vec<u8>, String>;
}

/// The master key sealed by a [`Sealer`], in a file of its own. Without the
/// sealer's secret the file is of no use: copied to another device, or left
/// after the system forgot the secret, it opens to nothing and says so.
pub struct SealedKeyStore<S> {
    path: PathBuf,
    sealer: S,
}

impl<S: Sealer> SealedKeyStore<S> {
    pub fn new(path: impl Into<PathBuf>, sealer: S) -> Self {
        Self {
            path: path.into(),
            sealer,
        }
    }

    pub fn load_secret(&self) -> Result<Option<Vec<u8>>> {
        match std::fs::read(&self.path) {
            Ok(sealed) => self
                .sealer
                .open(&sealed)
                .map(Some)
                .map_err(key_store_failed),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn store_secret(&self, bytes: &[u8]) -> Result<()> {
        let sealed = self.sealer.seal(bytes).map_err(key_store_failed)?;
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        super::write_private(&self.path, &sealed)
    }

    pub fn delete_secret(&self) -> Result<()> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// The store of a vault directory, its sealed key beside the vault.
    pub fn in_dir(dir: &Path, sealer: S) -> Self {
        Self::new(dir.join(SEALED_KEY_FILE), sealer)
    }
}

impl<S: Sealer> KeyStore for SealedKeyStore<S> {
    fn load(&self) -> Result<Option<MasterKey>> {
        let sealed = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let mut plain = self.sealer.open(&sealed).map_err(key_store_failed)?;
        let key = to_key(&plain);
        zeroize::Zeroize::zeroize(&mut plain);
        key.map(Some)
    }

    fn store(&self, key: &MasterKey) -> Result<()> {
        let sealed = self.sealer.seal(key).map_err(key_store_failed)?;
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        super::write_private(&self.path, &sealed)
    }

    fn delete(&self) -> Result<()> {
        remove_if_there(&self.path)
    }
}

/// The iOS Keychain, as an item readable only while the device is unlocked
/// and never restored to another device (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
/// Face ID and Touch ID guard the vault's lock in the app, as Touch ID does
/// on a Mac; the item itself asks for nothing, so that Elti can open the
/// vault when it starts.
#[cfg(target_os = "ios")]
pub struct KeychainKeyStore {
    service: String,
    account: String,
}

#[cfg(target_os = "ios")]
impl KeychainKeyStore {
    pub fn new(service: impl Into<String>, account: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            account: account.into(),
        }
    }

    pub fn load_secret(&self) -> Result<Option<Vec<u8>>> {
        use security_framework::passwords::{PasswordOptions, generic_password};
        let query = PasswordOptions::new_generic_password(&self.service, &self.account);
        match generic_password(query) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.code() == -25300 => Ok(None),
            Err(error) => Err(key_store_failed(error)),
        }
    }

    pub fn store_secret(&self, bytes: &[u8]) -> Result<()> {
        use security_framework::access_control::{ProtectionMode, SecAccessControl};
        use security_framework::passwords::{PasswordOptions, set_generic_password_options};
        let access = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly),
            0,
        )
        .map_err(key_store_failed)?;
        let mut item = PasswordOptions::new_generic_password(&self.service, &self.account);
        item.set_access_control(access);
        set_generic_password_options(bytes, item).map_err(key_store_failed)
    }

    pub fn delete_secret(&self) -> Result<()> {
        use security_framework::passwords::delete_generic_password;
        match delete_generic_password(&self.service, &self.account) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == -25300 => Ok(()),
            Err(error) => Err(key_store_failed(error)),
        }
    }

    /// The key of the phone builds.
    pub fn app() -> Self {
        Self::new(MOBILE_IDENTIFIER, MASTER_KEY_ACCOUNT)
    }

    /// The sync key of the phone builds, kept the same way.
    pub fn sync() -> Self {
        Self::new(MOBILE_IDENTIFIER, SYNC_KEY_ACCOUNT)
    }
}

#[cfg(target_os = "ios")]
impl KeyStore for KeychainKeyStore {
    fn load(&self) -> Result<Option<MasterKey>> {
        use security_framework::passwords::{PasswordOptions, generic_password};
        /// errSecItemNotFound
        const NOT_FOUND: i32 = -25300;
        let query = PasswordOptions::new_generic_password(&self.service, &self.account);
        match generic_password(query) {
            Ok(bytes) => to_key(&bytes).map(Some),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(key_store_failed(e)),
        }
    }

    fn store(&self, key: &MasterKey) -> Result<()> {
        use security_framework::access_control::{ProtectionMode, SecAccessControl};
        use security_framework::passwords::{
            PasswordOptions, delete_generic_password, set_generic_password_options,
        };
        // An item kept before goes first: an update would keep its old
        // accessibility. Only safe because a key is stored once, for a new
        // vault, when there is none to lose: for rotating a key this would
        // need to add the new item under another account first, and only
        // then delete the old one.
        let _ = delete_generic_password(&self.service, &self.account);
        let access = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly),
            0,
        )
        .map_err(key_store_failed)?;
        let mut item = PasswordOptions::new_generic_password(&self.service, &self.account);
        item.set_access_control(access);
        set_generic_password_options(key, item).map_err(key_store_failed)
    }

    fn delete(&self) -> Result<()> {
        use security_framework::passwords::delete_generic_password;
        /// errSecItemNotFound
        const NOT_FOUND: i32 = -25300;
        match delete_generic_password(&self.service, &self.account) {
            Err(e) if e.code() != NOT_FOUND => Err(key_store_failed(e)),
            _ => Ok(()),
        }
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

    fn delete(&self) -> Result<()> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Seals by XOR with a secret byte, and forgets the secret when asked:
    /// what the Android Keystore does, minus the security.
    struct FakeSealer {
        secret: Mutex<Option<u8>>,
    }

    impl FakeSealer {
        fn new() -> Self {
            Self {
                secret: Mutex::new(Some(0x5a)),
            }
        }

        fn forget(&self) {
            *self.secret.lock().unwrap() = None;
        }
    }

    impl Sealer for &FakeSealer {
        fn seal(&self, plain: &[u8]) -> std::result::Result<Vec<u8>, String> {
            let secret = self.secret.lock().unwrap().ok_or("no key to seal with")?;
            let mut sealed = b"sealed:".to_vec();
            sealed.extend(plain.iter().map(|b| b ^ secret));
            Ok(sealed)
        }

        fn open(&self, sealed: &[u8]) -> std::result::Result<Vec<u8>, String> {
            let secret = self
                .secret
                .lock()
                .unwrap()
                .ok_or("Key user not authenticated")?;
            let body = sealed.strip_prefix(b"sealed:").ok_or("not sealed")?;
            Ok(body.iter().map(|b| b ^ secret).collect())
        }
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("elti-sealed-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_sealed_key_comes_back_as_it_went_and_is_never_written_plain() {
        let dir = temp_dir();
        let sealer = FakeSealer::new();
        let store = SealedKeyStore::in_dir(&dir.join("vault"), &sealer);
        assert!(store.load().unwrap().is_none(), "nothing kept yet");

        let key: MasterKey = [9; KEY_LEN];
        store.store(&key).unwrap();
        assert_eq!(store.load().unwrap(), Some(key));

        let on_disk = std::fs::read(dir.join("vault").join(SEALED_KEY_FILE)).unwrap();
        assert!(
            !on_disk.windows(KEY_LEN).any(|w| w == key),
            "the file holds the key in the clear"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("vault").join(SEALED_KEY_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_sealed_key_the_system_can_no_longer_open_is_a_key_store_failure_not_a_new_vault() {
        let dir = temp_dir();
        let sealer = FakeSealer::new();
        let store = SealedKeyStore::in_dir(&dir, &sealer);
        store.store(&[3; KEY_LEN]).unwrap();
        sealer.forget();

        let error = store.load().unwrap_err().describe();
        assert_eq!(error.code, "keyStoreFailed");
        assert_eq!(error.args["detail"], "Key user not authenticated");
        // Opening the vault with it fails too, rather than make a new key
        // over the vault that the old one opens.
        std::fs::write(dir.join(crate::vault::VAULT_FILE), b"{}").unwrap();
        assert!(crate::vault::Vault::open(&dir, &store).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_sealed_key_of_the_wrong_length_is_damaged() {
        let dir = temp_dir();
        let sealer = FakeSealer::new();
        let store = SealedKeyStore::in_dir(&dir, &sealer);
        let short = (&sealer).seal(&[1, 2, 3]).unwrap();
        std::fs::write(dir.join(SEALED_KEY_FILE), short).unwrap();
        assert_eq!(
            store.load().unwrap_err().describe().code,
            "masterKeyDamaged"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_vault_on_a_sealed_key_opens_again_with_the_same_key() {
        let dir = temp_dir();
        let sealer = FakeSealer::new();
        let store = SealedKeyStore::in_dir(&dir, &sealer);
        drop(crate::vault::Vault::open(&dir, &store).unwrap());
        let first = store.load().unwrap().expect("the vault made its key");
        drop(crate::vault::Vault::open(&dir, &store).unwrap());
        assert_eq!(store.load().unwrap(), Some(first));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_sealer_that_cannot_seal_keeps_nothing() {
        let dir = temp_dir();
        let sealer = FakeSealer::new();
        sealer.forget();
        let store = SealedKeyStore::in_dir(&dir, &sealer);
        assert_eq!(
            store.store(&[1; KEY_LEN]).unwrap_err().describe().code,
            "keyStoreFailed"
        );
        assert!(!dir.join(SEALED_KEY_FILE).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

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
