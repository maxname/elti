//! Sync between a person's devices, end to end encrypted.
//!
//! What syncs, and how records merge, is in [`records`] and [`model`]; the
//! keys and adding a device, in [`keys`]; where it goes, in [`transport`].
//! This file runs it: [`SyncEngine`] keeps the replica of this device, turns
//! changes in the vault and the settings into writes, merges what the other
//! devices published, puts the result back into the vault, and publishes this
//! device's snapshot.
//!
//! What stays on the device, beside the vault:
//!
//! - `sync.json`: whether sync is on, the storage, this device's id and name.
//!   Nothing secret.
//! - `sync.bin`: the replica (the conflict journal is in it, synced like
//!   the records, so that every device shows it), the content keys and this
//!   device's wrapping key, sealed with a key of its own that the system's
//!   credential store keeps (the sync key store; the Keychain, the Credential
//!   Manager, the Secret Service, the Android Keystore).
//!
//! What goes to the storage is sealed with the content key, which only the
//! devices have ([`keys`]): the storage sees ids, sizes and times.

pub mod git;
pub mod keys;
pub mod model;
pub mod records;
mod retry;
pub mod s3;
pub mod transport;
pub mod webdav;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::error::{Described, Error, Result};
use crate::interaction::Interaction;
use crate::model::now_ms;
use crate::settings::{Settings, SettingsStore};
use crate::vault::Vault;
use crate::vault::crypto::{self, MasterKey};
use crate::vault::keystore::KeyStore;
use keys::{KeyPair, PairGrant, PairRequest, PairingCode};
use model::{Conflict, DeviceId, Replica};
use records::{DEVICE, Record, SETTINGS, VAULT_KINDS};
use transport::{Access, Manifest, Pulled, Pushed, Storage, SyncTransport, Writes};

const SETUP_FILE: &str = "sync.json";
const LOCAL_FILE: &str = "sync.bin";
/// The format of the manifest and of snapshots.
const FORMAT: u32 = 1;
/// The shape of the records in a snapshot.
const SCHEMA: u32 = 1;
const SNAPSHOT_MAGIC: &[u8; 8] = b"ELTISNAP";
/// The kind of the record that holds the recovery phrase's public half.
const WORKSPACE: &str = "workspace";
/// How long a new device's code is good for.
const CODE_LIFETIME_MS: i64 = 10 * 60 * 1000;
/// How long the device that adds another looks for its request: a cloud
/// drive can take a while to bring it over.
const LOOKUP_FOR: Duration = Duration::from_secs(120);
const POLL_EVERY: Duration = Duration::from_secs(2);
/// The journal keeps the latest conflicts only.
const JOURNAL_MAX: usize = 200;
/// The kind of a journal entry in the replica.
const CONFLICT: &str = "conflict";
/// Between syncs when nothing changed here, and after a sync that failed.
const SYNC_EVERY_MS: i64 = 5 * 60 * 1000;
const RETRY_AFTER_MS: i64 = 60 * 1000;

// ---- what is kept on the device ------------------------------------------------

/// `sync.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Setup {
    enabled: bool,
    device: Uuid,
    name: String,
    storage: Option<Storage>,
    workspace: Option<Uuid>,
    last_sync_at: Option<i64>,
    /// Removed from the sync by another device: off until turned off here.
    removed: bool,
    /// What the storage promised when sync was turned on.
    writes: Option<Writes>,
}

/// `sync.bin`, sealed.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Local {
    replica: Replica,
    /// The vault and the settings as last synced: what changed here since
    /// is what this device writes.
    last_export: BTreeMap<Uuid, (String, BTreeMap<String, Value>)>,
    /// This device's wrapping key, the private half (base64).
    device_secret: String,
    /// The content keys this device has held, by key id (base64).
    keys: BTreeMap<String, String>,
    /// How many snapshots this device has published.
    revision: u64,
    /// The revision last pulled, where the storage has revisions.
    base: Option<String>,
    /// When each device last published, as its snapshot says.
    seen_devices: BTreeMap<Uuid, i64>,
    /// What each other device had seen of everyone's writes (its version
    /// vector), as its latest snapshot says: a deleted record is forgotten
    /// once every device in the sync has seen its deletion.
    device_seen: BTreeMap<Uuid, BTreeMap<DeviceId, u64>>,
}

/// The unencrypted head of a snapshot, authenticated with the rest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotHeader {
    format: u32,
    schema: u32,
    workspace: Uuid,
    epoch: u32,
    key_id: String,
    device: DeviceId,
    revision: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotBody {
    synced_at: i64,
    replica: Replica,
}

// ---- what the app sees ------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Off,
    Idle,
    Syncing,
    Failed,
    /// Waits for the vault to be unlocked.
    Locked,
    /// Another device removed this one.
    Removed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub phase: Phase,
    pub storage: Option<Storage>,
    /// Where the files are: the "Elti Sync" folder.
    pub place: Option<String>,
    pub device: Uuid,
    pub device_name: String,
    pub platform: String,
    pub last_sync_at: Option<i64>,
    pub error: Option<Described>,
    pub devices: Vec<DeviceView>,
    pub conflicts: Vec<ConflictView>,
    /// What the storage promised about writes over a version; `None` for a
    /// folder, where that does not apply.
    pub writes: Option<Writes>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub id: Uuid,
    pub name: String,
    pub platform: String,
    pub last_sync_at: Option<i64>,
    pub this_device: bool,
}

/// One entry of the journal, as the app shows it. Values of passwords and
/// keys are left out.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictView {
    pub id: String,
    pub noticed_at: i64,
    pub kind: String,
    /// The record's name, where it has one.
    pub label: Option<String>,
    /// The field; "~deleted" where a deletion met an edit.
    pub field: String,
    /// The edited field, for a deletion that met an edit.
    pub edited: Option<String>,
    pub kept: Option<String>,
    pub lost: Option<String>,
    pub kept_by: Option<String>,
    pub lost_by: Option<String>,
    pub kept_at: i64,
    pub lost_at: i64,
    pub secret: bool,
}

/// What a storage holds, asked before setting sync up there.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    /// Elti's sync is there already: join it rather than start one.
    pub in_use: bool,
    pub place: String,
    /// Whether the storage refuses a write over a version that changed
    /// (`Unchecked` is said in the sheet); `None` for a folder.
    pub writes: Option<Writes>,
}

/// A new device's code, to show it until it is used.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingStart {
    pub code: String,
    /// The code as a QR code: rows of modules, dark as true.
    pub qr: Vec<Vec<bool>>,
    pub expires_at: i64,
}

/// What the device that adds another sees of it before saying yes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingAsk {
    pub name: String,
    pub platform: String,
    pub asked_at: i64,
}

pub enum SyncEvent {
    Status(SyncStatus),
    /// Records came in: the windows read the vault again.
    VaultChanged,
    SettingsChanged(Settings),
}

pub type EventSink = Arc<dyn Fn(SyncEvent) + Send + Sync>;

// ---- the engine -------------------------------------------------------------------

pub struct SyncConfig {
    pub data_dir: PathBuf,
    /// Where this device's sync key is kept: not the vault's master key.
    pub keystore: Box<dyn KeyStore>,
    pub vault: Arc<Vault>,
    pub settings: Arc<SettingsStore>,
    /// What the operating system calls this device, for a new device's name.
    pub default_name: String,
    /// Where questions of an SSH connection go (a Git repository on a host
    /// of the vault): the app's prompts. `None` declines them all.
    pub interaction: Option<Arc<dyn Interaction>>,
}

struct Joining {
    storage: Storage,
    name: String,
    code: PairingCode,
    own: KeyPair,
    expires_at: i64,
}

struct Approving {
    code: PairingCode,
    request: PairRequest,
}

/// What a run of sync wants the background loop to know.
#[derive(Default)]
struct Watch {
    /// The vault file as of the last sync.
    vault_stamp: Option<(u64, Option<std::time::SystemTime>)>,
    next_at: i64,
}

