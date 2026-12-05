//! Exports of the vault: one file, encrypted with a password the user
//! chooses, that any copy of Elti can import.
//!
//! Layout, version 1:
//!
//! ```text
//! "ELTIBAK" | version (1 byte) | memory (u32 LE, KiB) | iterations (u32 LE)
//!   | parallelism (u32 LE) | salt (16) | nonce (24) | ciphertext + tag
//! ```
//!
//! The key comes from the password with Argon2id at the costs written in the
//! header; the cipher is XChaCha20-Poly1305 (as for the vault file), with the
//! whole header as associated data, so that changing any of it spoils the
//! file. Inside is JSON: the records of the vault, secrets included, without
//! the unlock password and the deletion records.
//!
//! A later format raises the version byte. This one reads version 1 only and
//! says so for a newer file; a test keeps a version-1 file it must go on
//! reading.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::Vault;
use super::crypto::{self, KdfParams};
use crate::error::{Error, Result};
use crate::model::*;

const MAGIC: &[u8; 7] = b"ELTIBAK";
/// The format this version writes, and the newest it reads.
pub const FORMAT: u8 = 1;
const SALT_LEN: usize = 16;
const HEADER_LEN: usize = MAGIC.len() + 1 + 12 + SALT_LEN;

/// The name an export is offered under, before the date: "Elti Vault 2026-12-04.eltivault".
pub const EXTENSION: &str = "eltivault";

/// What an export holds.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Contents {
    /// Milliseconds since the Unix epoch.
    exported_at: i64,
    groups: Vec<Group>,
    hosts: Vec<Host>,
    keys: Vec<SshKey>,
    snippets: Vec<Snippet>,
    forwards: Vec<PortForward>,
    known_hosts: Vec<KnownHost>,
    /// The user's own environment profiles. Exports made before there were
    /// any have none. What was changed about found ones stays with the
    /// computer they were found on.
    #[serde(default)]
    profiles: Vec<Profile>,
}

/// What an import added to the vault, or brought up to date there.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub groups: usize,
    pub hosts: usize,
    pub keys: usize,
    pub snippets: usize,
    pub forwards: usize,
    /// Environment profiles of the user's own.
    pub profiles: usize,
    pub known_hosts: usize,
    /// Records in the file the vault had already, as new or newer.
    pub unchanged: usize,
    /// Host keys in the file for a host and port the vault knows by another
    /// key. The vault's own is kept: a file must not make a host trusted
    /// with a key the user never checked here.
    pub known_host_conflicts: usize,
}

/// Encrypts `plaintext` with a key from `password`.
pub fn seal(password: &str, plaintext: &[u8], params: KdfParams) -> Result<Vec<u8>> {
    let salt: [u8; SALT_LEN] = crypto::random_bytes();
    let mut header = Vec::with_capacity(HEADER_LEN);
    header.extend_from_slice(MAGIC);
    header.push(FORMAT);
    header.extend_from_slice(&params.memory.to_le_bytes());
    header.extend_from_slice(&params.iterations.to_le_bytes());
    header.extend_from_slice(&params.parallelism.to_le_bytes());
    header.extend_from_slice(&salt);
    let key = crypto::derive_key(password, &salt, params)?;
    let sealed = crypto::seal_with(&key, &header, plaintext)?;
    header.extend_from_slice(&sealed);
    Ok(header)
}

