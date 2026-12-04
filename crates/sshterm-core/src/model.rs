//! Data model of the vault.
//!
//! Every record carries a random UUID and an `updated_at` timestamp, and
//! deletions leave a tombstone in [`VaultData`]. Nothing uses that yet, but it
//! is what a future sync needs to merge two devices without a migration.
//!
//! Types that hold secrets (`Host`, `SshKey`) never leave the core as is: the
//! UI gets the `*View` variants, which only say whether a secret is present.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub type Id = Uuid;

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: Id,
    pub name: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    pub id: Id,
    pub label: String,
    pub address: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_id: Option<Id>,
    #[serde(default)]
    pub group_id: Option<Id>,
    /// Host to tunnel through (ProxyJump). Chains are followed recursively.
    #[serde(default)]
    pub jump_host_id: Option<Id>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Name of the colour that marks this host's sessions in the UI. `None`
    /// lets the UI derive one from the host id.
    #[serde(default)]
    pub color: Option<String>,
    /// Whether tools acting for the user without a window (the `elti`
    /// command line and its MCP server) may use this host. Off until the
    /// user turns it on for the host.
    #[serde(default)]
    pub agent_access: bool,
    /// Whether the SSH agent of this computer is forwarded to the host in a
    /// terminal, so that it can sign in further with the keys the agent
    /// holds. Off until the user turns it on for the host, and only where
    /// the settings allow it at all. Never on the `elti` command line.
    #[serde(default)]
    pub forward_agent: bool,
    #[serde(default)]
    pub last_connected_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostView {
    pub id: Id,
    pub label: String,
    pub address: String,
    pub port: u16,
    pub username: String,
    pub has_password: bool,
    pub key_id: Option<Id>,
    pub group_id: Option<Id>,
    pub jump_host_id: Option<Id>,
    pub tags: Vec<String>,
    pub color: Option<String>,
    pub agent_access: bool,
    pub forward_agent: bool,
    pub last_connected_at: Option<i64>,
    pub updated_at: i64,
}

