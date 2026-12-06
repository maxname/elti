//! Where synced snapshots go. The storage is not trusted: everything it
//! holds but the manifest's ids is sealed before it gets there (`super`).
//!
//! Two shapes of storage are behind one trait, [`SyncTransport`]:
//!
//! - **The user's own storage** ([`Shared`] over a [`BlobStore`]): a folder
//!   that iCloud Drive, Dropbox, OneDrive or an Android folder syncs, a
//!   WebDAV server (`super::webdav`), an S3 bucket (`super::s3`) or a Git
//!   repository (`super::git`). Not every such storage can be trusted to take
//!   a write only over the version it was made on, so each device writes
//!   only its own snapshot and reads everyone else's: no two devices ever
//!   write the same file, and a cloud drive has nothing to make a "conflicted
//!   copy" of. The one file every device may write, the manifest, is written
//!   over the version read ([`BlobStore::put_if`]) where the storage checks
//!   versions (an ETag, a Git push), and read back after writing everywhere.
//!
//! - **Elti's server** ([`EltiServer`], docs/adr/0001-paid-services.md): one
//!   head snapshot per workspace, published with `If-Match` on the revision
//!   it was made on. A publish over a head that moved comes back
//!   [`Pushed::Stale`]: the engine pulls the new head, merges, and publishes
//!   again. Only the interface is here; the server is a task of its own.
//!
//! The engine does not care which: it merges whatever snapshots it is given.
//!
//! Layout of a shared storage, under its root:
//!
//! ```text
//! manifest.json                   which workspace, key epoch and key id
//! devices/<device>.snap           each device's complete snapshot
//! keys/<key id>/<device>.env      the content key for each device
//! keys/<key id>/recovery.env      … and for the recovery phrase
//! pair/<code id>.req, .resp       adding a device
//! ```

use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sha2::Digest;
use uuid::Uuid;

use super::model::DeviceId;
use crate::error::{Error, Result};
use crate::ssh::SshContext;

/// What the storage says about the sync it holds. Not secret: ids, the
/// epoch, and a check that only the content key opens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: u32,
    pub workspace: Uuid,
    /// Goes up each time the content key is replaced (a device removed).
    pub epoch: u32,
    /// Names the content key of this epoch, and the folder of its envelopes.
    pub key_id: String,
    /// A known text sealed with the content key: a key that opens it is the
    /// key of this sync.
    pub check: String,
}

/// How a publish went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pushed {
    /// Published; the revision the storage gave it, where it gives one.
    Published { revision: Option<String> },
    /// Someone published first (Elti's server): pull, merge and publish again.
    Stale,
}

/// Which storage. Written in the sync settings (`sync.json`), without the
/// password or secret key: those come along when sync is turned on, and are
/// kept in the vault from then on (`super::SyncEngine`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Storage {
    /// A folder that a cloud drive keeps in sync; Elti uses a folder named
    /// "Elti Sync" in it.
    #[serde(rename_all = "camelCase")]
    Folder { path: String },
    /// A folder on a WebDAV server (Nextcloud, ownCloud, a NAS, `rclone
    /// serve webdav`); Elti uses a folder named "Elti Sync" in it.
    #[serde(rename = "webdav", rename_all = "camelCase")]
    WebDav {
        url: String,
        username: String,
        #[serde(default, skip_serializing)]
        password: Option<String>,
    },
    /// A bucket of Amazon S3 or of a storage that speaks its API (MinIO,
    /// Cloudflare R2, Backblaze B2, Wasabi); the files go under `prefix`.
    #[serde(rename = "s3", rename_all = "camelCase")]
    S3 {
        /// Empty for Amazon S3 itself.
        endpoint: String,
        region: String,
        bucket: String,
        prefix: String,
        access_key: String,
        #[serde(default, skip_serializing)]
        secret_key: Option<String>,
    },
    /// A branch of a Git repository: a path or `file://` URL on this device,
    /// or a path on an SSH host of the vault, reached as a session to it is.
    #[serde(rename_all = "camelCase")]
    Git {
        repo: String,
        host: Option<Uuid>,
        branch: String,
    },
}

impl Storage {
    /// The password or secret key that came with it, if it did.
    pub fn secret(&self) -> Option<&str> {
        match self {
            Storage::WebDav { password, .. } => password.as_deref(),
            Storage::S3 { secret_key, .. } => secret_key.as_deref(),
            _ => None,
        }
    }

    /// Whether it needs a password or secret key, kept in the vault.
    pub fn needs_secret(&self) -> bool {
        matches!(self, Storage::WebDav { .. } | Storage::S3 { .. })
    }

    /// The same storage without its secret, to be written down.
    pub fn without_secret(&self) -> Storage {
        let mut bare = self.clone();
        match &mut bare {
            Storage::WebDav { password, .. } => *password = None,
            Storage::S3 { secret_key, .. } => *secret_key = None,
            _ => {}
        }
        bare
    }

    /// The same storage with `secret`, where it takes one.
    pub fn with_secret(&self, secret: Option<String>) -> Storage {
        let mut full = self.clone();
        match &mut full {
            Storage::WebDav { password, .. } => *password = secret,
            Storage::S3 { secret_key, .. } => *secret_key = secret,
            _ => {}
        }
        full
    }