pub struct SyncEngine {
    dir: PathBuf,
    keystore: Box<dyn KeyStore>,
    vault: Arc<Vault>,
    settings: Arc<SettingsStore>,
    /// One run at a time: syncs, setting up, removing a device.
    running: tokio::sync::Mutex<()>,
    setup: Mutex<Setup>,
    phase: Mutex<(Phase, Option<Described>)>,
    /// The latest status, kept to answer without the storage.
    view: Mutex<(Vec<DeviceView>, Vec<ConflictView>)>,
    events: Mutex<Option<EventSink>>,
    poke: tokio::sync::Notify,
    /// Cancels waiting for the other device (either side).
    cancel: tokio::sync::Notify,
    joining: Mutex<Option<Joining>>,
    approving: Mutex<Option<Approving>>,
    watch: Mutex<Watch>,
    /// [`LOOKUP_FOR`], shorter in tests.
    lookup_for: std::sync::atomic::AtomicU64,
    interaction: Option<Arc<dyn Interaction>>,
    /// The storage in use, opened once: a Git repository on a host keeps
    /// its connection between syncs.
    opened: Mutex<Option<(Storage, Arc<dyn SyncTransport>)>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn platform() -> String {
    std::env::consts::OS.to_owned()
}

impl SyncEngine {
    pub fn new(config: SyncConfig) -> Arc<Self> {
        let mut setup: Setup = std::fs::read(config.data_dir.join(SETUP_FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if setup.device.is_nil() {
            setup.device = Uuid::new_v4();
        }
        if setup.name.trim().is_empty() {
            setup.name = config.default_name.clone();
        }
        let phase = match (setup.enabled, setup.removed) {
            (_, true) => Phase::Removed,
            (true, _) => Phase::Idle,
            _ => Phase::Off,
        };
        let engine = Arc::new(Self {
            dir: config.data_dir,
            keystore: config.keystore,
            vault: config.vault,
            settings: config.settings,
            running: tokio::sync::Mutex::new(()),
            setup: Mutex::new(setup),
            phase: Mutex::new((phase, None)),
            view: Mutex::new((Vec::new(), Vec::new())),
            events: Mutex::new(None),
            poke: tokio::sync::Notify::new(),
            cancel: tokio::sync::Notify::new(),
            joining: Mutex::new(None),
            approving: Mutex::new(None),
            watch: Mutex::new(Watch::default()),
            lookup_for: std::sync::atomic::AtomicU64::new(LOOKUP_FOR.as_millis() as u64),
            interaction: config.interaction,
            opened: Mutex::new(None),
        });
        // The devices and the journal as last synced, while the vault is
        // there to say so; the storage is asked at the next sync.
        if engine.enabled()
            && let Ok(local) = engine.read_local()
        {
            engine.remember_view(&local);
        }
        engine
    }

    /// Where status changes and records that came in are told.
    pub fn on_event(&self, sink: impl Fn(SyncEvent) + Send + Sync + 'static) {
        *lock(&self.events) = Some(Arc::new(sink));
    }

    fn emit(&self, event: SyncEvent) {
        let sink = lock(&self.events).clone();
        if let Some(sink) = sink {
            sink(event);
        }
    }

    fn enabled(&self) -> bool {
        lock(&self.setup).enabled
    }

    pub fn status(&self) -> SyncStatus {
        let setup = lock(&self.setup).clone();
        let (phase, error) = lock(&self.phase).clone();
        let (devices, conflicts) = lock(&self.view).clone();
        let place = setup.storage.as_ref().map(|s| self.place_of(s));
        SyncStatus {
            phase,
            storage: setup.storage,
            place,
            device: setup.device,
            device_name: setup.name,
            platform: platform(),
            last_sync_at: setup.last_sync_at,
            error,
            devices,
            conflicts,
            writes: setup.writes,
        }
    }

    fn set_phase(&self, phase: Phase, error: Option<Described>) {
        *lock(&self.phase) = (phase, error);
        self.emit(SyncEvent::Status(self.status()));
    }

    fn save_setup(&self, change: impl FnOnce(&mut Setup)) -> Result<()> {
        let mut setup = lock(&self.setup);
        let mut changed = setup.clone();
        change(&mut changed);
        crate::vault::write_private(
            &self.dir.join(SETUP_FILE),
            &serde_json::to_vec_pretty(&changed)?,
        )?;
        *setup = changed;
        Ok(())
    }

    // ---- the storage --------------------------------------------------------------------

    /// The transport of `storage`: the one opened already where it is the
    /// storage in use, with the secret from the vault where it needs one
    /// and did not come with it.
    fn transport(&self, storage: &Storage) -> Result<Arc<dyn SyncTransport>> {
        if storage.secret().is_none()
            && let Some((open, transport)) = &*lock(&self.opened)
            && open.same_place(storage)
        {
            return Ok(transport.clone());
        }
        let secret = if storage.needs_secret() && storage.secret().is_none() {
            self.vault.sync_read(|data| data.sync_secret.clone())?
        } else {
            None
        };
        let access = Access {
            secret,
            ssh: Some(crate::ssh::SshContext {
                vault: self.vault.clone(),
                interaction: self
                    .interaction
                    .clone()
                    .unwrap_or_else(|| Arc::new(Declines)),
                settings: self.settings.get().connections,
                progress: None,
            }),
            cache_dir: self.dir.join("sync-cache"),
        };
        let transport = transport::open(storage, &access)?;
        // A folder is opened anew each time, so that one that went away
        // (a drive unmounted) is told.
        if storage.secret().is_none() && !matches!(storage, Storage::Folder { .. }) {
            *lock(&self.opened) = Some((storage.clone(), transport.clone()));
        }
        Ok(transport)
    }

    /// Where the files are, to show: a folder, an address, a bucket, a
    /// repository on a host by the host's name.
    fn place_of(&self, storage: &Storage) -> String {
        match storage {
            Storage::Git {
                repo,
                host: Some(host),
                branch,
            } => {
                let at = self
                    .vault
                    .snapshot()
                    .hosts
                    .into_iter()
                    .find(|h| h.id == *host)
                    .map(|h| format!("{}@{}", h.username, h.address))
                    .unwrap_or_else(|| host.to_string());
                format!("{at}:{repo} ({})", branch_of(branch))
            }
            other => place_of(other),
        }
    }

    /// Keeps the storage's password or secret key in the vault, and hands
    /// back the storage to write down, without it.
    fn adopt(&self, storage: &Storage) -> Result<Storage> {
        if storage.needs_secret() {
            let secret = storage.secret().map(str::to_owned);
            self.vault.sync_change(|data| {
                data.sync_secret = secret;
                Ok(())
            })?;
        }
        Ok(storage.without_secret())
    }

    // ---- the sealed local state ------------------------------------------------------

    fn local_key(&self) -> Result<MasterKey> {
        self.keystore.load()?.ok_or_else(|| {
            Error::coded(
                "syncKeyMissing",
                "sync: this device's sync key is missing from the system's key store. Turn sync off and add this device again",
                [],
            )
        })
    }

    fn read_local(&self) -> Result<Local> {
        let key = self.local_key()?;
        let bytes = std::fs::read(self.dir.join(LOCAL_FILE)).map_err(|_| local_missing())?;
        let plain = Zeroizing::new(crypto::open_sync(&key, b"local", &bytes)?);
        serde_json::from_slice(&plain).map_err(Error::from)
    }

    fn write_local(&self, local: &Local) -> Result<()> {
        let key = self.local_key()?;
        let plain = Zeroizing::new(serde_json::to_vec(local)?);
        crate::vault::write_private(
            &self.dir.join(LOCAL_FILE),
            &crypto::seal_sync(&key, b"local", &plain)?,
        )
    }

    /// Sets this device up for a sync: a fresh local key, its wrapping key,
    /// and the content key it was given.
    fn begin_local(&self, key_id: &str, content: &MasterKey) -> Result<(Local, KeyPair)> {
        self.keystore.store(&crypto::generate_key())?;
        let own = KeyPair::generate();
        let mut local = Local {
            device_secret: keys::b64(&*own.secret),
            ..Local::default()
        };
        local.keys.insert(key_id.to_owned(), keys::b64(content));
        Ok((local, own))
    }

    /// Forgets sync on this device: the key, the replica, the journal. The
    /// vault and the settings stay as they are.
    fn forget_local(&self) -> Result<()> {
        let _ = std::fs::remove_file(self.dir.join(LOCAL_FILE));
        self.keystore.delete()?;
        lock(&self.opened).take();
        let _ = std::fs::remove_dir_all(self.dir.join("sync-cache"));
        // The storage's password goes with the rest; a vault that is locked
        // keeps it until the next sync is set up, which replaces it.
        let _ = self.vault.sync_change(|data| {
            data.sync_secret = None;
            Ok(())
        });
        self.save_setup(|s| {
            s.enabled = false;
            s.removed = false;
            s.storage = None;
            s.workspace = None;
            s.last_sync_at = None;
            s.writes = None;
        })?;
        *lock(&self.view) = (Vec::new(), Vec::new());
        Ok(())
    }

    // ---- setting up -------------------------------------------------------------------

    /// What `storage` holds: Elti's sync already, or nothing yet.
    pub async fn inspect(&self, storage: &Storage) -> Result<Inspection> {
        let transport = self.transport(storage)?;
        let in_use = transport.manifest().await?.is_some();
        let writes = transport.writes().await?;
        Ok(Inspection {
            in_use,
            place: self.place_of(storage),
            writes,
        })
    }

    fn check_name(name: &str) -> Result<String> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::coded(
                "syncNameRequired",
                "sync: give this device a name",
                [],
            ));
        }
        Ok(name.chars().take(64).collect())
    }

