//! Encrypted store for hosts, keys, snippets, port forwarding rules and known
//! host keys.
//!
//! The whole vault is one JSON document, encrypted as a single blob with a
//! master key from a [`KeyStore`]. Secrets (passwords, private keys) live
//! inside it, so a platform only has to protect one small key, and the file can
//! be copied or synced as is.
//!
//! Every change rewrites the whole file, and nothing arbitrates between two
//! writers. So one process owns a vault; any other process that needs it (the
//! `elti` command line beside the running app) opens it read-only and follows
//! the owner's changes with [`Vault::refresh`].
//!
//! The owner can lock the vault ([`Vault::lock`]): it then forgets what it
//! holds until it is unlocked, and readers refuse to work ([`lock`]).

mod agent_access;
pub mod backup;
mod client_import;
pub mod crypto;
mod discovery;
pub mod keystore;
pub mod lock;
pub mod password;
pub mod profiles;
mod snippets;
mod sync_access;
mod team;
mod unlocked;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use russh::keys::ssh_key::LineEnding;
use russh::keys::{Algorithm, HashAlg, PrivateKey, PublicKey, decode_secret_key};

use crate::error::{Error, Result};
use crate::model::*;
use crypto::MasterKey;
use keystore::KeyStore;
use lock::{LOCK_MARKER, LockEvent, LockStatus};
use password::PasswordCheck;
use unlocked::UnlockedKeys;
pub(crate) use unlocked::{Outcome as UnlockOutcome, Unlocking, wait as wait_for_unlock};

pub(crate) const VAULT_FILE: &str = "vault.bin";
/// 2: environment profiles. An Elti from before would drop them on its
/// next save, so it is told that the vault is newer instead.
// 3: an older client must not silently drop certificate, device key or agent bindings.
const VAULT_VERSION: u32 = 5; // Serial/Telnet must never be interpreted as SSH by older clients.

pub struct Vault {
    file: PathBuf,
    key: MasterKey,
    data: Mutex<VaultData>,
    /// Present on a read-only vault: the state of the file when it was last
    /// read, to notice that its owner has written a newer one.
    seen: Option<Mutex<Stamp>>,
    status: Mutex<LockStatus>,
    /// Beside the file while the vault is locked.
    marker: PathBuf,
    /// Told whenever the known hosts change ([`Self::watch_known_hosts`]).
    known_hosts_watch: Mutex<Option<KnownHostsWatch>>,
    /// Keys unlocked with a passphrase typed at sign-in and kept until Elti
    /// quits; forgotten when the vault locks.
    unlocked: UnlockedKeys,
    teams: Mutex<team::Workspaces>,
}

/// Called after the known hosts changed: a key was trusted, checked,
/// found changed, replaced, imported or forgotten. It is called on the
/// thread that made the change, with no lock of the vault held.
pub type KnownHostsWatch = std::sync::Arc<dyn Fn() + Send + Sync>;

/// Enough of a file's metadata to tell one written vault from the next.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Stamp {
    modified: Option<std::time::SystemTime>,
    len: u64,
    /// Every save replaces the file, so the inode changes even when two
    /// saves land within the timestamp's resolution.
    inode: u64,
}

impl Stamp {
    fn of(file: &Path) -> Result<Self> {
        let metadata = std::fs::metadata(file)?;
        #[cfg(unix)]
        let inode = std::os::unix::fs::MetadataExt::ino(&metadata);
        #[cfg(not(unix))]
        let inode = 0;
        Ok(Self {
            modified: metadata.modified().ok(),
            len: metadata.len(),
            inode,
        })
    }
}

impl Vault {
    /// The encrypted file the vault is kept in.
    pub fn file(&self) -> &Path {
        &self.file
    }

    /// Opens the vault in `dir`, creating it (and its master key) on first use.
    pub fn open(dir: impl AsRef<Path>, keystore: &dyn KeyStore) -> Result<Self> {
        let dir = dir.as_ref();
        std::fs::create_dir_all(dir)?;
        let file = dir.join(VAULT_FILE);

        let key = match keystore.load()? {
            Some(key) => key,
            None if file.exists() => {
                let path = file.display().to_string();
                return Err(Error::coded(
                    "vaultKeyMissing",
                    format!(
                        "vault: {path} exists but its master key is missing from the key store"
                    ),
                    [("path", path)],
                ));
            }
            None => {
                let key = crypto::generate_key();
                keystore.store(&key)?;
                key
            }
        };

        let data = if file.exists() {
            read_data(&file, &key)?
        } else {
            VaultData::default()
        };

        // Locked when the app last quit: it stays locked.
        let marker = dir.join(LOCK_MARKER);
        let status = lock::read_marker(&marker);
        let data = match status {
            Some(_) => forget(data),
            None => data,
        };
        Ok(Self {
            file,
            key,
            data: Mutex::new(data),
            seen: None,
            status: Mutex::new(status.unwrap_or(LockStatus::unlocked(LockEvent::Opened))),
            marker,
            known_hosts_watch: Mutex::new(None),
            unlocked: UnlockedKeys::default(),
            teams: Mutex::default(),
        })
    }

    /// Opens a vault that another process owns. Nothing is created and
    /// nothing is ever written: a missing vault or master key is an error,
    /// and every change is refused with [`Error::ReadOnly`].
    pub fn open_read_only(dir: impl AsRef<Path>, keystore: &dyn KeyStore) -> Result<Self> {
        let file = dir.as_ref().join(VAULT_FILE);
        if !file.exists() {
            let path = file.display().to_string();
            return Err(Error::coded(
                "vaultMissing",
                format!("vault: there is no vault at {path} yet. Open Elti once to create it"),
                [("path", path)],
            ));
        }
        let key = keystore.load()?.ok_or_else(|| {
            let path = file.display().to_string();
            Error::coded(
                "vaultKeyMissingHere",
                format!(
                    "vault: the master key of {path} is missing from the key store. Open Elti once to set it up"
                ),
                [("path", path)],
            )
        })?;
        // Stamped before reading: a save that lands in between is then
        // picked up by the next refresh instead of being missed.
        let stamp = Stamp::of(&file)?;
        // A vault the app keeps locked opens, but is not even decrypted: it
        // holds nothing and refuses to work ([`Self::refresh`]) until the
        // app unlocks it.
        let marker = dir.as_ref().join(LOCK_MARKER);
        let status = lock::read_marker(&marker);
        let data = match status {
            Some(_) => VaultData::default(),
            None => read_data(&file, &key)?,
        };
        Ok(Self {
            file,
            key,
            data: Mutex::new(data),
            seen: Some(Mutex::new(stamp)),
            status: Mutex::new(status.unwrap_or(LockStatus::unlocked(LockEvent::Opened))),
            marker,
            known_hosts_watch: Mutex::new(None),
            unlocked: UnlockedKeys::default(),
            teams: Mutex::default(),
        })
    }

    pub fn is_read_only(&self) -> bool {
        self.seen.is_some()
    }

    /// Re-reads a read-only vault if its owner has saved it since the last
    /// read. Returns whether anything was loaded. Saves replace the file in
    /// one step, so a read never sees half of one.
    ///
    /// While the owner keeps the vault locked, the vault forgets what it
    /// held and this fails with [`Error::Locked`]; once the owner unlocks
    /// it, the vault is read again.
    pub fn refresh(&self) -> Result<bool> {
        let Some(seen) = &self.seen else {
            return Ok(false);
        };
        let mut seen = seen.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.data();
        let mut status = self.status();
        if let Some(locked) = lock::read_marker(&self.marker) {
            if !status.locked {
                self.unlocked.forget_all();
                *data = forget(std::mem::take(&mut *data));
                *status = locked;
            }
            return Err(Error::Locked);
        }
        let stamp = Stamp::of(&self.file)?;
        if *seen == stamp && !status.locked {
            return Ok(false);
        }
        *data = read_data(&self.file, &self.key)?;
        *seen = stamp;
        if status.locked {
            *status = LockStatus::unlocked(LockEvent::Opened);
        }
        Ok(true)
    }

    // ---- locking ------------------------------------------------------------

    pub fn lock_status(&self) -> LockStatus {
        *self.status()
    }

    pub fn is_locked(&self) -> bool {
        self.status().locked
    }

    /// Fails with [`Error::Locked`] while the vault is locked. What the vault
    /// would answer then (no hosts, no keys) is not to be taken as the truth.
    pub fn ensure_unlocked(&self) -> Result<()> {
        if self.is_locked() {
            return Err(Error::Locked);
        }
        Ok(())
    }

    /// Locks the vault: it forgets its contents until [`Self::unlock`], and
    /// a marker beside the file tells readers to refuse. Locking a locked
    /// vault changes nothing. Only the owner locks.
    pub fn lock(&self, how: LockEvent) -> Result<LockStatus> {
        if self.is_read_only() {
            return Err(Error::ReadOnly);
        }
        let mut data = self.data();
        let mut status = self.status();
        if status.locked {
            return Ok(*status);
        }
        let locked = LockStatus::locked(how);
        // The marker first: if it cannot be written, the vault stays as it
        // was and says why, rather than look locked to the app alone.
        write_private(&self.marker, &serde_json::to_vec(&locked)?)?;
        *data = forget(std::mem::take(&mut *data));
        self.unlocked.forget_all();
        self.clear_teams();
        *status = locked;
        Ok(locked)
    }

    /// Unlocks the vault, once the shell has made sure the user is there
    /// (Touch ID, the account password): the file is read again and the
    /// marker removed. Unlocking an unlocked vault changes nothing.
    pub fn unlock(&self, how: LockEvent) -> Result<LockStatus> {
        if self.is_read_only() {
            return Err(Error::ReadOnly);
        }
        let mut data = self.data();
        let mut status = self.status();
        if !status.locked {
            return Ok(*status);
        }
        let read = if self.file.exists() {
            read_data(&self.file, &self.key)?
        } else {
            VaultData::default()
        };
        match std::fs::remove_file(&self.marker) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
        *data = read;
        *status = LockStatus::unlocked(how);
        Ok(*status)
    }

    /// Unlocks the vault with its own unlock password.
    pub fn unlock_with_password(&self, password: &str) -> Result<LockStatus> {
        let check = self.data().unlock_password.clone().ok_or_else(|| {
            Error::coded(
                "unlockPasswordNotSet",
                "the vault has no unlock password: set one in Settings, Vault",
                [],
            )
        })?;
        if !check.matches(password) {
            return Err(Error::coded(
                "unlockPasswordWrong",
                "that is not the password of the vault",
                [],
            ));
        }
        self.unlock(LockEvent::Password)
    }

    /// Whether the vault has an unlock password of its own. Known while it
    /// is locked, too.
    pub fn has_unlock_password(&self) -> bool {
        self.data().unlock_password.is_some()
    }

    /// Sets the unlock password, or with `None` removes it.
    pub fn set_unlock_password(&self, password: Option<&str>) -> Result<()> {
        let check = password.map(PasswordCheck::new).transpose()?;
        self.mutate(|data| {
            data.unlock_password = check;
            Ok(())
        })
    }

    /// Removes every host, key, snippet, rule and known host key. The master
    /// key, the unlock password and the file stay: the vault is empty, not gone.
    pub fn erase(&self) -> Result<()> {
        #[cfg(target_vendor = "apple")]
        let mut device_keys = Vec::new();
        self.mutate(|data| {
            #[cfg(target_vendor = "apple")]
            device_keys.extend(data.keys.iter().filter_map(|key| key.enclave_tag));
            *data = forget(std::mem::take(data));
            Ok(())
        })?;
        #[cfg(target_vendor = "apple")]
        for tag in device_keys {
            crate::enclave::delete(tag);
        }
        self.unlocked.forget_all();
        self.clear_teams();
        Ok(())
    }

