//! The keys of sync, and how one is handed to a device without the storage
//! in between ever seeing it.
//!
//! - The **content key** seals every snapshot. It is random, made when sync
//!   is set up, and replaced (a new *epoch*) when a device is removed.
//! - Each device has a **wrapping key**, an X25519 pair. Its public half is
//!   in the synced records, sealed with the rest; a new content key reaches
//!   the device in an *envelope* only its private half opens ([`seal_to`]).
//! - The **recovery phrase** is 24 words (BIP-39's list and checksum) for 32
//!   random bytes, which are the private half of one more X25519 pair. Every
//!   content key is put in an envelope for its public half, so the phrase
//!   opens the newest one; no device keeps the phrase itself, so a device
//!   that is removed cannot open what comes after it.

use curve25519_dalek::montgomery::MontgomeryPoint;
use data_encoding::BASE64;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::{Error, Result};
use crate::vault::crypto::{self, MasterKey};

const WORDS: &str = include_str!("bip39-english.txt");

pub const PHRASE_WORDS: usize = 24;

fn wordlist() -> Vec<&'static str> {
    WORDS.lines().collect()
}

/// An X25519 key pair; the private half is wiped when dropped.
pub struct KeyPair {
    pub secret: Zeroizing<[u8; 32]>,
    pub public: [u8; 32],
}

impl KeyPair {
    pub fn generate() -> Self {
        Self::from_secret(crypto::random_bytes())
    }

    pub fn from_secret(secret: [u8; 32]) -> Self {
        let public = MontgomeryPoint::mul_base_clamped(secret).to_bytes();
        Self {
            secret: Zeroizing::new(secret),
            public,
        }
    }

    fn shared(&self, public: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        Zeroizing::new(
            MontgomeryPoint(*public)
                .mul_clamped(*self.secret)
                .to_bytes(),
        )
    }
}

/// A key for sealing, made from an X25519 agreement and both public halves.
fn wrap_key(label: &[u8], shared: &[u8; 32], a: &[u8; 32], b: &[u8; 32]) -> MasterKey {
    let mut hash = Sha256::new();
    hash.update(label);
    hash.update(shared);
    hash.update(a);
    hash.update(b);
    hash.finalize().into()
}

/// Seals `secret` for whoever holds the private half of `recipient`. The
/// envelope is a fresh public key and what was sealed with the agreement:
/// `ephemeral public (32) | sealed`. `context` is authenticated, not stored.
pub fn seal_to(recipient: &[u8; 32], context: &[u8], secret: &[u8]) -> Result<Vec<u8>> {
    let ephemeral = KeyPair::generate();
    let shared = ephemeral.shared(recipient);
    if shared.iter().all(|b| *b == 0) {
        return Err(not_a_key());
    }
    let key = Zeroizing::new(wrap_key(
        b"elti-sync-envelope",
        &shared,
        &ephemeral.public,
        recipient,
    ));
    let mut out = ephemeral.public.to_vec();
    out.extend(crypto::seal_sync(&key, context, secret)?);
    Ok(out)
}

/// Opens an envelope [`seal_to`] made for `own`.
pub fn open_from(own: &KeyPair, context: &[u8], envelope: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let Some((ephemeral, sealed)) = envelope.split_first_chunk::<32>() else {
        return Err(unreadable());
    };
    let shared = own.shared(ephemeral);
    let key = Zeroizing::new(wrap_key(
        b"elti-sync-envelope",
        &shared,
        ephemeral,
        &own.public,
    ));
    crypto::open_sync(&key, context, sealed).map(Zeroizing::new)
}

/// A content key from an envelope: exactly 32 bytes.
pub fn content_key(bytes: &[u8]) -> Result<MasterKey> {
    bytes.try_into().map_err(|_| unreadable())
}

fn unreadable() -> Error {
    Error::coded(
        "syncUnreadable",
        "sync: an object in the storage could not be decrypted with the sync key",
        [],
    )
}