    fn ensure_off(&self) -> Result<()> {
        if self.enabled() {
            return Err(Error::coded(
                "syncAlreadyOn",
                "sync is on already: turn it off first",
                [],
            ));
        }
        Ok(())
    }

    /// Starts a new sync in `storage` from this device's vault. Returns the
    /// recovery phrase, which is shown once and kept nowhere.
    pub async fn start(&self, storage: Storage, name: &str) -> Result<Vec<String>> {
        let run = self.running.lock().await;
        self.ensure_off()?;
        self.vault.ensure_unlocked()?;
        let name = Self::check_name(name)?;
        let transport = self.transport(&storage)?;
        if transport.manifest().await?.is_some() {
            return Err(Error::coded(
                "syncStorageInUse",
                "sync: this storage has Elti's sync in it already: join it instead",
                [],
            ));
        }
        let writes = transport.writes().await?;
        let workspace = Uuid::new_v4();
        let content = crypto::generate_key();
        let key_id = new_key_id();
        let recovery = crypto::random_bytes::<32>();
        let recovery_pair = KeyPair::from_secret(recovery);
        let (mut local, own) = self.begin_local(&key_id, &content)?;
        let me = lock(&self.setup).device;
        let now = now_ms();
        local.replica.write(
            me,
            now,
            workspace,
            WORKSPACE,
            [(
                "recoveryKey".to_owned(),
                Value::from(keys::b64(&recovery_pair.public)),
            )],
        );
        write_device(&mut local.replica, me, &name, &own, now);
        let manifest = Manifest {
            format: FORMAT,
            workspace,
            epoch: 1,
            key_id: key_id.clone(),
            check: check_for(&content, workspace, 1, &key_id)?,
        };
        transport
            .put_envelope(
                &key_id,
                "recovery",
                keys::seal_to(
                    &recovery_pair.public,
                    &envelope_context(workspace, &key_id, "recovery"),
                    &content,
                )?,
            )
            .await?;
        transport
            .put_envelope(
                &key_id,
                &me.to_string(),
                keys::seal_to(
                    &own.public,
                    &envelope_context(workspace, &key_id, &me.to_string()),
                    &content,
                )?,
            )
            .await?;
        if let Err(e) = transport.set_manifest(&manifest, None).await {
            // Written all the same, its answer lost and the read after it
            // failed too: what is there, read once more, decides. Failing
            // here would leave a sync in the storage whose phrase nobody saw.
            if transport.manifest().await.ok().flatten().as_ref() != Some(&manifest) {
                return Err(e);
            }
        }
        let storage = self.adopt(&storage)?;
        self.write_local(&local)?;
        self.save_setup(|s| {
            s.enabled = true;
            s.removed = false;
            s.name = name;
            s.storage = Some(storage);
            s.workspace = Some(workspace);
            s.writes = writes;
        })?;
        drop(run);
        self.sync_now().await;
        Ok(keys::phrase(&recovery)
            .into_iter()
            .map(str::to_owned)
            .collect())
    }

    /// Joins the sync in `storage` with its recovery phrase.
    pub async fn join_with_phrase(&self, storage: Storage, name: &str, phrase: &str) -> Result<()> {
        let run = self.running.lock().await;
        self.ensure_off()?;
        self.vault.ensure_unlocked()?;
        let name = Self::check_name(name)?;
        let recovery = KeyPair::from_secret(*keys::from_phrase(phrase)?);
        let transport = self.transport(&storage)?;
        let manifest = existing(transport.as_ref()).await?;
        let wrong = || {
            Error::coded(
                "syncWrongPhrase",
                "sync: this recovery phrase is not the one of the sync in this storage",
                [],
            )
        };
        let envelope = transport
            .envelope(&manifest.key_id, "recovery")
            .await?
            .ok_or_else(wrong)?;
        let content = keys::open_from(
            &recovery,
            &envelope_context(manifest.workspace, &manifest.key_id, "recovery"),
            &envelope,
        )
        .map_err(|_| wrong())?;
        let content = keys::content_key(&content)?;
        verify(&manifest, &content).map_err(|_| wrong())?;
        self.finish_join(transport.as_ref(), storage, name, &manifest, &content)
            .await?;
        drop(run);
        self.sync_now().await;
        Ok(())
    }

    async fn finish_join(
        &self,
        transport: &dyn SyncTransport,
        storage: Storage,
        name: String,
        manifest: &Manifest,
        content: &MasterKey,
    ) -> Result<()> {
        let (mut local, own) = self.begin_local(&manifest.key_id, content)?;
        let me = lock(&self.setup).device;
        write_device(&mut local.replica, me, &name, &own, now_ms());
        // Its own envelope, as the others have theirs.
        transport
            .put_envelope(
                &manifest.key_id,
                &me.to_string(),
                keys::seal_to(
                    &own.public,
                    &envelope_context(manifest.workspace, &manifest.key_id, &me.to_string()),
                    content,
                )?,
            )
            .await?;
        let writes = transport.writes().await?;
        let storage = self.adopt(&storage)?;
        self.write_local(&local)?;
        self.save_setup(|s| {
            s.enabled = true;
            s.removed = false;
            s.name = name;
            s.storage = Some(storage);
            s.workspace = Some(manifest.workspace);
            s.last_sync_at = None;
            s.writes = writes;
        })
    }

    /// The new device's side of being added: leaves a request in the storage
    /// and returns the code to show. [`Self::pair_wait`] waits for the yes.
    pub async fn pair_begin(&self, storage: Storage, name: &str) -> Result<PairingStart> {
        self.ensure_off()?;
        self.vault.ensure_unlocked()?;
        let name = Self::check_name(name)?;
        let transport = self.transport(&storage)?;
        existing(transport.as_ref()).await?;
        // A request left by an earlier try goes first.
        self.pair_cancel().await;
        let code = PairingCode::generate();
        let own = KeyPair::generate();
        let now = now_ms();
        let request = PairRequest {
            device: lock(&self.setup).device,
            name: name.clone(),
            platform: platform(),
            public: keys::b64(&own.public),
            created_at: now,
        };
        let sealed = crypto::seal_sync(
            &*code.key()?,
            &request_context(&code.id),
            &serde_json::to_vec(&request)?,
        )?;
        transport
            .put_mail(&format!("{}.req", code.id), sealed)
            .await?;
        let text = code.text();
        let expires_at = now + CODE_LIFETIME_MS;
        *lock(&self.joining) = Some(Joining {
            storage,
            name,
            code,
            own,
            expires_at,
        });
        Ok(PairingStart {
            qr: qr(&text),
            code: text,
            expires_at,
        })
    }

    /// Waits until the other device says yes (sync is then on here), the
    /// code runs out, or [`Self::pair_cancel`].
    pub async fn pair_wait(&self) -> Result<()> {
        loop {
            let (storage, id, expires_at) = {
                let joining = lock(&self.joining);
                let joining = joining.as_ref().ok_or(Error::Cancelled)?;
                (
                    joining.storage.clone(),
                    joining.code.id.clone(),
                    joining.expires_at,
                )
            };
            if now_ms() > expires_at {
                self.pair_cancel().await;
                return Err(Error::coded(
                    "syncCodeExpired",
                    "sync: the code was not used in time. Start again for a new one",
                    [],
                ));
            }
            let transport = self.transport(&storage)?;
            if let Some(answer) = transport.mail(&format!("{id}.resp")).await? {
                return self.pair_accept(transport.as_ref(), &answer).await;
            }
            tokio::select! {
                _ = tokio::time::sleep(POLL_EVERY) => {}
                _ = self.cancel.notified() => return Err(Error::Cancelled),
            }
        }
    }

    async fn pair_accept(&self, transport: &dyn SyncTransport, answer: &[u8]) -> Result<()> {
        let run = self.running.lock().await;
        let Some(joining) = lock(&self.joining).take() else {
            return Err(Error::Cancelled);
        };
        let unreadable = || {
            Error::coded(
                "syncAnswerUnreadable",
                "sync: the other device's answer could not be read. Start again for a new code",
                [],
            )
        };
        let answer: PairAnswer = serde_json::from_slice(answer).map_err(|_| unreadable())?;
        let theirs = keys::from_b64_key(&answer.public).map_err(|_| unreadable())?;
        let sealed = data_encoding::BASE64
            .decode(answer.grant.as_bytes())
            .map_err(|_| unreadable())?;
        let key = grant_key_for(&joining.code, &joining.own, &theirs, true)?;
        let plain = Zeroizing::new(
            crypto::open_sync(&key, &answer_context(&joining.code.id), &sealed)
                .map_err(|_| unreadable())?,
        );
        let grant: PairGrant = serde_json::from_slice(&plain).map_err(|_| unreadable())?;
        let content = keys::from_b64_key(&grant.key).map_err(|_| unreadable())?;
        let manifest = existing(transport).await?;
        if manifest.workspace != grant.workspace || manifest.key_id != grant.key_id {
            return Err(unreadable());
        }
        verify(&manifest, &content).map_err(|_| unreadable())?;
        for suffix in ["req", "resp"] {
            let _ = transport
                .drop_mail(&format!("{}.{suffix}", joining.code.id))
                .await;
        }
        self.finish_join(
            transport,
            joining.storage,
            joining.name,
            &manifest,
            &content,
        )
        .await?;
        drop(run);
        self.sync_now().await;
        Ok(())
    }

