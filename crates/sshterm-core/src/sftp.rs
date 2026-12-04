//! File manager sessions over SFTP: browsing, basic file operations and
//! transfers of files or whole directory trees with progress.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::protocol::{FileAttributes, FileType};
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;

use crate::error::{Described, Error, Result};
use crate::files::{self, FileEntry, FileKind};
use crate::model::Id;
use crate::ssh::{SshClient, SshContext};

pub type SftpId = Uuid;
pub type TransferId = Uuid;

const CHUNK: usize = 64 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpOpened {
    pub id: SftpId,
    /// The directory the server starts the session in.
    pub home: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferState {
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub id: TransferId,
    pub state: TransferState,
    pub transferred: u64,
    pub total: u64,
    /// Name of the file being copied right now.
    pub current: String,
    pub error: Option<Described>,
}

pub type ProgressSink = Arc<dyn Fn(TransferProgress) + Send + Sync>;

struct Session {
    sftp: SftpSession,
    client: SshClient,
}

#[derive(Default)]
pub struct SftpManager {
    sessions: Mutex<HashMap<SftpId, Arc<Session>>>,
    /// Cancellation flags of the transfers in flight.
    transfers: Mutex<HashMap<TransferId, Arc<AtomicBool>>>,
}

impl SftpManager {
    pub async fn open(&self, ctx: &SshContext, host_id: Id) -> Result<SftpOpened> {
        let client = SshClient::connect(ctx, host_id).await?;
        let sftp = open_channel(&client).await?;
        let home = home_of(&sftp).await;

        let id = SftpId::new_v4();
        lock(&self.sessions).insert(id, Arc::new(Session { sftp, client }));
        Ok(SftpOpened { id, home })
    }

    pub async fn close(&self, id: SftpId) {
        let session = lock(&self.sessions).remove(&id);
        if let Some(session) = session {
            let _ = session.sftp.close().await;
            session.client.disconnect().await;
        }
    }

    fn session(&self, id: SftpId) -> Result<Arc<Session>> {
        let session = lock(&self.sessions)
            .get(&id)
            .cloned()
            .ok_or(Error::NotFound("SFTP session"))?;
        if session.client.is_closed() {
            lock(&self.sessions).remove(&id);
            return Err(Error::coded(
                "connectionLost",
                format!("the connection to {} was lost", session.client.target),
                [("target", session.client.target.clone())],
            ));
        }
        Ok(session)
    }

    pub async fn list(&self, id: SftpId, dir: &str) -> Result<Vec<FileEntry>> {
        list_dir(&self.session(id)?.sftp, dir).await
    }

    pub async fn create_dir(&self, id: SftpId, path: &str) -> Result<()> {
        Ok(self.session(id)?.sftp.create_dir(path).await?)
    }

    pub async fn rename(&self, id: SftpId, from: &str, to: &str) -> Result<()> {
        Ok(self.session(id)?.sftp.rename(from, to).await?)
    }

    /// Sets who may read, write and run a file (`chmod`). Only the nine
    /// read/write/run bits are taken from `mode`; set-user-id, set-group-id
    /// and sticky stay as they were.
    pub async fn set_permissions(&self, id: SftpId, path: &str, mode: u32) -> Result<()> {
        let sftp = &self.session(id)?.sftp;
        let current = sftp.metadata(path).await?.permissions.unwrap_or(0);
        let attributes = FileAttributes {
            permissions: Some((current & 0o7000) | (mode & 0o777)),
            ..FileAttributes::default()
        };
        Ok(sftp.set_metadata(path, attributes).await?)
    }

    /// Removes a file, or a directory with everything in it.
    pub async fn remove(&self, id: SftpId, path: &str) -> Result<()> {
        let sftp = &self.session(id)?.sftp;
        if !sftp.symlink_metadata(path).await?.is_dir() {
            return Ok(sftp.remove_file(path).await?);
        }

        // Empty the tree top-down, then remove the directories bottom-up.
        let mut pending = vec![path.to_string()];
        let mut dirs = Vec::new();
        while let Some(dir) = pending.pop() {
            for entry in sftp.read_dir(dir.as_str()).await? {
                let child = join_remote(&dir, &entry.file_name());
                if entry.file_type().is_dir() {
                    pending.push(child);
                } else {
                    sftp.remove_file(child.as_str()).await?;
                }
            }
            dirs.push(dir);
        }
        for dir in dirs.iter().rev() {
            sftp.remove_dir(dir.as_str()).await?;
        }
        Ok(())
    }

    /// Copies a local file or directory into `remote_dir`. Returns when the
    /// transfer is over; progress, including the final state, goes to `sink`.
    pub async fn upload(
        &self,
        id: SftpId,
        transfer: TransferId,
        local: PathBuf,
        remote_dir: String,
        sink: ProgressSink,
    ) -> Result<()> {
        let session = self.session(id)?;
        let mut tracker = Tracker::new(transfer, sink, self.begin(transfer));
        let result = upload_tree(&session.sftp, &local, &remote_dir, &mut tracker).await;
        self.finish(tracker, result)
    }

    /// Copies a remote file or directory into `local_dir`.
    pub async fn download(
        &self,
        id: SftpId,
        transfer: TransferId,
        remote: String,
        local_dir: PathBuf,
        sink: ProgressSink,
    ) -> Result<()> {
        let session = self.session(id)?;
        let mut tracker = Tracker::new(transfer, sink, self.begin(transfer));
        let result = download_tree(&session.sftp, &remote, &local_dir, &mut tracker).await;
        self.finish(tracker, result)
    }

    /// Stops a transfer at the next chunk. The partial file stays.
    pub fn cancel(&self, transfer: TransferId) {
        if let Some(flag) = lock(&self.transfers).get(&transfer) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    fn begin(&self, transfer: TransferId) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        lock(&self.transfers).insert(transfer, flag.clone());
        flag
    }

    fn finish(&self, mut tracker: Tracker, result: Result<()>) -> Result<()> {
        lock(&self.transfers).remove(&tracker.id);
        match &result {
            Ok(()) => tracker.emit(TransferState::Done, None),
            Err(Error::Cancelled) => tracker.emit(TransferState::Cancelled, None),
            Err(e) => tracker.emit(TransferState::Failed, Some(e.describe())),
        }
        result
    }
}

/// File operations on a connection that is already open, for callers that
/// touch a file or two rather than browse. ([`SftpManager`] is for browsing
/// and owns the connections of its sessions; this borrows one.)
pub struct RemoteFiles {
    sftp: SftpSession,
}

/// What [`RemoteFiles::read`] returns.
#[derive(Debug, Clone)]
pub struct FileContent {
    pub bytes: Vec<u8>,
    /// Size of the whole file, which is more than `bytes` holds if the read
    /// was cut short.
    pub size: u64,
    pub truncated: bool,
}

impl RemoteFiles {
    /// Opens an SFTP channel on `client`. The connection stays the caller's.
    pub async fn open(client: &SshClient) -> Result<Self> {
        Ok(Self {
            sftp: open_channel(client).await?,
        })
    }

    /// The directory relative paths start from.
    pub async fn home(&self) -> String {
        home_of(&self.sftp).await
    }

    pub async fn list(&self, dir: &str) -> Result<Vec<FileEntry>> {
        list_dir(&self.sftp, dir)
            .await
            .map_err(|e| at("list", dir, e))
    }

    /// Reads a file, or only its first `max_bytes` if it is larger.
    pub async fn read(&self, path: &str, max_bytes: usize) -> Result<FileContent> {
        let failed = |e: Error| at("read", path, e);
        let metadata = self
            .sftp
            .metadata(path)
            .await
            .map_err(|e| failed(e.into()))?;
        if metadata.is_dir() {
            return Err(Error::coded(
                "isDirectory",
                format!("{path} is a directory"),
                [("path", path.to_owned())],
            ));
        }
        let file = self.sftp.open(path).await.map_err(|e| failed(e.into()))?;
        let mut bytes = Vec::new();
        // One byte past the limit tells whether there is more.
        file.take(max_bytes as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|e| failed(e.into()))?;
        let truncated = bytes.len() > max_bytes;
        bytes.truncate(max_bytes);
        Ok(FileContent {
            size: metadata.size.unwrap_or(bytes.len() as u64),
            bytes,
            truncated,
        })
    }

    /// Writes a file, replacing what it held. Its directory must exist.
    pub async fn write(&self, path: &str, bytes: &[u8]) -> Result<()> {
        let failed = |e: Error| at("write", path, e);
        let mut file = self.sftp.create(path).await.map_err(|e| failed(e.into()))?;
        file.write_all(bytes).await.map_err(|e| failed(e.into()))?;
        file.shutdown().await.map_err(|e| failed(e.into()))?;
        Ok(())
    }

    pub async fn close(self) {
        let _ = self.sftp.close().await;
    }
}

/// Says which path an operation failed on: whoever asked for one file by
/// name, and gets no listing to look at, needs to be told. When the server
/// turned the request down its own words are enough; the status code beside
/// them only says the same again.
fn at(action: &'static str, path: &str, error: Error) -> Error {
    let cause = error.describe();
    let reason = match error {
        Error::Sftp(SftpError::Status(status)) if !status.error_message.is_empty() => {
            status.error_message
        }
        Error::Sftp(SftpError::Status(status)) => status.status_code.to_string(),
        Error::Sftp(other) => other.to_string(),
        other => other.to_string(),
    };
    let text = format!("cannot {action} {path}: {reason}");
    let code = match action {
        "list" => "cannotList",
        "read" => "cannotRead",
        "write" => "cannotWrite",
        _ => "invalid",
    };
    let mut error = Error::coded(code, text, [("path", path.to_owned()), ("reason", reason)]);
    if let Error::Invalid(message) = &mut error {
        message.cause = Some(Box::new(cause));
    }
    error
}

async fn open_channel(client: &SshClient) -> Result<SftpSession> {
    let channel = client.handle.channel_open_session().await?;
    channel.request_subsystem(true, "sftp").await?;
    Ok(SftpSession::new(channel.into_stream()).await?)
}

/// The directory the server starts an SFTP session in.
async fn home_of(sftp: &SftpSession) -> String {
    match sftp.canonicalize(".").await {
        Ok(path) => path,
        Err(_) => "/".to_string(),
    }
}

async fn list_dir(sftp: &SftpSession, dir: &str) -> Result<Vec<FileEntry>> {
    let mut entries = Vec::new();
    for entry in sftp.read_dir(dir).await? {
        let name = entry.file_name();
        let path = join_remote(dir, &name);
        let mut metadata = entry.metadata();
        let mut kind = kind_of(entry.file_type());
        let is_link = kind == FileKind::Symlink;
        if is_link {
            // Resolve the link, so that a linked directory can be entered.
            if let Ok(target) = sftp.metadata(path.as_str()).await {
                kind = kind_of(target.file_type());
                metadata = target;
            }
        }
        entries.push(FileEntry {
            name,
            path,
            kind,
            is_link,
            size: metadata.size.unwrap_or(0),
            modified: metadata.mtime.map(i64::from),
            permissions: metadata.permissions.map(|p| p & 0o7777),
        });
    }
    files::sort(&mut entries);
    Ok(entries)
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn kind_of(file_type: FileType) -> FileKind {
    match file_type {
        FileType::Dir => FileKind::Dir,
        FileType::File => FileKind::File,
        FileType::Symlink => FileKind::Symlink,
        FileType::Other => FileKind::Other,
    }
}

fn join_remote(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn file_name(path: &Path) -> Result<String> {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| {
            Error::coded(
                "noFileName",
                format!("{} has no file name", path.display()),
                [("path", path.display().to_string())],
            )
        })
}

/// Progress reporting and cancellation for one transfer.
struct Tracker {
    id: TransferId,
    sink: ProgressSink,
    cancelled: Arc<AtomicBool>,
    total: u64,
    transferred: u64,
    current: String,
    last_report: Instant,
}

impl Tracker {
    fn new(id: TransferId, sink: ProgressSink, cancelled: Arc<AtomicBool>) -> Self {
        Self {
            id,
            sink,
            cancelled,
            total: 0,
            transferred: 0,
            current: String::new(),
            last_report: Instant::now(),
        }
    }

    fn emit(&mut self, state: TransferState, error: Option<Described>) {
        self.last_report = Instant::now();
        (self.sink)(TransferProgress {
            id: self.id,
            state,
            transferred: self.transferred,
            total: self.total,
            current: self.current.clone(),
            error,
        });
    }

    fn start_file(&mut self, name: String) -> Result<()> {
        self.check()?;
        self.current = name;
        self.emit(TransferState::Running, None);
        Ok(())
    }

    fn advance(&mut self, bytes: usize) {
        self.transferred += bytes as u64;
        if self.last_report.elapsed() >= PROGRESS_INTERVAL {
            self.emit(TransferState::Running, None);
        }
    }

    fn check(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Relaxed) {
            return Err(Error::Cancelled);
        }
        Ok(())
    }
}

async fn pump<R, W>(reader: &mut R, writer: &mut W, tracker: &mut Tracker) -> Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut buffer = vec![0u8; CHUNK];
    loop {
        tracker.check()?;
        let read = reader.read(&mut buffer).await?;
        if read == 0 {
            break;
        }
        writer.write_all(&buffer[..read]).await?;
        tracker.advance(read);
    }
    writer.flush().await?;
    Ok(())
}

