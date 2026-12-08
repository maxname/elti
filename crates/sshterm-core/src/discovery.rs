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
    /// How the last look at the source ended; none before the first.
    #[serde(default)]
    pub last_check: Option<LastCheck>,
}
/// How a look at a source ended: the hosts it showed, or why it showed none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastCheck {
    /// When it ended, in milliseconds since 1970.
    pub at: i64,
    /// The hosts the source showed, when it answered.
    pub hosts: Option<u32>,
    /// The code of the error (`errors.*` in the app), when it did not.
    pub error: Option<String>,
    /// What the error's message names (the tool that is missing).
    #[serde(default)]
    pub args: BTreeMap<String, String>,
}
impl LastCheck {
    pub fn of(at: i64, outcome: std::result::Result<usize, &Error>) -> Self {
        match outcome {
            Ok(hosts) => Self {
                at,
                hosts: Some(u32::try_from(hosts).unwrap_or(u32::MAX)),
                error: None,
                args: BTreeMap::new(),
            },
            Err(error) => {
                let described = error.describe();
                Self {
                    at,
                    hosts: None,
                    error: Some(described.code),
                    args: described.args,
                }
            }
        }
    }
}
/// What can be changed in a saved source. Its provider stays: the hosts it
/// brought are known by the provider's own keys.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceEdit {
    pub name: String,
    pub location: String,
    pub username: String,
    pub profile: String,
    pub private_ip: bool,
    pub periodic: bool,
    /// A new token; none or empty keeps the saved one.
    #[serde(default)]
    pub token: Option<String>,
    /// The person's word that the saved token may go to the new address:
    /// without it, a new address with no new token is refused.
    #[serde(default)]
    pub send_saved_token: bool,
}
/// Where a source's token is sent, to tell a new place from the same one
/// written another way: for an address, its scheme, host and port (letter
/// case and the default HTTPS port aside); for anything else, the text.
pub fn destination(location: &str) -> String {
    let location = location.trim();
    let Some((scheme, rest)) = location.split_once("://") else {
        return location.to_owned();
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let scheme = scheme.to_ascii_lowercase();
    let mut authority = authority.to_ascii_lowercase();
    if scheme == "https"
        && let Some(host) = authority.strip_suffix(":443")
    {
        authority = host.to_owned();
    }
    format!("{scheme}://{authority}")
}
/// A saved token would go to an address other than the one it was saved for,
/// and nobody said it may.
pub fn token_address() -> Error {
    Error::coded(
        "discoveryTokenAddress",
        "the address changed: enter the token again, or confirm that the saved token may be sent to the new address",
        [],
    )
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
    /// Whether a token is saved. The token itself never leaves the vault.
    pub has_token: bool,
    /// The saved hosts that came from this source.
    pub hosts: usize,
    pub last_check: Option<LastCheck>,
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
            has_token: !self.token.is_empty(),
            hosts: 0,
            last_check: self.last_check.clone(),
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
/// The provider did not take the token (HTTP 401), or the CLI has no valid login.
pub fn unauthorized() -> Error {
    Error::coded(
        "discoveryAuth",
        "the source did not accept the token or credentials",
        [],
    )
}
/// The token is real but may not list hosts (HTTP 403).
pub fn denied() -> Error {
    Error::coded(
        "discoveryDenied",
        "the token or account is not allowed to list hosts",
        [],
    )
}
/// Nothing answered at the address: no route, refused, or the name is unknown.
pub fn unreachable() -> Error {
    Error::coded(
        "discoveryUnreachable",
        "the source's address did not answer",
        [],
    )
}
/// The server's TLS certificate was not trusted.
pub fn tls() -> Error {
    Error::coded(
        "discoveryTls",
        "the source's TLS certificate is not trusted",
        [],
    )
}
pub fn timed_out() -> Error {
    Error::coded("discoveryTimeout", "the source did not answer in time", [])
}
/// The check was stopped by the person who started it.
pub fn cancelled() -> Error {
    Error::coded("discoveryCancelled", "the check was cancelled", [])
}
/// The command-line tool the provider is read with (`aws`, `tailscale`) is not installed.
pub fn tool_missing(tool: &str) -> Error {
    Error::coded(
        "discoveryToolMissing",
        format!("the {tool} command-line tool is not installed"),
        [("tool", tool.to_owned())],
    )
}
/// The inventory file is not where the source says.
pub fn file_missing() -> Error {
    Error::coded(
        "discoveryFileMissing",
        "the inventory file was not found",
        [],
    )
}
/// There is no such source: forgotten here or in another window.
pub fn source_gone() -> Error {
    Error::coded("discoverySourceGone", "this source is no longer saved", [])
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
            last_check: None,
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