/// Decrypts what [`seal`] made.
pub fn open(password: &str, file: &[u8]) -> Result<Vec<u8>> {
    if file.len() < MAGIC.len() + 1 || &file[..MAGIC.len()] != MAGIC {
        return Err(Error::coded(
            "backupNotElti",
            "this is not a vault exported from Elti",
            [],
        ));
    }
    let version = file[MAGIC.len()];
    if version > FORMAT {
        return Err(Error::coded(
            "backupNewer",
            format!(
                "this export was made by a newer Elti (format {version}): update Elti to import it"
            ),
            [("format", version.to_string())],
        ));
    }
    if version != FORMAT || file.len() < HEADER_LEN {
        return Err(damaged());
    }
    let (header, sealed) = file.split_at(HEADER_LEN);
    let word = |at: usize| u32::from_le_bytes(header[at..at + 4].try_into().expect("four bytes"));
    let at = MAGIC.len() + 1;
    let params = KdfParams {
        memory: word(at),
        iterations: word(at + 4),
        parallelism: word(at + 8),
    };
    if !params.acceptable() {
        return Err(damaged());
    }
    let salt = &header[at + 12..];
    let key = crypto::derive_key(password, salt, params)?;
    crypto::open_with(&key, header, sealed).ok_or_else(|| {
        Error::coded(
            "backupWrongPassword",
            "the password is wrong, or the file is damaged",
            [],
        )
    })
}

fn damaged() -> Error {
    Error::coded("backupDamaged", "the export is damaged", [])
}

impl Vault {
    /// Everything in the vault, secrets included, sealed with `password`.
    pub fn export(&self, password: &str) -> Result<Vec<u8>> {
        self.export_with(password, KdfParams::DEFAULT)
    }

    pub(crate) fn export_with(&self, password: &str, params: KdfParams) -> Result<Vec<u8>> {
        super::password::require_export_password(password)?;
        let json = {
            let data = self.data();
            self.ensure_unlocked()?;
            let contents = Contents {
                exported_at: now_ms(),
                groups: data.groups.clone(),
                hosts: data.hosts.clone(),
                keys: data.keys.clone(),
                snippets: data.snippets.clone(),
                forwards: data.forwards.clone(),
                known_hosts: data.known_hosts.clone(),
                profiles: data
                    .profiles
                    .iter()
                    .filter(|p| matches!(p.source, ProfileSource::Command { .. }))
                    .cloned()
                    .collect(),
            };
            zeroize::Zeroizing::new(serde_json::to_vec(&contents)?)
        };
        seal(password, &json, params)
    }

    /// Adds what an export holds. A record the vault has already (the same
    /// id; for a key, the same key) is replaced only by a newer copy, and
    /// nothing in the vault is deleted: importing the same file twice
    /// changes nothing the second time.
    pub fn import(&self, file: &[u8], password: &str) -> Result<ImportSummary> {
        self.ensure_unlocked()?;
        let json = zeroize::Zeroizing::new(open(password, file)?);
        let contents: Contents = serde_json::from_slice(&json).map_err(|_| damaged())?;
        self.mutate(|data| Ok(merge(data, contents)))
    }
}

/// Puts `item` in `items`: added when its id is new, in place when it is newer.
/// Returns whether anything changed.
fn take_newer<T>(
    items: &mut Vec<T>,
    item: T,
    id: impl Fn(&T) -> Id,
    updated: impl Fn(&T) -> i64,
) -> bool {
    match items.iter_mut().find(|existing| id(existing) == id(&item)) {
        Some(existing) if updated(&item) > updated(existing) => {
            *existing = item;
            true
        }
        Some(_) => false,
        None => {
            items.push(item);
            true
        }
    }
}

