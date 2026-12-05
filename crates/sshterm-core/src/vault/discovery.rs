use super::*;
use crate::discovery::{Candidate, Origin, Preview, Row, Source, SourceView, invalid};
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
impl Vault {
    pub fn discovery_sources(&self) -> Result<Vec<SourceView>> {
        let d = self.data();
        self.ensure_unlocked()?;
        Ok(d.discovery_sources.values().map(Source::view).collect())
    }
    pub fn discovery_source(&self, id: Id) -> Result<Source> {
        let d = self.data();
        self.ensure_unlocked()?;
        d.discovery_sources.get(&id).cloned().ok_or_else(invalid)
    }
    pub fn save_discovery_source(&self, s: Source) -> Result<()> {
        if s.name.trim().is_empty()
            || s.name.len() > 128
            || s.token.len() > 4096
            || s.username.trim().is_empty()
            || s.location.len() > 4096
            || s.profile.len() > 128
            || [&s.name, &s.username, &s.location, &s.profile, &s.token]
                .iter()
                .any(|s| s.chars().any(char::is_control))
        {
            return Err(invalid());
        }
        self.mutate(|d| {
            if d.discovery_sources.len() >= 64 || d.discovery_sources.contains_key(&s.id) {
                return Err(invalid());
            }
            d.discovery_sources.insert(s.id, s);
            Ok(())
        })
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
                d.discovery_hosts
                    .get(&h.id)
                    .is_some_and(|o| o.source == id && !keys.contains(&o.key))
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
                    persistent_session: Default::default(),
                    shell_integration: true,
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
}