    /// Stops waiting for the other device, on either side, and takes the
    /// request out of the storage.
    pub async fn pair_cancel(&self) {
        self.cancel.notify_waiters();
        lock(&self.approving).take();
        let joining = lock(&self.joining).take();
        if let Some(joining) = joining
            && let Ok(transport) = self.transport(&joining.storage)
        {
            let _ = transport
                .drop_mail(&format!("{}.req", joining.code.id))
                .await;
        }
    }

    /// The side of a device that adds another: finds the request the code
    /// names, for the person to say yes to.
    pub async fn pair_lookup(&self, code: &str) -> Result<PairingAsk> {
        let code = PairingCode::parse(code)?;
        let storage = self.storage_on()?;
        let transport = self.transport(&storage)?;
        let key = code.key()?;
        let name = format!("{}.req", code.id);
        let looking = self.lookup_for.load(std::sync::atomic::Ordering::Relaxed);
        let until = tokio::time::Instant::now() + Duration::from_millis(looking);
        let sealed = loop {
            if let Some(bytes) = transport.mail(&name).await? {
                break bytes;
            }
            if tokio::time::Instant::now() >= until {
                return Err(Error::coded(
                    "syncRequestMissing",
                    "sync: no device with this code was found in the storage. Check the code, and that the new device shows it",
                    [],
                ));
            }
            tokio::select! {
                _ = tokio::time::sleep(POLL_EVERY) => {}
                _ = self.cancel.notified() => return Err(Error::Cancelled),
            }
        };
        let wrong = || {
            Error::coded(
                "syncCodeWrong",
                "sync: the code does not open the new device's request. Check it and type it again",
                [],
            )
        };
        let plain =
            crypto::open_sync(&key, &request_context(&code.id), &sealed).map_err(|_| wrong())?;
        let request: PairRequest = serde_json::from_slice(&plain).map_err(|_| wrong())?;
        if now_ms() - request.created_at > CODE_LIFETIME_MS {
            return Err(Error::coded(
                "syncCodeExpired",
                "sync: the code was not used in time. Start again for a new one",
                [],
            ));
        }
        let ask = PairingAsk {
            name: request.name.clone(),
            platform: request.platform.clone(),
            asked_at: request.created_at,
        };
        *lock(&self.approving) = Some(Approving { code, request });
        Ok(ask)
    }

    /// Says yes to the request last looked up: the new device gets the
    /// content key, sealed so that only it opens it.
    pub async fn pair_approve(&self) -> Result<()> {
        let _run = self.running.lock().await;
        let Approving { code, request } = lock(&self.approving).take().ok_or(Error::Cancelled)?;
        let storage = self.storage_on()?;
        let transport = self.transport(&storage)?;
        let local = self.read_local()?;
        let manifest = existing(transport.as_ref()).await?;
        let content = local
            .keys
            .get(&manifest.key_id)
            .ok_or_else(removed)
            .and_then(|k| keys::from_b64_key(k))?;
        let theirs = keys::from_b64_key(&request.public)?;
        let own = KeyPair::generate();
        let grant = PairGrant {
            workspace: manifest.workspace,
            key_id: manifest.key_id.clone(),
            epoch: manifest.epoch,
            key: keys::b64(&content),
            approved_by: lock(&self.setup).name.clone(),
        };
        let key = grant_key_for(&code, &own, &theirs, false)?;
        let plain = Zeroizing::new(serde_json::to_vec(&grant)?);
        let sealed = crypto::seal_sync(&key, &answer_context(&code.id), &plain)?;
        let answer = PairAnswer {
            public: keys::b64(&own.public),
            grant: data_encoding::BASE64.encode(&sealed),
        };
        transport
            .put_mail(&format!("{}.resp", code.id), serde_json::to_vec(&answer)?)
            .await
    }

    fn storage_on(&self) -> Result<Storage> {
        let setup = lock(&self.setup);
        match (&setup.storage, setup.enabled) {
            (Some(storage), true) => Ok(storage.clone()),
            _ => Err(Error::coded("syncOff", "sync is off on this device", [])),
        }
    }

    // ---- syncing ----------------------------------------------------------------------

    /// Syncs now, and says how it went. A failure is in the status.
    pub async fn sync_now(&self) -> SyncStatus {
        let _run = self.running.lock().await;
        if !self.enabled() {
            return self.status();
        }
        if self.vault.is_locked() {
            self.set_phase(Phase::Locked, None);
            return self.status();
        }
        self.set_phase(Phase::Syncing, None);
        let outcome = self.sync_once().await;
        let next = match &outcome {
            Ok(_) => SYNC_EVERY_MS,
            Err(_) => RETRY_AFTER_MS,
        };
        lock(&self.watch).next_at = now_ms() + next;
        match outcome {
            Ok(Outcome::Synced) => self.set_phase(Phase::Idle, None),
            Ok(Outcome::Locked) => self.set_phase(Phase::Locked, None),
            Ok(Outcome::Removed) => {
                let _ = self.save_setup(|s| s.removed = true);
                self.set_phase(Phase::Removed, None);
            }
            Err(e) => {
                log::warn!("sync: {e}");
                self.set_phase(Phase::Failed, Some(e.describe()));
            }
        }
        self.status()
    }

    async fn sync_once(&self) -> Result<Outcome> {
        let setup = lock(&self.setup).clone();
        let Some(storage) = setup.storage.clone() else {
            return Err(Error::coded("syncOff", "sync is off on this device", []));
        };
        if setup.removed {
            return Ok(Outcome::Removed);
        }
        let me = setup.device;
        let mut local = self.read_local()?;
        let transport = self.transport(&storage)?;
        let mut manifest = existing(transport.as_ref()).await?;
        if Some(manifest.workspace) != setup.workspace {
            return Err(Error::coded(
                "syncOtherWorkspace",
                "sync: the storage holds another sync now. Turn sync off and set it up again",
                [],
            ));
        }
        let own = KeyPair::from_secret(keys::from_b64_key(&local.device_secret)?);
        if !self
            .has_key(&mut local, transport.as_ref(), &manifest, &own, me)
            .await?
        {
            return Ok(Outcome::Removed);
        }

        // What changed here since the last sync.
        let Some(first) = self.export()? else {
            return Ok(Outcome::Locked);
        };
        let now = now_ms();
        let previous = std::mem::take(&mut local.last_export);
        record(&mut local.replica, me, now, &first, |id| {
            previous.get(id).map(|(_, values)| values.clone())
        });
        record_deletions(
            &mut local.replica,
            me,
            now,
            previous.keys(),
            &first,
            &BTreeSet::new(),
        );
        write_device(&mut local.replica, me, &setup.name, &own, now);

        // Theirs, merged; then ours, published. Elti's server may say that
        // someone published first: then the same again, a few times.
        let mut applied_any = false;
        let mut settings_changed = None;
        for _ in 0..3 {
            let content = key_for(&local, &manifest.key_id)?;
            for pulled in transport.pull(me).await? {
                self.take_in(&mut local, &manifest, &content, &pulled, me);
            }
            if device_revoked(&local.replica, me) {
                return Ok(Outcome::Removed);
            }
            // A device removed here or elsewhere that still has the current
            // key: two removals at once (the manifest kept the other's key,
            // sealed for a replica that had not seen this removal), or a
            // rotation cut off before its manifest. A new key, without it.
            if self
                .removed_with_key(&local, transport.as_ref(), &manifest, me)
                .await?
            {
                self.rotate(&mut local, transport.as_ref(), &manifest, me)
                    .await?;
                manifest = existing(transport.as_ref()).await?;
                let _ = self
                    .has_key(&mut local, transport.as_ref(), &manifest, &own, me)
                    .await?;
                continue;
            }
            // Into the vault and the settings.
            let (applied, failed, settings) = self.apply(&mut local, &first)?;
            applied_any |= applied;
            if settings.is_some() {
                settings_changed = settings;
            }
            // What applying mended or could not take, and what the person
            // changed meanwhile.
            let Some(second) = self.export()? else {
                return Ok(Outcome::Locked);
            };
            let now = now_ms();
            let replica = local.replica.clone();
            record(&mut local.replica, me, now, &second, |id| {
                if failed.contains(id) {
                    return None;
                }
                replica.objects.get(id).map(|o| o.values())
            });
            let live: Vec<Uuid> = local
                .replica
                .live()
                .filter(|(_, o)| VAULT_KINDS.contains(&o.kind.as_str()))
                .map(|(id, _)| *id)
                .collect();
            record_deletions(&mut local.replica, me, now, live.iter(), &second, &failed);
            local.last_export = second
                .iter()
                .map(|r| (r.id, (r.kind.to_owned(), r.values.clone())))
                .collect();

            Self::trim_journal(&mut local, me);
            forget_tombstones(&mut local, me);
            local.revision += 1;
            let snapshot = seal_snapshot(&local, &manifest, me, &content)?;
            match transport.push(me, snapshot, local.base.as_deref()).await? {
                Pushed::Published { revision } => {
                    local.base = revision;
                    self.write_local(&local)?;
                    self.save_setup(|s| s.last_sync_at = Some(now_ms()))?;
                    self.remember_view(&local);
                    self.remember_vault();
                    if applied_any {
                        self.emit(SyncEvent::VaultChanged);
                    }
                    if let Some(settings) = settings_changed {
                        self.emit(SyncEvent::SettingsChanged(settings));
                    }
                    return Ok(Outcome::Synced);
                }
                Pushed::Stale => {
                    manifest = existing(transport.as_ref()).await?;
                    let _ = self
                        .has_key(&mut local, transport.as_ref(), &manifest, &own, me)
                        .await?;
                }
            }
        }
        self.write_local(&local)?;
        Err(Error::coded(
            "syncBusy",
            "sync: other devices kept publishing first. It will try again shortly",
            [],
        ))
    }