/// What a transfer has to do, worked out up front so the total is known.
#[derive(Default)]
struct Plan<Src, Dst> {
    dirs: Vec<Dst>,
    files: Vec<(Src, Dst)>,
    total: u64,
}

fn plan_upload(local: &Path, remote: String) -> Result<Plan<PathBuf, String>> {
    let mut plan = Plan::default();
    let metadata = std::fs::metadata(local)?;
    if !metadata.is_dir() {
        plan.total = metadata.len();
        plan.files.push((local.to_path_buf(), remote));
        return Ok(plan);
    }

    let mut pending = vec![(local.to_path_buf(), remote)];
    while let Some((dir, remote_dir)) = pending.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let target = join_remote(&remote_dir, &entry.file_name().to_string_lossy());
            // Linked directories are skipped: following them can loop forever.
            let is_link = entry.file_type()?.is_symlink();
            let Ok(metadata) = std::fs::metadata(&path) else {
                continue;
            };
            if metadata.is_dir() {
                if !is_link {
                    pending.push((path, target));
                }
            } else if metadata.is_file() {
                plan.total += metadata.len();
                plan.files.push((path, target));
            }
        }
        plan.dirs.push(remote_dir);
    }
    Ok(plan)
}

async fn upload_tree(
    sftp: &SftpSession,
    local: &Path,
    remote_dir: &str,
    tracker: &mut Tracker,
) -> Result<()> {
    let remote = join_remote(remote_dir, &file_name(local)?);
    let source = local.to_path_buf();
    let plan = tokio::task::spawn_blocking(move || plan_upload(&source, remote))
        .await
        .map_err(|e| Error::invalid(format!("upload: {e}")))??;
    tracker.total = plan.total;

    for dir in &plan.dirs {
        tracker.check()?;
        if !sftp.try_exists(dir.as_str()).await.unwrap_or(false) {
            sftp.create_dir(dir.as_str()).await?;
        }
    }
    for (source, target) in &plan.files {
        tracker.start_file(file_name(source)?)?;
        let mut reader = tokio::fs::File::open(source).await?;
        let mut writer = sftp.create(target.as_str()).await?;
        pump(&mut reader, &mut writer, tracker).await?;
        writer.shutdown().await?;
    }
    Ok(())
}