fn not_a_key() -> Error {
    Error::coded("syncBadDeviceKey", "sync: a device's key is not usable", [])
}

// ---- the recovery phrase ---------------------------------------------------------

/// 32 bytes as 24 words: 256 bits and 8 of checksum, 11 bits a word.
pub fn phrase(entropy: &[u8; 32]) -> Vec<&'static str> {
    let list = wordlist();
    let check = Sha256::digest(entropy)[0];
    let mut bits = Vec::with_capacity(264);
    for byte in entropy.iter().chain([&check]) {
        for i in (0..8).rev() {
            bits.push((byte >> i) & 1);
        }
    }
    bits.chunks(11)
        .map(|chunk| {
            let index = chunk.iter().fold(0usize, |n, b| (n << 1) | *b as usize);
            list[index]
        })
        .collect()
}

/// The 32 bytes of a phrase as typed: any case, any spacing, words cut to
/// their first four letters (each word of the list is told apart by them).
pub fn from_phrase(typed: &str) -> Result<Zeroizing<[u8; 32]>> {
    let list = wordlist();
    let typed: Vec<String> = typed
        .split(|c: char| c.is_whitespace() || c == ',' || c == '.' || c == '-')
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    if typed.len() != PHRASE_WORDS {
        return Err(Error::coded(
            "syncPhraseLength",
            format!(
                "sync: a recovery phrase has {PHRASE_WORDS} words, this one has {}",
                typed.len()
            ),
            [("count", typed.len().to_string())],
        ));
    }
    let mut bits = Vec::with_capacity(264);
    for (at, word) in typed.iter().enumerate() {
        let index = list
            .iter()
            .position(|w| w == word)
            .or_else(|| {
                // Every word of the list is told apart by its first four
                // letters: those are enough, and the rest may be misspelt.
                let prefix: String = word.chars().take(4).collect();
                (prefix.chars().count() == 4)
                    .then(|| list.iter().position(|w| w.starts_with(&prefix)))
                    .flatten()
            })
            .ok_or_else(|| {
                Error::coded(
                    "syncPhraseWord",
                    format!(
                        "sync: word {} of the recovery phrase, \"{word}\", is not one of its words",
                        at + 1
                    ),
                    [("number", (at + 1).to_string()), ("word", word.clone())],
                )
            })?;
        for i in (0..11).rev() {
            bits.push(((index >> i) & 1) as u8);
        }
    }
    let mut bytes = Zeroizing::new([0u8; 33]);
    for (i, chunk) in bits.chunks(8).enumerate() {
        bytes[i] = chunk.iter().fold(0u8, |n, b| (n << 1) | b);
    }
    let mut entropy = Zeroizing::new([0u8; 32]);
    entropy.copy_from_slice(&bytes[..32]);
    if Sha256::digest(*entropy)[0] != bytes[32] {
        return Err(Error::coded(
            "syncPhraseChecksum",
            "sync: the recovery phrase does not add up: a word is wrong or two are swapped",
            [],
        ));
    }
    Ok(entropy)
}

// ---- adding a device by its code -------------------------------------------------

/// Crockford's base32: no I, L, O or U to misread.
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// 20 characters: 4 name the request in the storage (public), 16 are the
/// secret (80 bits), behind Argon2id, that the storage never sees.
const CODE_LEN: usize = 20;

/// The code a new device shows, and what both sides make of it.
#[derive(Clone)]
pub struct PairingCode {
    /// The name of the request in the storage.
    pub id: String,
    secret: Zeroizing<String>,
}

impl PairingCode {
    pub fn generate() -> Self {
        let bytes: [u8; CODE_LEN] = crypto::random_bytes();
        let text: String = bytes
            .iter()
            .map(|b| CODE_ALPHABET[(*b & 31) as usize] as char)
            .collect();
        Self::from_text(&text).expect("a code just made reads back")
    }

