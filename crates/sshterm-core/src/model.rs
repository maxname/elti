//! Data model of the vault.
//!
//! Every record carries a random UUID and an `updated_at` timestamp, and
//! deletions leave a tombstone in [`VaultData`]. Nothing uses that yet, but it
//! is what a future sync needs to merge two devices without a migration.
//!
//! Types that hold secrets (`Host`, `SshKey`) never leave the core as is: the
//! UI gets the `*View` variants, which only say whether a secret is present.

use std::collections::{BTreeMap, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub type Id = Uuid;

/// How a terminal on a host outlives a dropped connection
/// ([`crate::terminal::persistent`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PersistentSession {
    #[default]
    Off,
    Tmux,
    Screen,
    Mosh,
    EternalTerminal,
}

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
    pub agent_socket: Option<String>,
    /// Whether Elti runs `docker` and `podman` on the host with `sudo -n`
    /// to list its containers and open a shell in one: for a user who is
    /// not in the docker group but may use sudo without a password. Off
    /// until the user turns it on for the host.
    #[serde(default)]
    pub containers_sudo: bool,
    /// Whether a terminal on the host starts the user's bash, zsh or fish
    /// with Elti's shell integration (`terminal::integration`), where the
    /// settings allow it at all. On until the user turns it off for the
    /// host.
    #[serde(default = "yes")]
    pub shell_integration: bool,
    /// Whether a terminal on the host keeps a journal of the commands run
    /// in it (`crate::journal`): each command line as the shell's hooks say
    /// it, with when it started and ended, its exit code and folder. Only
    /// where the shell integration runs. Off until the user turns it on.
    #[serde(default)]
    pub journal: bool,
    /// Keeps the remote shell alive across network interruptions.
    #[serde(default)]
    pub persistent_session: PersistentSession,
    #[serde(default)]
    pub monitor_off: bool,
    #[serde(default)]
    pub transport: crate::transport::Transport,
    #[serde(default)]
    pub last_connected_at: Option<i64>,
    pub updated_at: i64,
}