    fn data(&self) -> MutexGuard<'_, VaultData> {
        self.data.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Taken after [`Self::data`] wherever both are held.
    fn status(&self) -> MutexGuard<'_, LockStatus> {
        self.status.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Applies a change and writes the vault back to disk.
    fn mutate<T>(&self, change: impl FnOnce(&mut VaultData) -> Result<T>) -> Result<T> {
        if self.is_read_only() {
            return Err(Error::ReadOnly);
        }
        let mut data = self.data();
        // Checked with the data held: a lock in between cannot let an empty
        // vault be written over the full one.
        self.ensure_unlocked()?;
        let out = change(&mut data)?;
        data.version = VAULT_VERSION;
        let sealed = crypto::seal(&self.key, &serde_json::to_vec(&*data)?)?;
        write_private(&self.file, &sealed)?;
        Ok(out)
    }

    pub fn snapshot(&self) -> VaultSnapshot {
        let data = self.data();
        VaultSnapshot {
            discovery_labels: data
                .discovery_hosts
                .iter()
                .filter_map(|(id, o)| {
                    Some((*id, data.discovery_sources.get(&o.source)?.name.clone()))
                })
                .collect(),
            discovery_origins: data
                .discovery_hosts
                .iter()
                .filter(|(_, o)| data.discovery_sources.contains_key(&o.source))
                .map(|(id, o)| (*id, o.source))
                .collect(),
            groups: data.groups.clone(),
            hosts: data
                .hosts
                .iter()
                .map(|host| {
                    let mut view = HostView::from(host);
                    view.agent_grant = data.agent_grants.get(&host.id).cloned();
                    view
                })
                .collect(),
            keys: data.keys.iter().map(KeyView::from).collect(),
            snippets: data.snippets.clone(),
            forwards: data.forwards.clone(),
            known_hosts: data.known_hosts.clone(),
        }
    }

    pub fn ai_config(&self) -> Result<crate::ai::Config> {
        let data = self.data();
        self.ensure_unlocked()?;
        Ok(data.ai_config.clone().unwrap_or_default())
    }

    pub fn save_ai_config(&self, input: crate::ai::ConfigInput) -> Result<crate::ai::ConfigView> {
        if input.model.len() > 160
            || input.endpoint.len() > 512
            || input
                .key
                .as_ref()
                .is_some_and(|key| key.len() > 2048 || key.chars().any(char::is_control))
        {
            return Err(crate::ai::refusal("aiInput"));
        }
        self.mutate(|data| {
            let previous = data.ai_config.take().unwrap_or_default();
            let key = if input.clear_key {
                None
            } else if let Some(key) = input.key.filter(|key| !key.trim().is_empty()) {
                Some(key)
            } else if previous.provider == input.provider
                && (previous.provider != crate::ai::Provider::Local
                    || previous.endpoint == input.endpoint)
            {
                previous.key
            } else {
                None
            };
            let config = crate::ai::Config {
                provider: input.provider,
                model: input.model,
                endpoint: input.endpoint,
                key,
            };
            let view = config.view();
            data.ai_config = Some(config);
            Ok(view)
        })
    }

    pub fn ai_allowed(&self, host: Option<Id>) -> Result<bool> {
        let data = self.data();
        self.ensure_unlocked()?;
        Ok(host.is_none_or(|id| {
            data.hosts.iter().any(|entry| entry.id == id) && !data.ai_disabled_hosts.contains(&id)
        }))
    }

    pub fn set_host_ai(&self, host: Id, allowed: bool) -> Result<()> {
        self.mutate(|data| {
            if !data.hosts.iter().any(|entry| entry.id == host) {
                return Err(Error::NotFound("host"));
            }
            if allowed {
                data.ai_disabled_hosts.remove(&host);
            } else {
                data.ai_disabled_hosts.insert(host);
            }
            Ok(())
        })
    }

    pub fn ai_prompt(
        &self,
        host: Option<Id>,
        action: crate::ai::Action,
        input: &str,
    ) -> Result<String> {
        let data = self.data();
        self.ensure_unlocked()?;
        if host.is_some_and(|id| {
            data.ai_disabled_hosts.contains(&id) || !data.hosts.iter().any(|entry| entry.id == id)
        }) {
            return Err(crate::ai::refusal("aiHostOff"));
        }
        if input.len() > crate::ai::MAX_INPUT {
            return Err(crate::ai::refusal("aiInput"));
        }
        let mut secrets: Vec<&str> = data
            .hosts
            .iter()
            .filter_map(|host| host.password.as_deref())
            .collect();
        for key in &data.keys {
            secrets.extend(key.passphrase.as_deref());
            secrets.extend(key.private_key.lines().filter(|line| line.len() >= 20));
        }
        secrets.extend(data.ai_config.as_ref().and_then(crate::ai::Config::key));
        secrets.sort_unstable_by_key(|secret| std::cmp::Reverse(secret.len()));
        secrets.dedup();
        crate::ai::prompt(action, &crate::ai::redact(input, &secrets))
    }

    // ---- groups -----------------------------------------------------------

    pub fn save_group(&self, input: GroupInput) -> Result<Group> {
        let name = required(&input.name, "group name", "required.groupName")?;
        self.mutate(|data| {
            let group = Group {
                id: input.id.unwrap_or_else(Id::new_v4),
                name,
                updated_at: now_ms(),
            };
            upsert(&mut data.groups, group.clone(), |g| g.id);
            Ok(group)
        })
    }

    /// Deletes a group; its hosts stay and become ungrouped.
    pub fn delete_group(&self, id: Id) -> Result<()> {
        self.mutate(|data| {
            remove(&mut data.groups, |g| g.id == id, "group")?;
            let now = now_ms();
            for host in data.hosts.iter_mut().filter(|h| h.group_id == Some(id)) {
                host.group_id = None;
                host.updated_at = now;
            }
            data.tombstones.insert(id, now);
            Ok(())
        })
    }

    // ---- hosts ------------------------------------------------------------

    pub fn host(&self, id: Id) -> Option<Host> {
        let data = self.data();
        if self.is_locked() {
            return None;
        }
        data.hosts
            .iter()
            .find(|h| h.id == id)
            .cloned()
            .or_else(|| self.team_data(|data| data.hosts.iter().find(|h| h.id == id).cloned()))
    }

    /// The saved hosts, in the order they were saved.
    pub fn hosts(&self) -> Vec<Host> {
        self.data().hosts.clone()
    }

    pub fn save_host(&self, input: HostInput) -> Result<HostView> {
        let address = required(&input.address, "address", "required.address")?;

        if input.port == 0 {
            return Err(Error::coded(
                "portRange",
                "port must be between 1 and 65535",
                [],
            ));
        }
        let label = match input.label.trim() {
            "" => address.clone(),
            label => label.to_string(),
        };
        let tags = input
            .tags
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();

        self.mutate(|data| {
            let existing = match input.id {
                Some(id) => Some(
                    data.hosts
                        .iter()
                        .find(|h| h.id == id)
                        .cloned()
                        .ok_or(Error::NotFound("host"))?,
                ),
                None => None,
            };
            let id = input.id.unwrap_or_else(Id::new_v4);
            let transport = input
                .transport
                .or_else(|| existing.as_ref().map(|h| h.transport.clone()))
                .unwrap_or_default();
            let ssh = transport == crate::transport::Transport::Ssh;
            if let crate::transport::Transport::Serial(settings) = &transport {
                settings.validate()?;
            }
            let username = if ssh {
                required(&input.username, "username", "required.username")?
            } else {
                String::new()
            };

            if input.jump_host_id == Some(id) {
                return Err(Error::coded(
                    "ownJumpHost",
                    "a host cannot be its own jump host",
                    [],
                ));
            }
            check_ref(input.key_id, &data.keys, |k| k.id, "key")?;
            check_ref(input.group_id, &data.groups, |g| g.id, "group")?;
            check_ref(input.jump_host_id, &data.hosts, |h| h.id, "jump host")?;

            let password = match input.password {
                SecretChange::Keep => existing.as_ref().and_then(|h| h.password.clone()),
                SecretChange::Clear => None,
                SecretChange::Set(value) if value.is_empty() => None,
                SecretChange::Set(value) => Some(value),
            };
            let agent_socket = match input.agent_socket.as_deref().map(str::trim) {
                None => existing.as_ref().and_then(|host| host.agent_socket.clone()),
                Some("") => None,
                Some(path)
                    if path.starts_with('/')
                        && path.len() <= 4096
                        && !path.chars().any(char::is_control) =>
                {
                    Some(path.to_owned())
                }
                Some(_) => {
                    return Err(Error::coded(
                        "agentSocketPath",
                        "expected an absolute socket path",
                        [],
                    ));
                }
            };
            let host = Host {
                transport,
                agent_socket,
                id,
                label,
                address,
                port: input.port,
                username,
                password: password.filter(|_| ssh),
                key_id: input.key_id.filter(|_| ssh),
                group_id: input.group_id,
                jump_host_id: input.jump_host_id.filter(|_| ssh),
                tags,
                color: input.color.filter(|c| !c.trim().is_empty()),
                agent_access: ssh && input.agent_access,
                forward_agent: input
                    .forward_agent
                    .unwrap_or_else(|| existing.as_ref().is_some_and(|h| h.forward_agent)),
                monitor_off: input
                    .monitor_off
                    .unwrap_or_else(|| existing.as_ref().is_some_and(|h| h.monitor_off)),
                containers_sudo: input
                    .containers_sudo
                    .unwrap_or_else(|| existing.as_ref().is_some_and(|h| h.containers_sudo)),
                shell_integration: input
                    .shell_integration
                    .unwrap_or_else(|| existing.as_ref().is_none_or(|h| h.shell_integration)),
                journal: input
                    .journal
                    .unwrap_or_else(|| existing.as_ref().is_some_and(|h| h.journal)),
                persistent_session: input.persistent_session.unwrap_or_else(|| {
                    existing
                        .as_ref()
                        .map(|h| h.persistent_session)
                        .unwrap_or_default()
                }),
                last_connected_at: existing.as_ref().and_then(|h| h.last_connected_at),
                updated_at: now_ms(),
            };
            let changed_target = existing.as_ref().is_some_and(|old| {
                old.address != host.address
                    || old.port != host.port
                    || old.username != host.username
                    || old.jump_host_id != host.jump_host_id
                    || old.key_id != host.key_id
                    || old.password != host.password
                    || old.agent_socket != host.agent_socket
            });
            if !ssh || host.agent_access || changed_target {
                agent_access::end_grant(data, id, now_ms());
            }
            let mut view = HostView::from(&host);
            view.agent_grant = data.agent_grants.get(&id).cloned();
            upsert(&mut data.hosts, host, |h| h.id);
            Ok(view)
        })
    }

