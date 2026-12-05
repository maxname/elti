//! Sealing of the vault file: XChaCha20-Poly1305 with a random 24-byte nonce.
//!
//! Layout: `MAGIC (8) | nonce (24) | ciphertext + tag`. The magic doubles as a
//! format version and is authenticated as associated data.
//!
//! Keys made from a password (an export, the unlock password) come from
//! Argon2id with the costs stored beside the result ([`KdfParams`]), so that
//! a later version can raise them and still read what an earlier one wrote.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::rand_core::RngCore;
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::{Error, Result};

pub const KEY_LEN: usize = 32;
pub type MasterKey = [u8; KEY_LEN];

const MAGIC: &[u8; 8] = b"SSHTERM\x01";
const NONCE_LEN: usize = 24;

pub fn generate_key() -> MasterKey {
    XChaCha20Poly1305::generate_key(&mut OsRng).into()
}

/// What sync objects start with: the format, authenticated with the rest.
const SYNC_MAGIC: &[u8; 8] = b"ELTISYN\x01";

/// Seals what sync puts in a storage it does not trust (`crate::sync`), with
/// the sync key, which is not the vault's master key. `context` says what the
/// blob is ("manifest", "device:<id>") and is authenticated without being
/// stored: a blob moved to another name by whoever keeps the storage does not
/// open there.
///
/// Layout: `SYNC_MAGIC (8) | nonce (24) | ciphertext + tag`.
pub fn seal_sync(key: &MasterKey, context: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let aad = [SYNC_MAGIC.as_slice(), context].concat();
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| encrypt_failed())?;
    let mut out = Vec::with_capacity(SYNC_MAGIC.len() + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(SYNC_MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Opens what [`seal_sync`] sealed under the same `context`. Another key,
/// another context, a blob cut short or changed: all `syncUnreadable`.
pub fn open_sync(key: &MasterKey, context: &[u8], blob: &[u8]) -> Result<Vec<u8>> {
    let unreadable = || {
        Error::coded(
            "syncUnreadable",
            "sync: an object in the storage could not be decrypted with the sync key",
            [],
        )
    };
    let header = SYNC_MAGIC.len() + NONCE_LEN;
    if blob.len() < header || &blob[..SYNC_MAGIC.len()] != SYNC_MAGIC {
        return Err(unreadable());
    }
    let aad = [SYNC_MAGIC.as_slice(), context].concat();
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    cipher
        .decrypt(
            XNonce::from_slice(&blob[SYNC_MAGIC.len()..header]),
            Payload {
                msg: &blob[header..],
                aad: &aad,
            },
        )
        .map_err(|_| unreadable())
}

pub fn seal(key: &MasterKey, plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: plaintext,
                aad: MAGIC,
            },
        )
        .map_err(|_| encrypt_failed())?;

    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn open(key: &MasterKey, blob: &[u8]) -> Result<Vec<u8>> {
    let header = MAGIC.len() + NONCE_LEN;
    if blob.len() < header || &blob[..MAGIC.len()] != MAGIC {
        return Err(Error::coded(
            "vaultNotAFile",
            "vault: not a vault file or unsupported version",
            [],
        ));
    }
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let nonce = XNonce::from_slice(&blob[MAGIC.len()..header]);
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: &blob[header..],
                aad: MAGIC,
            },
        )
        .map_err(|_| {
            Error::coded(
                "vaultUnreadable",
                "vault: wrong master key or corrupted vault file",
                [],
            )
        })
}

/// Bytes from the system's random source: salts.
pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

/// The costs of one Argon2id run, as written beside what it made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KdfParams {
    /// In KiB.
    pub memory: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

impl KdfParams {
    /// What new keys are made with: 64 MiB and three passes, about a third
    /// of a second on a laptop. A key is made once per export, import or
    /// unlock, so it can afford to be slow for whoever guesses.
    pub const DEFAULT: Self = Self {
        memory: 64 * 1024,
        iterations: 3,
        parallelism: 1,
    };

    /// The most a file may ask for: four times the default memory, a little
    /// over three times the passes, room for a later version to raise them.
    /// A file is not trusted: one that asks for more is refused, not obeyed,
    /// so that guessing at a hostile file costs seconds, not minutes.
    const MAX: Self = Self {
        memory: 256 * 1024,
        iterations: 10,
        parallelism: 8,
    };

    /// Whether these are costs this version is willing to pay.
    pub fn acceptable(&self) -> bool {
        (1..=Self::MAX.memory).contains(&self.memory)
            && (1..=Self::MAX.iterations).contains(&self.iterations)
            && (1..=Self::MAX.parallelism).contains(&self.parallelism)
    }
}

/// Sealing failed inside the cipher: nothing the person did, nothing to add.
fn encrypt_failed() -> Error {
    Error::coded("encryptFailed", "vault: encryption failed", [])
}

/// Argon2 turned the costs or the output down; its words go to the log only.
fn derive_failed(error: argon2::Error) -> Error {
    Error::coded(
        "keyDerivationFailed",
        format!("vault: key derivation: {error}"),
        [],
    )
}