impl From<&Host> for HostView {
    fn from(h: &Host) -> Self {
        Self {
            id: h.id,
            label: h.label.clone(),
            address: h.address.clone(),
            port: h.port,
            username: h.username.clone(),
            has_password: h.password.is_some(),
            key_id: h.key_id,
            group_id: h.group_id,
            jump_host_id: h.jump_host_id,
            tags: h.tags.clone(),
            color: h.color.clone(),
            agent_access: h.agent_access,
            forward_agent: h.forward_agent,
            last_connected_at: h.last_connected_at,
            updated_at: h.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub id: Id,
    pub name: String,
    /// Private key exactly as imported (OpenSSH, PEM or PuTTY format).
    pub private_key: String,
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Public half in OpenSSH `authorized_keys` format.
    pub public_key: String,
    pub algorithm: String,
    pub fingerprint: String,
    pub updated_at: i64,
    /// When the key came into the vault, generated or imported. Keys saved
    /// before this was recorded have none.
    #[serde(default)]
    pub added_at: Option<i64>,
    /// Whether `private_key` is encrypted with a passphrase. A key whose
    /// passphrase was not saved has it set and `passphrase` empty.
    #[serde(default)]
    pub encrypted: bool,
    /// The file on this computer the private key is read from, each time it
    /// is used, when the vault keeps only where the key is (`~/.ssh/id_rsa`,
    /// as an absolute path). `private_key` is empty then.
    #[serde(default)]
    pub file: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyView {
    pub id: Id,
    pub name: String,
    pub public_key: String,
    pub algorithm: String,
    pub fingerprint: String,
    pub has_passphrase: bool,
    pub updated_at: i64,
    pub added_at: Option<i64>,
    /// The private key is protected by a passphrase, saved or not.
    pub encrypted: bool,
    /// Size of an RSA key in bits; other kinds have a fixed size.
    pub bits: Option<u32>,
    /// The file the private key is read from; `None` when the vault keeps it.
    pub file: Option<String>,
}

impl From<&SshKey> for KeyView {
    fn from(k: &SshKey) -> Self {
        Self {
            id: k.id,
            name: k.name.clone(),
            public_key: k.public_key.clone(),
            algorithm: k.algorithm.clone(),
            fingerprint: k.fingerprint.clone(),
            has_passphrase: k.passphrase.is_some(),
            updated_at: k.updated_at,
            added_at: k.added_at,
            encrypted: k.encrypted || k.passphrase.is_some(),
            bits: rsa_bits(&k.public_key),
            file: k.file.clone(),
        }
    }
}

/// The size of an RSA public key in `authorized_keys` format, read from the
/// key itself so that keys saved before sizes were shown have one too.
fn rsa_bits(public_key: &str) -> Option<u32> {
    if !public_key.starts_with("ssh-rsa ") {
        return None;
    }
    let key = russh::keys::PublicKey::from_openssh(public_key).ok()?;
    key.key_data().rsa().map(|rsa| rsa.key_size())
}

/// The kinds of key Elti makes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyKind {
    #[default]
    Ed25519,
    /// RSA with 4096 bits, for servers too old to take Ed25519.
    Rsa4096,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: Id,
    pub name: String,
    pub script: String,
    /// Where the snippet runs. Snippets saved before this existed run in the
    /// current terminal, the way they always did.
    #[serde(default)]
    pub runs_on: SnippetTarget,
    /// The hosts it runs on with [`SnippetTarget::ChosenHosts`], in the
    /// order they were ticked. Kept with the other target too, so that
    /// switching back and forth in the editor loses nothing.
    #[serde(default)]
    pub host_ids: Vec<Id>,
    /// Whether the UI asks before running it.
    #[serde(default)]
    pub ask_before_running: bool,
    /// When it was last started, in milliseconds since the Unix epoch.
    #[serde(default)]
    pub last_run_at: Option<i64>,
    /// The hosts it was last started on; empty for a local terminal.
    #[serde(default)]
    pub last_run_host_ids: Vec<Id>,
    pub updated_at: i64,
}

/// Where a snippet runs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SnippetTarget {
    /// The session in front, or a host picked each time.
    #[default]
    CurrentTerminal,
    /// The hosts in [`Snippet::host_ids`], all at once.
    ChosenHosts,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ForwardKind {
    /// Listen locally, connect from the server side (`ssh -L`).
    Local,
    /// Listen on the server, connect from this machine (`ssh -R`).
    Remote,
    /// Local SOCKS5 proxy that exits on the server (`ssh -D`).
    Dynamic,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortForward {
    pub id: Id,
    pub label: String,
    pub host_id: Id,
    pub kind: ForwardKind,
    pub bind_address: String,
    pub bind_port: u16,
    /// Unused for [`ForwardKind::Dynamic`].
    #[serde(default)]
    pub dest_host: String,
    #[serde(default)]
    pub dest_port: u16,
    /// Whether the app starts the rule when it opens. Off for rules saved
    /// before there was a choice.
    #[serde(default)]
    pub start_on_launch: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    pub id: Id,
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    pub public_key: String,
    pub added_at: i64,
    /// When the host last showed a key of this type and it was checked
    /// against this one, whether it matched or not.
    #[serde(default)]
    pub last_checked_at: Option<i64>,
    /// How many connections found this very key.
    #[serde(default)]
    pub matched: u64,
    /// When the host last answered with a different key of this type; gone
    /// once it shows this key again or the key is replaced.
    #[serde(default)]
    pub changed_at: Option<i64>,
    /// When the user last put a key the host presented in place of the saved one.
    #[serde(default)]
    pub replaced_at: Option<i64>,
}

/// Everything that is persisted, in the shape it is encrypted in.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct VaultData {
    pub version: u32,
    pub groups: Vec<Group>,
    pub hosts: Vec<Host>,
    pub keys: Vec<SshKey>,
    pub snippets: Vec<Snippet>,
    pub forwards: Vec<PortForward>,
    pub known_hosts: Vec<KnownHost>,
    /// Deleted record id -> deletion time.
    pub tombstones: HashMap<Id, i64>,
    /// What the unlock password is checked against, where the vault unlocks
    /// with a password of its own (not on macOS, which asks for Touch ID or
    /// the account password). Never exported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unlock_password: Option<crate::vault::password::PasswordCheck>,
}

/// What the UI sees of the vault: no passwords, no private keys.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSnapshot {
    pub groups: Vec<Group>,
    pub hosts: Vec<HostView>,
    pub keys: Vec<KeyView>,
    pub snippets: Vec<Snippet>,
    pub forwards: Vec<PortForward>,
    pub known_hosts: Vec<KnownHost>,
}

// ---- inputs ---------------------------------------------------------------

/// How an edit form wants a stored secret to change.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(tag = "action", content = "value", rename_all = "camelCase")]
pub enum SecretChange {
    #[default]
    Keep,
    Clear,
    Set(String),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInput {
    #[serde(default)]
    pub id: Option<Id>,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInput {
    #[serde(default)]
    pub id: Option<Id>,
    #[serde(default)]
    pub label: String,
    pub address: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub password: SecretChange,
    #[serde(default)]
    pub key_id: Option<Id>,
    #[serde(default)]
    pub group_id: Option<Id>,
    #[serde(default)]
    pub jump_host_id: Option<Id>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub agent_access: bool,
    /// `None` keeps what the host had (off for a new one): a form that
    /// does not show the setting does not turn it off.
    #[serde(default)]
    pub forward_agent: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyImport {
    #[serde(default)]
    pub name: String,
    pub private_key: String,
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Whether the vault keeps the passphrase. Without it, Elti asks for it
    /// when it signs in with the key.
    #[serde(default = "yes")]
    pub save_passphrase: bool,
    /// Where `private_key` was read from, when the vault is to keep only
    /// that: the key then stays in its file and is read from there.
    #[serde(default)]
    pub file: Option<String>,
}

/// A key to generate.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyGenerate {
    pub name: String,
    #[serde(default)]
    pub kind: KeyKind,
    /// Encrypts the private key; empty means none.
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Whether the vault keeps the passphrase, so that Elti can sign in with
    /// the key without asking.
    #[serde(default = "yes")]
    pub save_passphrase: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetInput {
    #[serde(default)]
    pub id: Option<Id>,
    pub name: String,
    pub script: String,
    #[serde(default)]
    pub runs_on: SnippetTarget,
    #[serde(default)]
    pub host_ids: Vec<Id>,
    #[serde(default)]
    pub ask_before_running: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardInput {
    #[serde(default)]
    pub id: Option<Id>,
    #[serde(default)]
    pub label: String,
    pub host_id: Id,
    pub kind: ForwardKind,
    #[serde(default)]
    pub bind_address: String,
    pub bind_port: u16,
    #[serde(default)]
    pub dest_host: String,
    #[serde(default)]
    pub dest_port: u16,
    #[serde(default)]
    pub start_on_launch: bool,
}