    /// Whether a removed device has an envelope of the current key.
    async fn removed_with_key(
        &self,
        local: &Local,
        transport: &dyn SyncTransport,
        manifest: &Manifest,
        me: DeviceId,
    ) -> Result<bool> {
        let removed: Vec<Uuid> = local
            .replica
            .live()
            .filter(|(id, o)| {
                **id != me && o.kind == DEVICE && o.value("revoked") == Some(&Value::Bool(true))
            })
            .map(|(id, _)| *id)
            .collect();
        for device in removed {
            if transport
                .envelope(&manifest.key_id, &device.to_string())
                .await?
                .is_some()
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Makes sure this device holds the manifest's content key: a new one
    /// (a device was removed) comes in this device's envelope. `false` when
    /// there is none for it: this device was removed.
    async fn has_key(
        &self,
        local: &mut Local,
        transport: &dyn SyncTransport,
        manifest: &Manifest,
        own: &KeyPair,
        me: DeviceId,
    ) -> Result<bool> {
        if local.keys.contains_key(&manifest.key_id) {
            return Ok(true);
        }
        let Some(envelope) = transport
            .envelope(&manifest.key_id, &me.to_string())
            .await?
        else {
            return Ok(false);
        };
        let content = keys::open_from(
            own,
            &envelope_context(manifest.workspace, &manifest.key_id, &me.to_string()),
            &envelope,
        )?;
        let content = keys::content_key(&content)?;
        verify(manifest, &content)?;
        local
            .keys
            .insert(manifest.key_id.clone(), keys::b64(&content));
        Ok(true)
    }

    /// The vault and the synced settings as records; `None` while the vault is locked.
    fn export(&self) -> Result<Option<Vec<Record>>> {
        let records = match self.vault.sync_read(records::export) {
            Ok(records) => records,
            Err(Error::Locked) => return Ok(None),
            Err(e) => return Err(e),
        };
        let mut all = records;
        all.push(records::export_settings(&self.settings.get()));
        Ok(Some(all))
    }

    /// Merges one sealed snapshot. One that is not readable, of another
    /// workspace, of an older key, or of a removed device is skipped: a
    /// storage cannot make a device take in what the content key did not seal.
    fn take_in(
        &self,
        local: &mut Local,
        manifest: &Manifest,
        content: &MasterKey,
        pulled: &Pulled,
        me: DeviceId,
    ) {
        let Some((header, body)) = open_snapshot(&pulled.bytes, manifest, content) else {
            log::info!("sync: a snapshot in the storage was skipped");
            return;
        };
        // One device's place holds its own snapshot: a copy put in another's
        // (by a device that has the key) would speak for that one.
        if pulled.from.is_some_and(|from| from != header.device) {
            log::info!("sync: a snapshot in another device's place was skipped");
            return;
        }
        if device_revoked(&local.replica, header.device) {
            return;
        }
        let now = now_ms();
        // Names before merging: a deletion blanks them.
        let names: BTreeMap<Uuid, String> = body
            .replica
            .objects
            .iter()
            .filter_map(|(id, theirs)| {
                let ours = local.replica.objects.get(id);
                ours.and_then(|o| records::label(&o.kind, &o.values()))
                    .or_else(|| records::label(&theirs.kind, &theirs.values()))
                    .map(|name| (*id, name))
            })
            .collect();
        let found = local.replica.merge(&body.replica);
        local.seen_devices.insert(header.device, body.synced_at);
        local
            .device_seen
            .insert(header.device, body.replica.seen.clone());
        // Into the journal, which syncs with the rest: a conflict is noticed
        // by the first device that merges both writes, and shown on all.
        for conflict in found {
            let id = conflict_id(&conflict);
            // Journalled already, or cleared from the journal.
            if local.replica.objects.contains_key(&id) {
                continue;
            }
            let secret = records::is_secret(&conflict.kind, &conflict.field);
            let shown = |v: &Value| if secret { Value::Null } else { v.clone() };
            let fields = [
                ("object", Value::from(conflict.object.to_string())),
                ("kind", Value::from(conflict.kind.clone())),
                ("field", Value::from(conflict.field.clone())),
                ("kept", shown(&conflict.kept)),
                ("lost", shown(&conflict.lost)),
                (
                    "keptBy",
                    Value::from(conflict.kept_stamp.device.to_string()),
                ),
                (
                    "lostBy",
                    Value::from(conflict.lost_stamp.device.to_string()),
                ),
                ("keptAt", Value::from(conflict.kept_stamp.hlc.ms)),
                ("lostAt", Value::from(conflict.lost_stamp.hlc.ms)),
                (
                    "label",
                    names
                        .get(&conflict.object)
                        .cloned()
                        .map_or(Value::Null, Value::from),
                ),
                ("noticedAt", Value::from(now)),
                ("secret", Value::Bool(secret)),
            ];
            local.replica.write(
                me,
                now,
                id,
                CONFLICT,
                fields.into_iter().map(|(k, v)| (k.to_owned(), v)),
            );
        }
    }

    /// Trims the journal to its newest entries.
    fn trim_journal(local: &mut Local, me: DeviceId) {
        let mut entries: Vec<(i64, Uuid)> = local
            .replica
            .live()
            .filter(|(_, o)| o.kind == CONFLICT)
            .map(|(id, o)| {
                (
                    o.value("noticedAt").and_then(Value::as_i64).unwrap_or(0),
                    *id,
                )
            })
            .collect();
        if entries.len() <= JOURNAL_MAX {
            return;
        }
        entries.sort();
        let now = now_ms();
        for (_, id) in &entries[..entries.len() - JOURNAL_MAX] {
            local.replica.delete(me, now, *id);
        }
    }

    /// Puts what the replica has into the vault and the settings, where it
    /// differs from what they had at the start of this sync. A record the
    /// person changed meanwhile is left for the next sync. Returns whether
    /// the vault changed, the records it could not take, and the settings
    /// if they changed.
    fn apply(
        &self,
        local: &mut Local,
        before: &[Record],
    ) -> Result<(bool, BTreeSet<Uuid>, Option<Settings>)> {
        let before: BTreeMap<Uuid, &Record> = before.iter().map(|r| (r.id, r)).collect();
        let mut upserts = Vec::new();
        let mut deletes = Vec::new();
        for (id, object) in &local.replica.objects {
            let Some(kind) = VAULT_KINDS.iter().find(|k| **k == object.kind) else {
                continue;
            };
            let here = before.get(id);
            if object.is_deleted() {
                if here.is_some() {
                    deletes.push((*id, *kind));
                }
                continue;
            }
            let values = object.values();
            // Only the fields that differ: a field this version does not
            // know never reaches serde, and one the vault fills in by
            // default stays.
            let wanted: BTreeMap<String, Value> = match here {
                Some(record) => values
                    .into_iter()
                    .filter(|(name, value)| record.values.get(name) != Some(value))
                    .collect(),
                None => values,
            };
            if !wanted.is_empty() {
                upserts.push(Record {
                    id: *id,
                    kind,
                    values: wanted,
                });
            }
        }
        let mut changed = false;
        let mut failed = BTreeSet::new();
        if !upserts.is_empty() || !deletes.is_empty() {
            let applied = self.vault.sync_change(|data| {
                // A record changed meanwhile is the person's: not touched.
                let now_here: BTreeMap<Uuid, Record> = records::export(data)
                    .into_iter()
                    .map(|r| (r.id, r))
                    .collect();
                let untouched = |id: &Uuid| now_here.get(id) == before.get(id).copied();
                let upserts: Vec<Record> = upserts
                    .iter()
                    .filter(|r| untouched(&r.id))
                    .cloned()
                    .collect();
                let deletes: Vec<(Uuid, &str)> = deletes
                    .iter()
                    .filter(|(id, _)| untouched(id))
                    .copied()
                    .collect();
                let now = now_ms();
                let mut applied = records::apply(data, &upserts, &deletes, now);
                let mended = if applied.changed + applied.deleted > 0 {
                    records::repair(data, now)
                } else {
                    0
                };
                applied.changed += mended;
                Ok(applied)
            })?;
            changed = applied.changed + applied.deleted > 0;
            failed = applied.failed;
        }
        // The settings.
        let mut settings_changed = None;
        if let Some(object) = local.replica.objects.get(&records::SETTINGS_ID)
            && object.kind == SETTINGS
        {
            let current = self.settings.get();
            let wanted = records::apply_settings(&current, &object.values());
            if wanted != current {
                settings_changed = Some(self.settings.set(wanted)?);
            }
        }
        Ok((changed, failed, settings_changed))
    }

    fn remember_view(&self, local: &Local) {
        let me = lock(&self.setup).device;
        let names: BTreeMap<Uuid, String> = local
            .replica
            .objects
            .iter()
            .filter(|(_, o)| o.kind == DEVICE)
            .filter_map(|(id, o)| Some((*id, o.value("name")?.as_str()?.to_owned())))
            .collect();
        let mut devices: Vec<DeviceView> = local
            .replica
            .live()
            .filter(|(_, o)| o.kind == DEVICE && o.value("revoked") != Some(&Value::Bool(true)))
            .map(|(id, o)| DeviceView {
                id: *id,
                name: names.get(id).cloned().unwrap_or_default(),
                platform: o
                    .value("platform")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                last_sync_at: if *id == me {
                    lock(&self.setup).last_sync_at
                } else {
                    local.seen_devices.get(id).copied()
                },
                this_device: *id == me,
            })
            .collect();
        // This device first, then the most recently seen.
        devices.sort_by_key(|d| {
            (
                !d.this_device,
                std::cmp::Reverse(d.last_sync_at),
                d.name.clone(),
            )
        });
        let name_of = |value: Option<&Value>| {
            value
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok())
                .and_then(|id| names.get(&id).cloned())
        };
        let text = |o: &model::Object, name: &str| {
            o.value(name).and_then(Value::as_str).map(str::to_owned)
        };
        let number =
            |o: &model::Object, name: &str| o.value(name).and_then(Value::as_i64).unwrap_or(0);
        let mut conflicts: Vec<ConflictView> = local
            .replica
            .live()
            .filter(|(_, o)| o.kind == CONFLICT)
            .map(|(id, o)| {
                let field = text(o, "field").unwrap_or_default();
                let kind = text(o, "kind").unwrap_or_default();
                let deletion = field == model::DELETED;
                let secret = o.value("secret") == Some(&Value::Bool(true));
                let shown = |name: &str| {
                    (!secret && !deletion).then(|| display(o.value(name).unwrap_or(&Value::Null)))
                };
                // The record's name as it is now; a deleted record has its
                // name blanked: the one it had when the conflict was noticed.
                let record = text(o, "object")
                    .and_then(|id| Uuid::parse_str(&id).ok())
                    .and_then(|id| local.replica.objects.get(&id));
                let label = record
                    .and_then(|r| records::label(&kind, &r.values()))
                    .or_else(|| text(o, "label"));
                ConflictView {
                    id: id.to_string(),
                    noticed_at: number(o, "noticedAt"),
                    label,
                    edited: deletion.then(|| text(o, "lost").unwrap_or_default()),
                    kept: shown("kept"),
                    lost: shown("lost"),
                    kept_by: name_of(o.value("keptBy")),
                    lost_by: name_of(o.value("lostBy")),
                    kept_at: number(o, "keptAt"),
                    lost_at: number(o, "lostAt"),
                    secret,
                    kind,
                    field,
                }
            })
            .collect();
        conflicts.sort_by_key(|c| std::cmp::Reverse((c.noticed_at, c.id.clone())));
        *lock(&self.view) = (devices, conflicts);
    }

    fn vault_stamp(&self) -> Option<(u64, Option<std::time::SystemTime>)> {
        std::fs::metadata(self.vault.file())
            .ok()
            .map(|m| (m.len(), m.modified().ok()))
    }

    fn remember_vault(&self) {
        let stamp = self.vault_stamp();
        lock(&self.watch).vault_stamp = stamp;
    }

    /// Syncs soon: something changed here.
    pub fn poke(&self) {
        self.poke.notify_one();
    }

    /// Runs for as long as Elti does: syncs when the vault or the settings
    /// changed here, every few minutes for what changed elsewhere, sooner
    /// again after a failure.
    pub async fn run(self: Arc<Self>) {
        let mut settings_seen = records::export_settings(&self.settings.get());
        // The first sync soon after starting.
        lock(&self.watch).next_at = now_ms() + 3_000;
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(10)) => {}
                _ = self.poke.notified() => {}
            }
            if !self.enabled() || lock(&self.setup).removed {
                continue;
            }
            let settings_now = records::export_settings(&self.settings.get());
            let vault_now = self.vault_stamp();
            let (due, vault_seen) = {
                let watch = lock(&self.watch);
                (now_ms() >= watch.next_at, watch.vault_stamp)
            };
            let changed = vault_now != vault_seen || settings_now != settings_seen;
            if (due || changed) && !self.vault.is_locked() {
                self.sync_now().await;
                settings_seen = records::export_settings(&self.settings.get());
            } else if self.vault.is_locked() && lock(&self.phase).0 != Phase::Locked {
                self.set_phase(Phase::Locked, None);
            }
        }
    }

    // ---- devices, the phrase, the journal ---------------------------------------------

    pub async fn rename_device(&self, name: &str) -> Result<SyncStatus> {
        let name = Self::check_name(name)?;
        self.save_setup(|s| s.name = name)?;
        if self.enabled() {
            return Ok(self.sync_now().await);
        }
        Ok(self.status())
    }

    /// Removes a device from the sync: a new content key for every other
    /// device and the recovery phrase, none for it. What it took before it
    /// was removed, it keeps.
    pub async fn remove_device(&self, device: Uuid) -> Result<SyncStatus> {
        {
            let _run = self.running.lock().await;
            let me = lock(&self.setup).device;
            if device == me {
                return Err(Error::coded(
                    "syncRemoveSelf",
                    "sync: to take this device out, turn sync off on it",
                    [],
                ));
            }
            let storage = self.storage_on()?;
            let transport = self.transport(&storage)?;
            let mut local = self.read_local()?;
            let manifest = existing(transport.as_ref()).await?;
            let own = KeyPair::from_secret(keys::from_b64_key(&local.device_secret)?);
            if !self
                .has_key(&mut local, transport.as_ref(), &manifest, &own, me)
                .await?
            {
                return Err(removed());
            }
            // What the others published first, so that every device still
            // in gets a key.
            let content = key_for(&local, &manifest.key_id)?;
            for pulled in transport.pull(me).await? {
                self.take_in(&mut local, &manifest, &content, &pulled, me);
            }
            if !local
                .replica
                .live()
                .any(|(id, o)| *id == device && o.kind == DEVICE)
            {
                return Err(Error::NotFound("device"));
            }
            local.replica.write(
                me,
                now_ms(),
                device,
                DEVICE,
                [("revoked".to_owned(), Value::Bool(true))],
            );
            self.rotate(&mut local, transport.as_ref(), &manifest, me)
                .await?;
            transport.remove_device(device).await?;
            local.seen_devices.remove(&device);
            local.device_seen.remove(&device);
            self.write_local(&local)?;
            self.remember_view(&local);
        }
        Ok(self.sync_now().await)
    }

    /// A new content key and epoch: envelopes for every device still in and
    /// for the recovery phrase, this device's snapshot sealed with it, then
    /// the manifest, then the old key's envelopes gone.
    async fn rotate(
        &self,
        local: &mut Local,
        transport: &dyn SyncTransport,
        old: &Manifest,
        me: DeviceId,
    ) -> Result<()> {
        let content = crypto::generate_key();
        let key_id = new_key_id();
        let workspace = old.workspace;
        for (id, object) in local.replica.live() {
            let recipient = match object.kind.as_str() {
                DEVICE if object.value("revoked") != Some(&Value::Bool(true)) => {
                    match object.value("wrapKey").and_then(Value::as_str) {
                        Some(key) => (id.to_string(), keys::from_b64_key(key)?),
                        None => continue,
                    }
                }
                WORKSPACE if *id == workspace => {
                    match object.value("recoveryKey").and_then(Value::as_str) {
                        Some(key) => ("recovery".to_owned(), keys::from_b64_key(key)?),
                        None => continue,
                    }
                }
                _ => continue,
            };
            let sealed = keys::seal_to(
                &recipient.1,
                &envelope_context(workspace, &key_id, &recipient.0),
                &content,
            )?;
            transport
                .put_envelope(&key_id, &recipient.0, sealed)
                .await?;
        }
        let manifest = Manifest {
            format: FORMAT,
            workspace,
            epoch: old.epoch + 1,
            key_id: key_id.clone(),
            check: check_for(&content, workspace, old.epoch + 1, &key_id)?,
        };
        local.keys.insert(key_id, keys::b64(&content));
        local.revision += 1;
        let snapshot = seal_snapshot(local, &manifest, me, &content)?;
        transport.push(me, snapshot, local.base.as_deref()).await?;
        if let Err(e) = transport.set_manifest(&manifest, Some(old)).await {
            // The write may have landed all the same (its answer lost, the
            // read after it failed). The new key's envelopes go only when
            // the storage really holds another device's manifest: dropped
            // while the manifest names their key, they would stop sync on
            // every device. Where that cannot be told, they stay (a few
            // small files, harmless).
            match transport.manifest().await {
                Ok(Some(there)) if there == manifest => {}
                Ok(Some(there)) if there.key_id != manifest.key_id => {
                    let _ = transport.drop_envelopes(&manifest.key_id).await;
                    return Err(e);
                }
                _ => return Err(e),
            }
        }
        transport.drop_envelopes(&old.key_id).await?;
        Ok(())
    }

    /// A new recovery phrase in place of the old one, which stops working.
    pub async fn new_recovery_phrase(&self) -> Result<Vec<String>> {
        let _run = self.running.lock().await;
        self.vault.ensure_unlocked()?;
        let storage = self.storage_on()?;
        let transport = self.transport(&storage)?;
        let mut local = self.read_local()?;
        let manifest = existing(transport.as_ref()).await?;
        let content = key_for(&local, &manifest.key_id)?;
        let me = lock(&self.setup).device;
        let recovery = crypto::random_bytes::<32>();
        let pair = KeyPair::from_secret(recovery);
        transport
            .put_envelope(
                &manifest.key_id,
                "recovery",
                keys::seal_to(
                    &pair.public,
                    &envelope_context(manifest.workspace, &manifest.key_id, "recovery"),
                    &content,
                )?,
            )
            .await?;
        local.replica.write(
            me,
            now_ms(),
            manifest.workspace,
            WORKSPACE,
            [(
                "recoveryKey".to_owned(),
                Value::from(keys::b64(&pair.public)),
            )],
        );
        local.revision += 1;
        let snapshot = seal_snapshot(&local, &manifest, me, &content)?;
        transport.push(me, snapshot, local.base.as_deref()).await?;
        self.write_local(&local)?;
        Ok(keys::phrase(&recovery)
            .into_iter()
            .map(str::to_owned)
            .collect())
    }

    /// Empties the journal, on every device.
    pub async fn clear_conflicts(&self) -> Result<SyncStatus> {
        {
            let _run = self.running.lock().await;
            let mut local = self.read_local()?;
            let me = lock(&self.setup).device;
            let now = now_ms();
            let entries: Vec<Uuid> = local
                .replica
                .live()
                .filter(|(_, o)| o.kind == CONFLICT)
                .map(|(id, _)| *id)
                .collect();
            for id in entries {
                local.replica.delete(me, now, id);
            }
            self.write_local(&local)?;
            self.remember_view(&local);
        }
        Ok(self.sync_now().await)
    }

    /// Turns sync off on this device: the others are told it left, and this
    /// device forgets the keys and the replica. The vault stays as it is.
    /// Where the storage cannot be reached, it is turned off here all the same.
    pub async fn turn_off(&self) -> Result<SyncStatus> {
        self.pair_cancel().await;
        let _run = self.running.lock().await;
        let on = {
            let setup = lock(&self.setup);
            setup.enabled && !setup.removed
        };
        if on && let Err(e) = self.say_goodbye().await {
            log::info!("sync: the other devices could not be told: {e}");
        }
        self.forget_local()?;
        self.set_phase(Phase::Off, None);
        Ok(self.status())
    }

    async fn say_goodbye(&self) -> Result<()> {
        let storage = self.storage_on()?;
        let transport = self.transport(&storage)?;
        let mut local = self.read_local()?;
        let manifest = existing(transport.as_ref()).await?;
        let content = key_for(&local, &manifest.key_id)?;
        let me = lock(&self.setup).device;
        local.replica.write(
            me,
            now_ms(),
            me,
            DEVICE,
            [("revoked".to_owned(), Value::Bool(true))],
        );
        local.revision += 1;
        let snapshot = seal_snapshot(&local, &manifest, me, &content)?;
        transport.push(me, snapshot, local.base.as_deref()).await?;
        Ok(())
    }

    /// The vault was erased: sync is turned off here without a word to the
    /// others, so that the erasing does not delete their records too.
    pub fn vault_erased(&self) {
        if self.enabled() || lock(&self.setup).removed {
            if let Err(e) = self.forget_local() {
                log::warn!("sync: could not be turned off after erasing the vault: {e}");
            }
            self.set_phase(Phase::Off, None);
        }
    }
}