    /// A code as typed on the other device: any case, dashes and spaces
    /// anywhere, O for 0 and I or L for 1.
    pub fn parse(typed: &str) -> Result<Self> {
        let text: String = typed
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '-')
            .map(|c| match c.to_ascii_uppercase() {
                'O' => '0',
                'I' | 'L' => '1',
                c => c,
            })
            .collect();
        Self::from_text(&text).ok_or_else(|| {
            Error::coded(
                "syncCodeInvalid",
                format!("sync: a device code has {CODE_LEN} letters and digits, as the new device shows it"),
                [],
            )
        })
    }

    fn from_text(text: &str) -> Option<Self> {
        if text.len() != CODE_LEN || !text.bytes().all(|b| CODE_ALPHABET.contains(&b)) {
            return None;
        }
        Some(Self {
            id: text[..4].to_owned(),
            secret: Zeroizing::new(text[4..].to_owned()),
        })
    }

    /// As shown: five groups of four.
    pub fn text(&self) -> String {
        let all = format!("{}{}", self.id, *self.secret);
        all.as_bytes()
            .chunks(4)
            .map(|c| std::str::from_utf8(c).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("-")
    }

    /// The key the request and the answer are sealed with, slow to guess.
    pub fn key(&self) -> Result<Zeroizing<MasterKey>> {
        use argon2::{Algorithm, Argon2, Params, Version};
        let params = Params::new(19 * 1024, 2, 1, Some(32)).map_err(|_| derive_failed())?;
        let mut key = Zeroizing::new([0u8; 32]);
        let salt = format!("elti-sync-pair:{}", self.id);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into(self.secret.as_bytes(), salt.as_bytes(), &mut *key)
            .map_err(|_| derive_failed())?;
        Ok(key)
    }
}

fn derive_failed() -> Error {
    Error::coded("keyDerivationFailed", "sync: key derivation failed", [])
}

/// What a new device leaves in the storage for the device that adds it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub device: uuid::Uuid,
    pub name: String,
    pub platform: String,
    /// Its one-off X25519 public half.
    pub public: String,
    pub created_at: i64,
}

/// What the approving device puts in the answer, sealed for the new device.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairGrant {
    pub workspace: uuid::Uuid,
    pub key_id: String,
    pub epoch: u32,
    pub key: String,
    /// Who said yes, to show on the new device.
    pub approved_by: String,
}

pub fn b64(bytes: &[u8]) -> String {
    BASE64.encode(bytes)
}

pub fn from_b64_key(text: &str) -> Result<[u8; 32]> {
    BASE64
        .decode(text.as_bytes())
        .ok()
        .and_then(|v| <[u8; 32]>::try_from(v.as_slice()).ok())
        .ok_or_else(not_a_key)
}