    /// Whether `other` is the same place, whatever secret either carries.
    pub fn same_place(&self, other: &Storage) -> bool {
        self.without_secret() == other.without_secret()
    }
}

/// What a storage promises about a write made over the version that was
/// read (`If-Match`, `If-None-Match: *`, a push that must fast-forward).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Writes {
    /// Such a write is refused when the file changed meanwhile.
    Checked,
    /// The storage takes every write as it comes: two devices changing the
    /// manifest at the same moment (both setting up, both removing a
    /// device) could undo each other. Reading it back catches most of it.
    Unchecked,
}

/// What a write over a version came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Written {
    Done,
    /// The file was not as expected: changed since it was read, or there
    /// already when it was to be made.
    Changed,
}

/// What a write expects to find.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Over<'a> {
    /// No file yet.
    Nothing,
    /// The file at the version read.
    Version(&'a str),
}

/// What a storage needs besides its settings: the password or secret key,
/// a connection to an SSH host, a folder of this device for a copy of a Git
/// repository.
#[derive(Clone)]
pub struct Access {
    pub secret: Option<String>,
    pub ssh: Option<SshContext>,
    pub cache_dir: PathBuf,
}

/// A sealed snapshot as it came from the storage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pulled {
    /// The device whose place it was in (`devices/<id>.snap`), where the
    /// storage keeps one per device; its header must name the same device.
    /// `None` for Elti's server, whose head any device may have published.
    pub from: Option<DeviceId>,
    pub bytes: Vec<u8>,
}

/// What sync exchanges with a storage, whatever it is.
#[async_trait]
pub trait SyncTransport: Send + Sync {
    async fn manifest(&self) -> Result<Option<Manifest>>;
    /// Writes the manifest: a new one (`over` is `None`) only where there is
    /// none (`syncStorageInUse` otherwise), a changed one only over `over`
    /// as it is still there (`syncStorageChanged` otherwise).
    async fn set_manifest(&self, manifest: &Manifest, over: Option<&Manifest>) -> Result<()>;
    /// Whether the storage checks a write made over a version, found by
    /// trying; `None` where that does not apply (a folder on this device).
    async fn writes(&self) -> Result<Option<Writes>> {
        Ok(None)
    }
    /// The sealed snapshots to merge: every other device's on a shared
    /// storage, the head on Elti's server.
    async fn pull(&self, me: DeviceId) -> Result<Vec<Pulled>>;
    /// Publishes this device's complete sealed snapshot, made on `base` (the
    /// revision last pulled, where the storage has revisions).
    async fn push(&self, me: DeviceId, snapshot: Vec<u8>, base: Option<&str>) -> Result<Pushed>;
    /// Takes a removed device's snapshot out.
    async fn remove_device(&self, device: DeviceId) -> Result<()>;
    /// A content key sealed for one device (or "recovery").
    async fn put_envelope(&self, key_id: &str, recipient: &str, bytes: Vec<u8>) -> Result<()>;
    async fn envelope(&self, key_id: &str, recipient: &str) -> Result<Option<Vec<u8>>>;
    /// Every envelope of a key no longer in use.
    async fn drop_envelopes(&self, key_id: &str) -> Result<()>;
    /// The requests and answers of adding a device.
    async fn put_mail(&self, name: &str, bytes: Vec<u8>) -> Result<()>;
    async fn mail(&self, name: &str) -> Result<Option<Vec<u8>>>;
    async fn drop_mail(&self, name: &str) -> Result<()>;
}

/// A storage of named files in folders: all a shared storage needs to do.
/// Paths are relative, `/`-separated, made of safe names only ([`checked`]).
#[async_trait]
pub trait BlobStore: Send + Sync {
    /// The names of the files in a folder; none for a folder not there.
    async fn list(&self, dir: &str) -> Result<Vec<String>>;
    /// An operation of sync begins (it reads the manifest first): a store
    /// that keeps a copy (Git) brings it up to date, so that what follows
    /// starts from what the storage has now.
    async fn refresh(&self) -> Result<()> {
        Ok(())
    }
    async fn get(&self, path: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.get_versioned(path).await?.map(|(bytes, _)| bytes))
    }
    /// A file and its version (an ETag, a Git object id), where the storage
    /// gives one.
    async fn get_versioned(&self, path: &str) -> Result<Option<(Vec<u8>, Option<String>)>>;
    /// Writes a whole file, so that a reader sees the old one or the new one.
    async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()>;
    /// Writes a whole file only if it is as `over` says. A storage that does
    /// not check versions ([`Writes::Unchecked`]) compares first and writes
    /// after, which leaves a moment for another device in between.
    async fn put_if(&self, path: &str, bytes: Vec<u8>, over: Over<'_>) -> Result<Written>;
    /// Removing what is not there is not an error.
    async fn delete(&self, path: &str) -> Result<()>;
    /// What the storage promises ([`Writes`]); `None` where that does not
    /// apply. Servers that may or may not check are tried ([`try_writes`]).
    async fn writes(&self) -> Result<Option<Writes>> {
        Ok(None)
    }
}

