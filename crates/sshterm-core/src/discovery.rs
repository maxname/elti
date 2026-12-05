//! Data-only inventory import. Credentials are kept in the encrypted vault and
//! are deliberately absent from SourceView and the host preview.
use crate::{
    error::{Error, Result},
    model::Id,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
pub mod inventory;
pub mod providers;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    Aws,
    Hetzner,
    DigitalOcean,
    Proxmox,
    Ansible,
    Tailscale,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: Id,
    pub name: String,
    pub provider: Provider,
    pub location: String,
    pub username: String,
    pub profile: String,
    pub private_ip: bool,
    pub periodic: bool,
    #[serde(default)]
    pub token: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    pub id: Id,
    pub name: String,
    pub provider: Provider,
    pub location: String,
    pub username: String,
    pub profile: String,
    pub private_ip: bool,
    pub periodic: bool,
}
impl Source {
    pub fn view(&self) -> SourceView {
        SourceView {
            id: self.id,
            name: self.name.clone(),
            provider: self.provider,
            location: self.location.clone(),
            username: self.username.clone(),
            profile: self.profile.clone(),
            private_ip: self.private_ip,
            periodic: self.periodic,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Candidate {
    pub key: String,
    pub name: String,
    pub address: String,
    pub port: u16,
    pub username: String,
    pub group: String,
    pub tags: Vec<String>,
}
impl Candidate {
    pub fn valid(&self) -> bool {
        self.port != 0
            && !self.key.is_empty()
            && !self.name.is_empty()
            && !self.address.is_empty()
            && self.address.len() <= 255
            && !self.address.chars().any(char::is_whitespace)
            && self.tags.len() <= 256
            && [
                &self.key,
                &self.name,
                &self.address,
                &self.username,
                &self.group,
            ]
            .into_iter()
            .chain(self.tags.iter())
            .all(|s| s.len() <= 512 && !s.chars().any(char::is_control))
    }
}
pub fn invalid() -> Error {
    Error::coded(
        "discoveryInvalid",
        "invalid inventory or source configuration",
        [],
    )
}
pub fn unavailable() -> Error {
    Error::coded(
        "discoveryUnavailable",
        "could not read the discovery source; check access and configuration",
        [],
    )
}
pub(crate) fn string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
pub(crate) fn host(key: String, name: String, address: String, source: &Source) -> Candidate {
    Candidate {
        key,
        name,
        address,
        port: 22,
        username: source.username.clone(),
        group: source.name.clone(),
        tags: vec![],
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Origin {
    pub source: Id,
    pub key: String,
}
#[derive(Serialize)]
pub struct Preview {
    pub rows: Vec<Row>,
    pub vanished: Vec<(Id, String)>,
}
#[derive(Serialize)]
pub struct Row {
    pub host: Candidate,
    pub status: &'static str,
}
pub type Bindings = BTreeMap<Id, Origin>;
pub type Sources = BTreeMap<Id, Source>;

impl std::fmt::Debug for Source {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Source")
            .field("id", &self.id)
            .field("provider", &self.provider)
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn source() -> Source {
        Source {
            id: Id::new_v4(),
            name: "lab".into(),
            provider: Provider::Ansible,
            location: String::new(),
            username: "root".into(),
            profile: String::new(),
            private_ip: false,
            periodic: false,
            token: "fixture-only".into(),
        }
    }
    #[test]
    fn provider_responses() {
        let v: Value =
            serde_json::from_str(include_str!("../tests/fixtures/discovery/responses.json"))
                .unwrap();
        let mut s = source();
        let ec2 = providers::aws(&v["aws"], "eu-west-1", &s).unwrap();
        assert_eq!(ec2[0].group, "production");
        assert_eq!(ec2[0].address, "192.0.2.7");
        s.private_ip = true;
        for rows in [
            providers::aws(&v["aws"], "eu-west-1", &s),
            providers::hetzner(&v["hetzner"], &s),
            providers::digital_ocean(&v["digitalOcean"], &s),
        ] {
            assert_eq!(rows.unwrap()[0].address, "10.0.0.7");
        }
        for (key, lxc) in [("proxmoxVm", false), ("proxmoxContainer", true)] {
            assert_eq!(
                providers::guest_address(&v[key], lxc).unwrap().as_deref(),
                Some("10.0.0.7")
            );
        }
        assert_eq!(
            providers::tailscale(&v["tailscale"], &s).unwrap()[0].address,
            "web.example.ts.net"
        );
    }
    #[test]
    fn inventory_and_refresh() {
        let s = source();
        let ini = inventory::parse(
            include_str!("../tests/fixtures/discovery/hosts.ini"),
            false,
            &s,
        )
        .unwrap();
        let yaml = inventory::parse(
            include_str!("../tests/fixtures/discovery/hosts.yml"),
            true,
            &s,
        )
        .unwrap();
        assert_eq!(ini, yaml);
        assert_eq!(ini[0].username, "deploy");
        assert_eq!(ini[0].port, 2222);
        assert!(ini[0].tags.contains(&"production".into()));
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::vault::Vault::open(
            dir.path(),
            &crate::vault::keystore::MemoryKeyStore::default(),
        )
        .unwrap();
        vault.save_discovery_source(s.clone()).unwrap();
        vault.apply_discovery(s.id, ini.clone()).unwrap();
        vault.apply_discovery(s.id, ini.clone()).unwrap();
        assert_eq!(vault.snapshot().hosts.len(), 1);
        let other = source();
        vault.save_discovery_source(other.clone()).unwrap();
        assert_eq!(
            vault.preview_discovery(other.id, ini).unwrap().rows[0].status,
            "duplicate"
        );
        assert_eq!(
            vault
                .preview_discovery(s.id, vec![])
                .unwrap()
                .vanished
                .len(),
            1
        );
        assert_eq!(vault.snapshot().hosts.len(), 1);
        assert!(
            !serde_json::to_string(&vault.discovery_sources().unwrap())
                .unwrap()
                .contains("fixture-only")
        );
    }
}
