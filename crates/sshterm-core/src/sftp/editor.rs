//! Private working copies of files and conditional replacement over SFTP.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use russh_sftp::client::error::Error as SftpError;
use russh_sftp::protocol::StatusCode;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, watch};

use super::*;

const FILE_LIMIT: usize = 8 * 1024 * 1024;
const TEXT_LIMIT: usize = 512 * 1024;
const MAX_WATCHES: usize = 8;
const POLL: Duration = Duration::from_millis(450);
const VERIFY_CONTENT: Duration = Duration::from_secs(10);

type Fingerprint = [u8; 32];

#[derive(Default)]
pub(super) struct EditState {
    closed: bool,
    watching: HashMap<Id, Watch>,
    comparisons: Vec<TempDir>,
}

impl EditState {
    pub(super) fn close(&mut self) {
        self.closed = true;
        self.watching.clear();
        self.comparisons.clear();
    }
}

struct Watch {
    current: Arc<Mutex<String>>,
    stop: watch::Sender<bool>,
    action: mpsc::Sender<EditRequest>,
}

struct EditRequest {
    action: EditAction,
    connection: Option<Box<(SftpSession, SshClient)>>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditAction {
    Replace,
    KeepBoth,
    Reload,
    Retry,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum EditStatus {
    Watching {
        saved: bool,
    },
    Uploading,
    Conflict {
        local: FileEntry,
        remote: Option<FileEntry>,
    },
    Failed {
        error: Described,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditEvent {
    pub id: Id,
    pub path: String,
    #[serde(flatten)]
    pub status: EditStatus,
}

pub type EditSink = Arc<dyn Fn(EditEvent) + Send + Sync>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CompareSource {
    Local { path: PathBuf },
    Remote { id: SftpId, path: String },
}

#[derive(Serialize)]
pub struct Comparison {
    pub left: String,
    pub right: String,
}

struct Snapshot {
    bytes: Vec<u8>,
    entry: FileEntry,
    attrs: FileAttributes,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct LocalVersion {
    digest: Fingerprint,
    stamp: LocalStamp,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct LocalStamp {
    size: u64,
    modified: Option<SystemTime>,
    created: Option<SystemTime>,
}

impl Snapshot {
    fn digest(&self) -> Fingerprint {
        Sha256::digest(&self.bytes).into()
    }

    fn version(&self) -> RemoteVersion {
        RemoteVersion::of(self.digest(), &self.attrs)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct RemoteVersion {
    digest: Fingerprint,
    modified: Option<u32>,
    permissions: Option<u32>,
    owner: Option<u32>,
    group: Option<u32>,
}

impl RemoteVersion {
    fn of(digest: Fingerprint, attrs: &FileAttributes) -> Self {
        Self {
            digest,
            modified: attrs.mtime,
            permissions: attrs.permissions,
            owner: attrs.uid,
            group: attrs.gid,
        }
    }
}
impl SftpManager {
    /// Opens a private working copy. The session owns its watcher and the
    /// working copy is removed when the watcher stops.
    pub async fn edit_file(
        &self,
        id: SftpId,
        path: String,
        watch_id: Id,
        text_extension: bool,
        launch: impl FnOnce(&Path) -> Result<()>,
        sink: EditSink,
    ) -> Result<()> {
        let session = self.session(id)?;
        let original = remote_snapshot(&session.sftp, &path)
            .await
            .map_err(|error| session.explain(error))?
            .ok_or_else(|| not_regular(&path))?;
        let temp = private_folder()?;
        let working = temp
            .path()
            .join(working_name(&original.entry.name, text_extension));
        tokio::fs::write(&working, &original.bytes).await?;
        let local_version = LocalVersion {
            digest: original.digest(),
            stamp: local_stamp(&working).await?,
        };
        let mut edits = lock(&session.edits);
        if edits.closed {
            return Err(Error::Cancelled);
        }
        if edits
            .watching
            .values()
            .any(|edit| *lock(&edit.current) == path)
        {
            return Err(Error::coded(
                "fileEditAlready",
                "this file is already being watched",
                [],
            ));
        }
        if edits.watching.len() >= MAX_WATCHES || edits.watching.contains_key(&watch_id) {
            return Err(watch_limit());
        }
        launch(&working)?;
        let (stop, cancelled) = watch::channel(false);
        let (action, actions) = mpsc::channel(1);
        let current = Arc::new(Mutex::new(path.clone()));
        edits.watching.insert(
            watch_id,
            Watch {
                current: Arc::clone(&current),
                stop,
                action,
            },
        );
        tokio::spawn(
            EditLoop {
                id: watch_id,
                remote: path,
                current,
                working,
                _temp: temp,
                sftp: Arc::clone(&session.sftp),
                reconnected: None,
                sink,
                remote_version: Some(original.version()),
                local_version,
                last_read: Instant::now(),
                observed: None,
                blocked: None,
            }
            .run(cancelled, actions),
        );
        Ok(())
    }

    pub fn edit_action(&self, id: SftpId, watch_id: Id, action: EditAction) -> Result<()> {
        let session = lock(&self.sessions)
            .get(&id)
            .cloned()
            .ok_or(Error::Cancelled)?;
        let edits = lock(&session.edits);
        let watch = edits.watching.get(&watch_id).ok_or(Error::Cancelled)?;
        watch
            .action
            .try_send(EditRequest {
                action,
                connection: None,
            })
            .map_err(|_| Error::Cancelled)
    }

    /// Retry with a fresh SFTP channel. The working copy remains with its tab
    /// and the original fingerprint is still used for the next upload.
    pub async fn retry_edit(&self, ctx: &SshContext, id: SftpId, watch_id: Id) -> Result<()> {
        let session = lock(&self.sessions)
            .get(&id)
            .cloned()
            .ok_or(Error::Cancelled)?;
        let (action, mut cancelled) = {
            let edits = lock(&session.edits);
            let watch = edits.watching.get(&watch_id).ok_or(Error::Cancelled)?;
            (watch.action.clone(), watch.stop.subscribe())
        };
        let connection = tokio::select! {
            biased;
            _ = cancelled.changed() => return Err(Error::Cancelled),
            connection = async {
                let client = SshClient::connect(ctx, session.host).await?;
                let sftp = open_channel(&client).await?;
                Ok::<_, Error>((sftp, client))
            } => connection?,
        };
        action
            .try_send(EditRequest {
                action: EditAction::Retry,
                connection: Some(Box::new(connection)),
            })
            .map_err(|_| Error::Cancelled)
    }

    pub fn stop_edit(&self, id: SftpId, watch_id: Id) {
        let session = lock(&self.sessions).get(&id).cloned();
        if let Some(session) = session {
            lock(&session.edits).watching.remove(&watch_id);
        }
    }

    /// The built-in view receives UTF-8. An external tool receives two
    /// disposable copies, with the Files session owning their lifetime.
    pub async fn compare_files(
        &self,
        id: SftpId,
        path: &str,
        other: CompareSource,
        launch: Option<impl FnOnce(&Path, &Path) -> Result<()>>,
    ) -> Result<Option<Comparison>> {
        let session = self.session(id)?;
        let left = remote_snapshot(&session.sftp, path)
            .await?
            .ok_or_else(|| not_regular(path))?;
        let (right, right_name) = match other {
            CompareSource::Local { path } => (local_bytes(&path).await?, file_name(&path)?),
            CompareSource::Remote { id, path } => {
                let other = self.session(id)?;
                let file = remote_snapshot(&other.sftp, &path)
                    .await?
                    .ok_or_else(|| not_regular(&path))?;
                (file.bytes, file.entry.name)
            }
        };
        let Some(launch) = launch else {
            return Ok(Some(Comparison {
                left: compare_text(left.bytes)?,
                right: compare_text(right)?,
            }));
        };
        let temp = private_folder()?;
        let left_path = temp
            .path()
            .join(format!("left-{}", working_name(&left.entry.name, false)));
        let right_path = temp
            .path()
            .join(format!("right-{}", working_name(&right_name, false)));
        tokio::try_join!(
            tokio::fs::write(&left_path, left.bytes),
            tokio::fs::write(&right_path, right)
        )?;
        let mut edits = lock(&session.edits);
        if edits.closed {
            return Err(Error::Cancelled);
        }
        launch(&left_path, &right_path)?;
        edits.comparisons.push(temp);
        Ok(None)
    }
}

struct EditLoop {
    id: Id,
    remote: String,
    current: Arc<Mutex<String>>,
    working: PathBuf,
    _temp: TempDir,
    sftp: Arc<SftpSession>,
    reconnected: Option<SshClient>,
    sink: EditSink,
    remote_version: Option<RemoteVersion>,
    local_version: LocalVersion,
    last_read: Instant,
    observed: Option<LocalVersion>,
    blocked: Option<Blocked>,
}

enum Blocked {
    Conflict(Option<RemoteVersion>),
    Failed,
}

impl EditLoop {
    async fn run(
        mut self,
        mut cancelled: watch::Receiver<bool>,
        mut actions: mpsc::Receiver<EditRequest>,
    ) {
        self.emit(EditStatus::Watching { saved: false });
        loop {
            let request = tokio::select! {
                biased;
                _ = cancelled.changed() => break,
                action = actions.recv() => {
                    let Some(action) = action else { break };
                    Some(action)
                }
                _ = tokio::time::sleep(POLL), if self.blocked.is_none() => None,
            };
            if *cancelled.borrow() {
                break;
            }
            let action = request.map(|request| {
                if let Some(connection) = request.connection {
                    let (sftp, client) = *connection;
                    self.sftp = Arc::new(sftp);
                    self.reconnected = Some(client);
                }
                request.action
            });
            if let Err(error) = self.step(action, &cancelled).await {
                if matches!(error, Error::Cancelled) && *cancelled.borrow() {
                    break;
                }
                self.blocked = Some(Blocked::Failed);
                self.emit(EditStatus::Failed {
                    error: error.describe(),
                });
            }
        }
        if let Some(client) = self.reconnected.take() {
            // Unlink the working copy before the SSH goodbye.
            drop(self._temp);
            client.disconnect().await;
        }
    }

    async fn step(
        &mut self,
        action: Option<EditAction>,
        cancelled: &watch::Receiver<bool>,
    ) -> Result<()> {
        let stamp = match local_stamp(&self.working).await {
            Err(Error::Io(error))
                if error.kind() == std::io::ErrorKind::NotFound && action.is_none() =>
            {
                // Some editors temporarily remove the name while saving.
                self.observed = None;
                return Ok(());
            }
            other => other?,
        };
        // Most polls make just one stat call. Verify the bytes periodically
        // too, for editors that preserve both the size and timestamp.
        if action.is_none()
            && self.observed.is_none()
            && stamp == self.local_version.stamp
            && self.last_read.elapsed() < VERIFY_CONTENT
        {
            return Ok(());
        }
        let file = match tokio::fs::File::open(&self.working).await {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && action.is_none() => {
                self.observed = None;
                return Ok(());
            }
            other => other?,
        };
        let bytes = read_bounded(file).await?;
        self.last_read = Instant::now();
        let version = LocalVersion {
            stamp,
            digest: Sha256::digest(&bytes).into(),
        };
        if action.is_none() {
            if version == self.local_version {
                self.observed = None;
                return Ok(());
            }
            if self.observed.replace(version) != Some(version) {
                return Ok(());
            }
        }
        let reload = matches!(action, Some(EditAction::Reload));
        let copy = matches!(action, Some(EditAction::KeepBoth));
        let allowed = match (&self.blocked, action) {
            (Some(Blocked::Conflict(expected)), Some(EditAction::Replace | EditAction::Reload)) => {
                *expected
            }
            (Some(Blocked::Conflict(_)), Some(EditAction::KeepBoth)) => None,
            (Some(Blocked::Failed), Some(EditAction::Retry)) | (None, None) => self.remote_version,
            _ => return Ok(()),
        };
        let current = remote_snapshot(&self.sftp, &self.remote).await?;
        let found = current.as_ref().map(Snapshot::version);
        if !copy && found != allowed {
            self.conflict(&bytes, current.as_ref());
            return Ok(());
        }
        if *cancelled.borrow() {
            return Err(Error::Cancelled);
        }
        if reload {
            let Some(current) = current else {
                self.conflict(&bytes, None);
                return Ok(());
            };
            replace_local(&self.working, &current.bytes).await?;
            self.local_version = LocalVersion {
                stamp: local_stamp(&self.working).await?,
                digest: current.digest(),
            };
            self.remote_version = found;
            self.observed = None;
            self.blocked = None;
            self.emit(EditStatus::Watching { saved: false });
            return Ok(());
        }

        self.emit(EditStatus::Uploading);
        let result = conditional_write(
            &self.sftp,
            &self.remote,
            &bytes,
            if copy {
                Destination::KeepBoth(
                    found
                        .or(self.remote_version)
                        .and_then(|version| version.permissions),
                )
            } else {
                Destination::Replace(found)
            },
            version.digest,
            cancelled,
        )
        .await?;
        match result {
            Written::Conflict(snapshot) => self.conflict(&bytes, snapshot.as_ref()),
            Written::Done(path, remote_version) => {
                if self.remote != path {
                    lock(&self.current).clone_from(&path);
                    self.remote = path;
                }
                self.remote_version = Some(remote_version);
                self.local_version = version;
                self.observed = None;
                self.blocked = None;
                self.emit(EditStatus::Watching { saved: true });
            }
        }
        Ok(())
    }

    fn emit(&self, status: EditStatus) {
        (self.sink)(EditEvent {
            id: self.id,
            path: self.remote.clone(),
            status,
        });
    }

    fn conflict(&mut self, bytes: &[u8], remote: Option<&Snapshot>) {
        self.blocked = Some(Blocked::Conflict(remote.map(Snapshot::version)));
        self.emit(EditStatus::Conflict {
            local: FileEntry {
                name: self
                    .remote
                    .rsplit('/')
                    .next()
                    .unwrap_or(&self.remote)
                    .to_owned(),
                path: self.working.to_string_lossy().into_owned(),
                kind: FileKind::File,
                size: bytes.len() as u64,
                modified: std::fs::metadata(&self.working)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|stamp| stamp.as_secs() as i64),
                permissions: None,
                is_link: false,
            },
            remote: remote.map(|file| file.entry.clone()),
        });
    }
}

fn watch_limit() -> Error {
    Error::coded(
        "fileEditLimit",
        "this Files tab has too many open working copies",
        [],
    )
}

fn too_large() -> Error {
    Error::coded(
        "fileEditTooLarge",
        "the file exceeds the working copy size limit",
        [],
    )
}

fn not_regular(path: &str) -> Error {
    Error::coded(
        "fileEditRegular",
        format!("{path} is not a regular file"),
        [("path", path.to_owned())],
    )
}

/// Temporary directories themselves are private, including on Unix systems
/// with a permissive umask. Windows creates them under the user's temp path.
fn private_folder() -> Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("elti-files-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    Ok(builder.tempdir()?)
}

fn working_name(name: &str, text_extension: bool) -> String {
    // The source is a server-side name, not a local path. Prefixing also
    // avoids reserved Windows device names such as NUL and AUX.
    let safe: String = name
        .chars()
        .take(55)
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let safe = safe.trim_end_matches(['.', ' ']);
    // Never ask the OS to open an executable, link or script by association.
    let suffix = if text_extension && !safe.to_ascii_lowercase().ends_with(".txt") {
        ".txt"
    } else {
        ""
    };
    format!("elti-{safe}{suffix}")
}

async fn local_bytes(path: &Path) -> Result<Vec<u8>> {
    local_stamp(path).await?;
    read_bounded(tokio::fs::File::open(path).await?).await
}

async fn local_stamp(path: &Path) -> Result<LocalStamp> {
    let attributes = tokio::fs::symlink_metadata(path).await?;
    if !attributes.is_file() {
        return Err(not_regular(&path.to_string_lossy()));
    }
    if attributes.len() > FILE_LIMIT as u64 {
        return Err(too_large());
    }
    Ok(LocalStamp {
        size: attributes.len(),
        modified: attributes.modified().ok(),
        created: attributes.created().ok(),
    })
}

async fn read_bounded(file: impl AsyncRead + Unpin) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    if bytes.len() > FILE_LIMIT {
        return Err(too_large());
    }
    Ok(bytes)
}

fn missing(error: &SftpError) -> bool {
    matches!(error, SftpError::Status(status) if status.status_code == StatusCode::NoSuchFile)
}

async fn remote_snapshot(sftp: &SftpSession, path: &str) -> Result<Option<Snapshot>> {
    let attrs = match sftp.symlink_metadata(path).await {
        Ok(value) => value,
        Err(error) if missing(&error) => return Ok(None),
        Err(error) => return Err(at("read", path, error.into())),
    };
    if attrs.file_type() != FileType::File {
        return Err(not_regular(path));
    }
    if attrs.size.unwrap_or_default() > FILE_LIMIT as u64 {
        return Err(too_large());
    }
    let file = sftp
        .open(path)
        .await
        .map_err(|error| at("read", path, error.into()))?;
    let bytes = read_bounded(file).await?;
    Ok(Some(Snapshot {
        entry: FileEntry {
            name: path.rsplit('/').next().unwrap_or(path).to_owned(),
            path: path.into(),
            kind: FileKind::File,
            size: bytes.len() as u64,
            modified: attrs.mtime.map(i64::from),
            permissions: attrs.permissions,
            is_link: false,
        },
        bytes,
        attrs,
    }))
}

async fn replace_local(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| not_regular(&path.to_string_lossy()))?;
    let part = tempfile::NamedTempFile::new_in(parent)?;
    tokio::fs::write(part.path(), bytes).await?;
    part.persist(path).map_err(|error| Error::Io(error.error))?;
    Ok(())
}

enum Written {
    Done(String, RemoteVersion),
    Conflict(Option<Snapshot>),
}

enum Destination {
    Replace(Option<RemoteVersion>),
    KeepBoth(Option<u32>),
}

async fn conditional_write(
    sftp: &SftpSession,
    target: &str,
    bytes: &[u8],
    destination: Destination,
    digest: Fingerprint,
    cancelled: &watch::Receiver<bool>,
) -> Result<Written> {
    let (parent, name) = target.rsplit_once('/').unwrap_or((".", target));
    let parent = if parent.is_empty() { "/" } else { parent };
    let stage = join_remote(parent, &format!(".elti-edit-{}.part", Id::new_v4()));
    let mut file = sftp
        .open_with_flags(
            &stage,
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE,
        )
        .await?;
    let written = async {
        sftp.set_metadata(
            &stage,
            FileAttributes {
                permissions: Some(0o600),
                ..FileAttributes::default()
            },
        )
        .await?;
        file.write_all(bytes).await?;
        file.shutdown().await?;
        if *cancelled.borrow() {
            return Err(Error::Cancelled);
        }
        let (owner, permissions) = match destination {
            Destination::Replace(expected) => {
                (expected, expected.and_then(|version| version.permissions))
            }
            Destination::KeepBoth(permissions) => (None, permissions),
        };
        let version = stage_version(sftp, &stage, digest, owner, permissions).await?;
        let Destination::Replace(expected) = destination else {
            for n in 2..=MAX_COPIES {
                let target = join_remote(parent, &numbered_name(name, n, false));
                match sftp.symlink_metadata(&target).await {
                    Err(error) if missing(&error) => {
                        if *cancelled.borrow() {
                            return Err(Error::Cancelled);
                        }
                        sftp.rename(&stage, &target).await?;
                        return Ok(Written::Done(target, version));
                    }
                    Ok(_) => {}
                    Err(error) => return Err(error.into()),
                }
            }
            return Err(watch_limit());
        };
        let current = remote_snapshot(sftp, target).await?;
        if current.as_ref().map(Snapshot::version) != expected {
            return Ok(Written::Conflict(current));
        }
        if *cancelled.borrow() {
            return Err(Error::Cancelled);
        }
        // SFTP has no compare-and-swap. Check next to the rename and never
        // remove the target first on a server that lacks POSIX rename.
        if expected.is_some() {
            if !sftp.posix_rename(&stage, target).await? {
                return Err(Error::coded(
                    "fileEditAtomicReplace",
                    "this server does not support atomic file replacement",
                    [],
                ));
            }
        } else {
            sftp.rename(&stage, target).await?;
        }
        Ok(Written::Done(target.to_owned(), version))
    }
    .await;
    drop(file);
    if !matches!(written, Ok(Written::Done(..))) {
        let _ = sftp.remove_file(&stage).await;
    }
    written.map_err(|error| match error {
        Error::Cancelled => error,
        other => at("write", target, other),
    })
}

async fn stage_version(
    sftp: &SftpSession,
    path: &str,
    digest: Fingerprint,
    owner: Option<RemoteVersion>,
    permissions: Option<u32>,
) -> Result<RemoteVersion> {
    if let Some((uid, gid)) = owner.and_then(|version| version.owner.zip(version.group)) {
        let attrs = sftp.symlink_metadata(path).await?;
        if attrs.uid != Some(uid) || attrs.gid != Some(gid) {
            sftp.set_metadata(
                path,
                FileAttributes {
                    uid: Some(uid),
                    gid: Some(gid),
                    ..FileAttributes::default()
                },
            )
            .await
            .map_err(|error| {
                Error::coded(
                    "fileEditOwner",
                    format!("could not preserve ownership: {error}"),
                    [("reason", error.to_string())],
                )
                .because(&Error::Sftp(error))
            })?;
        }
    }
    if let Some(mode) = permissions {
        sftp.set_metadata(
            path,
            FileAttributes {
                permissions: Some(mode & 0o777),
                ..FileAttributes::default()
            },
        )
        .await?;
    }
    Ok(RemoteVersion::of(
        digest,
        &sftp.symlink_metadata(path).await?,
    ))
}

fn compare_text(bytes: Vec<u8>) -> Result<String> {
    if bytes.len() > TEXT_LIMIT || bytes.contains(&0) {
        return Err(compare_text_error());
    }
    String::from_utf8(bytes).map_err(|_| compare_text_error())
}

fn compare_text_error() -> Error {
    Error::coded(
        "fileCompareText",
        "the built-in comparison needs UTF-8 files of at most 512 KiB",
        [],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_names_are_safe_and_bounded() {
        assert_eq!(working_name("AUX", false), "elti-AUX");
        assert_eq!(working_name("../root.exe", true), "elti-.._root.exe.txt");
        assert_eq!(working_name("note.TXT", true), "elti-note.TXT");
        assert!(working_name(&"𠀀".repeat(90), true).len() < 240);
    }

    #[test]
    fn built_in_comparison_limits_text_before_returning_it() {
        assert_eq!(compare_text(Vec::new()).unwrap(), "");
        assert_eq!(compare_text("你好".as_bytes().to_vec()).unwrap(), "你好");
        for bytes in [vec![0], vec![255], vec![b'x'; TEXT_LIMIT + 1]] {
            assert_eq!(
                compare_text(bytes).unwrap_err().describe().code,
                "fileCompareText"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn working_folders_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let folder = private_folder().unwrap();
        let mode = folder.path().metadata().unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}