/// Whether `store` refuses a write over a version that is not there: a
/// file is made, made again, and written over a wrong and a right version,
/// in a folder of its own that is removed after.
pub(crate) async fn try_writes(store: &dyn BlobStore) -> Result<Writes> {
    let path = format!("probe/{}", Uuid::new_v4().simple());
    let outcome = async {
        if store.put_if(&path, b"one".to_vec(), Over::Nothing).await? != Written::Done {
            return Ok(Writes::Unchecked);
        }
        if store.put_if(&path, b"two".to_vec(), Over::Nothing).await? != Written::Changed {
            return Ok(Writes::Unchecked);
        }
        let Some((_, Some(version))) = store.get_versioned(&path).await? else {
            return Ok(Writes::Unchecked);
        };
        let wrong = format!("\"{}\"", Uuid::new_v4().simple());
        if store
            .put_if(&path, b"three".to_vec(), Over::Version(&wrong))
            .await?
            != Written::Changed
        {
            return Ok(Writes::Unchecked);
        }
        if store
            .put_if(&path, b"four".to_vec(), Over::Version(&version))
            .await?
            != Written::Done
        {
            return Ok(Writes::Unchecked);
        }
        Ok(Writes::Checked)
    }
    .await;
    let _ = store.delete(&path).await;
    outcome
}

/// The version of a file where the storage has none of its own: its hash.
pub(crate) fn content_version(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes)
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// [`BlobStore::put_if`] for a storage that does not check versions: a look
/// and then the write.
pub(crate) async fn put_if_unchecked(
    store: &dyn BlobStore,
    path: &str,
    bytes: Vec<u8>,
    over: Over<'_>,
) -> Result<Written> {
    let now = store.get_versioned(path).await?;
    let fine = match (over, &now) {
        (Over::Nothing, None) => true,
        (Over::Version(wanted), Some((_, Some(version)))) => wanted == version,
        _ => false,
    };
    if !fine {
        return Ok(Written::Changed);
    }
    store.put(path, bytes).await?;
    Ok(Written::Done)
}

/// Each name in a path is ours (ids, hex, a code's letters): anything else
/// would be a bug, and must not reach a file system or a URL.
pub(crate) fn checked(path: &str) -> Result<&str> {
    let fine = !path.is_empty()
        && path.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
        });
    if fine {
        Ok(path)
    } else {
        Err(Error::invalid(format!("sync: not a storage path: {path}")))
    }
}

const SNAPSHOT_SUFFIX: &str = ".snap";
const MANIFEST: &str = "manifest.json";

fn storage_in_use() -> Error {
    Error::coded(
        "syncStorageInUse",
        "sync: this storage has Elti's sync in it already: join it instead",
        [],
    )
}

fn storage_changed() -> Error {
    Error::coded(
        "syncStorageChanged",
        "sync: another device changed the sync in the storage at the same moment. Try again",
        [],
    )
}

fn manifest_unreadable() -> Error {
    Error::coded(
        "syncManifestUnreadable",
        "sync: the storage has a manifest.json that is not Elti's",
        [],
    )
}

/// The layout of a shared storage over any [`BlobStore`].
pub struct Shared<B> {
    store: B,
}

impl<B: BlobStore> Shared<B> {
    pub fn new(store: B) -> Self {
        Self { store }
    }
}

#[async_trait]
impl<B: BlobStore> SyncTransport for Shared<B> {
    async fn manifest(&self) -> Result<Option<Manifest>> {
        self.store.refresh().await?;
        match self.store.get(MANIFEST).await? {
            None => Ok(None),
            Some(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| manifest_unreadable()),
        }
    }