fn merge(data: &mut VaultData, contents: Contents) -> ImportSummary {
    let mut summary = ImportSummary::default();
    fn count(changed: bool, field: &mut usize) -> bool {
        if changed {
            *field += 1;
        }
        changed
    }
    let mut unchanged = 0;
    let mut imported = Vec::new();

    for group in contents.groups {
        imported.push(group.id);
        let changed = take_newer(&mut data.groups, group, |g| g.id, |g| g.updated_at);
        if !count(changed, &mut summary.groups) {
            unchanged += 1;
        }
    }

    // A key the vault has under another id (imported twice, on two Macs)
    // stays as it is; hosts from the file are pointed at it.
    let mut key_ids: HashMap<Id, Id> = HashMap::new();
    for key in contents.keys {
        if let Some(same) = data
            .keys
            .iter()
            .find(|k| k.id != key.id && k.fingerprint == key.fingerprint)
        {
            key_ids.insert(key.id, same.id);
            unchanged += 1;
            continue;
        }
        imported.push(key.id);
        let changed = take_newer(&mut data.keys, key, |k| k.id, |k| k.updated_at);
        if !count(changed, &mut summary.keys) {
            unchanged += 1;
        }
    }

    for mut host in contents.hosts {
        imported.push(host.id);
        host.key_id = host.key_id.map(|id| *key_ids.get(&id).unwrap_or(&id));
        let changed = take_newer(&mut data.hosts, host, |h| h.id, |h| h.updated_at);
        if !count(changed, &mut summary.hosts) {
            unchanged += 1;
        }
    }

    for snippet in contents.snippets {
        imported.push(snippet.id);
        let changed = take_newer(&mut data.snippets, snippet, |s| s.id, |s| s.updated_at);
        if !count(changed, &mut summary.snippets) {
            unchanged += 1;
        }
    }

    for forward in contents.forwards {
        imported.push(forward.id);
        let changed = take_newer(&mut data.forwards, forward, |f| f.id, |f| f.updated_at);
        if !count(changed, &mut summary.forwards) {
            unchanged += 1;
        }
    }

    for profile in contents.profiles {
        // Found shells are found again on each computer: only one's own travel.
        if !matches!(profile.source, ProfileSource::Command { .. }) {
            continue;
        }
        imported.push(profile.id);
        let changed = take_newer(&mut data.profiles, profile, |p| p.id, |p| p.updated_at);
        if !count(changed, &mut summary.profiles) {
            unchanged += 1;
        }
    }

    // Conflicts are with what the vault knew before: a file may bring
    // several keys of a new host (ed25519 and RSA), and they all come in.
    let known_before: Vec<(String, u16)> = data
        .known_hosts
        .iter()
        .map(|k| (k.host.to_ascii_lowercase(), k.port))
        .collect();
    for known in contents.known_hosts {
        let same_key = data.known_hosts.iter().any(|k| {
            k.port == known.port
                && k.host.eq_ignore_ascii_case(&known.host)
                && k.fingerprint == known.fingerprint
        });
        let host_known_here = known_before.contains(&(known.host.to_ascii_lowercase(), known.port));
        if same_key {
            unchanged += 1;
        } else if host_known_here {
            summary.known_host_conflicts += 1;
        } else {
            data.known_hosts.push(known);
            summary.known_hosts += 1;
        }
    }

    // What was deleted here and is brought back is no longer deleted.
    for id in imported {
        data.tombstones.remove(&id);
    }
    repair_references(data);
    summary.unchanged = unchanged;
    summary
}

/// Drops references to records that are not there: a file edited by hand, or
/// a host whose key was deleted after the export and kept here.
fn repair_references(data: &mut VaultData) {
    let keys: Vec<Id> = data.keys.iter().map(|k| k.id).collect();
    let groups: Vec<Id> = data.groups.iter().map(|g| g.id).collect();
    let hosts: Vec<Id> = data.hosts.iter().map(|h| h.id).collect();
    for host in &mut data.hosts {
        host.key_id = host.key_id.filter(|id| keys.contains(id));
        host.group_id = host.group_id.filter(|id| groups.contains(id));
        host.jump_host_id = host
            .jump_host_id
            .filter(|id| hosts.contains(id) && *id != host.id);
    }
    data.forwards
        .retain(|f| f.kind == crate::model::ForwardKind::Kubernetes || hosts.contains(&f.host_id));
}

#[cfg(test)]
mod tests {
    use super::super::keystore::MemoryKeyStore;
    use super::super::lock::LockEvent;
    use super::*;

