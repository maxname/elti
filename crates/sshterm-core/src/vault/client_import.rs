use std::collections::{BTreeMap, HashMap, HashSet};

use super::*;
use crate::client_import::{Batch, Choice, KeySource, Report, Session, endpoint};

impl Vault {
    pub(crate) fn apply_client_import(&self, batch: Batch, choice: Choice) -> Result<Report> {
        if self.is_read_only() {
            return Err(Error::ReadOnly);
        }
        let mut known: HashSet<_> = {
            let data = self.data();
            self.ensure_unlocked()?;
            data.hosts
                .iter()
                .map(|host| endpoint(&host.address, host.port, &host.username))
                .collect()
        };
        let mut selected = Vec::new();
        let mut report = Report {
            skipped: batch.skipped,
            ..Report::default()
        };
        for index in &choice.hosts {
            let host = batch
                .hosts
                .get(*index)
                .ok_or_else(crate::client_import::invalid)?;
            if known.insert(host.endpoint()) {
                selected.push(*index);
            } else {
                report.skipped += 1;
            }
        }
        // File reads and passphrase derivation can take time. Keep that
        // work outside the write transaction and check for races at commit.
        let key_rows = batch.key_rows();
        let mut prepared = BTreeMap::new();
        if choice.copy_keys {
            for index in &selected {
                let Some(key) = &batch.hosts[*index].key else {
                    continue;
                };
                let row = key_rows[key];
                if let std::collections::btree_map::Entry::Vacant(entry) = prepared.entry(row) {
                    let session = &batch.hosts[row];
                    entry.insert(prepare_key(
                        key,
                        session,
                        row,
                        choice.passphrases.get(&row),
                    )?);
                }
            }
        }
        let mut data = self.data();
        self.ensure_unlocked()?;
        let mut next = data.clone();
        let mut endpoints: HashMap<_, _> = next
            .hosts
            .iter()
            .map(|host| (endpoint(&host.address, host.port, &host.username), host.id))
            .collect();
        let mut accepted = BTreeMap::new();
        for index in selected {
            let session = &batch.hosts[index];
            if let std::collections::hash_map::Entry::Vacant(entry) =
                endpoints.entry(session.endpoint())
            {
                let id = Id::new_v4();
                entry.insert(id);
                accepted.insert(index, id);
            } else {
                report.skipped += 1;
            }
        }
        let mut references = HashMap::new();
        for session in &batch.hosts {
            if let Some(id) = endpoints.get(&session.endpoint()).copied() {
                references
                    .entry(session.reference())
                    .and_modify(|previous| {
                        if *previous != Some(id) {
                            *previous = None;
                        }
                    })
                    .or_insert(Some(id));
            }
        }
        let now = now_ms();
        let mut copied = BTreeMap::new();
        for (index, id) in accepted {
            let session = &batch.hosts[index];
            let jump_host_id = if session.jump.is_empty() {
                None
            } else {
                Some(
                    references
                        .get(session.jump.as_str())
                        .copied()
                        .flatten()
                        .or_else(|| {
                            let mut matches = next.hosts.iter().filter(|h| h.label == session.jump);
                            let first = matches.next()?;
                            matches.next().is_none().then_some(first.id)
                        })
                        .ok_or_else(|| {
                            Error::coded(
                                "clientImportJump",
                                "the jump host is missing or ambiguous",
                                [("host", session.name.clone())],
                            )
                        })?,
                )
            };
            let key_id = match (&session.key, choice.copy_keys) {
                (Some(key), true) => {
                    let row = key_rows[key];
                    let material = match copied.entry(row) {
                        std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
                        std::collections::btree_map::Entry::Vacant(entry) => {
                            let key = prepared
                                .remove(&row)
                                .ok_or_else(crate::client_import::invalid)?;
                            let id = if let Some(saved) = next
                                .keys
                                .iter()
                                .find(|saved| saved.fingerprint == key.fingerprint)
                            {
                                saved.id
                            } else {
                                let id = key.id;
                                next.keys.push(key);
                                report.keys += 1;
                                id
                            };
                            *entry.insert(id)
                        }
                    };
                    Some(material)
                }
                _ => None,
            };
            let group_id = import_group(&mut next, &session.group, now);
            next.hosts.push(Host {
                id,
                label: session.name.clone(),
                address: session.address.clone(),
                port: session.port,
                username: session.user.clone(),
                password: None,
                key_id,
                group_id,
                jump_host_id,
                tags: session.tags.clone(),
                color: None,
                agent_access: false,
                forward_agent: false,
                agent_socket: None,
                containers_sudo: false,
                shell_integration: true,
                journal: false,
                monitor_off: false,
                transport: Default::default(),
                persistent_session: Default::default(),
                last_connected_at: None,
                updated_at: now,
            });
            report.imported += 1;
            for forward in &session.forwards {
                if next
                    .forwards
                    .iter()
                    .any(|saved| saved.host_id == id && forward.matches(saved))
                {
                    continue;
                }
                next.forwards.push(PortForward {
                    kubernetes: None,
                    id: Id::new_v4(),
                    label: format!("{} · {}", session.name, forward.port),
                    host_id: id,
                    kind: forward.kind,
                    bind_address: forward.bind.clone(),
                    bind_port: forward.port,
                    dest_host: forward.target.clone(),
                    dest_port: forward.target_port,
                    start_on_launch: false,
                    updated_at: now,
                });
                report.forwards += 1;
            }
        }
        if report.imported != 0 {
            check_import_jumps(&next.hosts, data.hosts.len())?;
        }
        for index in choice.snippets {
            let item = batch
                .snippets
                .get(index)
                .ok_or_else(crate::client_import::invalid)?;
            if next.snippets.iter().any(|saved| item.matches(saved)) {
                report.skipped += 1;
                continue;
            }
            next.snippets.push(Snippet {
                plan: None,
                parameter_values: Default::default(),
                recipe_history: Vec::new(),
                id: Id::new_v4(),
                name: item.name.clone(),
                script: item.script.clone(),
                runs_on: SnippetTarget::CurrentTerminal,
                host_ids: Vec::new(),
                ask_before_running: true,
                last_run_at: None,
                last_run_host_ids: Vec::new(),
                updated_at: now,
            });
            report.snippets += 1;
        }
        if report.imported + report.snippets > 0 {
            next.version = VAULT_VERSION;
            let sealed = crypto::seal(&self.key, &serde_json::to_vec(&next)?)?;
            write_private(&self.file, &sealed)?;
            *data = next;
        }
        Ok(report)
    }
}