    async fn set_manifest(&self, manifest: &Manifest, over: Option<&Manifest>) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(manifest)?;
        let now = self.store.get_versioned(MANIFEST).await?;
        // What the write answers is not the last word. A refusal
        // (`Written::Changed`) can be our own write: sent again after its
        // answer was lost on the way (a timeout, a dropped connection),
        // and refused because it is there already. An error can follow a
        // write that landed, every retry after it failing. What is there
        // decides.
        let answer: Result<Written> = match (over, now) {
            (None, Some(_)) => return Err(storage_in_use()),
            (None, None) => self.store.put_if(MANIFEST, bytes, Over::Nothing).await,
            (Some(_), None) => return Err(storage_changed()),
            (Some(old), Some((there, version))) => {
                let there: Manifest =
                    serde_json::from_slice(&there).map_err(|_| manifest_unreadable())?;
                if there != *old {
                    return Err(storage_changed());
                }
                match version {
                    Some(version) => {
                        self.store
                            .put_if(MANIFEST, bytes, Over::Version(&version))
                            .await
                    }
                    // A server that names no versions: written over what
                    // was just compared.
                    None => self
                        .store
                        .put(MANIFEST, bytes)
                        .await
                        .map(|()| Written::Done),
                }
            }
        };
        // Read back. The manifest there is ours: written, whatever the
        // answer said. It is another: a device wrote first (a refusal), or
        // wrote after us on a storage that does not check versions, where
        // the last of two writers wins and the other learns it here.
        let there = self.manifest().await;
        match (answer, there) {
            (_, Ok(Some(there))) if there == *manifest => Ok(()),
            (Err(e), _) => Err(e),
            (Ok(_), Err(e)) => Err(e),
            (Ok(_), Ok(_)) => Err(if over.is_none() {
                storage_in_use()
            } else {
                storage_changed()
            }),
        }
    }

    async fn writes(&self) -> Result<Option<Writes>> {
        self.store.writes().await
    }

    async fn pull(&self, me: DeviceId) -> Result<Vec<Pulled>> {
        let mine = format!("{me}{SNAPSHOT_SUFFIX}");
        let mut out = Vec::new();
        for name in self.store.list("devices").await? {
            // A cloud drive's "conflicted copy", a file left by hand: not
            // a snapshot of ours.
            let Some(id) = name.strip_suffix(SNAPSHOT_SUFFIX) else {
                continue;
            };
            let Ok(from) = Uuid::parse_str(id) else {
                continue;
            };
            if name == mine {
                continue;
            }
            if let Some(bytes) = self.store.get(checked(&format!("devices/{name}"))?).await? {
                out.push(Pulled {
                    from: Some(from),
                    bytes,
                });
            }
        }
        Ok(out)
    }

    async fn push(&self, me: DeviceId, snapshot: Vec<u8>, _base: Option<&str>) -> Result<Pushed> {
        self.store
            .put(&format!("devices/{me}{SNAPSHOT_SUFFIX}"), snapshot)
            .await?;
        Ok(Pushed::Published { revision: None })
    }

    async fn remove_device(&self, device: DeviceId) -> Result<()> {
        self.store
            .delete(&format!("devices/{device}{SNAPSHOT_SUFFIX}"))
            .await
    }

    async fn put_envelope(&self, key_id: &str, recipient: &str, bytes: Vec<u8>) -> Result<()> {
        self.store
            .put(checked(&format!("keys/{key_id}/{recipient}.env"))?, bytes)
            .await
    }

    async fn envelope(&self, key_id: &str, recipient: &str) -> Result<Option<Vec<u8>>> {
        self.store
            .get(checked(&format!("keys/{key_id}/{recipient}.env"))?)
            .await
    }

    async fn drop_envelopes(&self, key_id: &str) -> Result<()> {
        let dir = format!("keys/{key_id}");
        for name in self.store.list(checked(&dir)?).await? {
            if let Ok(path) = checked(&format!("{dir}/{name}")) {
                self.store.delete(path).await?;
            }
        }
        Ok(())
    }

    async fn put_mail(&self, name: &str, bytes: Vec<u8>) -> Result<()> {
        self.store
            .put(checked(&format!("pair/{name}"))?, bytes)
            .await
    }

    async fn mail(&self, name: &str) -> Result<Option<Vec<u8>>> {
        self.store.get(checked(&format!("pair/{name}"))?).await
    }

    async fn drop_mail(&self, name: &str) -> Result<()> {
        self.store.delete(checked(&format!("pair/{name}"))?).await
    }
}

// ---- a folder --------------------------------------------------------------------

/// The folder Elti keeps its files in, inside the one chosen.
pub const FOLDER_NAME: &str = "Elti Sync";

/// A folder on this device that a cloud drive keeps in sync: iCloud Drive,
/// Dropbox, OneDrive, Google Drive, Syncthing, a folder of an Android file
/// provider with a path. Elti does not know or care which.
pub struct FolderStore {
    root: PathBuf,
}

impl FolderStore {
    /// The store in `chosen`: its "Elti Sync" folder, or `chosen` itself
    /// when that is the "Elti Sync" folder already. The folder chosen has
    /// to be there; the one inside is made when first written.
    pub fn open(chosen: &str) -> Result<Self> {
        let chosen = chosen.trim();
        let path = expand_home(chosen);
        if chosen.is_empty() || !path.is_dir() {
            return Err(Error::coded(
                "syncFolderMissing",
                format!("sync: there is no folder at {chosen}"),
                [("path", chosen.to_owned())],
            ));
        }
        let root = if path.file_name().is_some_and(|n| n == FOLDER_NAME) {
            path
        } else {
            path.join(FOLDER_NAME)
        };
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn failed(&self, error: std::io::Error) -> Error {
        let path = self.root.display().to_string();
        Error::coded(
            "syncFolderFailed",
            format!("sync: {path}: {error}"),
            [("path", path), ("reason", error.to_string())],
        )
    }
}

pub(crate) fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix("~/").or((path == "~").then_some("")) {
        Some(rest) => std::env::home_dir()
            .map(|home| home.join(rest))
            .unwrap_or_else(|| PathBuf::from(path)),
        None => PathBuf::from(path),
    }
}

#[async_trait]
impl BlobStore for FolderStore {
    async fn list(&self, dir: &str) -> Result<Vec<String>> {
        let mut names = Vec::new();
        let mut entries = match tokio::fs::read_dir(self.root.join(checked(dir)?)).await {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(names),
            Err(e) => return Err(self.failed(e)),
        };
        while let Some(entry) = entries.next_entry().await.map_err(|e| self.failed(e))? {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.starts_with('.') && entry.file_type().await.is_ok_and(|t| t.is_file()) {
                names.push(name);
            }
        }
        names.sort();
        Ok(names)
    }

    async fn get(&self, path: &str) -> Result<Option<Vec<u8>>> {
        match tokio::fs::read(self.root.join(checked(path)?)).await {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(self.failed(e)),
        }
    }