/// A 32-byte key from a password and a salt, with Argon2id (version 0x13).
/// The key is wiped from memory when it is dropped.
pub fn derive_key(password: &str, salt: &[u8], params: KdfParams) -> Result<Zeroizing<MasterKey>> {
    if !params.acceptable() {
        return Err(Error::coded(
            "keyDerivationRange",
            "vault: the key derivation costs are out of range",
            [],
        ));
    }
    let params = Params::new(
        params.memory,
        params.iterations,
        params.parallelism,
        Some(KEY_LEN),
    )
    .map_err(derive_failed)?;
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, key.as_mut())
        .map_err(derive_failed)?;
    Ok(key)
}

/// Compares two byte strings in time that does not depend on where they differ.
pub fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// XChaCha20-Poly1305 with associated data, for formats other than the vault file's.
pub(crate) fn seal_with(key: &MasterKey, aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| encrypt_failed())?;
    let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Opens what [`seal_with`] made; `None` when the key or the data is wrong.
pub(crate) fn open_with(key: &MasterKey, aad: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    if sealed.len() < NONCE_LEN {
        return None;
    }
    let (nonce, ciphertext) = sealed.split_at(NONCE_LEN);
    XChaCha20Poly1305::new(Key::from_slice(key))
        .decrypt(
            XNonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cheap costs for tests; the real ones are exercised once, below.
    const QUICK: KdfParams = KdfParams {
        memory: 64,
        iterations: 1,
        parallelism: 1,
    };

    #[test]
    fn a_sync_object_opens_with_its_key_and_context_only() {
        let key = generate_key();
        let blob = seal_sync(&key, b"device:a", b"hosts").unwrap();
        assert_eq!(open_sync(&key, b"device:a", &blob).unwrap(), b"hosts");
        assert!(
            !blob.windows(5).any(|w| w == b"hosts"),
            "plaintext in the blob"
        );
        let code = |r: Result<Vec<u8>>| r.unwrap_err().describe().code;
        assert_eq!(
            code(open_sync(&generate_key(), b"device:a", &blob)),
            "syncUnreadable"
        );
        // Moved to another name by whoever keeps the storage.
        assert_eq!(code(open_sync(&key, b"device:b", &blob)), "syncUnreadable");
        let mut changed = blob.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert_eq!(
            code(open_sync(&key, b"device:a", &changed)),
            "syncUnreadable"
        );
        assert_eq!(
            code(open_sync(&key, b"device:a", &blob[..20])),
            "syncUnreadable"
        );
        // A vault file is not a sync object, nor the other way round.
        let vault = seal(&key, b"hosts").unwrap();
        assert_eq!(code(open_sync(&key, b"", &vault)), "syncUnreadable");
        assert!(open(&key, &blob).is_err());
        // Two seals of the same bytes differ (a fresh nonce each time).
        assert_ne!(blob, seal_sync(&key, b"device:a", b"hosts").unwrap());
        // Nothing to seal is something too.
        let empty = seal_sync(&key, b"x", b"").unwrap();
        assert!(open_sync(&key, b"x", &empty).unwrap().is_empty());
    }

    #[test]
    fn a_password_makes_the_same_key_with_the_same_salt_only() {
        let salt = [1u8; 16];
        let key = derive_key("correct horse", &salt, QUICK).unwrap();
        assert_eq!(*key, *derive_key("correct horse", &salt, QUICK).unwrap());
        assert_ne!(
            *key,
            *derive_key("correct horse", &[2u8; 16], QUICK).unwrap()
        );
        assert_ne!(*key, *derive_key("Correct horse", &salt, QUICK).unwrap());
        // The default costs work, and are not the quick ones.
        let slow = derive_key("correct horse", &salt, KdfParams::DEFAULT).unwrap();
        assert_ne!(*key, *slow);
    }

    #[test]
    fn costs_a_file_cannot_ask_for() {
        let salt = [1u8; 16];
        for params in [
            KdfParams { memory: 0, ..QUICK },
            KdfParams {
                memory: 4 * 1024 * 1024,
                ..QUICK
            },
            KdfParams {
                iterations: 0,
                ..QUICK
            },
            KdfParams {
                iterations: 1000,
                ..QUICK
            },
            KdfParams {
                parallelism: 0,
                ..QUICK
            },
        ] {
            assert!(derive_key("x", &salt, params).is_err(), "{params:?}");
        }
    }

    #[test]
    fn sealed_with_associated_data() {
        let key = generate_key();
        let sealed = seal_with(&key, b"header", b"secret").unwrap();
        assert_eq!(open_with(&key, b"header", &sealed).unwrap(), b"secret");
        assert!(open_with(&key, b"other", &sealed).is_none());
        assert!(open_with(&generate_key(), b"header", &sealed).is_none());
        assert!(open_with(&key, b"header", &sealed[..10]).is_none());
        assert!(same_bytes(b"abc", b"abc"));
        assert!(!same_bytes(b"abc", b"abd"));
        assert!(!same_bytes(b"abc", b"ab"));
    }

    #[test]
    fn round_trip() {
        let key = generate_key();
        let sealed = seal(&key, b"secret").unwrap();
        assert_ne!(&sealed[32..], b"secret");
        assert_eq!(open(&key, &sealed).unwrap(), b"secret");
    }

    #[test]
    fn rejects_wrong_key_and_tampering() {
        let key = generate_key();
        let mut sealed = seal(&key, b"secret").unwrap();
        assert!(open(&generate_key(), &sealed).is_err());
        let last = sealed.len() - 1;
        sealed[last] ^= 1;
        assert!(open(&key, &sealed).is_err());
    }
}