    /// Deletes a host together with its port forwarding rules.
    pub fn delete_host(&self, id: Id) -> Result<()> {
        self.mutate(|data| {
            remove(&mut data.hosts, |h| h.id == id, "host")?;
            agent_access::end_grant(data, id, now_ms());
            data.ai_disabled_hosts.remove(&id);
            data.discovery_hosts.remove(&id);
            let now = now_ms();
            for host in data.hosts.iter_mut().filter(|h| h.jump_host_id == Some(id)) {
                host.jump_host_id = None;
                host.updated_at = now;
            }
            let (gone, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut data.forwards)
                .into_iter()
                .partition(|f| f.host_id == id);
            data.forwards = kept;
            for forward in gone {
                data.tombstones.insert(forward.id, now);
            }
            // Snippets stop running there; their last run still counts it.
            for snippet in data
                .snippets
                .iter_mut()
                .filter(|s| s.host_ids.contains(&id))
            {
                snippet.host_ids.retain(|h| *h != id);
                snippet.updated_at = now;
            }
            data.tombstones.insert(id, now);
            Ok(())
        })
    }

    pub fn set_host_password(&self, id: Id, password: Option<String>) -> Result<()> {
        self.mutate(|data| {
            let host = data
                .hosts
                .iter_mut()
                .find(|h| h.id == id)
                .ok_or(Error::NotFound("host"))?;
            host.password = password;
            host.updated_at = now_ms();
            Ok(())
        })
    }

    pub(crate) fn mark_connected(&self, id: Id) {
        // The owner of the vault keeps this record; a reader has nowhere to
        // put it.
        if self.is_read_only() {
            return;
        }
        let result = self.mutate(|data| {
            if let Some(host) = data.hosts.iter_mut().find(|h| h.id == id) {
                host.last_connected_at = Some(now_ms());
            }
            Ok(())
        });
        if let Err(e) = result {
            log::warn!("could not record connection time: {e}");
        }
    }

    // ---- keys -------------------------------------------------------------

    pub fn key(&self, id: Id) -> Option<SshKey> {
        let data = self.data();
        if self.is_locked() {
            return None;
        }
        data.keys
            .iter()
            .find(|k| k.id == id)
            .cloned()
            .or_else(|| self.team_data(|data| data.keys.iter().find(|k| k.id == id).cloned()))
    }

    /// Imports a private key (OpenSSH, PEM/PKCS#8 or PuTTY). Importing the same
    /// key twice returns the existing entry.
    ///
    /// With [`KeyImport::file`] the vault keeps only where the key is, and
    /// reads it from there each time. The passphrase is checked here and kept
    /// unless [`KeyImport::save_passphrase`] says no; a key locked with one may
    /// come without it, when its public half can be read without: from an
    /// OpenSSH key itself, or from the `.pub` file beside it. Elti then asks
    /// for the passphrase when it signs in with the key.
    pub fn import_key(&self, input: KeyImport) -> Result<KeyView> {
        let text = &input.private_key;
        let passphrase = input.passphrase.filter(|p| !p.is_empty());
        let (public, encrypted) = match decode_secret_key(text, None) {
            // A passphrase given for a key that has none is not kept.
            Ok(private) => (private.public_key().clone(), false),
            Err(e) if !needs_passphrase(text, &e) => {
                return Err(Error::coded(
                    "keyUnreadable",
                    format!("cannot read the key: {e}"),
                    [("reason", e.to_string())],
                ));
            }
            Err(_) => match &passphrase {
                Some(passphrase) => {
                    let private = decode_secret_key(text, Some(passphrase)).map_err(|e| {
                        Error::coded(
                            "keyWrongPassphrase",
                            format!("cannot read the key (wrong passphrase?): {e}"),
                            [("reason", e.to_string())],
                        )
                    })?;
                    (private.public_key().clone(), true)
                }
                None => (locked_public_key(text, input.file.as_deref())?, true),
            },
        };
        let passphrase = passphrase.filter(|_| encrypted && input.save_passphrase);
        let (pem, file) = match input.file {
            Some(file) => (String::new(), Some(file)),
            None => (input.private_key, None),
        };
        self.store_key(
            input.name,
            KeyMaterial {
                enclave_tag: None,
                pem,
                file,
                passphrase,
                encrypted,
            },
            &public,
        )
    }

    /// Saves the passphrase of a key, or with `None` forgets it: Elti then
    /// asks for it when it signs in with the key.
    pub fn set_key_passphrase(&self, id: Id, passphrase: Option<String>) -> Result<()> {
        let passphrase = passphrase.filter(|p| !p.is_empty());
        self.mutate(|data| {
            let key = data
                .keys
                .iter_mut()
                .find(|k| k.id == id)
                .ok_or(Error::NotFound("key"))?;
            if passphrase.is_some() {
                key.encrypted = true;
            }
            key.passphrase = passphrase;
            key.updated_at = now_ms();
            Ok(())
        })
    }

    /// The key `id`, unlocked earlier with a passphrase the vault does not
    /// keep, if the user asked to keep it so ([`Self::keep_unlocked`]).
    pub fn unlocked_key(&self, id: Id) -> Option<Arc<PrivateKey>> {
        if self.is_locked() {
            return None;
        }
        self.unlocked.get(id)
    }