    async fn get_versioned(&self, path: &str) -> Result<Option<(Vec<u8>, Option<String>)>> {
        Ok(self.get(path).await?.map(|bytes| {
            let version = content_version(&bytes);
            (bytes, Some(version))
        }))
    }

    async fn put_if(&self, path: &str, bytes: Vec<u8>, over: Over<'_>) -> Result<Written> {
        put_if_unchecked(self, path, bytes, over).await
    }

    async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()> {
        let target = self.root.join(checked(path)?);
        let dir = target.parent().unwrap_or(&self.root).to_path_buf();
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| self.failed(e))?;
        // Written beside and renamed over: a cloud drive (or another device
        // reading) never sees half a file. The dot keeps it out of `list`.
        let name = target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let temp = dir.join(format!(".{name}.{}.tmp", Uuid::new_v4().simple()));
        let written = async {
            tokio::fs::write(&temp, &bytes).await?;
            tokio::fs::rename(&temp, &target).await
        }
        .await;
        if let Err(e) = written {
            let _ = tokio::fs::remove_file(&temp).await;
            return Err(self.failed(e));
        }
        Ok(())
    }

    async fn delete(&self, path: &str) -> Result<()> {
        match tokio::fs::remove_file(self.root.join(checked(path)?)).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(self.failed(e)),
            _ => Ok(()),
        }
    }
}

/// A cloud drive's folder found on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudFolder {
    /// The drive's own name: "iCloud Drive", "Dropbox".
    pub name: String,
    pub path: String,
}

/// The folders of cloud drives that are on this device, where they usually
/// are, to offer before a folder is looked for by hand.
pub fn cloud_folders() -> Vec<CloudFolder> {
    let Some(home) = std::env::home_dir() else {
        return Vec::new();
    };
    let mut found: Vec<(String, PathBuf)> = Vec::new();
    if cfg!(target_os = "macos") {
        found.push((
            "iCloud Drive".into(),
            home.join("Library/Mobile Documents/com~apple~CloudDocs"),
        ));
        // Dropbox, OneDrive and Google Drive live here on recent macOS.
        if let Ok(entries) = std::fs::read_dir(home.join("Library/CloudStorage")) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let path = entry.path();
                let shown = if name.starts_with("Dropbox") {
                    "Dropbox"
                } else if name.starts_with("OneDrive") {
                    "OneDrive"
                } else if name.starts_with("GoogleDrive") {
                    found.push(("Google Drive".into(), path.join("My Drive")));
                    continue;
                } else {
                    continue;
                };
                found.push((shown.into(), path));
            }
        }
    }
    if let Ok(path) = std::env::var("OneDrive") {
        found.push(("OneDrive".into(), PathBuf::from(path)));
    }
    found.push(("Dropbox".into(), home.join("Dropbox")));
    found.push(("OneDrive".into(), home.join("OneDrive")));
    let mut seen = std::collections::BTreeSet::new();
    found
        .into_iter()
        .filter(|(_, path)| path.is_dir() && seen.insert(path.clone()))
        .map(|(name, path)| CloudFolder {
            name,
            path: path.display().to_string(),
        })
        .collect()
}

/// The transport for a storage setting.
pub fn open(storage: &Storage, access: &Access) -> Result<Arc<dyn SyncTransport>> {
    let secret = || {
        storage
            .secret()
            .map(str::to_owned)
            .or_else(|| access.secret.clone())
            .ok_or_else(|| {
                Error::coded(
                    "syncSecretMissing",
                    "sync: the password of the storage is not in the vault. Turn sync off and set it up again",
                    [],
                )
            })
    };
    Ok(match storage {
        Storage::Folder { path } => Arc::new(Shared::new(FolderStore::open(path)?)),
        Storage::WebDav { url, username, .. } => Arc::new(Shared::new(
            super::webdav::WebDavStore::open(url, username, &secret()?)?,
        )),
        Storage::S3 {
            endpoint,
            region,
            bucket,
            prefix,
            access_key,
            ..
        } => Arc::new(Shared::new(super::s3::S3Store::open(
            &super::s3::S3Place {
                endpoint,
                region,
                bucket,
                prefix,
            },
            access_key,
            &secret()?,
        )?)),
        Storage::Git { repo, host, branch } => Arc::new(Shared::new(super::git::GitStore::open(
            repo, *host, branch, access,
        )?)),
    })
}

// ---- Elti's server ---------------------------------------------------------------

/// Sync through Elti's server, for those who pay for it (MAK-146,
/// docs/adr/0001-paid-services.md). Only the interface for now: every call
/// says the server is not there yet. How each call maps onto the API:
///
/// - [`manifest`](SyncTransport::manifest): the workspace, its key epoch and
///   this device's key envelope.
/// - [`pull`](SyncTransport::pull): the head revision's ciphertext.
/// - [`push`](SyncTransport::push): an upload reservation with `If-Match:
///   <base>` and an idempotency key, then the publish; a head that moved is
///   [`Pushed::Stale`].
/// - envelopes: the key envelopes of the device keys, per member epoch.
/// - mail: the requests of a new device, verified by a trusted one.
///
/// Snapshots are the same as on a shared storage: a complete replica sealed
/// with the workspace, epoch, schema and revision as associated data.
pub struct EltiServer {
    pub endpoint: String,
}

fn server_not_yet() -> Error {
    Error::coded(
        "syncServerNotYet",
        "sync through Elti's server is not available yet",
        [],
    )
}

