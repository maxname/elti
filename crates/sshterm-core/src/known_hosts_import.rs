//! Import from OpenSSH's `~/.ssh/known_hosts`: the host keys a person has
//! already agreed to in a terminal become known hosts of the vault, so the
//! first connection from Elti does not ask about them again.
//!
//! The file is only read. Each host name on a line becomes one entry
//! (`web,192.0.2.10 ssh-ed25519 …` gives two), the way the vault keeps one
//! key per address. Hashed names (`|1|salt|hash`, `HashKnownHosts yes`) are
//! matched against the addresses the vault knows; one that matches none
//! cannot be imported, since there is no telling which server it is.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use data_encoding::BASE64;
use hmac::{Hmac, KeyInit, Mac};
use russh::keys::{HashAlg, parse_public_key_base64};
use serde::{Deserialize, Serialize};
use sha1::Sha1;

use crate::error::{Error, Result};
use crate::vault::Vault;

/// Why an entry of the file is or is not offered for import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KnownHostState {
    /// A key the vault does not have; ticked to begin with.
    Ready,
    /// The vault trusts this very key already.
    Known,
    /// The vault has another key of the same type for this address. The
    /// vault keeps its own.
    Differs,
    /// The file has more than one key of the same type for this address,
    /// and the vault none: which one the server has is not for the import
    /// to guess.
    Conflict,
    /// The file revokes this key (`@revoked`), as OpenSSH would refuse it.
    Revoked,
    /// A hashed name that is none of the addresses in the vault.
    Hashed,
    /// A pattern (`*.example.com`, `!bastion`) rather than one host.
    Pattern,
    /// A `@cert-authority` or `@revoked` line: not a host key to trust.
    Marker,
    /// A line whose key cannot be read.
    Unreadable,
}

impl KnownHostState {
    fn importable(self) -> bool {
        self == Self::Ready
    }
}

/// One entry of the file, as the import would take it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostCandidate {
    /// Line in the file, from 1.
    pub line: usize,
    /// The address as written, or the vault address a hashed name stands
    /// for; empty for a hashed name that matches none. For a pattern, a
    /// marker or an unreadable line: the names as written.
    pub host: String,
    pub port: u16,
    /// The file has the name hashed.
    pub hashed: bool,
    /// Empty when the key cannot be read.
    pub algorithm: String,
    /// `SHA256:…`; empty when the key cannot be read.
    pub fingerprint: String,
    pub state: KnownHostState,
}

/// One entry to import, as the preview listed it.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostPick {
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostsReport {
    pub imported: usize,
    /// Picked, but no longer there to import: the file changed since the
    /// preview, or the vault learnt a key for the address meanwhile.
    pub skipped: usize,
}

/// A key on its way into the vault.
pub(crate) struct LearntKey {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    pub public_key: String,
}

/// Lists what the file holds and what importing it would do with each
/// entry. Nothing is written, the file least of all.
pub fn preview(vault: &Vault, file: &Path) -> Result<Vec<KnownHostCandidate>> {
    Ok(read(vault, file)?
        .into_iter()
        .map(|entry| entry.candidate)
        .collect())
}

/// Adds the picked entries to the vault's known hosts. The file is read
/// again and only entries that are still ready are taken.
pub fn import(vault: &Vault, file: &Path, picks: &[KnownHostPick]) -> Result<KnownHostsReport> {
    let wanted: HashSet<KnownHostPick> = picks
        .iter()
        .map(|pick| KnownHostPick {
            host: pick.host.to_lowercase(),
            ..pick.clone()
        })
        .collect();
    let keys: Vec<LearntKey> = read(vault, file)?
        .into_iter()
        .filter(|entry| entry.candidate.state.importable())
        .filter(|entry| {
            wanted.contains(&KnownHostPick {
                host: entry.candidate.host.to_lowercase(),
                port: entry.candidate.port,
                fingerprint: entry.candidate.fingerprint.clone(),
            })
        })
        .filter_map(|entry| {
            Some(LearntKey {
                host: entry.candidate.host,
                port: entry.candidate.port,
                algorithm: entry.candidate.algorithm,
                fingerprint: entry.candidate.fingerprint,
                public_key: entry.public_key?,
            })
        })
        .collect();
    let imported = vault.add_known_hosts(keys)?;
    Ok(KnownHostsReport {
        imported,
        skipped: wanted.len().saturating_sub(imported),
    })
}