    /// What a sign-in that needs the passphrase of the key `id` does: find
    /// it kept unlocked, ask for it, or wait for the sign-in asking already.
    pub(crate) fn unlocking(&self, id: Id) -> Unlocking<'_> {
        self.unlocked.unlocking(id, !self.is_locked())
    }

    /// Keeps the key `id`, unlocked, in memory until Elti quits, the vault
    /// locks, or the key is deleted. Never written anywhere.
    pub fn keep_unlocked(&self, id: Id, key: Arc<PrivateKey>) {
        if self.is_locked() {
            return;
        }
        self.unlocked.keep(id, key);
    }

    /// Generates a new Ed25519 key pair without a passphrase.
    pub fn generate_key(&self, name: String) -> Result<KeyView> {
        self.new_key(KeyGenerate {
            name,
            kind: KeyKind::Ed25519,
            passphrase: None,
            save_passphrase: true,
        })
    }

    /// Generates a key pair of the given kind. With a passphrase the private
    /// key is kept encrypted with it, the way `ssh-keygen -N` writes it, and
    /// the passphrase is saved beside it unless asked not to.
    pub fn new_key(&self, input: KeyGenerate) -> Result<KeyView> {
        let name = required(&input.name, "key name", "required.keyName")?;
        let passphrase = input.passphrase.filter(|p| !p.is_empty());
        let algorithm = match input.kind {
            KeyKind::SecureEnclave => {
                #[cfg(target_vendor = "apple")]
                {
                    let id = Id::new_v4();
                    let public = crate::enclave::create(id)?;
                    let result = self.store_key(
                        name,
                        KeyMaterial {
                            enclave_tag: Some(id),
                            pem: String::new(),
                            file: None,
                            passphrase: None,
                            encrypted: false,
                        },
                        &public,
                    );
                    if result.is_err() {
                        crate::enclave::delete(id);
                    }
                    return result;
                }
                #[cfg(not(target_vendor = "apple"))]
                return Err(Error::coded(
                    "enclaveUnavailable",
                    "Secure Enclave requires an Apple device",
                    [],
                ));
            }
            KeyKind::Ed25519 => Algorithm::Ed25519,
            KeyKind::Rsa4096 => Algorithm::Rsa { hash: None },
        };
        let failed = |e: russh::keys::ssh_key::Error| {
            Error::coded(
                "keyGenerateFailed",
                format!("cannot create the key: {e}"),
                [("reason", e.to_string())],
            )
        };
        let mut rng = rand::rng();
        let mut private = PrivateKey::random(&mut rng, algorithm).map_err(failed)?;
        private.set_comment(name.as_str());
        let stored = match &passphrase {
            Some(passphrase) => private.encrypt(&mut rng, passphrase).map_err(failed)?,
            None => private.clone(),
        };
        let pem = stored
            .to_openssh(LineEnding::LF)
            .map_err(failed)?
            .to_string();
        let encrypted = passphrase.is_some();
        let saved = passphrase.filter(|_| input.save_passphrase);
        self.store_key(
            name,
            KeyMaterial {
                enclave_tag: None,
                pem,
                file: None,
                passphrase: saved,
                encrypted,
            },
            private.public_key(),
        )
    }

    fn store_key(
        &self,
        name: String,
        material: KeyMaterial,
        public: &PublicKey,
    ) -> Result<KeyView> {
        let fingerprint = public.fingerprint(HashAlg::Sha256).to_string();
        let algorithm = public.algorithm().as_str().to_string();
        let public_key = public
            .to_openssh()
            .map_err(|e| Error::invalid(format!("cannot encode the public key: {e}")))?;
        let name = match name.trim() {
            "" => format!("{algorithm} {}", short_fingerprint(&fingerprint)),
            name => name.to_string(),
        };

        self.mutate(|data| {
            if let Some(existing) = data.keys.iter().find(|k| k.fingerprint == fingerprint) {
                return Ok(KeyView::from(existing));
            }
            let now = now_ms();
            let key = SshKey {
                id: Id::new_v4(),
                name,
                certificate: None,
                enclave_tag: material.enclave_tag,
                private_key: material.pem,
                passphrase: material.passphrase,
                public_key,
                algorithm,
                fingerprint,
                updated_at: now,
                added_at: Some(now),
                encrypted: material.encrypted,
                file: material.file,
            };
            let view = KeyView::from(&key);
            data.keys.push(key);
            Ok(view)
        })
    }

    /// Replace the certificate only after checking it belongs to this key.
    pub fn certify_key(&self, id: Id, text: Option<String>) -> Result<KeyView> {
        self.mutate(|data| {
            let key = data
                .keys
                .iter_mut()
                .find(|key| key.id == id)
                .ok_or(Error::NotFound("key"))?;
            if let Some(text) = &text {
                let invalid = || {
                    Error::coded(
                        "keyCertificate",
                        "expected a matching OpenSSH user certificate",
                        [],
                    )
                };
                if text.len() > 256 * 1024 {
                    return Err(invalid());
                }
                let cert =
                    russh::keys::Certificate::from_openssh(text.trim()).map_err(|_| invalid())?;
                cert.verify_signature().map_err(|_| invalid())?;
                let public = PublicKey::from_openssh(&key.public_key).map_err(|_| invalid())?;
                if !cert.cert_type().is_user() || cert.public_key() != public.key_data() {
                    return Err(invalid());
                }
            }
            key.certificate = text.map(|text| text.trim().to_string());
            key.updated_at = now_ms();
            Ok(KeyView::from(&*key))
        })
    }

    pub fn rename_key(&self, id: Id, name: String) -> Result<KeyView> {
        let name = required(&name, "key name", "required.keyName")?;
        self.mutate(|data| {
            let key = data
                .keys
                .iter_mut()
                .find(|k| k.id == id)
                .ok_or(Error::NotFound("key"))?;
            key.name = name;
            key.updated_at = now_ms();
            Ok(KeyView::from(&*key))
        })
    }

    /// Deletes a key; hosts that used it fall back to their other credentials.
    pub fn delete_key(&self, id: Id) -> Result<()> {
        #[cfg(target_vendor = "apple")]
        let tag = self.key(id).and_then(|key| key.enclave_tag);
        self.mutate(|data| {
            remove(&mut data.keys, |k| k.id == id, "key")?;
            let now = now_ms();
            for host in data.hosts.iter_mut().filter(|h| h.key_id == Some(id)) {
                host.key_id = None;
                host.updated_at = now;
            }
            data.tombstones.insert(id, now);
            Ok(())
        })?;
        #[cfg(target_vendor = "apple")]
        if let Some(tag) = tag {
            crate::enclave::delete(tag);
        }
        self.unlocked.forget(id);
        Ok(())
    }

    // ---- snippets ---------------------------------------------------------

    /// Saves a snippet. Hosts that are not in the vault (any more) are
    /// dropped from its list, and a snippet for chosen hosts needs one left.
    /// Its last run is history, not part of the edit: it stays as it was.
    pub fn save_snippet(&self, input: SnippetInput) -> Result<Snippet> {
        let name = required(&input.name, "snippet name", "required.snippetName")?;
        if input.script.trim().is_empty() {
            return Err(Error::coded("snippetEmpty", "the snippet is empty", []));
        }
        self.mutate(|data| {
            let host_ids = known_hosts(&data.hosts, input.host_ids);
            if input.runs_on == SnippetTarget::ChosenHosts && host_ids.is_empty() {
                return Err(Error::coded(
                    "snippetNoHosts",
                    "choose at least one host for the snippet to run on",
                    [],
                ));
            }
            if let Some(plan) = &input.plan {
                crate::snippets::check_plan(&input.script, plan, input.runs_on, host_ids.len())?;
            }
            let id = input.id.unwrap_or_else(Id::new_v4);
            let previous = data.snippets.iter().find(|s| s.id == id);
            let mut parameter_values = previous
                .map(|s| s.parameter_values.clone())
                .unwrap_or_default();
            parameter_values.retain(|name, _| {
                input
                    .plan
                    .as_ref()
                    .is_some_and(|p| p.parameters.contains_key(name))
            });
            let snippet = Snippet {
                id,
                name,
                script: input.script,
                runs_on: input.runs_on,
                host_ids,
                ask_before_running: input.ask_before_running,
                last_run_at: previous.and_then(|s| s.last_run_at),
                last_run_host_ids: previous
                    .map(|s| s.last_run_host_ids.clone())
                    .unwrap_or_default(),
                plan: input.plan,
                parameter_values,
                recipe_history: previous
                    .map(|s| s.recipe_history.clone())
                    .unwrap_or_default(),
                updated_at: now_ms(),
            };
            upsert(&mut data.snippets, snippet.clone(), |s| s.id);
            Ok(snippet)
        })
    }

    /// Notes that a snippet was just started on these hosts (none for a
    /// local terminal). A run is not an edit, so `updated_at` stays.
    pub fn record_snippet_run(&self, id: Id, host_ids: Vec<Id>) -> Result<Snippet> {
        self.record_snippet_parameters(id, host_ids, None)
    }

    pub fn delete_snippet(&self, id: Id) -> Result<()> {
        self.mutate(|data| {
            remove(&mut data.snippets, |s| s.id == id, "snippet")?;
            data.tombstones.insert(id, now_ms());
            Ok(())
        })
    }

    // ---- port forwarding rules ---------------------------------------------

    pub fn forward(&self, id: Id) -> Option<PortForward> {
        self.data().forwards.iter().find(|f| f.id == id).cloned()
    }

    pub fn save_forward(&self, input: ForwardInput) -> Result<PortForward> {
        if input.bind_port == 0 {
            return Err(Error::coded(
                "listenPortRange",
                "the listening port must be between 1 and 65535",
                [],
            ));
        }
        let needs_destination = input.kind != ForwardKind::Dynamic;
        let kubernetes = if input.kind == ForwardKind::Kubernetes {
            let mut pod = input
                .kubernetes
                .ok_or_else(crate::kubernetes::invalid_target)?;
            pod.container = None;
            pod.validate()?;
            Some(pod)
        } else {
            None
        };
        let dest_host = kubernetes.as_ref().map_or_else(
            || input.dest_host.trim().to_string(),
            |pod| format!("{}/{}", pod.namespace, pod.pod),
        );
        if needs_destination && (dest_host.is_empty() || input.dest_port == 0) {
            return Err(Error::coded(
                "destinationRequired",
                "destination host and port are required",
                [],
            ));
        }
        let bind_address = match input.bind_address.trim() {
            "" => "127.0.0.1".to_string(),
            address => address.to_string(),
        };
        if kubernetes.is_some() {
            crate::kubernetes::validate_bind(&bind_address)?;
        }

        self.mutate(|data| {
            let ssh = kubernetes.is_none();
            if ssh {
                check_ref(Some(input.host_id), &data.hosts, |h| h.id, "host")?;
            }
            let label = match input.label.trim() {
                "" => match input.kind {
                    ForwardKind::Dynamic => format!("SOCKS :{}", input.bind_port),
                    _ => format!(":{} → {}:{}", input.bind_port, dest_host, input.dest_port),
                },
                label => label.to_string(),
            };
            let forward = PortForward {
                id: input.id.unwrap_or_else(Id::new_v4),
                label,
                host_id: if ssh { input.host_id } else { Id::nil() },
                kind: input.kind,
                kubernetes,
                bind_address,
                bind_port: input.bind_port,
                dest_host: if needs_destination {
                    dest_host
                } else {
                    String::new()
                },
                dest_port: if needs_destination {
                    input.dest_port
                } else {
                    0
                },
                start_on_launch: ssh && input.start_on_launch,
                updated_at: now_ms(),
            };
            upsert(&mut data.forwards, forward.clone(), |f| f.id);
            Ok(forward)
        })
    }

    pub fn delete_forward(&self, id: Id) -> Result<()> {
        self.mutate(|data| {
            remove(&mut data.forwards, |f| f.id == id, "port forwarding rule")?;
            data.tombstones.insert(id, now_ms());
            Ok(())
        })
    }

    // ---- known hosts ------------------------------------------------------

    /// Has `watch` called after every change to the known hosts, so that a
    /// list of them on screen can follow at once. Replaces an earlier watch.
    pub fn watch_known_hosts(&self, watch: impl Fn() + Send + Sync + 'static) {
        *self
            .known_hosts_watch
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(std::sync::Arc::new(watch));
    }

    /// Tells the watch, if there is one. Never called with the data held:
    /// the watch may well read the vault.
    fn known_hosts_changed(&self) {
        let watch = self
            .known_hosts_watch
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(watch) = watch {
            watch();
        }
    }

    pub fn known_hosts_for(&self, host: &str, port: u16) -> Vec<KnownHost> {
        self.data()
            .known_hosts
            .iter()
            .filter(|k| k.port == port && k.host.eq_ignore_ascii_case(host))
            .cloned()
            .collect()
    }

    pub(crate) fn add_known_host(
        &self,
        host: &str,
        port: u16,
        algorithm: String,
        fingerprint: String,
        public_key: String,
    ) -> Result<()> {
        self.mutate(|data| {
            let now = now_ms();
            data.known_hosts.push(KnownHost {
                id: Id::new_v4(),
                host: host.to_string(),
                port,
                algorithm,
                fingerprint,
                public_key,
                added_at: now,
                last_checked_at: Some(now),
                matched: 0,
                changed_at: None,
                replaced_at: None,
            });
            Ok(())
        })?;
        self.known_hosts_changed();
        Ok(())
    }

    /// The host showed the saved key `id` again. Noted in memory only: the
    /// connection's own record ([`Self::mark_connected`]) writes it down
    /// moments later, so a connection costs one write, not two.
    pub(crate) fn known_host_matched(&self, id: Id) {
        if self.is_read_only() {
            return;
        }
        let mut data = self.data();
        if self.ensure_unlocked().is_err() {
            return;
        }
        let Some(known) = data.known_hosts.iter_mut().find(|k| k.id == id) else {
            return;
        };
        known.last_checked_at = Some(now_ms());
        known.matched = known.matched.saturating_add(1);
        known.changed_at = None;
        drop(data);
        self.known_hosts_changed();
    }

    /// The host answered with a key other than the saved `id`, of its type.
    pub(crate) fn known_host_changed(&self, id: Id) {
        self.note_known_host(id, |known, now| {
            known.last_checked_at = Some(now);
            known.changed_at = Some(now);
        });
    }

    /// Records a check of a saved key. Only the owner of the vault keeps
    /// these records, and losing one is no reason to stop connecting.
    fn note_known_host(&self, id: Id, note: impl FnOnce(&mut KnownHost, i64)) {
        if self.is_read_only() {
            return;
        }
        let result = self.mutate(|data| {
            let known = data.known_hosts.iter_mut().find(|k| k.id == id);
            Ok(known.map(|known| note(known, now_ms())).is_some())
        });
        match result {
            Ok(true) => self.known_hosts_changed(),
            Ok(false) => {}
            Err(e) => log::warn!("could not record the host key check: {e}"),
        }
    }

    /// Puts the key the host presents now in place of the saved `id`: it is
    /// trusted from now on, and its record starts over.
    pub(crate) fn replace_known_host(
        &self,
        id: Id,
        fingerprint: String,
        public_key: String,
    ) -> Result<()> {
        self.mutate(|data| {
            let known = data
                .known_hosts
                .iter_mut()
                .find(|k| k.id == id)
                .ok_or(Error::NotFound("known host"))?;
            let now = now_ms();
            known.fingerprint = fingerprint;
            known.public_key = public_key;
            known.added_at = now;
            known.last_checked_at = Some(now);
            known.matched = 0;
            known.changed_at = None;
            known.replaced_at = Some(now);
            Ok(())
        })?;
        self.known_hosts_changed();
        Ok(())
    }

    /// Adds keys learnt elsewhere (an OpenSSH `known_hosts` file) in one
    /// write. A key is left out when the vault already has one of its type
    /// for that address and port, whether the same or not: the vault's own
    /// word stands. Returns how many were added.
    pub(crate) fn add_known_hosts(
        &self,
        keys: Vec<crate::known_hosts_import::LearntKey>,
    ) -> Result<usize> {
        if keys.is_empty() {
            return Ok(0);
        }
        self.mutate(|data| {
            let now = now_ms();
            let mut added = 0;
            for key in keys {
                let taken = data.known_hosts.iter().any(|k| {
                    k.port == key.port
                        && k.algorithm == key.algorithm
                        && k.host.eq_ignore_ascii_case(&key.host)
                });
                if taken {
                    continue;
                }
                data.known_hosts.push(KnownHost {
                    id: Id::new_v4(),
                    host: key.host,
                    port: key.port,
                    algorithm: key.algorithm,
                    fingerprint: key.fingerprint,
                    public_key: key.public_key,
                    added_at: now,
                    // Trusted here, never checked by a connection yet.
                    last_checked_at: None,
                    matched: 0,
                    changed_at: None,
                    replaced_at: None,
                });
                added += 1;
            }
            Ok(added)
        })
        .inspect(|&added| {
            if added > 0 {
                self.known_hosts_changed();
            }
        })
    }

    pub fn delete_known_host(&self, id: Id) -> Result<()> {
        self.mutate(|data| remove(&mut data.known_hosts, |k| k.id == id, "known host"))?;
        self.known_hosts_changed();
        Ok(())
    }
}

/// What a locked (or erased) vault keeps of its data: the unlock password,
/// which it needs to be unlocked.
/// A private key as the vault is to keep it.
struct KeyMaterial {
    enclave_tag: Option<Id>,
    /// The key itself, as it was given; empty when it stays in `file`.
    pem: String,
    file: Option<String>,
    /// Saved to sign in without asking.
    passphrase: Option<String>,
    /// Whether the key needs a passphrase, saved or not.
    encrypted: bool,
}

impl SshKey {
    /// The private key as text: kept in the vault, or read from its file now.
    pub fn private_text(&self) -> Result<String> {
        if self.enclave_tag.is_some() {
            return Err(Error::coded(
                "enclaveNonExportable",
                "Secure Enclave keys cannot be exported",
                [],
            ));
        }
        let Some(file) = &self.file else {
            return Ok(self.private_key.clone());
        };
        std::fs::read_to_string(file).map_err(|e| {
            let error = Error::from(e);
            Error::coded(
                "keyFileUnreadable",
                format!("cannot read the key {} from {file}: {error}", self.name),
                [("name", self.name.clone()), ("path", file.clone())],
            )
            .because(&error)
        })
    }