    const QUICK: KdfParams = KdfParams {
        memory: 64,
        iterations: 1,
        parallelism: 1,
    };

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("elti-backup-{}", Id::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn host(label: &str, key_id: Option<Id>, group_id: Option<Id>) -> HostInput {
        HostInput {
            id: None,
            label: label.into(),
            address: format!("{label}.example.org"),
            port: 22,
            username: "deploy".into(),
            password: SecretChange::Set(format!("{label}-secret")),
            key_id,
            group_id,
            jump_host_id: None,
            tags: vec!["prod".into()],
            color: Some("blue".into()),
            agent_access: true,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        }
    }

    /// A vault with one of everything, secrets included.
    fn filled(dir: &std::path::Path, keystore: &MemoryKeyStore) -> Vault {
        let vault = Vault::open(dir, keystore).unwrap();
        let group = vault
            .save_group(GroupInput {
                id: None,
                name: "Production".into(),
            })
            .unwrap();
        let key = vault.generate_key("laptop".into()).unwrap();
        let web = vault
            .save_host(host("web", Some(key.id), Some(group.id)))
            .unwrap();
        let mut db = host("db", None, Some(group.id));
        db.jump_host_id = Some(web.id);
        let db = vault.save_host(db).unwrap();
        vault
            .save_snippet(SnippetInput {
                plan: None,
                id: None,
                name: "Disk".into(),
                script: "df -h\n".into(),
                // Where it runs and its question travel with the backup.
                runs_on: SnippetTarget::ChosenHosts,
                host_ids: vec![db.id],
                ask_before_running: true,
            })
            .unwrap();
        vault
            .save_forward(ForwardInput {
                id: None,
                label: "Postgres".into(),
                host_id: db.id,
                kind: ForwardKind::Local,
                kubernetes: None,
                bind_address: String::new(),
                bind_port: 5432,
                dest_host: "127.0.0.1".into(),
                dest_port: 5432,
                start_on_launch: true,
            })
            .unwrap();
        vault
            .add_known_host(
                "web.example.org",
                22,
                "ssh-ed25519".into(),
                "SHA256:abc".into(),
                "AAAA".into(),
            )
            .unwrap();
        // A profile of one's own travels; one found on this computer stays.
        vault
            .save_profile(ProfileInput {
                id: None,
                name: "acme-api".into(),
                source: Some(ProfileSource::Command {
                    program: "/bin/zsh".into(),
                    args: "-l".into(),
                    cwd: "~/projects/acme-api".into(),
                    env: vec![EnvVar {
                        name: "GREETING".into(),
                        value: "a=b, привет".into(),
                    }],
                }),
                hidden: None,
                in_menu: true,
                make_default: false,
            })
            .unwrap();
        vault
            .save_profile(ProfileInput {
                id: None,
                name: String::new(),
                source: Some(ProfileSource::Found {
                    key: "unix:/bin/bash".into(),
                }),
                hidden: Some(true),
                in_menu: true,
                make_default: false,
            })
            .unwrap();
        vault
    }

    /// Everything the vault holds, secrets included, in a stable order.
    fn everything(vault: &Vault) -> String {
        let data = vault.data();
        serde_json::to_string(&(
            &data.groups,
            &data.hosts,
            &data.keys,
            &data.snippets,
            &data.forwards,
            &data.known_hosts,
            data.profiles
                .iter()
                .filter(|p| matches!(p.source, ProfileSource::Command { .. }))
                .collect::<Vec<_>>(),
        ))
        .unwrap()
    }

    #[test]
    fn an_export_imports_into_an_empty_vault_whole() {
        let (from_dir, to_dir) = (temp_dir(), temp_dir());
        let from = filled(&from_dir, &MemoryKeyStore::default());
        let file = from.export_with("correct horse", QUICK).unwrap();

        // Nothing readable in the file: not the secrets, not the names.
        for needle in [&b"web-secret"[..], b"OPENSSH", b"Production", b"df -h"] {
            assert!(!file.windows(needle.len()).any(|w| w == needle));
        }

        let to = Vault::open(&to_dir, &MemoryKeyStore::default()).unwrap();
        let summary = to.import(&file, "correct horse").unwrap();
        assert_eq!(
            summary,
            ImportSummary {
                groups: 1,
                hosts: 2,
                keys: 1,
                snippets: 1,
                forwards: 1,
                profiles: 1,
                known_hosts: 1,
                unchanged: 0,
                known_host_conflicts: 0,
            }
        );
        assert_eq!(everything(&to), everything(&from));
        // The found profile, hidden here, is not carried to another computer.
        assert_eq!(to.data().profiles.len(), 1);
        let web = to
            .snapshot()
            .hosts
            .into_iter()
            .find(|h| h.label == "web")
            .unwrap();
        assert_eq!(
            to.host(web.id).unwrap().password.as_deref(),
            Some("web-secret")
        );

        // Kept on disk, not only in memory.
        drop(to);
        let keystore = MemoryKeyStore::default();
        let again_dir = temp_dir();
        let again = Vault::open(&again_dir, &keystore).unwrap();
        again.import(&file, "correct horse").unwrap();
        drop(again);
        let reopened = Vault::open(&again_dir, &keystore).unwrap();
        assert_eq!(everything(&reopened), everything(&from));

        for dir in [from_dir, to_dir, again_dir] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn importing_twice_changes_nothing_and_newer_copies_win() {
        let dir = temp_dir();
        let vault = filled(&dir, &MemoryKeyStore::default());
        let file = vault.export_with("correct horse", QUICK).unwrap();
        let before = everything(&vault);

        // Into the vault it came from: all there already.
        let summary = vault.import(&file, "correct horse").unwrap();
        assert_eq!(summary.unchanged, 8);
        assert_eq!(
            summary.hosts + summary.keys + summary.known_hosts + summary.profiles,
            0
        );
        assert_eq!(everything(&vault), before);

        // A host edited since the export keeps the edit; one deleted since
        // comes back, and so does its rule, deleted with it.
        let snapshot = vault.snapshot();
        let web = snapshot.hosts.iter().find(|h| h.label == "web").unwrap();
        let db = snapshot.hosts.iter().find(|h| h.label == "db").unwrap();
        let mut edit = host("web-renamed", web.key_id, web.group_id);
        edit.id = Some(web.id);
        vault.save_host(edit).unwrap();
        vault.delete_host(db.id).unwrap();

        let summary = vault.import(&file, "correct horse").unwrap();
        assert_eq!((summary.hosts, summary.forwards), (1, 1));
        let labels: Vec<String> = vault
            .snapshot()
            .hosts
            .into_iter()
            .map(|h| h.label)
            .collect();
        assert_eq!(labels, ["web-renamed", "db"]);
        assert!(!vault.data().tombstones.contains_key(&db.id));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_cannot_add_trust_in_another_key_for_a_known_host() {
        let (from_dir, to_dir) = (temp_dir(), temp_dir());
        let from = filled(&from_dir, &MemoryKeyStore::default());
        from.add_known_host(
            "new.example.org",
            22,
            "ssh-ed25519".into(),
            "SHA256:new".into(),
            "BBBB".into(),
        )
        .unwrap();
        // A second key of the same new host: both are new here, both come in.
        from.add_known_host(
            "new.example.org",
            22,
            "rsa-sha2-512".into(),
            "SHA256:new-rsa".into(),
            "DDDD".into(),
        )
        .unwrap();
        let file = from.export_with("correct horse", QUICK).unwrap();

        // Here web.example.org is known by another key: that one stays, alone.
        let to = Vault::open(&to_dir, &MemoryKeyStore::default()).unwrap();
        to.add_known_host(
            "WEB.example.org",
            22,
            "ssh-ed25519".into(),
            "SHA256:mine".into(),
            "CCCC".into(),
        )
        .unwrap();
        let summary = to.import(&file, "correct horse").unwrap();
        assert_eq!((summary.known_hosts, summary.known_host_conflicts), (2, 1));
        assert_eq!(to.known_hosts_for("web.example.org", 22).len(), 1);
        assert_eq!(
            to.known_hosts_for("web.example.org", 22)[0].fingerprint,
            "SHA256:mine"
        );
        assert_eq!(
            to.known_hosts_for("new.example.org", 22)[0].fingerprint,
            "SHA256:new"
        );
        for dir in [from_dir, to_dir] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_key_the_vault_has_already_is_not_doubled() {
        let (from_dir, to_dir) = (temp_dir(), temp_dir());
        let from = filled(&from_dir, &MemoryKeyStore::default());
        let pem = from.data().keys[0].private_key.clone();
        let file = from.export_with("correct horse", QUICK).unwrap();

        // The same key, imported on its own here, has another id.
        let to = Vault::open(&to_dir, &MemoryKeyStore::default()).unwrap();
        let mine = to
            .import_key(KeyImport {
                name: "mine".into(),
                private_key: pem,
                passphrase: None,
                save_passphrase: true,
                file: None,
            })
            .unwrap();
        let summary = to.import(&file, "correct horse").unwrap();
        assert_eq!(summary.keys, 0);
        let snapshot = to.snapshot();
        assert_eq!(snapshot.keys.len(), 1);
        let web = snapshot.hosts.iter().find(|h| h.label == "web").unwrap();
        assert_eq!(
            web.key_id,
            Some(mine.id),
            "the host signs in with the key it had"
        );
        for dir in [from_dir, to_dir] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn wrong_passwords_and_strange_files_are_refused() {
        let dir = temp_dir();
        let vault = filled(&dir, &MemoryKeyStore::default());
        let code = |result: Result<ImportSummary>| result.unwrap_err().describe().code;

        assert_eq!(
            vault
                .export_with("short", QUICK)
                .unwrap_err()
                .describe()
                .code,
            "backupPasswordShort"
        );
        let file = vault.export_with("correct horse", QUICK).unwrap();
        assert_eq!(
            code(vault.import(&file, "wrong horse")),
            "backupWrongPassword"
        );
        assert_eq!(code(vault.import(&file, "")), "backupWrongPassword");
        assert_eq!(code(vault.import(b"", "correct horse")), "backupNotElti");
        assert_eq!(
            code(vault.import(b"{\"hosts\":[]}", "correct horse")),
            "backupNotElti"
        );
        assert_eq!(
            code(vault.import(&file[..20], "correct horse")),
            "backupDamaged"
        );

        // A header changed in any byte spoils the file.
        let mut tampered = file.clone();
        tampered[HEADER_LEN - 1] ^= 1;
        assert_eq!(
            code(vault.import(&tampered, "correct horse")),
            "backupWrongPassword"
        );

        // Costs nobody should pay are refused before they are paid.
        let mut greedy = file.clone();
        greedy[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(
            code(vault.import(&greedy, "correct horse")),
            "backupDamaged"
        );

        // A later format says so.
        let mut newer = file.clone();
        newer[MAGIC.len()] = FORMAT + 1;
        let refused = vault
            .import(&newer, "correct horse")
            .unwrap_err()
            .describe();
        assert_eq!(refused.code, "backupNewer");
        assert_eq!(refused.args["format"], "2");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_locked_vault_neither_exports_nor_imports() {
        let dir = temp_dir();
        let vault = filled(&dir, &MemoryKeyStore::default());
        let file = vault.export_with("correct horse", QUICK).unwrap();
        vault.lock(LockEvent::Manual).unwrap();
        assert!(matches!(
            vault.export_with("correct horse", QUICK),
            Err(Error::Locked)
        ));
        assert!(matches!(
            vault.import(&file, "correct horse"),
            Err(Error::Locked)
        ));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// An export written by the first version of the format, with the
    /// quick costs. Every later version must read it.
    const VERSION_1: &str = include_str!("testdata/export-v1.hex");
    const VERSION_1_PASSWORD: &str = "correct horse battery";

    #[test]
    fn reads_a_version_1_export() {
        let file: Vec<u8> = (0..VERSION_1.trim().len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&VERSION_1.trim()[i..i + 2], 16).unwrap())
            .collect();
        assert_eq!(&file[..8], b"ELTIBAK\x01");

        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let summary = vault.import(&file, VERSION_1_PASSWORD).unwrap();
        assert_eq!((summary.hosts, summary.keys, summary.snippets), (1, 1, 1));
        assert_eq!(
            (summary.groups, summary.forwards, summary.known_hosts),
            (1, 1, 1)
        );

        let snapshot = vault.snapshot();
        let host = &snapshot.hosts[0];
        assert_eq!(host.label, "web-01");
        assert_eq!(host.address, "203.0.113.10");
        assert_eq!(host.username, "deploy");
        assert_eq!(host.tags, ["prod"]);
        assert_eq!(
            vault.host(host.id).unwrap().password.as_deref(),
            Some("hunter2")
        );
        assert_eq!(snapshot.groups[0].name, "Production");
        assert_eq!(snapshot.keys[0].name, "laptop");
        assert_eq!(host.key_id, Some(snapshot.keys[0].id));
        assert_eq!(snapshot.snippets[0].script, "uptime\n");
        assert_eq!(snapshot.forwards[0].bind_port, 5432);
        assert_eq!(snapshot.known_hosts[0].fingerprint, "SHA256:fixture");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Writes the file `reads_a_version_1_export` reads. Run once, when the
    /// format is made, and never again:
    /// `cargo test -p sshterm-core --lib -- --ignored write_version_1_export`.
    #[test]
    #[ignore = "writes the fixture of format version 1"]
    fn write_version_1_export() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let group = vault
            .save_group(GroupInput {
                id: None,
                name: "Production".into(),
            })
            .unwrap();
        let key = vault.generate_key("laptop".into()).unwrap();
        let web = vault
            .save_host(HostInput {
                id: None,
                label: "web-01".into(),
                address: "203.0.113.10".into(),
                port: 22,
                username: "deploy".into(),
                password: SecretChange::Set("hunter2".into()),
                key_id: Some(key.id),
                group_id: Some(group.id),
                jump_host_id: None,
                tags: vec!["prod".into()],
                color: None,
                agent_access: false,
                forward_agent: None,
                agent_socket: None,
                containers_sudo: None,
                shell_integration: None,
                journal: None,
                monitor_off: None,
                transport: None,
                persistent_session: None,
            })
            .unwrap();
        vault
            .save_snippet(SnippetInput {
                plan: None,
                id: None,
                name: "Uptime".into(),
                script: "uptime\n".into(),
                runs_on: SnippetTarget::CurrentTerminal,
                host_ids: vec![],
                ask_before_running: false,
            })
            .unwrap();
        vault
            .save_forward(ForwardInput {
                id: None,
                label: String::new(),
                host_id: web.id,
                kind: ForwardKind::Local,
                kubernetes: None,
                bind_address: String::new(),
                bind_port: 5432,
                dest_host: "127.0.0.1".into(),
                dest_port: 5432,
                start_on_launch: false,
            })
            .unwrap();
        vault
            .add_known_host(
                "203.0.113.10",
                22,
                "ssh-ed25519".into(),
                "SHA256:fixture".into(),
                "AAAA".into(),
            )
            .unwrap();
        let file = vault.export_with(VERSION_1_PASSWORD, QUICK).unwrap();
        let hex: String = file.iter().map(|b| format!("{b:02x}")).collect();
        let out = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/vault/testdata/export-v1.hex");
        std::fs::create_dir_all(out.parent().unwrap()).unwrap();
        std::fs::write(out, hex + "\n").unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
