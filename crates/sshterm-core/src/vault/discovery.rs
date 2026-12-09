use super::*;
use crate::discovery::{
    Candidate, LastCheck, Origin, Preview, Row, Source, SourceEdit, SourceView, clean_token,
    destination, invalid, source_gone, token_address,
};
use std::collections::HashSet;
fn endpoint(address: &str, port: u16) -> (String, u16) {
    (
        address
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.to_string())
            .unwrap_or_else(|_| address.trim_end_matches('.').to_ascii_lowercase()),
        port,
    )
}
fn matching(data: &VaultData, sid: Id, key: &str) -> Option<Id> {
    data.discovery_hosts
        .iter()
        .find(|(_, o)| o.source == sid && o.key == key)
        .map(|(id, _)| *id)
}
fn acceptable(s: &Source) -> Result<()> {
    if s.name.trim().is_empty()
        || s.name.len() > 128
        || s.token.len() > 4096
        || s.username.trim().is_empty()
        || s.username.len() > 512
        || s.location.len() > 4096
        || s.profile.len() > 128
        || [&s.name, &s.username, &s.location, &s.profile, &s.token]
            .iter()
            .any(|s| s.chars().any(char::is_control))
    {
        return Err(invalid());
    }
    Ok(())
}
impl Vault {
    pub fn discovery_sources(&self) -> Result<Vec<SourceView>> {
        let d = self.data();
        self.ensure_unlocked()?;
        Ok(d.discovery_sources
            .values()
            .map(|s| {
                let mut view = s.view();
                view.hosts = d
                    .discovery_hosts
                    .values()
                    .filter(|o| o.source == s.id)
                    .count();
                view
            })
            .collect())
    }
    pub fn discovery_source(&self, id: Id) -> Result<Source> {
        let d = self.data();
        self.ensure_unlocked()?;
        d.discovery_sources.get(&id).cloned().ok_or_else(invalid)
    }
    pub fn save_discovery_source(&self, mut s: Source) -> Result<()> {
        s.token = clean_token(s.provider, &s.token)?;
        acceptable(&s)?;
        // Only a check writes how a check ended.
        s.last_check = None;
        self.mutate(|d| {
            if d.discovery_sources.len() >= 64 || d.discovery_sources.contains_key(&s.id) {
                return Err(invalid());
            }
            d.discovery_sources.insert(s.id, s);
            Ok(())
        })
    }
    /// Changes a saved source. Its id and provider stay, so the hosts it
    /// brought stay its own whatever the new address is. An empty token keeps
    /// the saved one. A new address, profile or token makes the last check's
    /// result out of date, and it is dropped.
    pub fn update_discovery_source(&self, id: Id, edit: SourceEdit) -> Result<()> {
        self.mutate(|d| {
            let old = d.discovery_sources.get(&id).ok_or_else(source_gone)?;
            // A token typed anew is cleaned and, for Proxmox VE, must be a
            // whole one; the saved one stays as it is, whatever it is.
            let token = edit
                .token
                .map(|t| clean_token(old.provider, &t))
                .transpose()?
                .filter(|t| !t.is_empty());
            // The saved token is not carried to another address unasked: the
            // next check would send it there.
            if token.is_none()
                && !old.token.is_empty()
                && !edit.send_saved_token
                && destination(&edit.location) != destination(&old.location)
            {
                return Err(token_address());
            }
            let reconnects = edit.location != old.location
                || edit.profile != old.profile
                || token.as_ref().is_some_and(|t| *t != old.token);
            let new = Source {
                id,
                provider: old.provider,
                name: edit.name,
                location: edit.location,
                username: edit.username,
                profile: edit.profile,
                private_ip: edit.private_ip,
                periodic: edit.periodic,
                token: token.unwrap_or_else(|| old.token.clone()),
                last_check: if reconnects {
                    None
                } else {
                    old.last_check.clone()
                },
            };
            acceptable(&new)?;
            d.discovery_sources.insert(id, new);
            Ok(())
        })
    }
    /// A source as a check would read it, nothing written: the form's
    /// fields, with the saved token where the form left its own empty (the
    /// app never holds a saved token to send back). The saved token goes
    /// only where it was saved for: when the form's address is another one,
    /// it is refused unless `send_saved_token` says the person allowed it.
    pub fn discovery_draft(&self, mut s: Source, send_saved_token: bool) -> Result<Source> {
        let d = self.data();
        self.ensure_unlocked()?;
        s.last_check = None;
        s.token = clean_token(s.provider, &s.token)?;
        if s.token.is_empty()
            && let Some(saved) = d.discovery_sources.get(&s.id)
            && saved.provider == s.provider
            && !saved.token.is_empty()
        {
            if !send_saved_token && destination(&s.location) != destination(&saved.location) {
                return Err(token_address());
            }
            s.token = saved.token.clone();
        }
        acceptable(&s)?;
        Ok(s)
    }
    /// Notes how a look at a saved source ended. A source forgotten
    /// meanwhile has nothing to note it on.
    pub fn record_discovery_check(&self, id: Id, check: LastCheck) -> Result<()> {
        self.mutate(|d| {
            if let Some(s) = d.discovery_sources.get_mut(&id) {
                s.last_check = Some(check);
            }
            Ok(())
        })
    }
    /// The saved hosts that came from a source.
    pub fn discovery_source_hosts(&self, id: Id) -> Result<Vec<Id>> {
        let d = self.data();
        self.ensure_unlocked()?;
        Ok(d.discovery_hosts
            .iter()
            .filter(|(_, o)| o.source == id)
            .map(|(host, _)| *host)
            .collect())
    }
    /// Forgets a source and deletes the hosts it brought, each with its
    /// port forwarding rules, as deleting a host does.
    pub fn forget_discovery_source_with_hosts(&self, id: Id) -> Result<()> {
        for host in self.discovery_source_hosts(id)? {
            match self.delete_host(host) {
                Ok(()) | Err(Error::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
        self.forget_discovery_source(id)
    }
    pub fn forget_discovery_source(&self, id: Id) -> Result<()> {
        self.mutate(|d| {
            d.discovery_sources.remove(&id);
            d.discovery_hosts.retain(|_, o| o.source != id);
            Ok(())
        })
    }
    pub fn set_discovery_periodic(&self, id: Id, on: bool) -> Result<()> {
        self.mutate(|d| {
            d.discovery_sources
                .get_mut(&id)
                .ok_or_else(invalid)?
                .periodic = on;
            Ok(())
        })
    }
    pub fn preview_discovery(&self, id: Id, hosts: Vec<Candidate>) -> Result<Preview> {
        self.preview_discovery_keeping(id, hosts, &HashSet::new())
    }
    /// The same, when the source could not show some of its guests: `kept`
    /// are their keys. A saved host of such a guest is not missing from the
    /// source, only unseen this time, and is not offered for deletion.
    pub fn preview_discovery_keeping(
        &self,
        id: Id,
        hosts: Vec<Candidate>,
        kept: &HashSet<String>,
    ) -> Result<Preview> {
        let d = self.data();
        self.ensure_unlocked()?;
        if hosts.len() > 10000 || hosts.iter().any(|h| !h.valid()) {
            return Err(invalid());
        }
        let mut keys = HashSet::new();
        let mut endpoints: HashSet<_> = d
            .hosts
            .iter()
            .map(|h| endpoint(&h.address, h.port))
            .collect();
        let mut rows = vec![];
        for h in hosts {
            if !keys.insert(h.key.clone()) {
                continue;
            }
            let status = if let Some(existing) = matching(&d, id, &h.key) {
                if d.hosts.iter().any(|old| {
                    old.id != existing
                        && endpoint(&old.address, old.port) == endpoint(&h.address, h.port)
                }) {
                    "duplicate"
                } else if d
                    .hosts
                    .iter()
                    .find(|host| host.id == existing)
                    .is_some_and(|old| {
                        old.address != h.address
                            || old.port != h.port
                            || old.label != h.name
                            || old.username != h.username
                            || old.tags != h.tags
                            || d.groups
                                .iter()
                                .find(|g| Some(g.id) == old.group_id)
                                .map_or("", |g| g.name.as_str())
                                != h.group
                    })
                {
                    "changed"
                } else {
                    "tracked"
                }
            } else if endpoints.insert(endpoint(&h.address, h.port)) {
                "new"
            } else {
                "duplicate"
            };
            rows.push(Row { host: h, status });
        }
        let vanished = d
            .hosts
            .iter()
            .filter(|h| {
                d.discovery_hosts.get(&h.id).is_some_and(|o| {
                    o.source == id && !keys.contains(&o.key) && !kept.contains(&o.key)
                })
            })
            .map(|h| (h.id, h.label.clone()))
            .collect();
        Ok(Preview { rows, vanished })
    }
    pub fn apply_discovery(&self, id: Id, hosts: Vec<Candidate>) -> Result<()> {
        if hosts.len() > 10000 || hosts.iter().any(|h| !h.valid()) {
            return Err(invalid());
        }
        self.mutate(|d| {
            if !d.discovery_sources.contains_key(&id) {
                return Err(invalid());
            }
            let now = now_ms();
            for h in hosts {
                let existing = matching(d, id, &h.key);
                if d.hosts.iter().any(|old| {
                    Some(old.id) != existing
                        && endpoint(&old.address, old.port) == endpoint(&h.address, h.port)
                }) {
                    continue;
                }
                let group_id = super::client_import::import_group(d, &h.group, now);
                if let Some(old) = existing.and_then(|id| d.hosts.iter_mut().find(|h| h.id == id)) {
                    let changed_target = old.address != h.address
                        || old.port != h.port
                        || old.username != h.username;
                    old.address = h.address;
                    old.port = h.port;
                    old.username = h.username;
                    old.label = h.name;
                    old.tags = h.tags;
                    old.group_id = group_id;
                    old.updated_at = now;
                    if changed_target {
                        let host_id = old.id;
                        super::agent_access::end_grant(d, host_id, now);
                    }
                    continue;
                }
                let host_id = Id::new_v4();
                d.hosts.push(Host {
                    id: host_id,
                    label: h.name,
                    address: h.address,
                    port: h.port,
                    username: h.username,
                    password: None,
                    key_id: None,
                    group_id,
                    jump_host_id: None,
                    tags: h.tags,
                    color: None,
                    agent_access: false,
                    forward_agent: false,
                    agent_socket: None,
                    containers_sudo: false,
                    monitor_off: false,
                    persistent_session: Default::default(),
                    transport: Default::default(),
                    shell_integration: true,
                    journal: false,
                    last_connected_at: None,
                    updated_at: now,
                });
                d.discovery_hosts.insert(
                    host_id,
                    Origin {
                        source: id,
                        key: h.key,
                    },
                );
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{agent_access::Action, discovery::Provider, vault::keystore::MemoryKeyStore};

    #[test]
    fn changing_a_discovered_endpoint_revokes_its_temporary_access() {
        let path = std::env::temp_dir().join(format!("elti-discovery-{}", Id::new_v4()));
        let vault = Vault::open(&path, &MemoryKeyStore::default()).unwrap();
        let source_id = Id::new_v4();
        vault
            .save_discovery_source(Source {
                id: source_id,
                name: "Inventory".into(),
                provider: Provider::Ansible,
                location: String::new(),
                username: "test".into(),
                profile: String::new(),
                private_ip: false,
                periodic: false,
                token: String::new(),
                last_check: None,
            })
            .unwrap();
        let mut candidate = Candidate {
            key: "vm-1".into(),
            name: "Original".into(),
            address: "example.test".into(),
            port: 22,
            username: "test".into(),
            group: String::new(),
            tags: vec![],
        };
        vault
            .apply_discovery(source_id, vec![candidate.clone()])
            .unwrap();
        let host = vault.snapshot().hosts[0].id;
        assert_eq!(
            vault.host(host).unwrap().persistent_session,
            PersistentSession::Off
        );
        let grant = vault
            .grant_agent_access(host, 15, None)
            .unwrap()
            .grant
            .unwrap();

        candidate.name = "Renamed".into();
        vault
            .apply_discovery(source_id, vec![candidate.clone()])
            .unwrap();
        assert_eq!(
            vault.agent_access(host).unwrap().grant.unwrap().id,
            grant.id
        );

        candidate.address = "different.example.test".into();
        vault.apply_discovery(source_id, vec![candidate]).unwrap();
        let access = vault.agent_access(host).unwrap();
        assert!(access.grant.is_none());
        assert_eq!(access.events[0].action, Action::Revoked);
        std::fs::remove_dir_all(path).unwrap();
    }

    fn open() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path(), &MemoryKeyStore::default()).unwrap();
        (dir, vault)
    }
    fn proxmox() -> Source {
        Source {
            id: Id::new_v4(),
            name: "Lab".into(),
            provider: Provider::Proxmox,
            location: "https://pve.example.test:8006".into(),
            username: "root".into(),
            profile: String::new(),
            private_ip: false,
            periodic: false,
            token: "user@pam!elti=first-secret".into(),
            last_check: None,
        }
    }
    fn edit(s: &Source) -> SourceEdit {
        SourceEdit {
            name: s.name.clone(),
            location: s.location.clone(),
            username: s.username.clone(),
            profile: s.profile.clone(),
            private_ip: s.private_ip,
            periodic: s.periodic,
            token: None,
            send_saved_token: false,
        }
    }
    fn vm(key: &str, address: &str) -> Candidate {
        Candidate {
            key: key.into(),
            name: key.into(),
            address: address.into(),
            port: 22,
            username: "root".into(),
            group: "pve".into(),
            tags: vec![],
        }
    }
    fn ok(at: i64, hosts: u32) -> LastCheck {
        LastCheck::of(at, Ok(hosts as usize))
    }

    #[test]
    fn an_edited_source_keeps_its_token_its_hosts_and_its_provider() {
        let (_dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        vault
            .apply_discovery(
                source.id,
                vec![vm("qemu:100", "10.0.0.7"), vm("lxc:101", "10.0.0.8")],
            )
            .unwrap();
        vault.record_discovery_check(source.id, ok(1, 2)).unwrap();

        // A new name, user and switches: the token stays, and so does the last check.
        let mut change = edit(&source);
        change.name = "Lab cluster".into();
        change.username = "deploy".into();
        change.periodic = true;
        change.token = Some(String::new());
        vault.update_discovery_source(source.id, change).unwrap();
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.name, "Lab cluster");
        assert_eq!(saved.username, "deploy");
        assert!(saved.periodic);
        assert_eq!(saved.token, source.token);
        assert_eq!(saved.provider, Provider::Proxmox);
        assert_eq!(saved.last_check, Some(ok(1, 2)));

        // A new address: the hosts are still this source's, the old result is dropped.
        let mut change = edit(&saved);
        change.location = "https://pve2.example.test:8006".into();
        change.send_saved_token = true;
        vault.update_discovery_source(source.id, change).unwrap();
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.token, source.token);
        assert_eq!(saved.last_check, None);
        let view = &vault.discovery_sources().unwrap()[0];
        assert_eq!(view.hosts, 2);
        assert_eq!(view.location, "https://pve2.example.test:8006");
        let snapshot = vault.snapshot();
        assert_eq!(snapshot.hosts.len(), 2);
        assert!(
            snapshot
                .hosts
                .iter()
                .all(
                    |h| snapshot.discovery_origins.get(&h.id) == Some(&source.id)
                        && snapshot.discovery_labels[&h.id] == "Lab cluster"
                )
        );
        // A host the source still shows is tracked, not new.
        let preview = vault
            .preview_discovery(source.id, vec![vm("qemu:100", "10.0.0.7")])
            .unwrap();
        assert_eq!(preview.rows[0].status, "tracked");
        assert_eq!(preview.vanished.len(), 1);
    }

    #[test]
    fn a_host_of_a_guest_the_source_could_not_show_is_not_missing() {
        let (_dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        vault
            .apply_discovery(
                source.id,
                vec![
                    vm("qemu:100", "10.0.0.7"),
                    vm("qemu:101", "10.0.0.8"),
                    vm("lxc:102", "10.0.0.9"),
                ],
            )
            .unwrap();
        // 100 is shown, 101 was skipped (its agent is silent), 102 is gone from the source.
        let kept = HashSet::from(["qemu:101".to_owned()]);
        let preview = vault
            .preview_discovery_keeping(source.id, vec![vm("qemu:100", "10.0.0.7")], &kept)
            .unwrap();
        assert_eq!(preview.rows.len(), 1);
        assert_eq!(preview.rows[0].status, "tracked");
        let vanished: Vec<_> = preview.vanished.iter().map(|v| v.1.as_str()).collect();
        assert_eq!(vanished, ["lxc:102"]);
        // Without the word that it was skipped, it would be offered for deletion.
        let preview = vault
            .preview_discovery(source.id, vec![vm("qemu:100", "10.0.0.7")])
            .unwrap();
        assert_eq!(preview.vanished.len(), 2);
        // Another source's skipped guest of the same key keeps nothing here.
        let other = proxmox();
        vault.save_discovery_source(other.clone()).unwrap();
        let preview = vault
            .preview_discovery_keeping(other.id, vec![], &kept)
            .unwrap();
        assert!(preview.vanished.is_empty());
    }

    #[test]
    fn a_token_is_cleaned_when_saved_and_a_proxmox_one_must_be_whole() {
        let (_dir, vault) = open();
        let mut source = proxmox();
        source.token = "  PVEAPIToken=user@pam!elti=first-secret\n".into();
        vault.save_discovery_source(source.clone()).unwrap();
        assert_eq!(
            vault.discovery_source(source.id).unwrap().token,
            "user@pam!elti=first-secret"
        );
        assert_eq!(
            vault.discovery_sources().unwrap()[0].token_id.as_deref(),
            Some("user@pam!elti")
        );
        // Only the secret: refused when saved, changed or checked, and nothing changes.
        let bare = "5f1c2a0e-9d7b-4c1e-8a55-0c2f6f1d3b9a";
        let mut new = proxmox();
        new.token = bare.into();
        let code = |e: Error| e.describe().code;
        assert_eq!(
            code(vault.save_discovery_source(new.clone()).unwrap_err()),
            "discoveryTokenSecretOnly"
        );
        assert_eq!(
            code(vault.discovery_draft(new, false).unwrap_err()),
            "discoveryTokenSecretOnly"
        );
        let mut change = edit(&source);
        change.token = Some(format!(" {bare} "));
        assert_eq!(
            code(
                vault
                    .update_discovery_source(source.id, change)
                    .unwrap_err()
            ),
            "discoveryTokenSecretOnly"
        );
        assert_eq!(
            vault.discovery_source(source.id).unwrap().token,
            "user@pam!elti=first-secret"
        );
        // Spaces alone are no new token: the saved one stays.
        let mut change = edit(&source);
        change.token = Some("  \n".into());
        change.name = "Renamed".into();
        vault.update_discovery_source(source.id, change).unwrap();
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.token, "user@pam!elti=first-secret");
        let mut form = saved.clone();
        form.token = " ".into();
        assert_eq!(
            vault.discovery_draft(form, false).unwrap().token,
            "user@pam!elti=first-secret"
        );
        // Another provider's token is only trimmed.
        let mut cloud = proxmox();
        cloud.provider = Provider::Hetzner;
        cloud.token = " Bearer abc ".into();
        vault.save_discovery_source(cloud.clone()).unwrap();
        assert_eq!(vault.discovery_source(cloud.id).unwrap().token, "abc");
    }

    #[test]
    fn a_source_saved_with_a_token_that_is_not_one_can_still_be_edited() {
        // Saved by 0.3.0, which took any text for a Proxmox VE token.
        let (_dir, vault) = open();
        let mut source = proxmox();
        source.provider = Provider::Hetzner;
        source.token = "5f1c2a0e".into();
        vault.save_discovery_source(source.clone()).unwrap();
        vault
            .mutate(|d| {
                d.discovery_sources.get_mut(&source.id).unwrap().provider = Provider::Proxmox;
                Ok(())
            })
            .unwrap();
        let mut change = edit(&source);
        change.name = "Renamed".into();
        vault.update_discovery_source(source.id, change).unwrap();
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(
            (saved.name.as_str(), saved.token.as_str()),
            ("Renamed", "5f1c2a0e")
        );
        let view = &vault.discovery_sources().unwrap()[0];
        assert!(view.has_token);
        assert_eq!(view.token_id, None);
    }

    #[test]
    fn a_new_token_replaces_the_saved_one_and_never_reaches_the_app() {
        let (_dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        vault.record_discovery_check(source.id, ok(1, 2)).unwrap();
        let mut change = edit(&source);
        change.token = Some("user@pam!elti=second-secret".into());
        vault.update_discovery_source(source.id, change).unwrap();
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.token, "user@pam!elti=second-secret");
        assert_eq!(saved.last_check, None);
        let seen = serde_json::to_string(&vault.discovery_sources().unwrap()).unwrap();
        assert!(!seen.contains("secret"), "{seen}");
        assert!(seen.contains("\"hasToken\":true"), "{seen}");
    }

    #[test]
    fn an_edit_is_refused_whole_when_a_field_is_wrong_or_the_source_is_gone() {
        let (_dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        for wrong in [
            SourceEdit {
                name: "  ".into(),
                ..edit(&source)
            },
            SourceEdit {
                name: "n".repeat(129),
                ..edit(&source)
            },
            SourceEdit {
                username: String::new(),
                ..edit(&source)
            },
            SourceEdit {
                location: "https://pve\n.example.test".into(),
                // The address is new; what is wrong with it is the line break.
                send_saved_token: true,
                ..edit(&source)
            },
            SourceEdit {
                token: Some(format!("user@pam!elti={}", "t".repeat(4097))),
                ..edit(&source)
            },
        ] {
            let refused = vault.update_discovery_source(source.id, wrong).unwrap_err();
            assert_eq!(refused.describe().code, "discoveryInvalid");
        }
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.name, "Lab");
        assert_eq!(saved.token, source.token);
        let gone = vault
            .update_discovery_source(Id::new_v4(), edit(&source))
            .unwrap_err();
        assert_eq!(gone.describe().code, "discoverySourceGone");
    }

    #[test]
    fn a_draft_takes_the_saved_token_only_for_its_own_source_and_writes_nothing() {
        let (dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        let file = dir.path().join(VAULT_FILE);
        let before = std::fs::read(&file).unwrap();

        // The saved source's form, its token left empty.
        let mut form = source.clone();
        form.token.clear();
        form.name = "Renamed".into();
        assert_eq!(
            vault.discovery_draft(form, false).unwrap().token,
            source.token
        );
        // A token typed in the form wins.
        let mut form = source.clone();
        form.token = "user@pam!elti=typed".into();
        assert_eq!(
            vault.discovery_draft(form, false).unwrap().token,
            "user@pam!elti=typed"
        );
        // A new source has no saved token to take, nor has another provider under the same id.
        let mut new = proxmox();
        new.token.clear();
        assert_eq!(vault.discovery_draft(new, false).unwrap().token, "");
        let mut other = source.clone();
        other.token.clear();
        other.provider = Provider::Hetzner;
        assert_eq!(vault.discovery_draft(other, false).unwrap().token, "");
        // A form that could not be saved cannot be checked either.
        let mut bad = proxmox();
        bad.name.clear();
        assert_eq!(
            vault
                .discovery_draft(bad, false)
                .unwrap_err()
                .describe()
                .code,
            "discoveryInvalid"
        );

        assert_eq!(vault.discovery_sources().unwrap().len(), 1);
        assert_eq!(
            vault.discovery_source(source.id).unwrap().location,
            source.location
        );
        assert!(vault.snapshot().hosts.is_empty());
        assert_eq!(std::fs::read(&file).unwrap(), before);
    }

    #[test]
    fn the_last_check_is_kept_with_the_source_and_seen_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let keys = MemoryKeyStore::default();
        let vault = Vault::open(dir.path(), &keys).unwrap();
        let source = proxmox();
        // What the app sends as a last check with a new source is not believed.
        let mut claimed = source.clone();
        claimed.last_check = Some(ok(5, 99));
        vault.save_discovery_source(claimed).unwrap();
        assert_eq!(vault.discovery_sources().unwrap()[0].last_check, None);

        vault.record_discovery_check(source.id, ok(10, 3)).unwrap();
        let view = &vault.discovery_sources().unwrap()[0];
        assert_eq!(view.last_check, Some(ok(10, 3)));
        assert_eq!(view.last_check.as_ref().unwrap().hosts, Some(3));

        let failed = LastCheck::of(20, Err(&crate::discovery::tool_missing("aws")));
        assert_eq!(failed.error.as_deref(), Some("discoveryToolMissing"));
        assert_eq!(failed.args["tool"], "aws");
        assert_eq!(failed.hosts, None);
        vault
            .record_discovery_check(source.id, failed.clone())
            .unwrap();
        // It is there after the vault is opened again.
        drop(vault);
        let vault = Vault::open(dir.path(), &keys).unwrap();
        assert_eq!(
            vault.discovery_sources().unwrap()[0].last_check,
            Some(failed)
        );
    }

    #[test]
    fn a_check_of_a_forgotten_source_is_dropped_and_forgetting_can_take_the_hosts() {
        let (_dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        vault
            .apply_discovery(source.id, vec![vm("qemu:100", "10.0.0.7")])
            .unwrap();
        let other = proxmox();
        vault.save_discovery_source(other.clone()).unwrap();
        vault
            .apply_discovery(other.id, vec![vm("qemu:200", "10.0.0.9")])
            .unwrap();
        assert_eq!(vault.discovery_source_hosts(source.id).unwrap().len(), 1);

        vault.forget_discovery_source_with_hosts(source.id).unwrap();
        let snapshot = vault.snapshot();
        assert_eq!(snapshot.hosts.len(), 1);
        assert_eq!(snapshot.hosts[0].address, "10.0.0.9");
        assert_eq!(vault.discovery_sources().unwrap().len(), 1);
        vault.record_discovery_check(source.id, ok(1, 1)).unwrap();
        assert_eq!(vault.discovery_sources().unwrap().len(), 1);

        // Forgetting alone keeps the hosts, without a source to name.
        vault.forget_discovery_source(other.id).unwrap();
        let snapshot = vault.snapshot();
        assert_eq!(snapshot.hosts.len(), 1);
        assert!(snapshot.discovery_origins.is_empty());
    }

    #[test]
    fn a_saved_token_is_not_sent_or_carried_to_a_new_address_without_a_word() {
        let (dir, vault) = open();
        let source = proxmox();
        vault.save_discovery_source(source.clone()).unwrap();
        vault.record_discovery_check(source.id, ok(1, 2)).unwrap();
        let file = dir.path().join(VAULT_FILE);
        let before = std::fs::read(&file).unwrap();
        let elsewhere = [
            "https://pve.example.tset:8006",
            "https://pve.example.test:8007",
            "https://pve.example.test",
            "http://pve.example.test:8006",
            "https://evil.example:8006/pve.example.test:8006",
            "",
        ];
        for address in elsewhere {
            // Checking: the form's token is empty, so only the saved one could go.
            let mut form = source.clone();
            form.token.clear();
            form.location = address.into();
            let refused = vault.discovery_draft(form.clone(), false).unwrap_err();
            assert_eq!(
                refused.describe().code,
                "discoveryTokenAddress",
                "{address}"
            );
            // Saving: the token would be kept for the new address.
            let mut change = edit(&source);
            change.location = address.into();
            let refused = vault
                .update_discovery_source(source.id, change)
                .unwrap_err();
            assert_eq!(
                refused.describe().code,
                "discoveryTokenAddress",
                "{address}"
            );
        }
        // Nothing was written, the address and the last check are as they were.
        assert_eq!(std::fs::read(&file).unwrap(), before);
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.location, source.location);
        assert_eq!(saved.last_check, Some(ok(1, 2)));

        // The same address written another way is the same address.
        for same in [
            "https://pve.example.test:8006",
            "  https://PVE.example.test:8006/ ",
            "HTTPS://pve.example.test:8006/api2/json",
        ] {
            let mut form = source.clone();
            form.token.clear();
            form.location = same.into();
            assert_eq!(
                vault.discovery_draft(form, false).unwrap().token,
                source.token,
                "{same}"
            );
        }
        assert_eq!(
            destination("https://pve.example.test:443/x"),
            destination("https://PVE.example.test")
        );

        // With the person's word, the saved token goes to the new address.
        let mut form = source.clone();
        form.token.clear();
        form.location = "https://pve2.example.test:8006".into();
        let allowed = vault.discovery_draft(form, true).unwrap();
        assert_eq!(allowed.token, source.token);
        let mut change = edit(&source);
        change.location = "https://pve2.example.test:8006".into();
        change.send_saved_token = true;
        vault.update_discovery_source(source.id, change).unwrap();
        let saved = vault.discovery_source(source.id).unwrap();
        assert_eq!(saved.location, "https://pve2.example.test:8006");
        assert_eq!(saved.token, source.token);

        // A new token typed for the new address needs no word.
        let mut change = edit(&saved);
        change.location = "https://pve3.example.test:8006".into();
        change.token = Some("user@pam!elti=third-secret".into());
        vault.update_discovery_source(source.id, change).unwrap();
        let mut form = vault.discovery_source(source.id).unwrap();
        form.location = "https://pve4.example.test:8006".into();
        form.token = "user@pam!elti=typed".into();
        assert_eq!(
            vault.discovery_draft(form, false).unwrap().token,
            "user@pam!elti=typed"
        );

        // A source without a saved token has none to guard: its place changes freely.
        let mut inventory = proxmox();
        inventory.provider = Provider::Ansible;
        inventory.token.clear();
        inventory.location = "/srv/a/hosts.ini".into();
        vault.save_discovery_source(inventory.clone()).unwrap();
        let mut change = edit(&inventory);
        change.location = "/srv/b/hosts.ini".into();
        vault.update_discovery_source(inventory.id, change).unwrap();
        let mut form = inventory.clone();
        form.location = "/srv/c/hosts.ini".into();
        assert_eq!(vault.discovery_draft(form, false).unwrap().token, "");
    }
}