/// A direct SSH destination supplied by the user for one terminal.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickSshTarget {
    pub address: String,
    pub port: u16,
    pub username: String,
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
    pub agent_grant: Option<crate::agent_access::Grant>,
    pub forward_agent: bool,
    #[serde(default)]
    pub agent_socket: Option<String>,
    pub containers_sudo: bool,
    pub shell_integration: bool,
    pub journal: bool,
    #[serde(default)]
    pub monitor_off: bool,
    #[serde(default)]
    pub transport: crate::transport::Transport,
    pub persistent_session: PersistentSession,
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
            agent_grant: None,
            forward_agent: h.forward_agent,
            agent_socket: h.agent_socket.clone(),
            containers_sudo: h.containers_sudo,
            shell_integration: h.shell_integration,
            journal: h.journal,
            monitor_off: h.monitor_off,
            transport: h.transport.clone(),
            persistent_session: h.persistent_session,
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
    #[serde(default)]
    pub certificate: Option<String>,
    #[serde(default)]
    pub enclave_tag: Option<Id>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyView {
    pub enclave: bool,
    pub certificate: Option<CertificateView>,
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateView {
    pub valid_after: u64,
    pub valid_before: Option<u64>,
    pub principals: Vec<String>,
}

impl From<&SshKey> for KeyView {
    fn from(k: &SshKey) -> Self {
        Self {
            enclave: k.enclave_tag.is_some(),
            certificate: k
                .certificate
                .as_deref()
                .and_then(|text| russh::keys::Certificate::from_openssh(text).ok())
                .map(|cert| CertificateView {
                    valid_after: cert.valid_after(),
                    valid_before: (cert.valid_before() != u64::MAX).then(|| cert.valid_before()),
                    principals: cert.valid_principals().to_vec(),
                }),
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
    SecureEnclave,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<SnippetPlan>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub parameter_values: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recipe_history: Vec<RecipeResult>,
    pub updated_at: i64,
}

/// Optional arguments and steps after the snippet's first command.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetPlan {
    #[serde(default)]
    pub parameters: BTreeMap<String, SnippetParameter>,
    #[serde(default)]
    pub steps: Vec<RecipeStep>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetParameter {
    #[serde(default)]
    pub default_value: String,
    #[serde(default)]
    pub hint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeStep {
    pub script: String,
    #[serde(default)]
    pub requires_success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeResult {
    pub id: Id,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub stopped: bool,
    pub steps: Vec<Vec<RecipeHostResult>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeHostResult {
    pub host_id: Id,
    pub label: String,
    pub state: RecipeHostState,
    pub exit_code: Option<u32>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output_tail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecipeHostState {
    Succeeded,
    Failed,
    NotReached,
    Stopped,
    Skipped,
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
    /// Local TCP listener connected to a Kubernetes pod through its API.
    Kubernetes,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortForward {
    pub id: Id,
    pub label: String,
    pub host_id: Id,
    pub kind: ForwardKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kubernetes: Option<crate::kubernetes::PodTarget>,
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

/// A variable a profile adds to the environment of what it starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvVar {
    pub name: String,
    /// May name other variables (`$HOME`, `${PATH}`, on Windows `%PATH%`):
    /// they are put in when the program starts.
    pub value: String,
}

/// What a profile starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProfileSource {
    /// Something Elti found on this computer: a shell, a WSL distribution, a
    /// Visual Studio prompt. `key` names it the same way every time it is
    /// found (`crate::environments::Found::key`); the profile keeps only
    /// what the user changed about it.
    #[serde(rename_all = "camelCase")]
    Found { key: String },
    /// A program the user set up: run as it is, not through another shell.
    #[serde(rename_all = "camelCase")]
    Command {
        program: String,
        /// As typed, split the way a shell would when it starts.
        #[serde(default)]
        args: String,
        /// Where it starts; empty for the home folder. `~` is the home folder.
        #[serde(default)]
        cwd: String,
        #[serde(default)]
        env: Vec<EnvVar>,
    },
    /// A shell in a container of Docker or Podman on this computer. It
    /// follows the container's compose service, or its name when it has
    /// none, not its ID: a container made anew opens the same way.
    #[serde(rename_all = "camelCase")]
    Container {
        /// The engine: `docker:desktop-linux`, `podman:rootless`
        /// (`crate::containers::EngineSpec::id`).
        engine: String,
        /// `compose:acme-api/api` or `name:redis`
        /// (`crate::containers::Container::target`).
        target: String,
        #[serde(default)]
        shell: ContainerShell,
        /// Who the shell runs as; empty for the image's user.
        #[serde(default)]
        user: String,
        /// Runs the shell as root, whatever `user` says.
        #[serde(default)]
        root: bool,
        /// Where the shell starts in the container; empty for the image's folder.
        #[serde(default)]
        cwd: String,
    },
}

/// Which shell a container profile opens.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ContainerShell {
    /// bash where the container has it, sh where it does not; the first
    /// line of the terminal says so then.
    #[default]
    BashThenSh,
    Sh,
    /// A command of the user's own, split as a shell would.
    #[serde(rename_all = "camelCase")]
    Other {
        command: String,
    },
}

/// Something a terminal tab can be opened with (Environments): a shell found
/// on this computer, a command of the user's own, a shell in a container.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: Id,
    /// The name the user gave it; empty for a found one that keeps the name
    /// it was found under.
    #[serde(default)]
    pub name: String,
    pub source: ProfileSource,
    /// Hidden from the list, the + menu and the palette. `None` leaves it as
    /// found: shown, except what is hidden from the start (the
    /// `docker-desktop` distribution of WSL).
    #[serde(default)]
    pub hidden: Option<bool>,
    /// Offered in the + menu of the tab bar and in the palette.
    #[serde(default = "yes")]
    pub in_menu: bool,
    #[serde(default)]
    pub last_opened_at: Option<i64>,
    pub updated_at: i64,
}

/// Everything that is persisted, in the shape it is encrypted in.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Clone)]
pub(crate) struct VaultData {
    pub version: u32,
    pub groups: Vec<Group>,
    pub hosts: Vec<Host>,
    pub keys: Vec<SshKey>,
    pub snippets: Vec<Snippet>,
    pub forwards: Vec<PortForward>,
    pub known_hosts: Vec<KnownHost>,
    /// Environment profiles: those of the user's own, and what the user
    /// changed about the ones found on this computer.
    pub profiles: Vec<Profile>,
    /// The profile a new local tab opens (⌘T, Ctrl+Shift+T); `None` for the
    /// one found first (the login shell; PowerShell 7 on Windows).
    pub default_profile: Option<Id>,
    /// The shell chosen in Settings › General before there were profiles has
    /// been made the default profile, or there was none to carry over.
    pub local_shell_migrated: bool,
    /// Deleted record id -> deletion time.
    pub tombstones: HashMap<Id, i64>,
    /// What the unlock password is checked against, where the vault unlocks
    /// with a password of its own (not on macOS, which asks for Touch ID or
    /// the account password). Never exported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unlock_password: Option<crate::vault::password::PasswordCheck>,
    pub discovery_sources: crate::discovery::Sources,
    pub discovery_hosts: crate::discovery::Bindings,
    pub(crate) agent_grants: HashMap<Id, crate::agent_access::Grant>,
    pub(crate) agent_access_events: Vec<crate::agent_access::Event>,
    pub(crate) ai_config: Option<crate::ai::Config>,
    pub(crate) ai_disabled_hosts: std::collections::HashSet<Id>,
    /// The password or secret key of the storage sync goes to (WebDAV, S3);
    /// this device's own, never synced and never exported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) sync_secret: Option<String>,
}

/// What the UI sees of the vault: no passwords, no private keys.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSnapshot {
    pub discovery_labels: std::collections::BTreeMap<Id, String>,
    /// Host id -> the id of the source it came from, to open that source.
    pub discovery_origins: std::collections::BTreeMap<Id, Id>,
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
    /// Omitted keeps the socket, empty selects the session agent.
    #[serde(default)]
    pub agent_socket: Option<String>,
    /// As `forward_agent`: `None` keeps what the host had.
    #[serde(default)]
    pub containers_sudo: Option<bool>,
    /// `None` keeps what the host had (on for a new one).
    #[serde(default)]
    pub shell_integration: Option<bool>,
    /// `None` keeps what the host had (off for a new one).
    #[serde(default)]
    pub journal: Option<bool>,
    #[serde(default)]
    pub monitor_off: Option<bool>,
    #[serde(default)]
    pub transport: Option<crate::transport::Transport>,
    /// How to keep the remote shell alive after a dropped connection.
    #[serde(default)]
    pub persistent_session: Option<PersistentSession>,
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
    pub plan: Option<SnippetPlan>,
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
    #[serde(default)]
    pub host_id: Id,
    pub kind: ForwardKind,
    #[serde(default)]
    pub kubernetes: Option<crate::kubernetes::PodTarget>,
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

/// A profile to save from the sheet. For a found one only the name, whether
/// it is hidden and whether it is offered in the menus change; `source` is
/// left out then.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInput {
    #[serde(default)]
    pub id: Option<Id>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub source: Option<ProfileSource>,
    #[serde(default)]
    pub hidden: Option<bool>,
    #[serde(default = "yes")]
    pub in_menu: bool,
    /// Makes it the profile of new local tabs; `false` leaves the default as
    /// it is unless it was this one.
    #[serde(default)]
    pub make_default: bool,
}

#[cfg(test)]
#[path = "model_compat_tests.rs"]
mod compat_tests;
