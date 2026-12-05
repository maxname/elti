//! A vault file as the first release of Elti wrote it opens in this one with
//! everything in it, and keeps it all once this version writes it again.
//! Records only ever gain fields (with defaults), so the first format is the
//! one every later version must still read.

use serde_json::Value;

use crate::vault::Vault;
use crate::vault::crypto;
use crate::vault::keystore::{KeyStore, MemoryKeyStore};

use super::*;

/// What the first release (a4849d9) kept: the records with the fields they
/// had then, and nothing added since.
const FIRST_RELEASE: &str = include_str!("vault/testdata/vault-first-release.json");

fn id(n: u8) -> Id {
    format!("0b6e1a52-3c1f-4d2a-9e57-1f0c2b3a4d{n:02}")
        .parse()
        .unwrap()
}

/// A data directory holding `json` as its vault, sealed with the key in
/// `keystore`.
fn vault_dir(json: &str, keystore: &MemoryKeyStore) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("elti-compat-{}", Id::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let key = crypto::generate_key();
    keystore.store(&key).unwrap();
    std::fs::write(
        dir.join("vault.bin"),
        crypto::seal(&key, json.as_bytes()).unwrap(),
    )
    .unwrap();
    dir
}

fn plain(dir: &std::path::Path, keystore: &MemoryKeyStore) -> Value {
    let key = keystore.load().unwrap().unwrap();
    let sealed = std::fs::read(dir.join("vault.bin")).unwrap();
    serde_json::from_slice(&crypto::open(&key, &sealed).unwrap()).unwrap()
}