pub(super) fn import_group(data: &mut VaultData, name: &str, now: i64) -> Option<Id> {
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let folded = name.to_lowercase();
    if let Some(group) = data.groups.iter().find(|g| g.name.to_lowercase() == folded) {
        return Some(group.id);
    }
    let id = Id::new_v4();
    data.groups.push(Group {
        id,
        name: name.to_string(),
        updated_at: now,
    });
    Some(id)
}

fn check_import_jumps(hosts: &[Host], imported_from: usize) -> Result<()> {
    let links: HashMap<_, _> = hosts.iter().map(|h| (h.id, h.jump_host_id)).collect();
    let mut checked = HashSet::new();
    for host in &hosts[imported_from..] {
        let mut seen = HashSet::new();
        let mut next = Some(host.id);
        while let Some(id) = next.filter(|id| !checked.contains(id)) {
            if !seen.insert(id) {
                return Err(Error::coded(
                    "jumpLoop",
                    "a jump host chain forms a loop",
                    [],
                ));
            }
            next = links.get(&id).copied().flatten();
        }
        checked.extend(seen);
    }
    Ok(())
}

fn prepare_key(
    key: &KeySource,
    session: &Session,
    row: usize,
    passphrase: Option<&String>,
) -> Result<SshKey> {
    let name = key.label(session);
    let unreadable = || {
        Error::coded(
            "clientImportKey",
            "could not read the private key",
            [("key", name.clone())],
        )
    };
    let phrase_needed = || {
        Error::coded(
            "clientImportPhrase",
            "the key needs its correct passphrase",
            [("key", name.clone()), ("keyIndex", row.to_string())],
        )
    };
    let text = key.read().map_err(|_| unreadable())?;
    let (private, passphrase) = match decode_secret_key(&text, None) {
        Ok(private) => (private, None),
        Err(error) if needs_passphrase(&text, &error) => {
            let phrase = passphrase
                .filter(|s| !s.is_empty())
                .ok_or_else(phrase_needed)?;
            let private = decode_secret_key(&text, Some(phrase)).map_err(|_| phrase_needed())?;
            (private, Some(phrase))
        }
        Err(_) => return Err(unreadable()),
    };
    // Keep an already encrypted OpenSSH key as-is. Other formats are
    // normalised, with the supplied passphrase still protecting the copy.
    let pem = if text
        .trim_start()
        .starts_with("-----BEGIN OPENSSH PRIVATE KEY-----")
    {
        text
    } else {
        let stored = match passphrase {
            Some(phrase) => private
                .encrypt(&mut rand::rng(), phrase)
                .map_err(|_| unreadable())?,
            None => private.clone(),
        };
        stored
            .to_openssh(LineEnding::LF)
            .map_err(|_| unreadable())?
            .to_string()
    };
    let public = private.public_key();
    let public_key = public.to_openssh().map_err(|_| unreadable())?;
    let now = now_ms();
    Ok(SshKey {
        certificate: None,
        enclave_tag: None,
        id: Id::new_v4(),
        name,
        private_key: pem,
        passphrase: None,
        public_key,
        fingerprint: public.fingerprint(HashAlg::Sha256).to_string(),
        algorithm: public.algorithm().as_str().to_string(),
        updated_at: now,
        added_at: Some(now),
        encrypted: passphrase.is_some(),
        file: None,
    })
}