#[async_trait]
impl SyncTransport for EltiServer {
    async fn manifest(&self) -> Result<Option<Manifest>> {
        Err(server_not_yet())
    }
    async fn set_manifest(&self, _: &Manifest, _: Option<&Manifest>) -> Result<()> {
        Err(server_not_yet())
    }
    async fn pull(&self, _: DeviceId) -> Result<Vec<Pulled>> {
        Err(server_not_yet())
    }
    async fn push(&self, _: DeviceId, _: Vec<u8>, _: Option<&str>) -> Result<Pushed> {
        Err(server_not_yet())
    }
    async fn remove_device(&self, _: DeviceId) -> Result<()> {
        Err(server_not_yet())
    }
    async fn put_envelope(&self, _: &str, _: &str, _: Vec<u8>) -> Result<()> {
        Err(server_not_yet())
    }
    async fn envelope(&self, _: &str, _: &str) -> Result<Option<Vec<u8>>> {
        Err(server_not_yet())
    }
    async fn drop_envelopes(&self, _: &str) -> Result<()> {
        Err(server_not_yet())
    }
    async fn put_mail(&self, _: &str, _: Vec<u8>) -> Result<()> {
        Err(server_not_yet())
    }
    async fn mail(&self, _: &str) -> Result<Option<Vec<u8>>> {
        Err(server_not_yet())
    }
    async fn drop_mail(&self, _: &str) -> Result<()> {
        Err(server_not_yet())
    }
}

/// A write whose answer is lost on the way, for the tests of every
/// storage: the manifest's write lands, its answer never comes, and the
/// write is sent again, as a retry after a timeout or a dropped connection
/// sends it; what the storage answers that second write is what the caller
/// gets. On a storage that checks versions that is a refusal, the first
/// write being there already.
#[cfg(test)]
pub(crate) mod lost_answers {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use async_trait::async_trait;
    use uuid::Uuid;

    use super::*;

    pub struct LosesAnswers<B> {
        inner: B,
        /// How many of the manifest's writes are still to lose their answer.
        pub to_lose: Arc<AtomicUsize>,
        /// Retries the storage refused.
        pub refused: Arc<AtomicUsize>,
    }

    impl<B> LosesAnswers<B> {
        pub fn new(inner: B, to_lose: usize) -> Self {
            Self {
                inner,
                to_lose: Arc::new(AtomicUsize::new(to_lose)),
                refused: Arc::new(AtomicUsize::new(0)),
            }
        }
    }