struct Entry {
    candidate: KnownHostCandidate,
    /// `algorithm base64`, as the vault stores keys it learns itself.
    public_key: Option<String>,
}

fn read(vault: &Vault, file: &Path) -> Result<Vec<Entry>> {
    if !file.is_file() {
        let path = file.display().to_string();
        return Err(Error::coded(
            "knownHostsMissing",
            format!("{path} does not exist"),
            [("path", path)],
        ));
    }
    // Lossy: a stray byte in a comment should not stop the whole file.
    let text = String::from_utf8_lossy(&std::fs::read(file)?).into_owned();
    let snapshot = vault.snapshot();
    // What a hashed name may stand for: every address the vault connects to
    // or has a key for.
    let mut addresses: Vec<(String, u16)> = snapshot
        .hosts
        .iter()
        .map(|h| (h.address.clone(), h.port))
        .chain(
            snapshot
                .known_hosts
                .iter()
                .map(|k| (k.host.clone(), k.port)),
        )
        .collect();
    addresses.sort();
    addresses.dedup();
    // (address, port, algorithm) -> fingerprint, the vault's first.
    let mut trusted: HashMap<(String, u16, String), String> = HashMap::new();
    for known in &snapshot.known_hosts {
        trusted
            .entry((
                known.host.to_lowercase(),
                known.port,
                known.algorithm.clone(),
            ))
            .or_insert_with(|| known.fingerprint.clone());
    }

    // Keys the file revokes (`@revoked`): OpenSSH refuses them under any name.
    let lines: Vec<(usize, Line<'_>)> = text
        .lines()
        .enumerate()
        .filter_map(|(index, raw)| Some((index + 1, parse_line(raw)?)))
        .collect();
    let revoked: HashSet<String> = lines
        .iter()
        .filter(|(_, parsed)| parsed.revoked)
        .filter_map(|(_, parsed)| parse_public_key_base64(parsed.key).ok())
        .map(|key| key.fingerprint(HashAlg::Sha256).to_string())
        .collect();

    // First every name as the file has it, then what each can become.
    let mut entries = Vec::new();
    // (address, port, fingerprint) already listed: the same key once more
    // (by its hashed name and its plain one, say) is listed once.
    let mut listed: HashSet<(String, u16, String)> = HashSet::new();
    for (line, parsed) in &lines {
        let line = *line;
        let key = parse_public_key_base64(parsed.key).ok();
        let (algorithm, fingerprint, public_key) = match &key {
            Some(key) => (
                key.algorithm().as_str().to_string(),
                key.fingerprint(HashAlg::Sha256).to_string(),
                key.to_openssh().ok(),
            ),
            None => (String::new(), String::new(), None),
        };
        let whole = |state| Entry {
            candidate: KnownHostCandidate {
                line,
                host: parsed.names.to_string(),
                port: 22,
                hashed: false,
                algorithm: algorithm.clone(),
                fingerprint: fingerprint.clone(),
                state,
            },
            public_key: None,
        };
        if parsed.marker {
            entries.push(whole(KnownHostState::Marker));
            continue;
        }
        if key.is_none() {
            entries.push(whole(KnownHostState::Unreadable));
            continue;
        }

        for name in parsed.names.split(',').filter(|n| !n.is_empty()) {
            let (host, port, hashed) = if name.starts_with("|1|") {
                match unhash(name, &addresses) {
                    Some((host, port)) => (host, port, true),
                    None => (String::new(), 22, true),
                }
            } else {
                let (host, port) = split_port(name);
                (host.to_string(), port, false)
            };
            let mut candidate = KnownHostCandidate {
                line,
                host,
                port,
                hashed,
                algorithm: algorithm.clone(),
                fingerprint: fingerprint.clone(),
                state: KnownHostState::Ready,
            };
            if name.starts_with('!') || name.contains(['*', '?']) {
                candidate.host = name.to_string();
                candidate.state = KnownHostState::Pattern;
            } else if hashed && candidate.host.is_empty() {
                candidate.state = KnownHostState::Hashed;
            } else {
                let seen = (
                    candidate.host.to_lowercase(),
                    candidate.port,
                    fingerprint.clone(),
                );
                if !listed.insert(seen) {
                    continue;
                }
                let slot = (
                    candidate.host.to_lowercase(),
                    candidate.port,
                    algorithm.clone(),
                );
                candidate.state = if revoked.contains(&fingerprint) {
                    KnownHostState::Revoked
                } else {
                    match trusted.get(&slot) {
                        Some(known) if *known == fingerprint => KnownHostState::Known,
                        Some(_) => KnownHostState::Differs,
                        None => KnownHostState::Ready,
                    }
                };
            }
            entries.push(Entry {
                candidate,
                public_key: public_key.clone(),
            });
        }
    }

    // Two keys of one type for one address, both new: OpenSSH lets either
    // in, but the vault keeps one and refuses the other, so which is the
    // live one is for the person to find out, not for the import to guess.
    let mut keys_of: HashMap<(String, u16, String), usize> = HashMap::new();
    for entry in entries.iter().filter(|e| e.candidate.state.importable()) {
        let c = &entry.candidate;
        *keys_of
            .entry((c.host.to_lowercase(), c.port, c.algorithm.clone()))
            .or_default() += 1;
    }
    for entry in &mut entries {
        let c = &mut entry.candidate;
        if c.state.importable()
            && keys_of[&(c.host.to_lowercase(), c.port, c.algorithm.clone())] > 1
        {
            c.state = KnownHostState::Conflict;
        }
    }
    Ok(entries)
}

struct Line<'a> {
    marker: bool,
    /// `@revoked`: the key must not be trusted under any name.
    revoked: bool,
    names: &'a str,
    key: &'a str,
}

