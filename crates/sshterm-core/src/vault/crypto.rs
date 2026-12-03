//! Sealing of the vault file: XChaCha20-Poly1305 with a random 24-byte nonce.
//!
//! Layout: `MAGIC (8) | nonce (24) | ciphertext + tag`. The magic doubles as a
//! format version and is authenticated as associated data.

use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};

use crate::error::{Error, Result};

pub const KEY_LEN: usize = 32;
pub type MasterKey = [u8; KEY_LEN];

const MAGIC: &[u8; 8] = b"SSHTERM\x01";
const NONCE_LEN: usize = 24;

pub fn generate_key() -> MasterKey {
    XChaCha20Poly1305::generate_key(&mut OsRng).into()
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
        .map_err(|_| Error::Vault("encryption failed".into()))?;

    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn open(key: &MasterKey, blob: &[u8]) -> Result<Vec<u8>> {
    let header = MAGIC.len() + NONCE_LEN;
    if blob.len() < header || &blob[..MAGIC.len()] != MAGIC {
        return Err(Error::Vault(
            "not a vault file or unsupported version".into(),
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
        .map_err(|_| Error::Vault("wrong master key or corrupted vault file".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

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