#[test]
fn a_first_release_vault_opens_with_everything_in_it() {
    let keystore = MemoryKeyStore::default();
    let dir = vault_dir(FIRST_RELEASE, &keystore);
    let vault = Vault::open(&dir, &keystore).unwrap();
    let snapshot = vault.snapshot();

    assert_eq!(snapshot.groups.len(), 1);
    assert_eq!(snapshot.groups[0].name, "Production");

    let bastion = snapshot.hosts.iter().find(|h| h.id == id(2)).unwrap();
    assert_eq!(
        (
            bastion.address.as_str(),
            bastion.port,
            bastion.username.as_str()
        ),
        ("bastion.example.net", 22, "ops")
    );
    assert_eq!(bastion.key_id, Some(id(4)));
    assert_eq!(bastion.group_id, Some(id(1)));
    assert_eq!(bastion.tags, ["edge"]);
    assert_eq!(bastion.color.as_deref(), Some("#3b82f6"));
    assert!(bastion.agent_access);
    assert_eq!(bastion.last_connected_at, Some(1_733_000_000_100));
    assert!(!bastion.has_password);
    // Added since: off, as every host starts.
    assert!(!bastion.forward_agent);
    assert_eq!(bastion.persistent_session, PersistentSession::Off);
    // Older vaults keep no journal of commands until the user turns it on.
    assert!(!bastion.journal);

    let db = snapshot.hosts.iter().find(|h| h.id == id(3)).unwrap();
    assert!(db.has_password);
    assert_eq!(
        vault.host(id(3)).unwrap().password.as_deref(),
        Some("s3cret")
    );
    assert_eq!(db.jump_host_id, Some(id(2)));
    assert_eq!(db.port, 2222);

    let key = &snapshot.keys[0];
    assert_eq!(key.name, "laptop");
    assert_eq!(key.algorithm, "ssh-ed25519");
    assert_eq!(
        key.fingerprint,
        "SHA256:c0zlNwmc1BmH+GSQo/krIGA3mb4Lx0+1EMNFyObVYI4"
    );
    assert!(!key.has_passphrase);
    assert_eq!(key.file, None);
    // The private key is there, and is the one the public half names.
    let private = vault.key(id(4)).unwrap();
    let text = private.private_text().unwrap();
    let decoded = russh::keys::decode_secret_key(&text, None).unwrap();
    private.check_private(&decoded).unwrap();

    let snippet = &snapshot.snippets[0];
    assert_eq!(
        (snippet.name.as_str(), snippet.script.as_str()),
        ("Disk usage", "df -h /")
    );
    assert_eq!(snippet.runs_on, SnippetTarget::CurrentTerminal);
    assert!(snippet.host_ids.is_empty());
    assert_eq!(snippet.last_run_at, None);

    let forward = &snapshot.forwards[0];
    assert_eq!(forward.kind, ForwardKind::Local);
    assert_eq!((forward.bind_port, forward.dest_port), (15432, 5432));
    assert_eq!(forward.host_id, id(3));
    assert!(!forward.start_on_launch);

    let known = &snapshot.known_hosts[0];
    assert_eq!(
        (known.host.as_str(), known.port),
        ("bastion.example.net", 22)
    );
    assert_eq!(known.added_at, 1_733_000_000_007);
    assert_eq!((known.last_checked_at, known.matched), (None, 0));
    assert_eq!(known.changed_at, None);

    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn written_again_a_first_release_vault_keeps_every_field_it_had() {
    let keystore = MemoryKeyStore::default();
    let dir = vault_dir(FIRST_RELEASE, &keystore);
    let vault = Vault::open(&dir, &keystore).unwrap();
    // Any change writes the whole vault in this version's shape.
    vault
        .save_group(GroupInput {
            id: None,
            name: "Staging".into(),
        })
        .unwrap();
    drop(vault);

    let before: Value = serde_json::from_str(FIRST_RELEASE).unwrap();
    let after = plain(&dir, &keystore);
    // Marked as this version's, which reads
    // what the first one wrote.
    assert!(after["version"].as_u64().unwrap() >= 1);
    for list in [
        "groups",
        "hosts",
        "keys",
        "snippets",
        "forwards",
        "knownHosts",
    ] {
        for old in before[list].as_array().unwrap() {
            let new = after[list]
                .as_array()
                .unwrap()
                .iter()
                .find(|record| record["id"] == old["id"])
                .unwrap_or_else(|| panic!("{list}: {} is gone", old["id"]));
            for (field, value) in old.as_object().unwrap() {
                // An absent secret may be left out rather than written as null.
                let kept = new.get(field).unwrap_or(&Value::Null);
                assert_eq!(kept, value, "{list}: {field} of {} changed", old["id"]);
            }
        }
    }
    assert_eq!(after["tombstones"], before["tombstones"]);
    assert_eq!(after["groups"].as_array().unwrap().len(), 2);

    // And this version reads what it wrote.
    let reopened = Vault::open(&dir, &keystore).unwrap().snapshot();
    assert_eq!(reopened.hosts.len(), 2);
    assert_eq!(reopened.keys.len(), 1);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_vault_from_a_newer_version_is_refused_and_left_alone() {
    let keystore = MemoryKeyStore::default();
    let newer = FIRST_RELEASE.replacen("\"version\": 1", "\"version\": 999", 1);
    assert_ne!(newer, FIRST_RELEASE);
    let dir = vault_dir(&newer, &keystore);
    let sealed = std::fs::read(dir.join("vault.bin")).unwrap();

    let error = Vault::open(&dir, &keystore)
        .err()
        .expect("a newer vault opens");
    let described = error.describe();
    assert_eq!(described.code, "vaultNewer");
    assert_eq!(
        described.args.get("version").map(String::as_str),
        Some("999")
    );
    assert_eq!(std::fs::read(dir.join("vault.bin")).unwrap(), sealed);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn persistent_sessions_are_written_by_the_names_the_app_uses() {
    for (kind, name) in [
        (PersistentSession::Off, "off"),
        (PersistentSession::Tmux, "tmux"),
        (PersistentSession::Screen, "screen"),
        (PersistentSession::Mosh, "mosh"),
        (PersistentSession::EternalTerminal, "eternalTerminal"),
    ] {
        assert_eq!(serde_json::to_value(kind).unwrap(), Value::from(name));
        let back: PersistentSession = serde_json::from_value(Value::from(name)).unwrap();
        assert_eq!(back, kind);
    }
}