enum Outcome {
    Synced,
    Locked,
    Removed,
}

#[derive(Serialize, Deserialize)]
struct PairAnswer {
    public: String,
    grant: String,
}

fn local_missing() -> Error {
    Error::coded(
        "syncLocalMissing",
        "sync: what this device knows of the sync is gone. Turn sync off and add this device again",
        [],
    )
}

fn removed() -> Error {
    Error::coded(
        "syncRemoved",
        "sync: this device was removed from the sync on another device",
        [],
    )
}

/// The manifest, which a storage set up for sync has.
async fn existing(transport: &dyn SyncTransport) -> Result<Manifest> {
    let manifest = transport.manifest().await?.ok_or_else(|| {
        Error::coded(
            "syncStorageEmpty",
            "sync: there is no Elti sync in this storage. Set it up on the device that has the data first",
            [],
        )
    })?;
    if manifest.format > FORMAT {
        return Err(Error::coded(
            "syncNewer",
            "sync: the storage was set up by a newer Elti. Update Elti on this device",
            [],
        ));
    }
    Ok(manifest)
}

/// Where nobody can be asked: a host key not known yet is refused, and so
/// is a question for a password.
struct Declines;

#[async_trait::async_trait]
impl Interaction for Declines {
    async fn confirm_host_key(
        &self,
        _: crate::interaction::HostKeyRequest,
    ) -> crate::interaction::HostKeyDecision {
        crate::interaction::HostKeyDecision::Reject
    }