    /// Checks that the key read from the file is the one the vault knows:
    /// the file may have been replaced with another key since it was added.
    pub fn check_private(&self, private: &PrivateKey) -> Result<()> {
        let fingerprint = private
            .public_key()
            .fingerprint(HashAlg::Sha256)
            .to_string();
        if fingerprint == self.fingerprint {
            return Ok(());
        }
        let path = self.file.clone().unwrap_or_default();
        Err(Error::coded(
            "keyFileChanged",
            format!(
                "{path} holds another key than the one added as {}: import it again",
                self.name
            ),
            [("name", self.name.clone()), ("path", path)],
        ))
    }
}

/// Whether a key failed to read because it is locked with a passphrase.
/// PKCS#8 and PuTTY keys say so in their own ways.
pub(crate) fn needs_passphrase(text: &str, error: &russh::keys::Error) -> bool {
    matches!(error, russh::keys::Error::KeyIsEncrypted)
        || text.contains("-----BEGIN ENCRYPTED PRIVATE KEY-----")
        || (text.trim_start().starts_with("PuTTY-User-Key-File-")
            && text.lines().any(|line| {
                line.strip_prefix("Encryption:")
                    .is_some_and(|how| how.trim() != "none")
            }))
}

/// The public half of a key locked with a passphrase, read without it: an
/// OpenSSH key carries it in the clear; for other formats, the `.pub` file
/// beside the key file has it.
fn locked_public_key(text: &str, file: Option<&str>) -> Result<PublicKey> {
    if let Ok(private) = PrivateKey::from_openssh(text) {
        return Ok(private.public_key().clone());
    }
    let beside = file.and_then(|file| std::fs::read_to_string(format!("{file}.pub")).ok());
    if let Some(public) = beside.and_then(|text| PublicKey::from_openssh(text.trim()).ok()) {
        return Ok(public);
    }
    Err(Error::coded(
        "keyEncrypted",
        "this key is encrypted: enter its passphrase",
        [],
    ))
}

fn forget(data: VaultData) -> VaultData {
    VaultData {
        unlock_password: data.unlock_password,
        ..VaultData::default()
    }
}

fn read_data(file: &Path, key: &MasterKey) -> Result<VaultData> {
    let plain = crypto::open(key, &std::fs::read(file)?)?;
    let data: VaultData = serde_json::from_slice(&plain)?;
    if data.version > VAULT_VERSION {
        return Err(Error::coded(
            "vaultNewer",
            format!(
                "vault: vault version {} is newer than this app supports",
                data.version
            ),
            [("version", data.version.to_string())],
        ));
    }
    Ok(data)
}

/// `code` names the message the app translates.
fn required(value: &str, what: &str, code: &'static str) -> Result<String> {
    match value.trim() {
        "" => Err(Error::coded(code, format!("{what} is required"), [])),
        value => Ok(value.to_string()),
    }
}

fn upsert<T>(items: &mut Vec<T>, item: T, id: impl Fn(&T) -> Id) {
    match items.iter_mut().find(|existing| id(existing) == id(&item)) {
        Some(slot) => *slot = item,
        None => items.push(item),
    }
}

fn remove<T>(items: &mut Vec<T>, matches: impl Fn(&T) -> bool, what: &'static str) -> Result<()> {
    let before = items.len();
    items.retain(|item| !matches(item));
    if items.len() == before {
        return Err(Error::NotFound(what));
    }
    Ok(())
}

/// The ids of hosts that are in the vault, each once, in the order given.
fn known_hosts(hosts: &[Host], ids: Vec<Id>) -> Vec<Id> {
    let mut kept: Vec<Id> = Vec::with_capacity(ids.len());
    for id in ids {
        if !kept.contains(&id) && hosts.iter().any(|h| h.id == id) {
            kept.push(id);
        }
    }
    kept
}

fn check_ref<T>(
    reference: Option<Id>,
    items: &[T],
    id: impl Fn(&T) -> Id,
    what: &'static str,
) -> Result<()> {
    match reference {
        Some(wanted) if !items.iter().any(|item| id(item) == wanted) => Err(Error::NotFound(what)),
        _ => Ok(()),
    }
}

fn short_fingerprint(fingerprint: &str) -> &str {
    let body = fingerprint.strip_prefix("SHA256:").unwrap_or(fingerprint);
    &body[..body.len().min(8)]
}