    #[async_trait]
    impl<B: BlobStore> BlobStore for LosesAnswers<B> {
        async fn list(&self, dir: &str) -> Result<Vec<String>> {
            self.inner.list(dir).await
        }
        async fn refresh(&self) -> Result<()> {
            self.inner.refresh().await
        }
        async fn get_versioned(&self, path: &str) -> Result<Option<(Vec<u8>, Option<String>)>> {
            self.inner.get_versioned(path).await
        }
        async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()> {
            self.inner.put(path, bytes).await
        }
        async fn put_if(&self, path: &str, bytes: Vec<u8>, over: Over<'_>) -> Result<Written> {
            let first = self.inner.put_if(path, bytes.clone(), over).await?;
            let lose = path == MANIFEST
                && first == Written::Done
                && self
                    .to_lose
                    .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1))
                    .is_ok();
            if !lose {
                return Ok(first);
            }
            let again = self.inner.put_if(path, bytes, over).await?;
            if again == Written::Changed {
                self.refused.fetch_add(1, Ordering::SeqCst);
            }
            Ok(again)
        }
        async fn delete(&self, path: &str) -> Result<()> {
            self.inner.delete(path).await
        }
        async fn writes(&self) -> Result<Option<Writes>> {
            self.inner.writes().await
        }
    }

    pub fn manifest(epoch: u32) -> Manifest {
        Manifest {
            format: 1,
            workspace: Uuid::from_u128(7),
            epoch,
            key_id: format!("k{epoch}"),
            check: "c".into(),
        }
    }

    fn code(result: Result<()>) -> String {
        result.unwrap_err().describe().code
    }

    /// On `store`, empty: making the manifest and changing it, each write's
    /// answer lost and the write sent again, both succeed; a write over a
    /// manifest that is not there any more is still refused. `refuses`:
    /// whether the storage refuses the second write (it checks versions,
    /// or compares first) rather than writing it again.
    pub async fn a_lost_answer_is_not_a_conflict<B: BlobStore>(store: B, refuses: bool) {
        let store = LosesAnswers::new(store, 2);
        let refused = store.refused.clone();
        let shared = Shared::new(store);
        shared.set_manifest(&manifest(1), None).await.unwrap();
        shared
            .set_manifest(&manifest(2), Some(&manifest(1)))
            .await
            .unwrap();
        assert_eq!(shared.manifest().await.unwrap(), Some(manifest(2)));
        // The test is of what it means: the storage refused both retries
        // (or, not checking versions, wrote them again).
        assert_eq!(refused.load(Ordering::SeqCst), if refuses { 2 } else { 0 });
        assert_eq!(
            code(shared.set_manifest(&manifest(3), Some(&manifest(1))).await),
            "syncStorageChanged"
        );
        assert_eq!(
            code(shared.set_manifest(&manifest(1), None).await),
            "syncStorageInUse"
        );
        assert_eq!(shared.manifest().await.unwrap(), Some(manifest(2)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("elti-sync-folder-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn a_folder_keeps_whole_files_and_lists_only_its_own() {
        let dir = scratch();
        let store = FolderStore::open(dir.to_str().unwrap()).unwrap();
        assert_eq!(store.root(), dir.join(FOLDER_NAME));
        assert!(store.list("devices").await.unwrap().is_empty());
        assert_eq!(store.get("devices/a.snap").await.unwrap(), None);
        store.put("devices/a.snap", b"one".to_vec()).await.unwrap();
        store.put("devices/a.snap", b"two".to_vec()).await.unwrap();
        assert_eq!(store.get("devices/a.snap").await.unwrap().unwrap(), b"two");
        // What a cloud drive or a person leaves there.
        std::fs::write(dir.join(FOLDER_NAME).join("devices/.a.snap.tmp"), b"half").unwrap();
        std::fs::create_dir(dir.join(FOLDER_NAME).join("devices/sub")).unwrap();
        assert_eq!(store.list("devices").await.unwrap(), vec!["a.snap"]);
        store.delete("devices/a.snap").await.unwrap();
        store.delete("devices/a.snap").await.unwrap();
        assert!(store.list("devices").await.unwrap().is_empty());
        // The "Elti Sync" folder chosen itself is used as it is.
        let inside = FolderStore::open(dir.join(FOLDER_NAME).to_str().unwrap()).unwrap();
        assert_eq!(inside.root(), dir.join(FOLDER_NAME));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_folder_that_is_not_there_says_so() {
        let error = FolderStore::open("/nowhere/at/all")
            .err()
            .unwrap()
            .describe();
        assert_eq!(error.code, "syncFolderMissing");
        assert_eq!(error.args["path"], "/nowhere/at/all");
        assert_eq!(
            FolderStore::open("  ").err().unwrap().describe().code,
            "syncFolderMissing"
        );
    }

    #[tokio::test]
    async fn paths_are_only_ever_our_own_names() {
        let dir = scratch();
        let store = FolderStore::open(dir.to_str().unwrap()).unwrap();
        for bad in ["../x", "a/../../x", "/etc/passwd", "a//b", ".hidden", ""] {
            assert!(store.get(bad).await.is_err(), "{bad} was taken");
            assert!(store.put(bad, vec![]).await.is_err(), "{bad} was written");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_shared_storage_hands_each_device_the_others_snapshots() {
        let dir = scratch();
        let shared = Shared::new(FolderStore::open(dir.to_str().unwrap()).unwrap());
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        assert_eq!(shared.manifest().await.unwrap(), None);
        shared.push(a, b"from a".to_vec(), None).await.unwrap();
        shared.push(b, b"from b".to_vec(), None).await.unwrap();
        // Dropbox's copy of a file two devices wrote at once.
        std::fs::write(
            dir.join(FOLDER_NAME)
                .join(format!("devices/{a} (conflicted copy).snap")),
            b"junk",
        )
        .unwrap();
        let pulled = |from, bytes: &[u8]| Pulled {
            from: Some(from),
            bytes: bytes.to_vec(),
        };
        assert_eq!(shared.pull(a).await.unwrap(), vec![pulled(b, b"from b")]);
        assert_eq!(shared.pull(b).await.unwrap(), vec![pulled(a, b"from a")]);
        shared.remove_device(b).await.unwrap();
        assert!(shared.pull(a).await.unwrap().is_empty());

        shared
            .put_envelope("k1", "recovery", b"e".to_vec())
            .await
            .unwrap();
        assert_eq!(
            shared.envelope("k1", "recovery").await.unwrap().unwrap(),
            b"e"
        );
        shared.drop_envelopes("k1").await.unwrap();
        assert_eq!(shared.envelope("k1", "recovery").await.unwrap(), None);
        shared.put_mail("ABCD.req", b"r".to_vec()).await.unwrap();
        assert_eq!(shared.mail("ABCD.req").await.unwrap().unwrap(), b"r");
        shared.drop_mail("ABCD.req").await.unwrap();
        assert_eq!(shared.mail("ABCD.req").await.unwrap(), None);

        std::fs::write(dir.join(FOLDER_NAME).join("manifest.json"), b"{}").unwrap();
        assert_eq!(
            shared.manifest().await.unwrap_err().describe().code,
            "syncManifestUnreadable"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn manifest(epoch: u32) -> Manifest {
        Manifest {
            format: 1,
            workspace: Uuid::from_u128(7),
            epoch,
            key_id: format!("k{epoch}"),
            check: "c".into(),
        }
    }

    #[tokio::test]
    async fn the_manifest_is_made_once_and_changed_only_over_what_was_read() {
        let dir = scratch();
        let shared = Shared::new(FolderStore::open(dir.to_str().unwrap()).unwrap());
        assert_eq!(shared.writes().await.unwrap(), None);
        shared.set_manifest(&manifest(1), None).await.unwrap();
        // A second device setting up in the same storage.
        assert_eq!(
            shared
                .set_manifest(&manifest(1), None)
                .await
                .unwrap_err()
                .describe()
                .code,
            "syncStorageInUse"
        );
        // A rotation made on a manifest that is not there any more.
        assert_eq!(
            shared
                .set_manifest(&manifest(3), Some(&manifest(2)))
                .await
                .unwrap_err()
                .describe()
                .code,
            "syncStorageChanged"
        );
        shared
            .set_manifest(&manifest(2), Some(&manifest(1)))
            .await
            .unwrap();
        assert_eq!(shared.manifest().await.unwrap(), Some(manifest(2)));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_write_over_a_version_on_a_folder_compares_first() {
        let dir = scratch();
        let store = FolderStore::open(dir.to_str().unwrap()).unwrap();
        assert_eq!(
            store
                .put_if("a", b"1".to_vec(), Over::Nothing)
                .await
                .unwrap(),
            Written::Done
        );
        assert_eq!(
            store
                .put_if("a", b"2".to_vec(), Over::Nothing)
                .await
                .unwrap(),
            Written::Changed
        );
        let (_, version) = store.get_versioned("a").await.unwrap().unwrap();
        let version = version.unwrap();
        assert_eq!(
            store
                .put_if("a", b"3".to_vec(), Over::Version("other"))
                .await
                .unwrap(),
            Written::Changed
        );
        assert_eq!(
            store
                .put_if("a", b"3".to_vec(), Over::Version(&version))
                .await
                .unwrap(),
            Written::Done
        );
        // Comparing first looks right one write at a time, which is why a
        // folder is never tried ([`BlobStore::writes`] is `None` for it);
        // trying leaves nothing behind.
        assert_eq!(try_writes(&store).await.unwrap(), Writes::Checked);
        assert!(store.list("probe").await.unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_secret_is_never_written_down_or_shown() {
        let storage = Storage::WebDav {
            url: "https://dav.example/".into(),
            username: "me".into(),
            password: Some("hunter2".into()),
        };
        let json = serde_json::to_string(&storage).unwrap();
        assert!(!json.contains("hunter2"), "{json}");
        let back: Storage = serde_json::from_str(
            r#"{"kind":"webdav","url":"https://dav.example/","username":"me","password":"pw"}"#,
        )
        .unwrap();
        assert_eq!(back.secret(), Some("pw"));
        assert!(back.same_place(&storage));
        assert_eq!(back.without_secret().secret(), None);
        let s3: Storage = serde_json::from_str(
            r#"{"kind":"s3","endpoint":"","region":"eu-west-1","bucket":"b","prefix":"","accessKey":"AK","secretKey":"SK"}"#,
        )
        .unwrap();
        assert_eq!(s3.secret(), Some("SK"));
        assert!(!serde_json::to_string(&s3).unwrap().contains("SK\""));
        let git: Storage = serde_json::from_str(
            r#"{"kind":"git","repo":"/srv/sync.git","host":null,"branch":""}"#,
        )
        .unwrap();
        assert!(!git.needs_secret());
    }

    #[tokio::test]
    async fn elti_server_is_an_interface_for_now() {
        let server = EltiServer {
            endpoint: "https://api.elti.sh/v1".into(),
        };
        assert_eq!(
            server
                .pull(Uuid::new_v4())
                .await
                .unwrap_err()
                .describe()
                .code,
            "syncServerNotYet"
        );
    }

    #[tokio::test]
    async fn a_lost_answer_on_a_folder_is_not_a_conflict() {
        let dir = scratch();
        // A folder compares first, so it refuses the second write.
        lost_answers::a_lost_answer_is_not_a_conflict(
            FolderStore::open(dir.to_str().unwrap()).unwrap(),
            true,
        )
        .await;
        std::fs::remove_dir_all(dir).unwrap();
    }

    proptest::proptest! {
        #![proptest_config(proptest::prelude::ProptestConfig::with_cases(64))]
        /// Any run of manifest writes, any of them losing its answer, some
        /// made over a manifest that is not there: each write over what is
        /// there succeeds, each other is refused, and the manifest is the
        /// last one that succeeded.
        #[test]
        fn a_lost_answer_never_turns_a_write_into_a_conflict_nor_a_conflict_into_a_write(
            steps in proptest::collection::vec((proptest::bool::ANY, proptest::bool::ANY), 1..10)
        ) {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let dir = scratch();
                let store = lost_answers::LosesAnswers::new(
                    FolderStore::open(dir.to_str().unwrap()).unwrap(),
                    0,
                );
                let to_lose = store.to_lose.clone();
                let shared = Shared::new(store);
                let mut there: Option<Manifest> = None;
                for (n, (lose, stale)) in steps.into_iter().enumerate() {
                    let next = lost_answers::manifest(n as u32 + 1);
                    to_lose.store(usize::from(lose), std::sync::atomic::Ordering::SeqCst);
                    let over = if stale {
                        Some(lost_answers::manifest(999))
                    } else {
                        there.clone()
                    };
                    let result = shared.set_manifest(&next, over.as_ref()).await;
                    if stale {
                        assert_eq!(result.unwrap_err().describe().code, "syncStorageChanged");
                    } else {
                        result.unwrap();
                        there = Some(next);
                    }
                    assert_eq!(shared.manifest().await.unwrap(), there);
                }
                std::fs::remove_dir_all(dir).unwrap();
            });
        }
    }
}