    async fn prompt(
        &self,
        _: crate::interaction::AuthPrompt,
    ) -> Option<crate::interaction::PromptReply> {
        None
    }
}

/// Forgets the deleted records that every device still in the sync has
/// seen deleted, as their latest snapshots say. A device in the sync whose
/// snapshot this one has not read yet (one just added, one that never
/// published) keeps them all.
fn forget_tombstones(local: &mut Local, me: DeviceId) -> usize {
    let mut vectors: Vec<&BTreeMap<DeviceId, u64>> = Vec::new();
    for (id, object) in local.replica.live() {
        if object.kind != DEVICE || object.value("revoked") == Some(&Value::Bool(true)) {
            continue;
        }
        if *id == me {
            continue;
        }
        match local.device_seen.get(id) {
            Some(seen) => vectors.push(seen),
            None => return 0,
        }
    }
    let vectors: Vec<BTreeMap<DeviceId, u64>> = vectors.into_iter().cloned().collect();
    let mine = local.replica.seen.clone();
    local.replica.forget_deleted(|stamp| {
        std::iter::once(&mine)
            .chain(vectors.iter())
            .all(|seen| seen.get(&stamp.device).copied().unwrap_or(0) >= stamp.seq)
    })
}

fn place_of(storage: &Storage) -> String {
    match storage {
        Storage::Folder { path } => transport::FolderStore::open(path)
            .map(|f| f.root().display().to_string())
            .unwrap_or_else(|_| path.clone()),
        Storage::WebDav { url, .. } => webdav::WebDavStore::place(url),
        Storage::S3 {
            endpoint,
            region,
            bucket,
            prefix,
            ..
        } => s3::S3Store::place(&s3::S3Place {
            endpoint,
            region,
            bucket,
            prefix,
        }),
        Storage::Git { repo, branch, .. } => format!("{repo} ({})", branch_of(branch)),
    }
}