/// `[@marker] names keytype base64 [comment]`; `None` for blank lines,
/// comments and lines too short to hold a key.
fn parse_line(raw: &str) -> Option<Line<'_>> {
    let text = raw.trim();
    if text.is_empty() || text.starts_with('#') {
        return None;
    }
    let mut fields = text.split_whitespace();
    let mut first = fields.next()?;
    let marker = first.starts_with('@');
    let revoked = first == "@revoked";
    if marker {
        first = fields.next()?;
    }
    let _algorithm = fields.next()?;
    let key = fields.next().unwrap_or("");
    Some(Line {
        marker,
        revoked,
        names: first,
        key,
    })
}

/// `[host]:port` or a bare host on port 22.
fn split_port(name: &str) -> (&str, u16) {
    if let Some(rest) = name.strip_prefix('[')
        && let Some((host, port)) = rest.split_once("]:")
        && let Ok(port) = port.parse()
    {
        return (host, port);
    }
    (name, 22)
}

/// The vault address a hashed name stands for. OpenSSH hashes the name as
/// it looked the host up, lower-cased, with `[host]:port` off port 22.
fn unhash(name: &str, addresses: &[(String, u16)]) -> Option<(String, u16)> {
    let mut parts = name.strip_prefix("|1|")?.split('|');
    let salt = BASE64.decode(parts.next()?.as_bytes()).ok()?;
    let hash = BASE64.decode(parts.next()?.as_bytes()).ok()?;
    addresses.iter().find_map(|(host, port)| {
        let lower = host.to_lowercase();
        let written = if *port == 22 {
            lower
        } else {
            format!("[{lower}]:{port}")
        };
        let mac = Hmac::<Sha1>::new_from_slice(&salt).ok()?;
        mac.chain_update(written.as_bytes())
            .verify_slice(&hash)
            .is_ok()
            .then(|| (host.clone(), *port))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{HostInput, Id, SecretChange};
    use crate::vault::keystore::MemoryKeyStore;

    // Two real Ed25519 keys (ssh-keygen), in the form ssh-keyscan prints them.
    const ED: &str = "AAAAC3NzaC1lZDI1NTE5AAAAIL74ZvBcf/orQBXwyPotcaKaltOSgZ3iU37uEwgHIRbn";
    const ED2: &str = "AAAAC3NzaC1lZDI1NTE5AAAAIDnKdgTEbEIFOwiJTeFIpSVV/gNioS08o2GGW5D+UR83";

    fn fingerprint(base64: &str) -> String {
        parse_public_key_base64(base64)
            .unwrap()
            .fingerprint(HashAlg::Sha256)
            .to_string()
    }

    fn hashed(name: &str, salt: &[u8]) -> String {
        let mac = Hmac::<Sha1>::new_from_slice(salt)
            .unwrap()
            .chain_update(name.as_bytes())
            .finalize()
            .into_bytes();
        format!("|1|{}|{}", BASE64.encode(salt), BASE64.encode(&mac))
    }

    struct Fixture {
        dir: std::path::PathBuf,
        vault: Vault,
        _keystore: MemoryKeyStore,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("sshterm-known-{}", Id::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let keystore = MemoryKeyStore::default();
            let vault = Vault::open(dir.join("vault"), &keystore).unwrap();
            Self {
                dir,
                vault,
                _keystore: keystore,
            }
        }

        fn host(&self, address: &str, port: u16) {
            self.vault
                .save_host(HostInput {
                    id: None,
                    label: address.into(),
                    address: address.into(),
                    port,
                    username: "deploy".into(),
                    password: SecretChange::Keep,
                    key_id: None,
                    group_id: None,
                    jump_host_id: None,
                    tags: vec![],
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
        }

        fn file(&self, text: &str) -> std::path::PathBuf {
            let path = self.dir.join("known_hosts");
            std::fs::write(&path, text).unwrap();
            path
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn summary(found: &[KnownHostCandidate]) -> Vec<(String, u16, bool, KnownHostState)> {
        found
            .iter()
            .map(|c| (c.host.clone(), c.port, c.hashed, c.state))
            .collect()
    }

    #[test]
    fn reads_names_ports_hashes_patterns_and_markers() {
        let f = Fixture::new();
        f.host("db.internal", 2222);
        f.host("Web.Example.com", 22);
        let text = format!(
            "# comment\n\n\
             web.example.com,192.0.2.10 ssh-ed25519 {ED} me@laptop\n\
             [db.internal]:2222 ssh-ed25519 {ED2}\n\
             {lost} ssh-ed25519 {ED}\n\
             {found} ssh-ed25519 {ED}\n\
             *.corp,!bastion.corp ssh-ed25519 {ED}\n\
             @cert-authority *.example.com ssh-ed25519 {ED}\n\
             broken ssh-ed25519 not-base64\n\
             short\n",
            lost = hashed("nowhere.example", b"0123456789abcdefghij"),
            found = hashed("[db.internal]:2222", b"salt-salt-salt-salt!"),
        );
        let file = f.file(&text);
        let found = preview(&f.vault, &file).unwrap();
        let s = |h: &str| h.to_string();
        assert_eq!(
            summary(&found),
            [
                (s("web.example.com"), 22, false, KnownHostState::Ready),
                (s("192.0.2.10"), 22, false, KnownHostState::Ready),
                // Two keys for [db.internal]:2222 (line 4, and line 6 by its
                // hashed name): neither is taken.
                (s("db.internal"), 2222, false, KnownHostState::Conflict),
                (s(""), 22, true, KnownHostState::Hashed),
                (s("db.internal"), 2222, true, KnownHostState::Conflict),
                (s("*.corp"), 22, false, KnownHostState::Pattern),
                (s("!bastion.corp"), 22, false, KnownHostState::Pattern),
                (s("*.example.com"), 22, false, KnownHostState::Marker),
                (s("broken"), 22, false, KnownHostState::Unreadable),
            ]
        );
        assert_eq!(found[0].line, 3);
        assert_eq!(found[0].algorithm, "ssh-ed25519");
        assert_eq!(found[0].fingerprint, fingerprint(ED));
        assert!(found[0].fingerprint.starts_with("SHA256:"));
        assert_eq!(found[8].fingerprint, "");
    }

    #[test]
    fn a_hashed_name_matches_a_vault_address_in_any_case() {
        let f = Fixture::new();
        f.host("Build.Example.NET", 22);
        let file = f.file(&format!(
            "{} ssh-ed25519 {ED}\n",
            hashed("build.example.net", b"abcdefghijklmnopqrst")
        ));
        let found = preview(&f.vault, &file).unwrap();
        assert_eq!(
            summary(&found),
            [(
                "Build.Example.NET".to_string(),
                22,
                true,
                KnownHostState::Ready
            )]
        );
    }

    #[test]
    fn imports_what_is_picked_once_and_leaves_the_file_alone() {
        let f = Fixture::new();
        let text = format!(
            "web ssh-ed25519 {ED}\n\
             db ssh-ed25519 {ED2}\n\
             web ssh-ed25519 {ED}\n\
             [web]:22 ssh-ed25519 {ED}\n"
        );
        let file = f.file(&text);
        let before = std::fs::metadata(&file).unwrap().modified().unwrap();

        let found = preview(&f.vault, &file).unwrap();
        // The same key for the same host is listed once.
        assert_eq!(found.len(), 2);
        let pick = |c: &KnownHostCandidate| KnownHostPick {
            host: c.host.clone(),
            port: c.port,
            fingerprint: c.fingerprint.clone(),
        };

        let report = import(&f.vault, &file, &[pick(&found[0])]).unwrap();
        assert_eq!(
            report,
            KnownHostsReport {
                imported: 1,
                skipped: 0
            }
        );
        let known = f.vault.snapshot().known_hosts;
        assert_eq!(known.len(), 1);
        assert_eq!(known[0].host, "web");
        assert_eq!(known[0].port, 22);
        assert_eq!(known[0].fingerprint, fingerprint(ED));
        assert_eq!(known[0].public_key, format!("ssh-ed25519 {ED}"));
        // Trusted, but no connection has checked it yet.
        assert_eq!(known[0].last_checked_at, None);
        assert_eq!(known[0].matched, 0);
        assert_eq!(known[0].changed_at, None);
        assert_eq!(known[0].replaced_at, None);

        // Again, with everything picked: web is known now, only db comes in.
        let found = preview(&f.vault, &file).unwrap();
        assert_eq!(found[0].state, KnownHostState::Known);
        assert_eq!(found[1].state, KnownHostState::Ready);
        let all: Vec<KnownHostPick> = found.iter().map(pick).collect();
        let report = import(&f.vault, &file, &all).unwrap();
        assert_eq!(
            report,
            KnownHostsReport {
                imported: 1,
                skipped: 1
            }
        );
        assert_eq!(f.vault.snapshot().known_hosts.len(), 2);

        // And once more: nothing to add, nothing doubled.
        let report = import(&f.vault, &file, &all).unwrap();
        assert_eq!(report.imported, 0);
        assert_eq!(f.vault.snapshot().known_hosts.len(), 2);

        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        assert_eq!(
            std::fs::metadata(&file).unwrap().modified().unwrap(),
            before
        );
    }

    #[test]
    fn a_different_key_never_replaces_the_vaults() {
        let f = Fixture::new();
        f.vault
            .add_known_host(
                "web",
                22,
                "ssh-ed25519".into(),
                fingerprint(ED),
                format!("ssh-ed25519 {ED}"),
            )
            .unwrap();
        let file = f.file(&format!("web ssh-ed25519 {ED2}\n"));
        let found = preview(&f.vault, &file).unwrap();
        assert_eq!(found[0].state, KnownHostState::Differs);
        // Picked regardless (an old preview, say): still left out.
        let report = import(
            &f.vault,
            &file,
            &[KnownHostPick {
                host: "web".into(),
                port: 22,
                fingerprint: fingerprint(ED2),
            }],
        )
        .unwrap();
        assert_eq!(report.imported, 0);
        assert_eq!(report.skipped, 1);
        let known = f.vault.snapshot().known_hosts;
        assert_eq!(known.len(), 1);
        assert_eq!(known[0].fingerprint, fingerprint(ED));
    }

    #[test]
    fn an_empty_file_offers_nothing_and_a_missing_one_says_so() {
        let f = Fixture::new();
        let file = f.file("# nothing here\n\n");
        assert!(preview(&f.vault, &file).unwrap().is_empty());
        assert_eq!(
            import(&f.vault, &file, &[]).unwrap(),
            KnownHostsReport::default()
        );

        let missing = f.dir.join("nope");
        let error = preview(&f.vault, &missing).unwrap_err().describe();
        assert_eq!(error.code, "knownHostsMissing");
        assert_eq!(error.args["path"], missing.display().to_string());
    }

    #[test]
    fn a_read_only_vault_refuses_the_import() {
        let f = Fixture::new();
        // Written once, so that there is a vault file to open read-only.
        f.host("web", 22);
        let file = f.file(&format!("web ssh-ed25519 {ED}\n"));
        let found = preview(&f.vault, &file).unwrap();
        let read_only = Vault::open_read_only(f.dir.join("vault"), &f._keystore).unwrap();
        let picks = [KnownHostPick {
            host: found[0].host.clone(),
            port: 22,
            fingerprint: found[0].fingerprint.clone(),
        }];
        assert!(matches!(
            import(&read_only, &file, &picks),
            Err(Error::ReadOnly)
        ));
    }

    #[test]
    fn two_keys_for_one_address_are_left_for_the_person_to_choose() {
        let f = Fixture::new();
        let text = format!(
            "web ssh-ed25519 {ED}\n\
             db ssh-ed25519 {ED}\n\
             web ssh-ed25519 {ED2}\n"
        );
        let file = f.file(&text);
        let found = preview(&f.vault, &file).unwrap();
        let s = |h: &str| h.to_string();
        assert_eq!(
            summary(&found),
            [
                (s("web"), 22, false, KnownHostState::Conflict),
                (s("db"), 22, false, KnownHostState::Ready),
                (s("web"), 22, false, KnownHostState::Conflict),
            ]
        );
        let picks: Vec<KnownHostPick> = found
            .iter()
            .map(|c| KnownHostPick {
                host: c.host.clone(),
                port: c.port,
                fingerprint: c.fingerprint.clone(),
            })
            .collect();
        let report = import(&f.vault, &file, &picks).unwrap();
        assert_eq!((report.imported, report.skipped), (1, 2));
        let known = f.vault.snapshot().known_hosts;
        assert_eq!(known.len(), 1);
        assert_eq!(known[0].host, "db");
    }

    #[test]
    fn a_revoked_key_is_not_trusted_under_any_name() {
        let f = Fixture::new();
        let text = format!(
            "web,192.0.2.10 ssh-ed25519 {ED}\n\
             db ssh-ed25519 {ED2}\n\
             @revoked * ssh-ed25519 {ED}\n"
        );
        let file = f.file(&text);
        let found = preview(&f.vault, &file).unwrap();
        let s = |h: &str| h.to_string();
        assert_eq!(
            summary(&found),
            [
                (s("web"), 22, false, KnownHostState::Revoked),
                (s("192.0.2.10"), 22, false, KnownHostState::Revoked),
                (s("db"), 22, false, KnownHostState::Ready),
                (s("*"), 22, false, KnownHostState::Marker),
            ]
        );
        let report = import(
            &f.vault,
            &file,
            &[KnownHostPick {
                host: "web".into(),
                port: 22,
                fingerprint: fingerprint(ED),
            }],
        )
        .unwrap();
        assert_eq!(report.imported, 0);
        assert!(f.vault.snapshot().known_hosts.is_empty());
    }

    #[test]
    fn a_large_file_of_known_keys_previews_quickly() {
        // What it costs to preview `lines` lines naming `hosts` hosts the
        // vault already knows, each listed once in the outcome. The work is
        // measured, not the wait: the processor time of this thread is the
        // same however busy the machine is, where the time on the clock was
        // not (11 s against a 5 s limit under load).
        fn cost(hosts: usize, lines: usize) -> std::time::Duration {
            let f = Fixture::new();
            let known: Vec<LearntKey> = (0..hosts)
                .map(|n| LearntKey {
                    host: format!("h{n}"),
                    port: 22,
                    algorithm: "ssh-ed25519".into(),
                    fingerprint: fingerprint(ED),
                    public_key: format!("ssh-ed25519 {ED}"),
                })
                .collect();
            assert_eq!(f.vault.add_known_hosts(known).unwrap(), hosts);
            let text: String = (0..lines)
                .map(|n| format!("h{} ssh-ed25519 {ED}\n", n % hosts))
                .collect();
            let file = f.file(&text);
            let started = thread_cpu_time();
            let found = preview(&f.vault, &file).unwrap();
            let spent = thread_cpu_time() - started;
            assert_eq!(found.len(), hosts);
            assert!(found.iter().all(|c| c.state == KnownHostState::Known));
            spent
        }
        // Ten times the lines and ten times the hosts. Work that grows with
        // the size of the file costs about ten times as much; work that grows
        // with its square, or with the lines times the hosts (the vault read
        // for every line, say), about a hundred times.
        let small = cost(50, 2_000);
        let large = cost(500, 20_000);
        assert!(
            large < small * 25,
            "20 000 lines took {large:?}, 2 000 took {small:?}: more than linear"
        );
    }

    /// The processor time the calling thread has used so far.
    #[cfg(unix)]
    fn thread_cpu_time() -> std::time::Duration {
        let mut now = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: `now` is a valid timespec to write to, and the clock is one
        // every Unix the app is built for has.
        let done = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut now) };
        assert_eq!(done, 0, "{}", std::io::Error::last_os_error());
        std::time::Duration::new(now.tv_sec as u64, now.tv_nsec as u32)
    }

    /// Elsewhere, time on the clock (no tests run there yet).
    #[cfg(not(unix))]
    fn thread_cpu_time() -> std::time::Duration {
        static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        START.get_or_init(std::time::Instant::now).elapsed()
    }

    #[test]
    fn splits_ports() {
        assert_eq!(split_port("[::1]:2222"), ("::1", 2222));
        assert_eq!(split_port("[web]:x"), ("[web]:x", 22));
        assert_eq!(split_port("web"), ("web", 22));
    }
}
