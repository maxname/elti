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
    /// The guests the source has but could not show, by why.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<SkippedGroup>,
}
/// Why a guest the source has is not among its hosts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkipReason {
    /// A virtual machine whose guest agent does not answer.
    Agent,
    /// The token may not read this one guest (HTTP 403).
    Denied,
    /// The guest's node did not answer in time.
    Timeout,
    /// Its answer was an error of another kind, or made no sense.
    Unavailable,
    /// It runs, and has no address to connect to.
    NoAddress,
}
/// A guest left out of a look at a source, which went on without it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Skipped {
    /// The key its host has, or would have.
    pub key: String,
    pub name: String,
    pub reason: SkipReason,
}
/// The guests left out for one reason: how many, and the first few by name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedGroup {
    pub reason: SkipReason,
    pub count: u32,
    pub names: Vec<String>,
}
/// How many of a group's guests are named; the rest are counted.
pub const SKIPPED_NAMES: usize = 5;
/// The skipped guests by reason, in the order the reasons are declared.
pub fn skipped_groups(skipped: &[Skipped]) -> Vec<SkippedGroup> {
    let mut groups: BTreeMap<SkipReason, SkippedGroup> = BTreeMap::new();
    for guest in skipped {
        let group = groups.entry(guest.reason).or_insert(SkippedGroup {
            reason: guest.reason,
            count: 0,
            names: vec![],
        });
        group.count = group.count.saturating_add(1);
        if group.names.len() < SKIPPED_NAMES {
            // A name is shown in a line of text: a very long one is cut.
            let mut name: String = guest.name.chars().take(64).collect();
            if name.len() < guest.name.len() {
                name.push('…');
            }
            group.names.push(name);
        }
    }
    groups.into_values().collect()
}
impl LastCheck {
    pub fn of(at: i64, outcome: std::result::Result<usize, &Error>) -> Self {
        match outcome {
            Ok(hosts) => Self {
                at,
                hosts: Some(u32::try_from(hosts).unwrap_or(u32::MAX)),
                error: None,
                args: BTreeMap::new(),
                skipped: vec![],
            },
            Err(error) => {
                let described = error.describe();
                Self {
                    at,
                    hosts: None,
                    error: Some(described.code),
                    args: described.args,
                    skipped: vec![],
                }
            }
        }
    }
    /// The same, with the guests the look left out.
    pub fn skipping(mut self, skipped: Vec<SkippedGroup>) -> Self {
        self.skipped = skipped;
        self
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
    /// Which Proxmox VE token is saved (`user@realm!name`), without its
    /// secret: the form shows it, so that the secret alone can be replaced.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_id: Option<String>,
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
            token_id: (self.provider == Provider::Proxmox)
                .then(|| proxmox_token(&self.token).ok())
                .flatten()
                .and_then(|token| token.split_once('=').map(|(id, _)| id.to_owned())),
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
/// Proxmox VE did not take the token (HTTP 401). Said apart from the other
/// providers: its token has a form, an expiry and privileges of its own to check.
pub fn proxmox_unauthorized() -> Error {
    Error::coded(
        "discoveryProxmoxAuth",
        "Proxmox VE did not accept the API token",
        [],
    )
}
/// Only the secret of a Proxmox VE token was entered: no user, no token name.
pub fn token_secret_only() -> Error {
    Error::coded(
        "discoveryTokenSecretOnly",
        "the full token is needed, as user@realm!name=secret; only the secret was entered",
        [],
    )
}
/// A Proxmox VE token without the `!name` after its user.
pub fn token_no_name() -> Error {
    Error::coded(
        "discoveryTokenNoName",
        "the token has no name: user@realm must be followed by ! and the token's name",
        [],
    )
}
/// A Proxmox VE token whose user is not `user@realm`.
pub fn token_no_user() -> Error {
    Error::coded(
        "discoveryTokenNoUser",
        "the token must start with its user and realm, as user@realm",
        [],
    )
}
/// A Proxmox VE token without `=secret`.
pub fn token_no_secret() -> Error {
    Error::coded(
        "discoveryTokenNoSecret",
        "the token has no secret: its name must be followed by = and the secret",
        [],
    )
}
/// A Proxmox VE token that is empty or has spaces inside.
pub fn token_format() -> Error {
    Error::coded(
        "discoveryTokenFormat",
        "a token is needed, as user@realm!name=secret",
        [],
    )
}
/// What is left of `text` after `prefix`, letter case aside.
fn after<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| text[prefix.len()..].trim_start())
}
/// A Proxmox VE API token as it is sent, `user@realm!name=secret`, from what
/// was typed or pasted: the spaces and line breaks around it and the header's
/// own `PVEAPIToken=` are dropped. Anything that is not such a token is
/// refused before it is sent anywhere, with what it lacks.
pub fn proxmox_token(raw: &str) -> Result<String> {
    let mut token = raw.trim();
    for prefix in ["Authorization:", "PVEAPIToken="] {
        token = after(token, prefix).unwrap_or(token);
    }
    if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(token_format());
    }
    let (id, secret) = match token.split_once('=') {
        Some((id, secret)) => (id, Some(secret)),
        None => (token, None),
    };
    let Some((user, name)) = id.split_once('!') else {
        return Err(if secret.is_none() && !id.contains('@') {
            token_secret_only()
        } else {
            token_no_name()
        });
    };
    if !user
        .split_once('@')
        .is_some_and(|(user, realm)| !user.is_empty() && !realm.is_empty())
    {
        return Err(token_no_user());
    }
    if name.is_empty() {
        return Err(token_no_name());
    }
    match secret {
        Some(secret) if !secret.is_empty() => Ok(format!("{id}={secret}")),
        _ => Err(token_no_secret()),
    }
}
/// A token as it is kept and sent: without the spaces and line breaks a paste
/// brings, and without the header's scheme pasted with it. Empty stays empty.
pub fn clean_token(provider: Provider, raw: &str) -> Result<String> {
    let token = raw.trim();
    if token.is_empty() {
        return Ok(String::new());
    }
    match provider {
        Provider::Proxmox => proxmox_token(token),
        Provider::Hetzner | Provider::DigitalOcean => {
            let token = after(token, "Authorization:").unwrap_or(token);
            Ok(after(token, "Bearer ").unwrap_or(token).trim().to_owned())
        }
        _ => Ok(token.to_owned()),
    }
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
    fn a_proxmox_token_is_cleaned_or_refused_with_what_it_lacks() {
        for (typed, sent) in [
            ("user@pve!elti=secret", "user@pve!elti=secret"),
            ("  user@pve!elti=secret \n", "user@pve!elti=secret"),
            ("PVEAPIToken=user@pve!elti=secret", "user@pve!elti=secret"),
            (
                "pveapitoken= user@pve!elti=secret\r\n",
                "user@pve!elti=secret",
            ),
            (
                "Authorization: PVEAPIToken=user@pve!elti=secret",
                "user@pve!elti=secret",
            ),
            // A secret may hold `=` and `!` of its own.
            ("user@pve!elti=a=b!c", "user@pve!elti=a=b!c"),
        ] {
            assert_eq!(proxmox_token(typed).unwrap(), sent, "{typed:?}");
        }
        for (typed, code) in [
            (
                "5f1c2a0e-9d7b-4c1e-8a55-0c2f6f1d3b9a",
                "discoveryTokenSecretOnly",
            ),
            (
                " PVEAPIToken=5f1c2a0e-9d7b-4c1e-8a55-0c2f6f1d3b9a ",
                "discoveryTokenSecretOnly",
            ),
            ("user@pve", "discoveryTokenNoName"),
            ("user@pve=secret", "discoveryTokenNoName"),
            ("user@pve!=secret", "discoveryTokenNoName"),
            ("user!elti=secret", "discoveryTokenNoUser"),
            ("@pve!elti=secret", "discoveryTokenNoUser"),
            ("!elti=secret", "discoveryTokenNoUser"),
            ("user@pve!elti", "discoveryTokenNoSecret"),
            ("user@pve!elti=", "discoveryTokenNoSecret"),
            ("", "discoveryTokenFormat"),
            (" \n ", "discoveryTokenFormat"),
            ("PVEAPIToken=", "discoveryTokenFormat"),
            ("user@pve!elti=sec ret", "discoveryTokenFormat"),
            ("user@pve!elti=sec\nret", "discoveryTokenFormat"),
            // Not cut in the middle of a letter while looking for the prefix.
            ("ключ-ключ-ключ", "discoveryTokenSecretOnly"),
        ] {
            assert_eq!(
                proxmox_token(typed).unwrap_err().describe().code,
                code,
                "{typed:?}"
            );
        }
        assert_eq!(
            clean_token(Provider::Hetzner, " Bearer abc\n").unwrap(),
            "abc"
        );
        assert_eq!(
            clean_token(Provider::DigitalOcean, "Authorization: bearer dop_v1_x").unwrap(),
            "dop_v1_x"
        );
        assert_eq!(clean_token(Provider::Proxmox, "  ").unwrap(), "");
        assert_eq!(clean_token(Provider::Ansible, " x ").unwrap(), "x");
        // The view names the token, never its secret; a token that is not one names nothing.
        let mut s = source();
        s.provider = Provider::Proxmox;
        s.token = "user@pve!elti=secret".into();
        assert_eq!(s.view().token_id.as_deref(), Some("user@pve!elti"));
        s.token = "5f1c2a0e".into();
        assert_eq!(s.view().token_id, None);
        s.provider = Provider::Hetzner;
        s.token = "user@pve!elti=secret".into();
        assert_eq!(s.view().token_id, None);
    }
    #[test]
    fn skipped_guests_are_counted_by_reason_and_only_the_first_are_named() {
        let guest = |n: usize, reason| Skipped {
            key: format!("qemu:{n}"),
            name: format!("vm-{n}"),
            reason,
        };
        let mut skipped: Vec<_> = (0..8).map(|n| guest(n, SkipReason::Agent)).collect();
        skipped.push(guest(9, SkipReason::Denied));
        skipped.push(Skipped {
            key: "lxc:10".into(),
            name: "я".repeat(200),
            reason: SkipReason::NoAddress,
        });
        let groups = skipped_groups(&skipped);
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0].reason, SkipReason::Agent);
        assert_eq!(groups[0].count, 8);
        assert_eq!(groups[0].names, ["vm-0", "vm-1", "vm-2", "vm-3", "vm-4"]);
        assert_eq!((groups[1].count, groups[1].names.len()), (1, 1));
        assert_eq!(groups[2].names[0].chars().count(), 65);
        assert!(skipped_groups(&[]).is_empty());
        // A check without skipped guests is written as it was before there were any.
        let check = LastCheck::of(1, Ok(2));
        assert!(!serde_json::to_string(&check).unwrap().contains("skipped"));
        let old: LastCheck =
            serde_json::from_str(r#"{"at":1,"hosts":2,"error":null,"args":{}}"#).unwrap();
        assert_eq!(old, check);
        let with = check.skipping(groups.clone());
        let json = serde_json::to_string(&with).unwrap();
        assert!(json.contains(r#""reason":"noAddress""#), "{json}");
        assert_eq!(serde_json::from_str::<LastCheck>(&json).unwrap(), with);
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