fn branch_of(branch: &str) -> &str {
    match branch.trim() {
        "" => git::DEFAULT_BRANCH,
        branch => branch,
    }
}

fn new_key_id() -> String {
    crypto::random_bytes::<8>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn check_context(workspace: Uuid, epoch: u32, key_id: &str) -> Vec<u8> {
    format!("elti-sync/check/{workspace}/{epoch}/{key_id}").into_bytes()
}

fn check_for(content: &MasterKey, workspace: Uuid, epoch: u32, key_id: &str) -> Result<String> {
    Ok(keys::b64(&crypto::seal_sync(
        content,
        &check_context(workspace, epoch, key_id),
        b"elti-sync",
    )?))
}

/// Whether `content` is the key the manifest names.
fn verify(manifest: &Manifest, content: &MasterKey) -> Result<()> {
    let sealed = data_encoding::BASE64
        .decode(manifest.check.as_bytes())
        .map_err(|_| {
            Error::coded(
                "syncManifestUnreadable",
                "sync: the manifest is damaged",
                [],
            )
        })?;
    let plain = crypto::open_sync(
        content,
        &check_context(manifest.workspace, manifest.epoch, &manifest.key_id),
        &sealed,
    )?;
    if plain != b"elti-sync" {
        return Err(Error::coded(
            "syncManifestUnreadable",
            "sync: the manifest is damaged",
            [],
        ));
    }
    Ok(())
}

fn envelope_context(workspace: Uuid, key_id: &str, recipient: &str) -> Vec<u8> {
    format!("elti-sync/envelope/{workspace}/{key_id}/{recipient}").into_bytes()
}

fn request_context(id: &str) -> Vec<u8> {
    format!("elti-sync/pair-request/{id}").into_bytes()
}

fn answer_context(id: &str) -> Vec<u8> {
    format!("elti-sync/pair-answer/{id}").into_bytes()
}

fn grant_key_for(
    code: &PairingCode,
    own: &KeyPair,
    theirs: &[u8; 32],
    new_side: bool,
) -> Result<MasterKey> {
    Ok(keys::grant_key(&*code.key()?, own, theirs, new_side))
}

fn key_for(local: &Local, key_id: &str) -> Result<MasterKey> {
    local
        .keys
        .get(key_id)
        .ok_or_else(removed)
        .and_then(|k| keys::from_b64_key(k))
}

/// The same id for the same conflict, whichever device notices it.
fn conflict_id(c: &Conflict) -> Uuid {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(b"elti-sync-conflict");
    hash.update(c.object.as_bytes());
    hash.update(c.field.as_bytes());
    for stamp in [&c.kept_stamp, &c.lost_stamp] {
        hash.update(stamp.device.as_bytes());
        hash.update(stamp.seq.to_be_bytes());
    }
    let digest = hash.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_random_bytes(bytes).into_uuid()
}

fn device_revoked(replica: &Replica, device: DeviceId) -> bool {
    replica
        .objects
        .get(&device)
        .is_some_and(|o| o.kind == DEVICE && o.value("revoked") == Some(&Value::Bool(true)))
}

/// This device's own record: its name, what it is, the public half of its
/// wrapping key. Written only where something changed.
fn write_device(replica: &mut Replica, me: DeviceId, name: &str, own: &KeyPair, now: i64) {
    replica.write(
        me,
        now,
        me,
        DEVICE,
        [
            ("name".to_owned(), Value::from(name)),
            ("platform".to_owned(), Value::from(platform())),
            ("wrapKey".to_owned(), Value::from(keys::b64(&own.public))),
            ("revoked".to_owned(), Value::Bool(false)),
        ],
    );
}

/// Writes the fields of records that differ from what `before` says they
/// were (all of them for a record it does not know).
fn record(
    replica: &mut Replica,
    me: DeviceId,
    now: i64,
    current: &[Record],
    before: impl Fn(&Uuid) -> Option<BTreeMap<String, Value>>,
) {
    for r in current {
        let was = before(&r.id);
        let changed: Vec<(String, Value)> = r
            .values
            .iter()
            .filter(|(name, value)| was.as_ref().and_then(|w| w.get(*name)) != Some(*value))
            .map(|(n, v)| (n.clone(), v.clone()))
            .collect();
        if !changed.is_empty() {
            replica.write(me, now, r.id, r.kind, changed);
        }
    }
}

/// Deletes the records among `were` that are not `current` any more.
fn record_deletions<'a>(
    replica: &mut Replica,
    me: DeviceId,
    now: i64,
    were: impl Iterator<Item = &'a Uuid>,
    current: &[Record],
    keep: &BTreeSet<Uuid>,
) {
    let here: BTreeSet<Uuid> = current.iter().map(|r| r.id).collect();
    let gone: Vec<Uuid> = were
        .filter(|id| !here.contains(id) && !keep.contains(id) && **id != records::SETTINGS_ID)
        .copied()
        .collect();
    for id in gone {
        replica.delete(me, now, id);
    }
}

fn seal_snapshot(
    local: &Local,
    manifest: &Manifest,
    me: DeviceId,
    content: &MasterKey,
) -> Result<Vec<u8>> {
    let header = SnapshotHeader {
        format: FORMAT,
        schema: SCHEMA,
        workspace: manifest.workspace,
        epoch: manifest.epoch,
        key_id: manifest.key_id.clone(),
        device: me,
        revision: local.revision,
    };
    let head = serde_json::to_vec(&header)?;
    let body = Zeroizing::new(serde_json::to_vec(&SnapshotBody {
        synced_at: now_ms(),
        replica: local.replica.clone(),
    })?);
    let sealed = crypto::seal_sync(content, &head, &body)?;
    let mut out = SNAPSHOT_MAGIC.to_vec();
    out.extend((head.len() as u32).to_be_bytes());
    out.extend(head);
    out.extend(sealed);
    Ok(out)
}

/// A snapshot's header and body, if it is of this workspace and sealed
/// with the manifest's key under that very header.
fn open_snapshot(
    bytes: &[u8],
    manifest: &Manifest,
    content: &MasterKey,
) -> Option<(SnapshotHeader, SnapshotBody)> {
    let rest = bytes.strip_prefix(SNAPSHOT_MAGIC)?;
    let (len, rest) = rest.split_first_chunk::<4>()?;
    let len = u32::from_be_bytes(*len) as usize;
    if rest.len() < len {
        return None;
    }
    let (head, sealed) = rest.split_at(len);
    let header: SnapshotHeader = serde_json::from_slice(head).ok()?;
    if header.workspace != manifest.workspace
        || header.key_id != manifest.key_id
        || header.format > FORMAT
        || header.schema > SCHEMA
    {
        return None;
    }
    let plain = Zeroizing::new(crypto::open_sync(content, head, sealed).ok()?);
    let body: SnapshotBody = serde_json::from_slice(&plain).ok()?;
    Some((header, body))
}

/// A value for the journal, short: text as it is, anything else as JSON.
fn display(value: &Value) -> String {
    let text = match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    if text.chars().count() > 200 {
        let cut: String = text.chars().take(200).collect();
        format!("{cut}…")
    } else {
        text
    }
}

/// The modules of a QR code for `text`.
pub fn qr(text: &str) -> Vec<Vec<bool>> {
    let Ok(code) = qrcode::QrCode::new(text.as_bytes()) else {
        return Vec::new();
    };
    let width = code.width();
    code.to_colors()
        .chunks(width)
        .map(|row| row.iter().map(|c| *c == qrcode::Color::Dark).collect())
        .collect()
}

/// What the operating system calls this device: the computer's name, or
/// the kind of phone.
pub fn default_device_name() -> String {
    let name = if cfg!(target_os = "macos") {
        std::process::Command::new("scutil")
            .args(["--get", "ComputerName"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
    } else if cfg!(windows) {
        std::env::var("COMPUTERNAME").ok()
    } else if cfg!(target_os = "ios") {
        Some("iPhone".to_owned())
    } else if cfg!(target_os = "android") {
        Some("Android".to_owned())
    } else {
        std::fs::read_to_string("/etc/hostname")
            .ok()
            .map(|s| s.trim().to_owned())
            .or_else(|| std::env::var("HOSTNAME").ok())
    };
    name.filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "Elti".to_owned())
}

#[cfg(test)]
mod live_tests;
#[cfg(test)]
mod tests;