/// Writes a file atomically (temp file + rename), readable by the owner only.
pub(crate) fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;

    let tmp = path.with_extension("tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::keystore::MemoryKeyStore;
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sshterm-test-{}", Id::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn host_input(label: &str) -> HostInput {
        HostInput {
            id: None,
            label: label.into(),
            address: "example.org".into(),
            port: 22,
            username: "root".into(),
            password: SecretChange::Set("hunter2".into()),
            key_id: None,
            group_id: None,
            jump_host_id: None,
            tags: vec![" prod ".into(), "".into()],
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
        }
    }

    #[test]
    fn agent_selection_survives_other_editors_and_can_be_cleared() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let mut input = host_input("host");
        input.agent_socket = Some("relative.sock".into());
        assert_eq!(
            vault.save_host(input.clone()).unwrap_err().describe().code,
            "agentSocketPath"
        );
        input.agent_socket = Some("/tmp/provider.sock".into());
        let saved = vault.save_host(input.clone()).unwrap();
        input.id = Some(saved.id);
        input.agent_socket = None;
        assert_eq!(
            vault.save_host(input.clone()).unwrap().agent_socket,
            saved.agent_socket
        );
        input.agent_socket = Some(String::new());
        assert!(vault.save_host(input).unwrap().agent_socket.is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn persists_and_hides_secrets() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let id = {
            let vault = Vault::open(&dir, &keystore).unwrap();
            let view = vault.save_host(host_input("web")).unwrap();
            assert!(view.has_password);
            assert_eq!(view.tags, vec!["prod"]);
            view.id
        };

        let on_disk = std::fs::read(dir.join(VAULT_FILE)).unwrap();
        assert!(
            !on_disk.windows(7).any(|w| w == b"hunter2"),
            "password leaked to disk"
        );

        let vault = Vault::open(&dir, &keystore).unwrap();
        assert_eq!(vault.host(id).unwrap().password.as_deref(), Some("hunter2"));
        let json = serde_json::to_string(&vault.snapshot()).unwrap();
        assert!(
            !json.contains("hunter2"),
            "password leaked to the UI snapshot"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_known_host_keeps_a_record_of_its_checks() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let vault = Vault::open(&dir, &keystore).unwrap();
        vault
            .add_known_host(
                "10.0.4.21",
                22,
                "ssh-ed25519".into(),
                "SHA256:a".into(),
                "pub-a".into(),
            )
            .unwrap();
        let known = vault.known_hosts_for("10.0.4.21", 22).remove(0);
        assert_eq!(known.last_checked_at, Some(known.added_at));
        assert_eq!(
            (known.matched, known.changed_at, known.replaced_at),
            (0, None, None)
        );

        vault.known_host_matched(known.id);
        vault.known_host_matched(known.id);
        vault.known_host_changed(known.id);
        let changed = vault.known_hosts_for("10.0.4.21", 22).remove(0);
        assert_eq!(changed.matched, 2);
        assert!(changed.changed_at.is_some());
        assert_eq!(changed.last_checked_at, changed.changed_at);
        assert_eq!(
            changed.fingerprint, "SHA256:a",
            "a change alone keeps the saved key"
        );

        // The saved key showing up again means the host is back to it.
        vault.known_host_matched(known.id);
        let back = vault.known_hosts_for("10.0.4.21", 22).remove(0);
        assert_eq!((back.matched, back.changed_at), (3, None));
        // A match is written down with the connection's own record.
        vault.mark_connected(Id::new_v4());
        drop(vault);
        let vault = Vault::open(&dir, &keystore).unwrap();
        let reopened = vault.known_hosts_for("10.0.4.21", 22).remove(0);
        assert_eq!((reopened.matched, reopened.changed_at), (3, None));

        vault.known_host_changed(known.id);
        vault
            .replace_known_host(known.id, "SHA256:b".into(), "pub-b".into())
            .unwrap();
        let replaced = vault.known_hosts_for("10.0.4.21", 22).remove(0);
        assert_eq!(replaced.id, known.id);
        assert_eq!(
            (replaced.fingerprint.as_str(), replaced.public_key.as_str()),
            ("SHA256:b", "pub-b")
        );
        assert_eq!((replaced.matched, replaced.changed_at), (0, None));
        assert_eq!(replaced.replaced_at, Some(replaced.added_at));
        assert!(matches!(
            vault.replace_known_host(Id::new_v4(), "SHA256:c".into(), String::new()),
            Err(Error::NotFound("known host"))
        ));

        // Entries saved before the record existed read as never checked.
        let old: KnownHost = serde_json::from_str(
            r#"{"id":"6f1c2a54-9d7e-4a43-8a3b-2a1f0e9c7d11","host":"h","port":22,"algorithm":"ssh-ed25519",
                "fingerprint":"SHA256:x","publicKey":"","addedAt":5}"#,
        )
        .unwrap();
        assert_eq!(
            (old.last_checked_at, old.matched, old.changed_at),
            (None, 0, None)
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn every_change_to_the_known_hosts_is_told_to_the_watch() {
        use std::sync::{Arc, Weak};
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let vault = Arc::new(Vault::open(&dir, &keystore).unwrap());
        // The watch reads the vault, as the app's does: no lock is held.
        let seen = Arc::new(Mutex::new(Vec::<usize>::new()));
        let (reader, record) = (Arc::downgrade(&vault), seen.clone());
        vault.watch_known_hosts(move || {
            let vault: Weak<Vault> = reader.clone();
            let count = vault
                .upgrade()
                .map_or(0, |v| v.snapshot().known_hosts.len());
            record.lock().unwrap().push(count);
        });
        let calls = || seen.lock().unwrap().len();

        vault
            .add_known_host("h", 22, "ssh-ed25519".into(), "SHA256:a".into(), "a".into())
            .unwrap();
        assert_eq!(calls(), 1, "a key trusted");
        let id = vault.known_hosts_for("h", 22)[0].id;
        vault.known_host_matched(id);
        assert_eq!(calls(), 2, "a key checked");
        vault.known_host_changed(id);
        assert_eq!(calls(), 3, "a key found changed");
        vault
            .replace_known_host(id, "SHA256:b".into(), "b".into())
            .unwrap();
        assert_eq!(calls(), 4, "a key replaced");

        let learnt = |host: &str| crate::known_hosts_import::LearntKey {
            host: host.into(),
            port: 22,
            algorithm: "ssh-ed25519".into(),
            fingerprint: "SHA256:c".into(),
            public_key: "c".into(),
        };
        assert_eq!(vault.add_known_hosts(vec![learnt("h")]).unwrap(), 0);
        assert_eq!(calls(), 4, "an import that adds nothing changes nothing");
        assert_eq!(vault.add_known_hosts(vec![learnt("g")]).unwrap(), 1);
        assert_eq!(calls(), 5, "keys imported");
        vault.delete_known_host(id).unwrap();
        assert_eq!(calls(), 6, "a key forgotten");
        assert_eq!(*seen.lock().unwrap(), vec![1, 1, 1, 1, 2, 1]);

        // Nothing that fails, or finds nothing to change, is told.
        vault.known_host_matched(id);
        vault.known_host_changed(id);
        assert!(vault.delete_known_host(id).is_err());
        assert!(
            vault
                .replace_known_host(id, "SHA256:d".into(), String::new())
                .is_err()
        );
        assert_eq!(calls(), 6);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_rule_starts_with_the_app_only_when_asked() {
        // Rules saved before the choice existed do not start on their own.
        let old: PortForward = serde_json::from_str(
            r#"{"id":"6f1c2a54-9d7e-4a43-8a3b-2a1f0e9c7d11","label":"db","hostId":"0b6a2f1e-3c4d-4e5f-8a9b-1c2d3e4f5a6b",
                "kind":"local","bindAddress":"127.0.0.1","bindPort":5432,"destHost":"127.0.0.1","destPort":5432,"updatedAt":1}"#,
        )
        .unwrap();
        assert!(!old.start_on_launch);

        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let id = {
            let vault = Vault::open(&dir, &keystore).unwrap();
            let host = vault.save_host(host_input("db")).unwrap();
            vault
                .save_forward(ForwardInput {
                    id: None,
                    label: String::new(),
                    host_id: host.id,
                    kind: ForwardKind::Dynamic,
                    kubernetes: None,
                    bind_address: String::new(),
                    bind_port: 1080,
                    dest_host: String::new(),
                    dest_port: 0,
                    start_on_launch: true,
                })
                .unwrap()
                .id
        };
        let vault = Vault::open(&dir, &keystore).unwrap();
        assert!(vault.forward(id).unwrap().start_on_launch);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn read_only_vault_writes_nothing_and_follows_its_owner() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();

        // Nothing to read yet: it must not create a vault or a key.
        let absent = dir.join("absent");
        assert!(Vault::open_read_only(&absent, &keystore).is_err());
        assert!(!absent.exists());
        assert!(keystore.load().unwrap().is_none());

        let owner = Vault::open(&dir, &keystore).unwrap();
        let mut input = host_input("web");
        input.agent_access = true;
        let web = owner.save_host(input).unwrap();
        assert!(web.agent_access);

        // A vault without its key is refused, and no key is made up for it.
        let stranger = MemoryKeyStore::default();
        assert!(Vault::open_read_only(&dir, &stranger).is_err());
        assert!(stranger.load().unwrap().is_none());

        let reader = Vault::open_read_only(&dir, &keystore).unwrap();
        assert!(reader.host(web.id).unwrap().agent_access);
        assert!(matches!(
            reader.save_host(host_input("db")),
            Err(Error::ReadOnly)
        ));
        assert!(matches!(reader.delete_host(web.id), Err(Error::ReadOnly)));
        let before = std::fs::read(dir.join(VAULT_FILE)).unwrap();
        reader.mark_connected(web.id);
        assert_eq!(std::fs::read(dir.join(VAULT_FILE)).unwrap(), before);

        assert!(!reader.refresh().unwrap());
        let db = owner.save_host(host_input("db")).unwrap();
        assert!(reader.host(db.id).is_none());
        assert!(reader.refresh().unwrap());
        assert!(reader.host(db.id).is_some());
        assert!(!reader.host(db.id).unwrap().agent_access);
        assert!(!reader.refresh().unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_vault_without_its_key() {
        let dir = temp_dir();
        Vault::open(&dir, &MemoryKeyStore::default())
            .unwrap()
            .save_host(host_input("web"))
            .unwrap();
        assert!(Vault::open(&dir, &MemoryKeyStore::default()).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn code_of(error: Error) -> String {
        error.describe().code
    }

    #[test]
    fn makes_an_rsa_4096_key_locked_with_a_saved_passphrase() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let before = now_ms();
        let view = Vault::open(&dir, &keystore)
            .unwrap()
            .new_key(KeyGenerate {
                name: " deploy-2026 ".into(),
                kind: KeyKind::Rsa4096,
                passphrase: Some("correct horse".into()),
                save_passphrase: true,
            })
            .unwrap();
        assert_eq!(view.name, "deploy-2026");
        assert_eq!(view.algorithm, "ssh-rsa");
        assert_eq!(view.bits, Some(4096));
        assert!(view.public_key.starts_with("ssh-rsa "));
        assert!(view.public_key.ends_with(" deploy-2026"));
        assert!(view.encrypted && view.has_passphrase);
        assert!(view.added_at.is_some_and(|at| at >= before));

        // Reopened, the private key is the encrypted one and opens with the
        // saved passphrase only.
        let vault = Vault::open(&dir, &keystore).unwrap();
        let key = vault.key(view.id).unwrap();
        assert_eq!(key.passphrase.as_deref(), Some("correct horse"));
        assert!(matches!(
            decode_secret_key(&key.private_key, None),
            Err(russh::keys::Error::KeyIsEncrypted)
        ));
        assert!(decode_secret_key(&key.private_key, Some("wrong")).is_err());
        let private = decode_secret_key(&key.private_key, Some("correct horse")).unwrap();
        assert_eq!(
            private
                .public_key()
                .fingerprint(HashAlg::Sha256)
                .to_string(),
            view.fingerprint
        );
        let snapshot = serde_json::to_string(&vault.snapshot()).unwrap();
        assert!(!snapshot.contains("correct horse"));
        assert!(!snapshot.contains("PRIVATE KEY"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_passphrase_can_stay_unsaved_and_an_empty_one_is_none() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let locked = vault
            .new_key(KeyGenerate {
                name: "laptop".into(),
                kind: KeyKind::Ed25519,
                passphrase: Some("only in my head".into()),
                save_passphrase: false,
            })
            .unwrap();
        assert_eq!(locked.algorithm, "ssh-ed25519");
        assert_eq!(locked.bits, None);
        assert!(locked.encrypted && !locked.has_passphrase);
        let key = vault.key(locked.id).unwrap();
        assert_eq!(key.passphrase, None);
        assert!(decode_secret_key(&key.private_key, Some("only in my head")).is_ok());

        let open = vault
            .new_key(KeyGenerate {
                name: "ci".into(),
                kind: KeyKind::Ed25519,
                passphrase: Some(String::new()),
                save_passphrase: true,
            })
            .unwrap();
        assert!(!open.encrypted && !open.has_passphrase);
        assert!(decode_secret_key(&vault.key(open.id).unwrap().private_key, None).is_ok());
        assert_ne!(open.fingerprint, locked.fingerprint);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_key_needs_a_name() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let refused = vault
            .new_key(KeyGenerate {
                name: "   ".into(),
                kind: KeyKind::Ed25519,
                passphrase: None,
                save_passphrase: true,
            })
            .unwrap_err();
        assert_eq!(code_of(refused), "required.keyName");
        assert!(vault.snapshot().keys.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_form_sends_what_it_has() {
        let input: KeyGenerate = serde_json::from_str(r#"{"name":"web"}"#).unwrap();
        assert_eq!(input.kind, KeyKind::Ed25519);
        assert!(input.save_passphrase && input.passphrase.is_none());
        let input: KeyGenerate = serde_json::from_str(
            r#"{"name":"old","kind":"rsa4096","passphrase":"x","savePassphrase":false}"#,
        )
        .unwrap();
        assert_eq!(input.kind, KeyKind::Rsa4096);
        assert!(!input.save_passphrase);
    }

    #[test]
    fn keys_saved_before_dates_were_kept_still_open() {
        let old: SshKey = serde_json::from_str(
            r#"{"id":"6f1c2a54-9d7e-4a43-8a3b-2a1f0e9c7d11","name":"old","privateKey":"-","passphrase":"p",
                "publicKey":"ssh-ed25519 AAAA","algorithm":"ssh-ed25519","fingerprint":"SHA256:x","updatedAt":5}"#,
        )
        .unwrap();
        let view = KeyView::from(&old);
        assert_eq!(view.added_at, None);
        assert!(view.encrypted, "a saved passphrase means an encrypted key");
        assert_eq!(view.bits, None);
    }

    #[test]
    fn importing_keeps_a_passphrase_only_for_a_key_that_has_one() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let plain = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let view = vault
            .import_key(KeyImport {
                name: "plain".into(),
                private_key: plain.to_openssh(LineEnding::LF).unwrap().to_string(),
                passphrase: Some("not needed".into()),
                save_passphrase: true,
                file: None,
            })
            .unwrap();
        assert!(!view.encrypted && !view.has_passphrase);
        assert!(view.added_at.is_some());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn editing_keeps_password_and_deleting_cleans_references() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let jump = vault.save_host(host_input("jump")).unwrap();
        let key = vault.generate_key("laptop".into()).unwrap();
        assert!(key.public_key.starts_with("ssh-ed25519 "));

        let mut input = host_input("db");
        input.jump_host_id = Some(jump.id);
        input.key_id = Some(key.id);
        let db = vault.save_host(input).unwrap();

        let mut edit = host_input("db-renamed");
        edit.id = Some(db.id);
        edit.password = SecretChange::Keep;
        edit.jump_host_id = Some(jump.id);
        edit.key_id = Some(key.id);
        vault.save_host(edit).unwrap();
        assert_eq!(
            vault.host(db.id).unwrap().password.as_deref(),
            Some("hunter2")
        );

        vault
            .save_forward(ForwardInput {
                id: None,
                label: String::new(),
                host_id: jump.id,
                kind: ForwardKind::Local,
                kubernetes: None,
                bind_address: String::new(),
                bind_port: 8080,
                dest_host: "localhost".into(),
                dest_port: 80,
                start_on_launch: false,
            })
            .unwrap();

        vault.delete_key(key.id).unwrap();
        vault.delete_host(jump.id).unwrap();
        let db = vault.host(db.id).unwrap();
        assert_eq!((db.key_id, db.jump_host_id), (None, None));
        assert!(vault.snapshot().forwards.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn timed_agent_grants_are_scoped_persisted_and_audited() {
        use crate::agent_access::Action;

        let dir = temp_dir();
        let keys = MemoryKeyStore::default();
        let vault = Vault::open(&dir, &keys).unwrap();
        let host = vault.save_host(host_input("timed")).unwrap();
        let other = vault.save_host(host_input("other")).unwrap();
        assert!(vault.grant_agent_access(host.id, 0, None).is_err());
        assert!(vault.grant_agent_access(host.id, 1441, None).is_err());
        let grant = vault
            .grant_agent_access(host.id, 1, None)
            .unwrap()
            .grant
            .unwrap();
        assert!(grant.valid_at(grant.issued_at));
        assert!(!grant.valid_at(grant.issued_at - 1));
        assert!(!grant.valid_at(grant.expires_at));
        assert!(vault.agent_access(other.id).unwrap().grant.is_none());

        let mut edit = host_input("timed");
        edit.id = Some(host.id);
        edit.persistent_session = Some(PersistentSession::Tmux);
        let saved = vault.save_host(edit).unwrap();
        assert_eq!(saved.persistent_session, PersistentSession::Tmux);
        assert_eq!(saved.agent_grant.unwrap().id, grant.id);
        drop(vault);

        let vault = Vault::open(&dir, &keys).unwrap();
        assert_eq!(
            vault.agent_access(host.id).unwrap().grant.unwrap().id,
            grant.id
        );
        assert!(!vault.host(host.id).unwrap().agent_access);
        vault
            .mutate(|data| {
                let saved = data.agent_grants.get_mut(&host.id).unwrap();
                saved.expires_at = now_ms() - 1;
                Ok(())
            })
            .unwrap();
        let expired = vault.agent_access(host.id).unwrap();
        assert!(expired.grant.is_none());
        assert_eq!(expired.events[0].action, Action::Expired);
        let next = vault
            .grant_agent_access(host.id, 1, Some(dir.clone()))
            .unwrap();
        assert_eq!(next.events[0].action, Action::Granted);
        assert_eq!(next.events[1].action, Action::Expired);
        let revoked = vault.revoke_agent_access(host.id).unwrap();
        assert!(revoked.grant.is_none());
        assert_eq!(revoked.events[0].action, Action::Revoked);
        assert_eq!(
            vault.revoke_agent_access(host.id).unwrap().events.len(),
            revoked.events.len()
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn assistant_key_and_host_choice_survive_reopening_the_vault() {
        use crate::ai::{Action, ConfigInput, Provider};

        let dir = temp_dir();
        let keys = MemoryKeyStore::default();
        let vault = Vault::open(&dir, &keys).unwrap();
        let host = vault.save_host(host_input("private")).unwrap();
        let config = |provider, key| ConfigInput {
            provider,
            key,
            model: String::new(),
            endpoint: String::new(),
            clear_key: false,
        };
        let view = vault
            .save_ai_config(config(Provider::Openai, Some("provider-secret".into())))
            .unwrap();
        assert!(view.has_key);
        assert!(
            !serde_json::to_string(&view)
                .unwrap()
                .contains("provider-secret")
        );
        let preview = vault
            .ai_prompt(
                Some(host.id),
                Action::Explain,
                "SSH said hunter2 and provider-secret",
            )
            .unwrap();
        assert!(preview.ends_with("SSH said [redacted] and [redacted]"));
        vault.set_host_ai(host.id, false).unwrap();
        drop(vault);

        let vault = Vault::open(&dir, &keys).unwrap();
        assert_eq!(vault.ai_config().unwrap().key(), Some("provider-secret"));
        assert!(!vault.ai_allowed(Some(host.id)).unwrap());
        assert!(
            vault
                .ai_prompt(Some(host.id), Action::Explain, "error")
                .is_err()
        );
        assert!(vault.ai_allowed(None).unwrap());
        assert!(
            !vault
                .save_ai_config(config(Provider::Anthropic, None))
                .unwrap()
                .has_key
        );
        vault.set_host_ai(host.id, true).unwrap();
        assert!(vault.ai_allowed(Some(host.id)).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn groups_keep_the_order_they_were_made_in() {
        // The host list and the sidebar show groups in this order (not by name).
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let names = |vault: &Vault| -> Vec<String> {
            vault
                .snapshot()
                .groups
                .into_iter()
                .map(|g| g.name)
                .collect()
        };
        let group = |name: &str, id: Option<Id>| GroupInput {
            id,
            name: name.into(),
        };
        {
            let vault = Vault::open(&dir, &keystore).unwrap();
            vault.save_group(group("Production", None)).unwrap();
            let staging = vault.save_group(group("Staging", None)).unwrap();
            vault.save_group(group("Home lab", None)).unwrap();
            // A rename keeps the group where it was.
            vault
                .save_group(group("Acceptance", Some(staging.id)))
                .unwrap();
            assert_eq!(names(&vault), ["Production", "Acceptance", "Home lab"]);
        }
        // So does writing the vault out and reading it back.
        let vault = Vault::open(&dir, &keystore).unwrap();
        assert_eq!(names(&vault), ["Production", "Acceptance", "Home lab"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hosts_keep_the_order_they_were_made_in() {
        // The host list shows hosts in this order inside each group (not by name).
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let labels = |vault: &Vault| -> Vec<String> {
            vault
                .snapshot()
                .hosts
                .into_iter()
                .map(|h| h.label)
                .collect()
        };
        {
            let vault = Vault::open(&dir, &keystore).unwrap();
            vault.save_host(host_input("nas")).unwrap();
            let pi = vault.save_host(host_input("pi-hole")).unwrap();
            vault.save_host(host_input("backup")).unwrap();
            // An edit, even of the label, leaves the host where it was.
            vault
                .save_host(HostInput {
                    id: Some(pi.id),
                    password: SecretChange::Keep,
                    ..host_input("dns")
                })
                .unwrap();
            assert_eq!(labels(&vault), ["nas", "dns", "backup"]);
        }
        let vault = Vault::open(&dir, &keystore).unwrap();
        assert_eq!(labels(&vault), ["nas", "dns", "backup"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_locked_vault_forgets_refuses_changes_and_stays_locked_across_a_restart() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let vault = Vault::open(&dir, &keystore).unwrap();
        assert_eq!(vault.lock_status().how, LockEvent::Opened);
        let web = vault.save_host(host_input("web")).unwrap();
        let on_disk = std::fs::read(dir.join(VAULT_FILE)).unwrap();

        let locked = vault.lock(LockEvent::Idle).unwrap();
        assert!(locked.locked && vault.is_locked());
        assert_eq!(locked.how, LockEvent::Idle);
        // Locking again changes nothing, not even the time.
        assert_eq!(vault.lock(LockEvent::Manual).unwrap(), locked);
        assert!(vault.snapshot().hosts.is_empty());
        assert!(vault.host(web.id).is_none());
        assert!(matches!(vault.ensure_unlocked(), Err(Error::Locked)));
        assert!(matches!(
            vault.save_host(host_input("db")),
            Err(Error::Locked)
        ));
        assert!(matches!(vault.erase(), Err(Error::Locked)));
        vault.mark_connected(web.id);
        assert_eq!(
            std::fs::read(dir.join(VAULT_FILE)).unwrap(),
            on_disk,
            "nothing is written"
        );
        assert!(dir.join(LOCK_MARKER).exists());

        // Quit and started again: still locked, for the same reason.
        drop(vault);
        let vault = Vault::open(&dir, &keystore).unwrap();
        assert_eq!(vault.lock_status(), locked);
        assert!(vault.snapshot().hosts.is_empty());

        let unlocked = vault.unlock(LockEvent::TouchId).unwrap();
        assert!(!unlocked.locked);
        assert_eq!(unlocked.how, LockEvent::TouchId);
        assert_eq!(
            vault.host(web.id).unwrap().password.as_deref(),
            Some("hunter2")
        );
        assert!(!dir.join(LOCK_MARKER).exists());
        assert_eq!(vault.unlock(LockEvent::Password).unwrap(), unlocked);
        vault.save_host(host_input("db")).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_reader_refuses_while_the_owner_keeps_the_vault_locked() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let owner = Vault::open(&dir, &keystore).unwrap();
        let web = owner.save_host(host_input("web")).unwrap();
        let reader = Vault::open_read_only(&dir, &keystore).unwrap();
        assert!(reader.host(web.id).is_some());
        assert!(matches!(
            reader.lock(LockEvent::Manual),
            Err(Error::ReadOnly)
        ));

        owner.lock(LockEvent::Sleep).unwrap();
        assert!(matches!(reader.refresh(), Err(Error::Locked)));
        assert!(reader.host(web.id).is_none(), "the reader forgets too");
        assert_eq!(reader.lock_status().how, LockEvent::Sleep);
        assert!(matches!(reader.refresh(), Err(Error::Locked)));

        // One that starts while the vault is locked opens, and refuses.
        let late = Vault::open_read_only(&dir, &keystore).unwrap();
        assert!(late.is_locked());
        assert!(late.snapshot().hosts.is_empty());
        assert!(matches!(late.refresh(), Err(Error::Locked)));

        owner.unlock(LockEvent::Password).unwrap();
        assert!(reader.refresh().unwrap());
        assert!(reader.host(web.id).is_some());
        assert!(late.refresh().unwrap());
        assert!(late.host(web.id).is_some());
        assert!(!late.refresh().unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_unlock_password_opens_the_vault_and_nothing_else_does() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let vault = Vault::open(&dir, &keystore).unwrap();
        let web = vault.save_host(host_input("web")).unwrap();
        vault.lock(LockEvent::Manual).unwrap();
        let code = |result: Result<LockStatus>| result.unwrap_err().describe().code;
        assert_eq!(
            code(vault.unlock_with_password("anything")),
            "unlockPasswordNotSet"
        );
        vault.unlock(LockEvent::Password).unwrap();

        assert_eq!(
            vault
                .set_unlock_password(Some("short"))
                .unwrap_err()
                .describe()
                .code,
            "unlockPasswordShort"
        );
        vault.set_unlock_password(Some("correct horse")).unwrap();
        assert!(vault.has_unlock_password());
        let on_disk = std::fs::read(dir.join(VAULT_FILE)).unwrap();
        assert!(!on_disk.windows(7).any(|w| w == b"correct"));

        vault.lock(LockEvent::Manual).unwrap();
        assert!(vault.has_unlock_password(), "known while locked");
        assert_eq!(
            code(vault.unlock_with_password("wrong horse")),
            "unlockPasswordWrong"
        );
        assert!(vault.is_locked());
        // Locked across a restart, the password still opens it.
        drop(vault);
        let vault = Vault::open(&dir, &keystore).unwrap();
        assert_eq!(
            vault.unlock_with_password("correct horse").unwrap().how,
            LockEvent::Password
        );
        assert!(vault.host(web.id).is_some());

        // Erasing keeps the password; removing it is a change of its own.
        vault.erase().unwrap();
        assert!(vault.snapshot().hosts.is_empty());
        assert!(vault.has_unlock_password());
        vault.set_unlock_password(None).unwrap();
        assert!(!vault.has_unlock_password());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn erasing_empties_the_vault_on_disk() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        {
            let vault = Vault::open(&dir, &keystore).unwrap();
            let web = vault.save_host(host_input("web")).unwrap();
            vault.generate_key("laptop".into()).unwrap();
            vault.delete_host(web.id).unwrap();
            vault.save_host(host_input("db")).unwrap();
            vault.erase().unwrap();
        }
        let vault = Vault::open(&dir, &keystore).unwrap();
        let snapshot = vault.snapshot();
        assert!(snapshot.hosts.is_empty() && snapshot.keys.is_empty());
        assert!(vault.data().tombstones.is_empty());
        // The vault still works after.
        vault.save_host(host_input("new")).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn snippet_input(name: &str) -> SnippetInput {
        SnippetInput {
            plan: None,
            id: None,
            name: name.into(),
            script: "df -h /".into(),
            runs_on: SnippetTarget::CurrentTerminal,
            host_ids: vec![],
            ask_before_running: false,
        }
    }

    #[test]
    fn reads_snippets_saved_before_runs_on_and_last_run() {
        let old = r#"{"id":"6f1c2a4e-8a51-4d6b-9a0e-3a1f0b7c9d21","name":"Disk usage","script":"df -h /","updatedAt":17}"#;
        let snippet: Snippet = serde_json::from_str(old).unwrap();
        assert_eq!(snippet.runs_on, SnippetTarget::CurrentTerminal);
        assert!(snippet.host_ids.is_empty());
        assert!(!snippet.ask_before_running);
        assert_eq!(snippet.last_run_at, None);
        assert!(snippet.last_run_host_ids.is_empty());
        assert_eq!(snippet.updated_at, 17);

        // And the same through a whole vault file of that time.
        let data: VaultData =
            serde_json::from_str(&format!(r#"{{"version":1,"snippets":[{old}]}}"#)).unwrap();
        assert_eq!(data.snippets.len(), 1);
        assert_eq!(data.snippets[0].name, "Disk usage");

        // The new fields go out in the UI's spelling.
        let json = serde_json::to_value(&snippet).unwrap();
        assert_eq!(json["runsOn"], "currentTerminal");
        assert_eq!(json["askBeforeRunning"], false);
        assert_eq!(json["lastRunAt"], serde_json::Value::Null);
        let input: SnippetInput = serde_json::from_str(
            r#"{"name":"w","script":"w","runsOn":"chosenHosts","hostIds":[]}"#,
        )
        .unwrap();
        assert_eq!(input.runs_on, SnippetTarget::ChosenHosts);
    }

    #[test]
    fn keeps_a_snippets_chosen_hosts_and_refuses_none() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let web = vault.save_host(host_input("web")).unwrap().id;
        let db = vault.save_host(host_input("db")).unwrap().id;

        let refused = vault
            .save_snippet(SnippetInput {
                runs_on: SnippetTarget::ChosenHosts,
                host_ids: vec![Id::new_v4()],
                ..snippet_input("Disk usage")
            })
            .unwrap_err();
        assert_eq!(code_of(refused), "snippetNoHosts");
        assert!(vault.snapshot().snippets.is_empty());

        // Unknown hosts drop out, repeats count once, the order stays.
        let saved = vault
            .save_snippet(SnippetInput {
                runs_on: SnippetTarget::ChosenHosts,
                host_ids: vec![db, Id::new_v4(), web, db],
                ask_before_running: true,
                ..snippet_input("Disk usage")
            })
            .unwrap();
        assert_eq!(saved.host_ids, [db, web]);
        assert!(saved.ask_before_running);

        // The current terminal needs no hosts, and keeps the ones it has.
        let back = vault
            .save_snippet(SnippetInput {
                plan: None,
                id: Some(saved.id),
                host_ids: vec![db, web],
                ..snippet_input("Disk usage")
            })
            .unwrap();
        assert_eq!(back.runs_on, SnippetTarget::CurrentTerminal);
        assert_eq!(back.host_ids, [db, web]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn records_a_snippets_last_run_and_keeps_it_through_edits() {
        let dir = temp_dir();
        let keystore = MemoryKeyStore::default();
        let id = {
            let vault = Vault::open(&dir, &keystore).unwrap();
            let web = vault.save_host(host_input("web")).unwrap().id;
            let db = vault.save_host(host_input("db")).unwrap().id;
            let saved = vault.save_snippet(snippet_input("Disk usage")).unwrap();
            assert_eq!(saved.last_run_at, None);

            let before = now_ms();
            let ran = vault
                .record_snippet_run(saved.id, vec![web, Id::new_v4(), db, web])
                .unwrap();
            assert!(ran.last_run_at.unwrap() >= before);
            assert_eq!(ran.last_run_host_ids, [web, db]);
            assert_eq!(ran.updated_at, saved.updated_at, "a run is not an edit");

            // A local terminal has no host.
            let local = vault.record_snippet_run(saved.id, vec![]).unwrap();
            assert!(local.last_run_host_ids.is_empty());
            let last = vault.record_snippet_run(saved.id, vec![db]).unwrap();

            let edited = vault
                .save_snippet(SnippetInput {
                    plan: None,
                    id: Some(saved.id),
                    script: "df -h".into(),
                    ..snippet_input("Disk")
                })
                .unwrap();
            assert_eq!(edited.last_run_at, last.last_run_at);
            assert_eq!(edited.last_run_host_ids, [db]);

            let gone = vault.record_snippet_run(Id::new_v4(), vec![]).unwrap_err();
            assert_eq!(code_of(gone), "notFound.snippet");
            saved.id
        };
        // It is written to disk like the rest.
        let vault = Vault::open(&dir, &keystore).unwrap();
        let snippet = vault
            .snapshot()
            .snippets
            .into_iter()
            .find(|s| s.id == id)
            .unwrap();
        assert!(snippet.last_run_at.is_some());
        assert_eq!(snippet.last_run_host_ids.len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn deleting_a_host_takes_it_off_the_snippets_that_run_there() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let web = vault.save_host(host_input("web")).unwrap().id;
        let db = vault.save_host(host_input("db")).unwrap().id;
        let snippet = vault
            .save_snippet(SnippetInput {
                runs_on: SnippetTarget::ChosenHosts,
                host_ids: vec![web, db],
                ..snippet_input("Disk usage")
            })
            .unwrap();
        vault.record_snippet_run(snippet.id, vec![web, db]).unwrap();

        vault.delete_host(db).unwrap();
        let after = &vault.snapshot().snippets[0];
        assert_eq!(after.host_ids, [web]);
        assert_eq!(after.runs_on, SnippetTarget::ChosenHosts);
        // The last run happened on both, and still says so.
        assert_eq!(after.last_run_host_ids, [web, db]);

        // With its last host gone it runs nowhere until one is chosen again.
        vault.delete_host(web).unwrap();
        assert!(vault.snapshot().snippets[0].host_ids.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    // ---- keys locked with a passphrase, keys kept in files ----------------

    /// An Ed25519 key locked with `passphrase`, in OpenSSH format.
    fn locked_key(passphrase: &str) -> (String, PrivateKey) {
        let mut rng = rand::rng();
        let private = PrivateKey::random(&mut rng, Algorithm::Ed25519).unwrap();
        let locked = private.encrypt(&mut rng, passphrase).unwrap();
        (
            locked.to_openssh(LineEnding::LF).unwrap().to_string(),
            private,
        )
    }

    fn import(text: &str, passphrase: Option<&str>, save: bool, file: Option<&Path>) -> KeyImport {
        KeyImport {
            name: "imported".into(),
            private_key: text.into(),
            passphrase: passphrase.map(String::from),
            save_passphrase: save,
            file: file.map(|f| f.display().to_string()),
        }
    }

    #[test]
    fn a_locked_key_comes_in_without_its_passphrase() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let (text, private) = locked_key("only in my head");
        let view = vault.import_key(import(&text, None, true, None)).unwrap();
        assert!(view.encrypted && !view.has_passphrase);
        assert_eq!(
            view.fingerprint,
            private
                .public_key()
                .fingerprint(HashAlg::Sha256)
                .to_string()
        );
        assert_eq!(view.file, None);
        assert_eq!(vault.key(view.id).unwrap().private_key, text);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_passphrase_is_checked_and_kept_only_when_asked() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let (text, _) = locked_key("correct horse");
        let wrong = vault
            .import_key(import(&text, Some("wrong"), false, None))
            .unwrap_err();
        assert_eq!(code_of(wrong), "keyWrongPassphrase");

        let view = vault
            .import_key(import(&text, Some("correct horse"), false, None))
            .unwrap();
        assert!(view.encrypted && !view.has_passphrase);
        assert_eq!(vault.key(view.id).unwrap().passphrase, None);

        vault
            .set_key_passphrase(view.id, Some("correct horse".into()))
            .unwrap();
        let key = vault.key(view.id).unwrap();
        assert_eq!(key.passphrase.as_deref(), Some("correct horse"));
        assert!(KeyView::from(&key).has_passphrase);
        vault
            .set_key_passphrase(view.id, Some(String::new()))
            .unwrap();
        assert_eq!(vault.key(view.id).unwrap().passphrase, None);
        assert!(vault.key(view.id).unwrap().encrypted);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_key_kept_in_its_file_is_read_from_there() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let (text, private) = locked_key("pass");
        let file = dir.join("id_ed25519");
        std::fs::write(&file, &text).unwrap();
        let view = vault
            .import_key(import(&text, None, true, Some(&file)))
            .unwrap();
        assert_eq!(view.file.as_deref(), Some(file.to_str().unwrap()));
        let key = vault.key(view.id).unwrap();
        // Only where it is: the vault file never holds the key itself.
        assert_eq!(key.private_key, "");
        assert_eq!(key.private_text().unwrap(), text);
        let snapshot = serde_json::to_string(&vault.snapshot()).unwrap();
        assert!(snapshot.contains("id_ed25519") && !snapshot.contains("PRIVATE KEY"));

        // The file replaced with another key: refused by name, not used.
        let other = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        assert!(key.check_private(&private).is_ok());
        assert_eq!(
            code_of(key.check_private(&other).unwrap_err()),
            "keyFileChanged"
        );

        // The file gone: said with the key's name and where it was.
        std::fs::remove_file(&file).unwrap();
        let gone = key.private_text().unwrap_err().describe();
        assert_eq!(gone.code, "keyFileUnreadable");
        assert_eq!(gone.args["name"], "imported");
        assert_eq!(gone.cause.unwrap().code, "io.notFound");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_old_pem_key_without_its_passphrase_needs_the_pub_file_beside_it() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let text = include_str!("testdata/pem-locked");
        let public = include_str!("testdata/pem-locked.pub");
        let file = dir.join("id_rsa");
        std::fs::write(&file, text).unwrap();

        let refused = vault
            .import_key(import(text, None, true, Some(&file)))
            .unwrap_err();
        assert_eq!(code_of(refused), "keyEncrypted");

        std::fs::write(dir.join("id_rsa.pub"), public).unwrap();
        let view = vault
            .import_key(import(text, None, true, Some(&file)))
            .unwrap();
        assert!(view.encrypted && !view.has_passphrase);
        assert_eq!(view.bits, Some(1024));
        let key = vault.key(view.id).unwrap();
        let private = decode_secret_key(&key.private_text().unwrap(), Some("old secret")).unwrap();
        assert!(key.check_private(&private).is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn something_that_is_not_a_key_is_unreadable() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        for passphrase in [None, Some("x")] {
            let refused = vault
                .import_key(import("not a key", passphrase, true, None))
                .unwrap_err();
            assert_eq!(code_of(refused), "keyUnreadable");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keys_saved_before_files_were_kept_are_in_the_vault() {
        let old: SshKey = serde_json::from_str(
            r#"{"id":"6f1c2a54-9d7e-4a43-8a3b-2a1f0e9c7d11","name":"old","privateKey":"-",
                "publicKey":"ssh-ed25519 AAAA","algorithm":"ssh-ed25519","fingerprint":"SHA256:x","updatedAt":5}"#,
        )
        .unwrap();
        assert_eq!(old.file, None);
        assert_eq!(old.private_text().unwrap(), "-");
        let input: KeyImport = serde_json::from_str(r#"{"privateKey":"-"}"#).unwrap();
        assert!(input.save_passphrase && input.file.is_none());
    }

    #[test]
    fn unlocked_keys_are_forgotten_when_the_vault_locks_or_the_key_goes() {
        let dir = temp_dir();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let (text, private) = locked_key("pass");
        let view = vault.import_key(import(&text, None, true, None)).unwrap();
        let private = Arc::new(private);

        vault.keep_unlocked(view.id, private.clone());
        assert!(vault.unlocked_key(view.id).is_some());
        vault.lock(LockEvent::Manual).unwrap();
        assert!(vault.unlocked_key(view.id).is_none());
        // Nothing is kept while it is locked, either.
        vault.keep_unlocked(view.id, private.clone());
        vault.unlock(LockEvent::Password).unwrap();
        assert!(vault.unlocked_key(view.id).is_none());

        vault.keep_unlocked(view.id, private.clone());
        vault.delete_key(view.id).unwrap();
        assert!(vault.unlocked_key(view.id).is_none());

        let again = vault.import_key(import(&text, None, true, None)).unwrap();
        vault.keep_unlocked(again.id, private);
        vault.erase().unwrap();
        assert!(vault.unlocked_key(again.id).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