/// The key the answer to a request is sealed with: the code's key and an
/// X25519 agreement, so that knowing the code later opens nothing.
pub fn grant_key(
    code_key: &MasterKey,
    own: &KeyPair,
    theirs: &[u8; 32],
    request_side: bool,
) -> MasterKey {
    let shared = own.shared(theirs);
    let (req, resp) = if request_side {
        (&own.public, theirs)
    } else {
        (theirs, &own.public)
    };
    let mut hash = Sha256::new();
    hash.update(b"elti-sync-pair-grant");
    hash.update(code_key);
    hash.update(*shared);
    hash.update(req);
    hash.update(resp);
    hash.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_word_list_is_bip39s() {
        let list = wordlist();
        assert_eq!(list.len(), 2048);
        assert_eq!((list[0], list[2047]), ("abandon", "zoo"));
        // Four letters tell every word apart, which typing relies on.
        let mut prefixes: Vec<String> = list.iter().map(|w| w.chars().take(4).collect()).collect();
        prefixes.dedup();
        assert_eq!(prefixes.len(), 2048);
    }

    #[test]
    fn a_phrase_is_bip39s_and_reads_back() {
        // The BIP-39 test vector for 32 bytes of 0x7f.
        let words = phrase(&[0x7f; 32]).join(" ");
        assert_eq!(
            words,
            "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title"
        );
        assert_eq!(*from_phrase(&words).unwrap(), [0x7f; 32]);
        let entropy: [u8; 32] = crypto::random_bytes();
        let words = phrase(&entropy);
        assert_eq!(words.len(), 24);
        // Typed loosely: capitals, commas, line breaks, four letters a word.
        let loose = words
            .iter()
            .map(|w| w.chars().take(4).collect::<String>().to_uppercase())
            .collect::<Vec<_>>()
            .join(",\n ");
        assert_eq!(*from_phrase(&loose).unwrap(), entropy);
    }

    #[test]
    fn a_wrong_phrase_says_what_is_wrong() {
        let words = phrase(&[1; 32]);
        let code = |typed: &str| from_phrase(typed).unwrap_err().describe();
        assert_eq!(code("legal winner").code, "syncPhraseLength");
        assert_eq!(code("").args["count"], "0");
        let mut typo = words.clone();
        typo[6] = "zzzz";
        let error = code(&typo.join(" "));
        assert_eq!(error.code, "syncPhraseWord");
        assert_eq!(error.args["number"], "7");
        let mut swapped = words.clone();
        swapped.swap(0, 1);
        if swapped != words {
            assert_eq!(code(&swapped.join(" ")).code, "syncPhraseChecksum");
        }
        let very_long = "abandon ".repeat(10_000);
        assert_eq!(code(&very_long).code, "syncPhraseLength");
    }

    #[test]
    fn an_envelope_opens_for_its_recipient_only() {
        let alice = KeyPair::generate();
        let mallory = KeyPair::generate();
        let sealed = seal_to(&alice.public, b"ctx", b"content key").unwrap();
        assert_eq!(
            &**open_from(&alice, b"ctx", &sealed).unwrap(),
            b"content key"
        );
        assert!(open_from(&mallory, b"ctx", &sealed).is_err());
        assert!(open_from(&alice, b"other", &sealed).is_err());
        assert!(open_from(&alice, b"ctx", &sealed[..10]).is_err());
        // The point at zero is no key.
        assert!(seal_to(&[0; 32], b"ctx", b"x").is_err());
        // A recovery phrase is a key pair too.
        let entropy: [u8; 32] = crypto::random_bytes();
        let recovery = KeyPair::from_secret(entropy);
        let sealed = seal_to(&recovery.public, b"r", b"k").unwrap();
        let again = KeyPair::from_secret(*from_phrase(&phrase(&entropy).join(" ")).unwrap());
        assert_eq!(&**open_from(&again, b"r", &sealed).unwrap(), b"k");
    }

    #[test]
    fn a_code_reads_back_however_it_is_typed() {
        let code = PairingCode::generate();
        let text = code.text();
        assert_eq!(text.len(), 24);
        assert_eq!(text.matches('-').count(), 4);
        let typed = text
            .to_lowercase()
            .replace('-', " ")
            .replace('0', "o")
            .replace('1', "l");
        let again = PairingCode::parse(&typed).unwrap();
        assert_eq!(again.text(), text);
        assert_eq!(*again.key().unwrap(), *code.key().unwrap());
        assert_ne!(
            *PairingCode::generate().key().unwrap(),
            *code.key().unwrap()
        );
        for wrong in ["", "ABCD", "UUUU-UUUU-UUUU-UUUU-UUUU", &"A".repeat(500)] {
            let error = PairingCode::parse(wrong).err().expect("taken");
            assert_eq!(error.describe().code, "syncCodeInvalid");
        }
    }

    #[test]
    fn both_sides_of_a_request_make_the_same_grant_key() {
        let code = PairingCode::generate().key().unwrap();
        let new = KeyPair::generate();
        let old = KeyPair::generate();
        let a = grant_key(&code, &new, &old.public, true);
        let b = grant_key(&code, &old, &new.public, false);
        assert_eq!(a, b);
        let other = PairingCode::generate().key().unwrap();
        assert_ne!(a, grant_key(&other, &old, &new.public, false));
    }
}
