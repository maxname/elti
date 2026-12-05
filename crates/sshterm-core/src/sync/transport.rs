//! Where synced snapshots go. The storage is not trusted: everything it
//! holds but the manifest's ids is sealed before it gets there (`super`).
//!
//! Two shapes of storage are behind one trait, [`SyncTransport`]:
//!
//! - **The user's own storage** ([`Shared`] over a [`BlobStore`]): a folder
//!   that iCloud Drive, Dropbox, OneDrive or an Android folder syncs, and in
//!   the next version WebDAV, S3 and Git. Such a storage cannot be trusted to
//!   take a write only over the version it was made on, so each device writes
//!   only its own snapshot and reads everyone else's: no two devices ever
//!   write the same file, and a cloud drive has nothing to make a "conflicted
//!   copy" of.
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

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::model::DeviceId;
use crate::error::{Error, Result};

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

/// Which storage. Written in the sync settings (`sync.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Storage {
    /// A folder that a cloud drive keeps in sync; Elti uses a folder named
    /// "Elti Sync" in it.
    #[serde(rename_all = "camelCase")]
    Folder { path: String },
}

impl Storage {
    /// What to show of it: the folder's path.
    pub fn place(&self) -> String {
        match self {
            Storage::Folder { path } => path.clone(),
        }
    }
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
    async fn set_manifest(&self, manifest: &Manifest) -> Result<()>;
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
    async fn get(&self, path: &str) -> Result<Option<Vec<u8>>>;
    /// Writes a whole file, so that a reader sees the old one or the new one.
    async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()>;
    /// Removing what is not there is not an error.
    async fn delete(&self, path: &str) -> Result<()>;
}

/// Each name in a path is ours (ids, hex, a code's letters): anything else
/// would be a bug, and must not reach a file system or a URL.
fn checked(path: &str) -> Result<&str> {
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
        match self.store.get("manifest.json").await? {
            None => Ok(None),
            Some(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| {
                Error::coded(
                    "syncManifestUnreadable",
                    "sync: the storage has a manifest.json that is not Elti's",
                    [],
                )
            }),
        }
    }

    async fn set_manifest(&self, manifest: &Manifest) -> Result<()> {
        self.store
            .put("manifest.json", serde_json::to_vec_pretty(manifest)?)
            .await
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

fn expand_home(path: &str) -> PathBuf {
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
pub fn open(storage: &Storage) -> Result<Box<dyn SyncTransport>> {
    match storage {
        Storage::Folder { path } => Ok(Box::new(Shared::new(FolderStore::open(path)?))),
    }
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
    async fn set_manifest(&self, _: &Manifest) -> Result<()> {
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
}