async fn plan_download(
    sftp: &SftpSession,
    remote: &str,
    local: PathBuf,
) -> Result<Plan<String, PathBuf>> {
    let mut plan = Plan::default();
    let metadata = sftp.metadata(remote).await?;
    if !metadata.is_dir() {
        plan.total = metadata.size.unwrap_or(0);
        plan.files.push((remote.to_string(), local));
        return Ok(plan);
    }

    let mut pending = vec![(remote.to_string(), local)];
    while let Some((dir, local_dir)) = pending.pop() {
        for entry in sftp.read_dir(dir.as_str()).await? {
            let name = entry.file_name();
            let source = join_remote(&dir, &name);
            let target = local_dir.join(&name);
            match entry.file_type() {
                FileType::Dir => pending.push((source, target)),
                FileType::File => {
                    plan.total += entry.metadata().size.unwrap_or(0);
                    plan.files.push((source, target));
                }
                // Links and devices are left out, as with uploads.
                FileType::Symlink | FileType::Other => {}
            }
        }
        plan.dirs.push(local_dir);
    }
    Ok(plan)
}

async fn download_tree(
    sftp: &SftpSession,
    remote: &str,
    local_dir: &Path,
    tracker: &mut Tracker,
) -> Result<()> {
    let name = remote
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|name| !name.is_empty())
        .ok_or_else(|| Error::coded("downloadRoot", "cannot download the root directory", []))?;
    let plan = plan_download(sftp, remote, local_dir.join(name)).await?;
    tracker.total = plan.total;

    for dir in &plan.dirs {
        tracker.check()?;
        tokio::fs::create_dir_all(dir).await?;
    }
    for (source, target) in &plan.files {
        tracker.start_file(file_name(target)?)?;
        let mut reader = sftp.open(source.as_str()).await?;
        let mut writer = tokio::fs::File::create(target).await?;
        pump(&mut reader, &mut writer, tracker).await?;
    }
    Ok(())
}
