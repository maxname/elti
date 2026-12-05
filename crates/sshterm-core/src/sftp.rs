//! File manager sessions over SFTP: browsing, basic file operations and
//! transfers of files or whole directory trees with progress.
//!
//! A file is copied into `<name>.part` next to where it goes and renamed when
//! it is complete, so a half-copied file never takes the place of a whole
//! one. When a transfer stops, the `.part` stays; another attempt that names
//! the stopped one (`resume`) carries on from where the `.part` ends, unless
//! the source has changed since.
//!
//! Where the name is already taken, a transfer either replaces what is there
//! ([`OnExisting::Replace`]) or picks the first free name of "name 2",
//! "name 3", … and never writes over anything ([`OnExisting::KeepBoth`]).

use std::collections::HashMap;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::protocol::{FileAttributes, FileType, OpenFlags, StatusCode};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;

use crate::error::{Described, Error, Result};
use crate::files::{self, FileEntry, FileKind, NameRules};
use crate::model::Id;
use crate::ssh::{SshClient, SshContext};

pub mod editor;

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
    /// When a transfer stopped part way through a file: the name of the
    /// `.part` file that keeps what arrived of it.
    pub partial: Option<String>,
    /// How much of `transferred` an earlier attempt had copied already and
    /// this one did not move again; what is left of it was copied just now.
    pub resumed: u64,
    /// The name the copy got where it is not the source's own: the first
    /// free one, for a transfer that keeps both.
    pub saved_as: Option<String>,
}

pub type ProgressSink = Arc<dyn Fn(TransferProgress) + Send + Sync>;

/// What a transfer does when its name is already taken where it goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OnExisting {
    /// Writes over a file of the same name; a folder is merged into one.
    #[default]
    Replace,
    /// Copies under the first free name of "name", "name 2", "name 3", …
    /// and refuses, rather than replace, a file that turns up there meanwhile.
    KeepBoth,
}

/// What a download does with a file that lands on the same name here as
/// another file of the same download, on a disk that takes the two names as
/// one (README and Readme, or one name in NFC and NFD).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Collision {
    /// Leaves it out.
    Skip,
    /// Copies it under the first free name of "name 2", "name 3", …
    KeepBoth,
    /// Copies it over the one before it.
    Replace,
}

/// A file of a download that would land on the same name here as an
/// earlier file of the same download.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchClash {
    /// The later file, on the server.
    pub path: String,
    /// The earlier file it would land on, on the server.
    pub lands_on: String,
    /// Where the earlier file goes here.
    pub target: String,
    pub entry: FileEntry,
    pub other: FileEntry,
}

/// How many numbered names [`OnExisting::KeepBoth`] tries before it gives up.
const MAX_COPIES: u32 = 999;

struct Session {
    sftp: Arc<SftpSession>,
    edits: Mutex<editor::EditState>,
    client: SshClient,
    host: Id,
}

impl Session {
    /// An operation that failed because the connection went away says so,
    /// rather than how the SFTP channel noticed.
    fn explain(&self, error: Error) -> Error {
        if matches!(error, Error::Cancelled) || !self.client.is_closed() {
            return error;
        }
        lost(&self.client)
    }
}

fn lost(client: &SshClient) -> Error {
    Error::coded(
        "connectionLost",
        format!("the connection to {} was lost", client.target),
        [("target", client.target.clone())],
    )
}

#[derive(Default)]
pub struct SftpManager {
    sessions: Mutex<HashMap<SftpId, Arc<Session>>>,
    /// Cancellation flags of the transfers in flight.
    transfers: Mutex<HashMap<TransferId, Arc<AtomicBool>>>,
    /// What transfers that stopped left behind, for another attempt.
    leftovers: Mutex<HashMap<TransferId, Leftover>>,
    /// Where the transfers in flight are copying to.
    busy: Mutex<Vec<Target>>,
}

impl SftpManager {
    pub async fn open(&self, ctx: &SshContext, host_id: Id) -> Result<SftpOpened> {
        let client = SshClient::connect(ctx, host_id).await?;
        let sftp = open_channel(&client).await?;
        let home = home_of(&sftp).await;

        let id = SftpId::new_v4();
        lock(&self.sessions).insert(
            id,
            Arc::new(Session {
                sftp: Arc::new(sftp),
                edits: Mutex::default(),
                client,
                host: host_id,
            }),
        );
        Ok(SftpOpened { id, home })
    }

    pub async fn close(&self, id: SftpId) {
        let session = lock(&self.sessions).remove(&id);
        if let Some(session) = session {
            lock(&session.edits).close();
            let _ = session.sftp.close().await;
            session.client.disconnect().await;
        }
    }

    /// Closes every SFTP session, each with a goodbye to its server, all
    /// at once.
    pub async fn close_all(&self) {
        let sessions: Vec<Arc<Session>> = lock(&self.sessions).drain().map(|(_, s)| s).collect();
        let closing: Vec<_> = sessions
            .into_iter()
            .map(|session| {
                lock(&session.edits).close();
                tokio::spawn(async move {
                    let _ = session.sftp.close().await;
                    session.client.disconnect().await;
                })
            })
            .collect();
        for done in closing {
            let _ = done.await;
        }
    }

    fn session(&self, id: SftpId) -> Result<Arc<Session>> {
        let session = lock(&self.sessions)
            .get(&id)
            .cloned()
            .ok_or(Error::NotFound("SFTP session"))?;
        if session.client.is_closed() {
            // The tab still owns this session until it closes. Working
            // copies can have unsaved edits even after the connection dies.
            return Err(lost(&session.client));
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
    ///
    /// `resume` names an earlier upload of the same thing that stopped: what
    /// it copied in full is not copied again, and the file it stopped in
    /// carries on from its `.part`.
    ///
    /// An upload to where another transfer is still copying (the same file,
    /// or a folder that holds it, or one inside it) is turned down: the two
    /// would write the same `.part`.
    pub async fn upload(
        &self,
        id: SftpId,
        transfer: TransferId,
        local: PathBuf,
        remote_dir: String,
        resume: Option<TransferId>,
        sink: ProgressSink,
    ) -> Result<()> {
        self.upload_with(
            id,
            transfer,
            local,
            remote_dir,
            resume,
            OnExisting::Replace,
            sink,
        )
        .await
    }

    /// [`Self::upload`], saying what to do where the name is taken. A
    /// `resume` of a [`OnExisting::KeepBoth`] upload keeps the name the first
    /// attempt picked.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload_with(
        &self,
        id: SftpId,
        transfer: TransferId,
        local: PathBuf,
        remote_dir: String,
        resume: Option<TransferId>,
        on_existing: OnExisting,
        sink: ProgressSink,
    ) -> Result<()> {
        let dest = Dest::Remote {
            source: &local,
            dir: &remote_dir,
        };
        let (session, mut tracker, claim) = self
            .prepare(id, transfer, resume, dest, on_existing, sink)
            .await?;
        let Target::Remote { path: target, .. } = claim.target.clone() else {
            unreachable!("an upload claims a path on the server")
        };
        let result = upload_tree(&session.sftp, &local, &target, on_existing, &mut tracker).await;
        self.finish(tracker, result.map_err(|e| session.explain(e)))
    }

    /// Copies a remote file or directory into `local_dir`; `resume`, and
    /// transfers to the same place, as for [`Self::upload`].
    pub async fn download(
        &self,
        id: SftpId,
        transfer: TransferId,
        remote: String,
        local_dir: PathBuf,
        resume: Option<TransferId>,
        sink: ProgressSink,
    ) -> Result<()> {
        self.download_with(
            id,
            transfer,
            remote,
            local_dir,
            resume,
            OnExisting::Replace,
            sink,
        )
        .await
    }

    /// [`Self::download`], saying what to do where the name is taken, as for
    /// [`Self::upload_with`].
    #[allow(clippy::too_many_arguments)]
    pub async fn download_with(
        &self,
        id: SftpId,
        transfer: TransferId,
        remote: String,
        local_dir: PathBuf,
        resume: Option<TransferId>,
        on_existing: OnExisting,
        sink: ProgressSink,
    ) -> Result<()> {
        self.download_settled(
            id,
            transfer,
            remote,
            local_dir,
            resume,
            on_existing,
            HashMap::new(),
            sink,
        )
        .await
    }

    /// [`Self::download_with`], with what to do about each file that lands
    /// on the same name here as an earlier one ([`Self::download_clashes`]),
    /// by its path on the server. Files it does not name are copied as they
    /// come, a later one over an earlier one.
    #[allow(clippy::too_many_arguments)]
    pub async fn download_settled(
        &self,
        id: SftpId,
        transfer: TransferId,
        remote: String,
        local_dir: PathBuf,
        resume: Option<TransferId>,
        on_existing: OnExisting,
        collisions: HashMap<String, Collision>,
        sink: ProgressSink,
    ) -> Result<()> {
        let dest = Dest::Local {
            source: &remote,
            dir: &local_dir,
        };
        let (session, mut tracker, claim) = self
            .prepare(id, transfer, resume, dest, on_existing, sink)
            .await?;
        let Target::Local(target) = claim.target.clone() else {
            unreachable!("a download claims a path on this machine")
        };
        let result = download_tree(
            &session.sftp,
            &remote,
            &target,
            on_existing,
            &collisions,
            &mut tracker,
        )
        .await;
        self.finish(tracker, result.map_err(|e| session.explain(e)))
    }

    /// The files of a download of `remotes` into `local_dir` that would land
    /// on the same name here as an earlier one, by the rules the folder here
    /// compares names by, in the order they would be copied. Asked before the
    /// download starts, so that each can be settled ([`Collision`]).
    pub async fn download_clashes(
        &self,
        id: SftpId,
        remotes: &[String],
        local_dir: &Path,
    ) -> Result<Vec<BatchClash>> {
        let session = self.session(id)?;
        let mut files = Vec::new();
        for remote in remotes {
            let target = local_dir.join(remote_name(remote)?);
            let plan = plan_download(&session.sftp, remote, target)
                .await
                .map_err(|e| session.explain(e))?;
            files.extend(plan.files);
        }
        // Most downloads have no two names that any disk could take as one:
        // then the folder here is not asked.
        let mut seen = std::collections::HashSet::new();
        if files
            .iter()
            .all(|(_, target, _)| seen.insert(files::fold_fully(&target.to_string_lossy())))
        {
            return Ok(Vec::new());
        }
        let dir = local_dir.to_path_buf();
        let rules = tokio::task::spawn_blocking(move || files::local_rules(&dir))
            .await
            .map_err(|e| Error::invalid(format!("download: {e}")))??;
        Ok(batch_clashes(&files, rules)
            .into_iter()
            .map(|(later, earlier)| BatchClash {
                path: files[later].0.clone(),
                lands_on: files[earlier].0.clone(),
                target: files[earlier].1.to_string_lossy().into_owned(),
                entry: remote_entry(&files[later]),
                other: remote_entry(&files[earlier]),
            })
            .collect())
    }

    /// How many bytes the file system that holds `path` on the server has
    /// free for this user, or `None` when the server cannot say (it lacks the
    /// `statvfs@openssh.com` extension, or refused for this path).
    pub async fn available_space(&self, id: SftpId, path: &str) -> Result<Option<u64>> {
        let session = self.session(id)?;
        match session.sftp.fs_info(path).await {
            Ok(info) => Ok(info.as_ref().and_then(available_bytes)),
            Err(SftpError::Status(status)) => {
                log::debug!("statvfs {path}: {status:?}");
                Ok(None)
            }
            Err(e) => Err(session.explain(e.into())),
        }
    }

    /// Stops a transfer at the next chunk. The `.part` of the file it was
    /// copying stays, so that the transfer can be resumed.
    pub fn cancel(&self, transfer: TransferId) {
        if let Some(flag) = lock(&self.transfers).get(&transfer) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Deletes the `.part` a stopped transfer left, and forgets the transfer.
    /// The `.part` of an upload is removed over any open session to the same
    /// host.
    pub async fn discard(&self, transfer: TransferId) -> Result<()> {
        let Some(leftover) = lock(&self.leftovers).remove(&transfer) else {
            return Ok(());
        };
        let Some(partial) = leftover.partial else {
            return Ok(());
        };
        match partial.part {
            PartFile::Remote(part) => {
                let session = lock(&self.sessions)
                    .values()
                    .find(|s| s.host == leftover.host && !s.client.is_closed())
                    .cloned()
                    .ok_or_else(|| {
                        Error::coded(
                            "partNotConnected",
                            format!("cannot remove {part}: the host is not connected"),
                            [("path", part.clone())],
                        )
                    })?;
                match session.sftp.remove_file(part.as_str()).await {
                    Err(SftpError::Status(status))
                        if status.status_code == StatusCode::NoSuchFile =>
                    {
                        Ok(())
                    }
                    other => Ok(other?),
                }
            }
            PartFile::Local(part) => match tokio::fs::remove_file(&part).await {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                other => Ok(other?),
            },
        }
    }

    fn begin(&self, transfer: TransferId) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        lock(&self.transfers).insert(transfer, flag.clone());
        flag
    }

    /// Finds the session, claims where the transfer copies to, and takes
    /// over what the transfer `resume` left if it went the same way to the
    /// same host; otherwise the transfer starts with a clean slate. When the
    /// transfer cannot start, it fails straight away but keeps the leftover,
    /// so that trying it again later still carries on from there.
    async fn prepare(
        &self,
        id: SftpId,
        transfer: TransferId,
        resume: Option<TransferId>,
        dest: Dest<'_>,
        on_existing: OnExisting,
        sink: ProgressSink,
    ) -> Result<(Arc<Session>, Tracker, Claim<'_>)> {
        let direction = dest.direction();
        let earlier = resume.and_then(|earlier| lock(&self.leftovers).remove(&earlier));
        let started = self.place(id, &dest, on_existing, earlier.as_ref()).await;
        let (session, claim) = match started {
            Ok(started) => started,
            Err(e) => {
                if let Some(leftover) = earlier {
                    let tracker = Tracker::new(transfer, sink, Arc::default(), leftover);
                    self.report(tracker, Some(&e));
                }
                return Err(e);
            }
        };
        let mut leftover = match earlier {
            Some(leftover) if leftover.host == session.host && leftover.direction == direction => {
                leftover
            }
            Some(leftover) => {
                log::debug!(
                    "transfer {transfer} does not resume {resume:?}: that was {:?} on host {}, \
                     this is {direction:?} on host {}",
                    leftover.direction,
                    leftover.host,
                    session.host,
                );
                Leftover::new(session.host, direction)
            }
            None => Leftover::new(session.host, direction),
        };
        let name = claim.target.name();
        if leftover
            .name
            .as_ref()
            .is_some_and(|earlier| *earlier != name)
        {
            // Another attempt that had to pick a new name: what the first
            // left belongs to the old one, and nothing carries on with it.
            if let Some(partial) = leftover.partial.take() {
                remove_part(&session.sftp, &partial.part).await;
            }
            leftover.copied.clear();
        }
        leftover.name = Some(name.clone());
        let mut tracker = Tracker::new(transfer, sink, self.begin(transfer), leftover);
        if dest.wanted().is_ok_and(|wanted| wanted != name) {
            tracker.saved_as = Some(name);
        }
        Ok((session, tracker, claim))
    }

    /// Finds the session and claims the name the transfer copies to: its
    /// source's own name, or with [`OnExisting::KeepBoth`] the first that
    /// nothing there has yet (nor a `.part` of it, nor a transfer in flight).
    /// Another attempt at a transfer that kept both keeps the name it chose.
    async fn place(
        &self,
        id: SftpId,
        dest: &Dest<'_>,
        on_existing: OnExisting,
        earlier: Option<&Leftover>,
    ) -> Result<(Arc<Session>, Claim<'_>)> {
        let session = self.session(id)?;
        let host = session.host;
        let wanted = dest.wanted()?;
        if on_existing == OnExisting::Replace {
            let claim = self.claim(host, dest.at(&wanted))?;
            return Ok((session, claim));
        }
        let chosen = earlier
            .filter(|l| l.host == host && l.direction == dest.direction())
            .and_then(|l| l.name.clone());
        let is_dir = dest.source_is_dir(&session.sftp).await;
        // Unless a file has turned up under that name since; then it picks
        // a name again, as the first attempt did.
        if let Some(name) = chosen
            && (is_dir || !dest.exists(&session.sftp, &name).await)
        {
            let claim = self.claim(host, dest.at(&name))?;
            return Ok((session, claim));
        }

        for n in 1..=MAX_COPIES {
            let name = numbered_name(&wanted, n, is_dir);
            if dest.taken(&session.sftp, &name).await {
                continue;
            }
            // Another transfer may have taken the name since: try the next.
            if let Ok(claim) = self.claim(host, dest.at(&name)) {
                return Ok((session, claim));
            }
        }
        Err(Error::coded(
            "noFreeName",
            format!("there is no free name for another copy of {wanted} there"),
            [("name", wanted)],
        ))
    }

    /// Marks `target` as being copied to, unless another transfer in flight
    /// copies to it, into it or to a folder that holds it.
    fn claim(&self, host: Id, target: TargetPath) -> Result<Claim<'_>> {
        let target = Target::new(host, target);
        let mut busy = lock(&self.busy);
        if busy.iter().any(|other| other.overlaps(&target)) {
            let name = target.name();
            return Err(Error::coded(
                "transferBusy",
                format!(
                    "another transfer is still copying {name} there. Try again when it is done"
                ),
                [("name", name)],
            ));
        }
        busy.push(target.clone());
        Ok(Claim {
            busy: &self.busy,
            target,
        })
    }

    fn finish(&self, tracker: Tracker, result: Result<()>) -> Result<()> {
        self.report(tracker, result.as_ref().err());
        result
    }

    /// Reports how a transfer ended, and keeps what it left if it stopped.
    fn report(&self, mut tracker: Tracker, error: Option<&Error>) {
        lock(&self.transfers).remove(&tracker.id);
        let partial = tracker.leftover.partial.as_ref().map(|p| p.name.clone());
        match error {
            None => tracker.emit(TransferState::Done, None, None),
            Some(Error::Cancelled) => tracker.emit(TransferState::Cancelled, None, partial),
            Some(e) => tracker.emit(TransferState::Failed, Some(e.describe()), partial),
        }
        if error.is_some() && !tracker.leftover.is_empty() {
            lock(&self.leftovers).insert(tracker.id, tracker.leftover);
        }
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

/// The last part of a remote path: what a download of it is called here.
fn remote_name(remote: &str) -> Result<&str> {
    remote
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|name| !name.is_empty())
        .ok_or_else(|| Error::coded("downloadRoot", "cannot download the root directory", []))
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

// ---- resuming --------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Direction {
    Upload,
    Download,
}

/// Size and modification time of a source file. If either differs from what
/// they were when a `.part` was written, the `.part` holds the start of
/// another version of the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    size: u64,
    modified: Option<i64>,
}

impl Stamp {
    fn local(metadata: &std::fs::Metadata) -> Self {
        let modified = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);
        Self {
            size: metadata.len(),
            modified,
        }
    }

    fn remote(attributes: &FileAttributes) -> Self {
        Self {
            size: attributes.size.unwrap_or(0),
            modified: attributes.mtime.map(i64::from),
        }
    }
}

/// Where copying a file starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Start {
    /// From nothing, into an empty `.part`.
    Fresh,
    /// After the bytes the `.part` already holds.
    From(u64),
}

impl Start {
    fn offset(self) -> u64 {
        match self {
            Start::Fresh => 0,
            Start::From(offset) => offset,
        }
    }
}

/// Where to start copying a file, given its source as it is now, as it was
/// when its `.part` was written (`None`: there was no earlier attempt at
/// this file), and how many bytes the `.part` holds (`None`: it is gone).
///
/// A `.part` is only carried on with if the source is unchanged and the
/// `.part` is no longer than it; anything else starts over.
fn start_at(now: Stamp, then: Option<Stamp>, held: Option<u64>) -> Start {
    match (then, held) {
        (Some(then), Some(held)) if then == now && held > 0 && held <= now.size => {
            Start::From(held)
        }
        _ => Start::Fresh,
    }
}

/// Whether an earlier attempt already copied a file in full (`then` is the
/// source as it was then) and neither it nor the copy (`target_size`) has
/// changed since.
fn already_copied(now: Stamp, then: Option<Stamp>, target_size: Option<u64>) -> bool {
    then == Some(now) && target_size == Some(now.size)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PartFile {
    Remote(String),
    Local(PathBuf),
}

/// The file a transfer was copying when it stopped.
#[derive(Debug, Clone)]
struct Partial {
    /// Where the file goes, as a key of [`Leftover::copied`].
    target: String,
    /// The source as it was when copying began.
    stamp: Stamp,
    part: PartFile,
    /// File name of `part`, for people.
    name: String,
}

/// What a transfer that stopped leaves behind for another attempt.
#[derive(Debug, Clone)]
struct Leftover {
    host: Id,
    direction: Direction,
    /// Files copied in full, by where they went, with their source as it was.
    copied: HashMap<String, Stamp>,
    partial: Option<Partial>,
    /// The name the transfer copied to, which another attempt that keeps
    /// both copies goes on with.
    name: Option<String>,
}

impl Leftover {
    fn new(host: Id, direction: Direction) -> Self {
        Self {
            host,
            direction,
            copied: HashMap::new(),
            partial: None,
            name: None,
        }
    }

    fn is_empty(&self) -> bool {
        self.copied.is_empty() && self.partial.is_none()
    }

    /// The source stamp a `.part` of `target` was written from, if there is one.
    fn partial_of(&self, target: &str) -> Option<Stamp> {
        self.partial
            .as_ref()
            .filter(|p| p.target == target)
            .map(|p| p.stamp)
    }
}

/// Where a transfer copies to, before it is known which host it is on.
enum TargetPath {
    /// On the server: an upload.
    Remote(String),
    /// On this machine: a download.
    Local(PathBuf),
}

/// What a transfer copies, and the folder it copies it into.
enum Dest<'a> {
    /// An upload of a local file or folder into a folder on the server.
    Remote { source: &'a Path, dir: &'a str },
    /// A download of a remote file or folder into a folder here.
    Local { source: &'a str, dir: &'a Path },
}

impl Dest<'_> {
    fn direction(&self) -> Direction {
        match self {
            Dest::Remote { .. } => Direction::Upload,
            Dest::Local { .. } => Direction::Download,
        }
    }

    /// The name of the source: what the copy is called unless it is taken.
    fn wanted(&self) -> Result<String> {
        match self {
            Dest::Remote { source, .. } => file_name(source),
            Dest::Local { source, .. } => remote_name(source).map(str::to_owned),
        }
    }

    /// Where a copy called `name` goes.
    fn at(&self, name: &str) -> TargetPath {
        match self {
            Dest::Remote { dir, .. } => TargetPath::Remote(join_remote(dir, name)),
            Dest::Local { dir, .. } => TargetPath::Local(dir.join(name)),
        }
    }

    async fn source_is_dir(&self, sftp: &SftpSession) -> bool {
        match self {
            Dest::Remote { source, .. } => {
                tokio::fs::metadata(source).await.is_ok_and(|m| m.is_dir())
            }
            Dest::Local { source, .. } => sftp.metadata(*source).await.is_ok_and(|m| m.is_dir()),
        }
    }

    /// Whether something called `name` is where the copy goes.
    async fn exists(&self, sftp: &SftpSession, name: &str) -> bool {
        match self.at(name) {
            TargetPath::Remote(path) => sftp.symlink_metadata(path.as_str()).await.is_ok(),
            TargetPath::Local(path) => tokio::fs::symlink_metadata(&path).await.is_ok(),
        }
    }

    /// Whether `name` is in use where the copy goes, or the `.part` of it is.
    async fn taken(&self, sftp: &SftpSession, name: &str) -> bool {
        self.exists(sftp, name).await || {
            match self.at(name) {
                TargetPath::Remote(path) => sftp.symlink_metadata(remote_part(&path)).await.is_ok(),
                TargetPath::Local(path) => {
                    tokio::fs::symlink_metadata(local_part(&path)).await.is_ok()
                }
            }
        }
    }
}

/// The `n`th name for copies of `name`: the name itself, then "name 2",
/// "name 3", … A file keeps its extension at the end ("notes 2.txt"); a
/// folder, and a file whose name only starts with a dot, take the number at
/// the very end.
fn numbered_name(name: &str, n: u32, is_dir: bool) -> String {
    if n <= 1 {
        return name.to_string();
    }
    let split = if is_dir {
        None
    } else {
        name.rfind('.')
            .filter(|&dot| dot > 0 && dot + 1 < name.len())
    };
    match split {
        Some(dot) => format!("{} {n}{}", &name[..dot], &name[dot..]),
        None => format!("{name} {n}"),
    }
}

/// The bytes a file system has free for unprivileged users, in the units
/// `statvfs` counts blocks in.
fn available_bytes(info: &russh_sftp::extensions::Statvfs) -> Option<u64> {
    let unit = if info.fragment_size > 0 {
        info.fragment_size
    } else {
        info.block_size
    };
    if unit == 0 {
        return None;
    }
    Some(info.blocks_avail.saturating_mul(unit))
}

/// Where a transfer in flight copies to.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Target {
    Remote { host: Id, path: String },
    Local(PathBuf),
}

impl Target {
    fn new(host: Id, path: TargetPath) -> Self {
        match path {
            TargetPath::Remote(path) => Target::Remote {
                host,
                path: path.trim_end_matches('/').to_string(),
            },
            TargetPath::Local(path) => Target::Local(path),
        }
    }

    /// Whether two transfers to these targets would write the same files:
    /// the same path, or one inside the other.
    fn overlaps(&self, other: &Target) -> bool {
        match (self, other) {
            (Target::Remote { host: a, path: p }, Target::Remote { host: b, path: q }) => {
                let within = |inner: &str, outer: &str| {
                    inner
                        .strip_prefix(outer)
                        .is_some_and(|rest| rest.starts_with('/'))
                };
                a == b && (p == q || within(p, q) || within(q, p))
            }
            (Target::Local(p), Target::Local(q)) => p.starts_with(q) || q.starts_with(p),
            _ => false,
        }
    }

    fn name(&self) -> String {
        match self {
            Target::Remote { path, .. } => path.rsplit('/').next().unwrap_or(path).to_string(),
            Target::Local(path) => path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.display().to_string()),
        }
    }
}

/// A target claimed by a transfer in flight, given back when it is dropped.
struct Claim<'a> {
    busy: &'a Mutex<Vec<Target>>,
    target: Target,
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        let mut busy = lock(self.busy);
        if let Some(index) = busy.iter().position(|t| *t == self.target) {
            busy.swap_remove(index);
        }
    }
}

fn remote_part(target: &str) -> String {
    format!("{target}.part")
}

fn local_part(target: &Path) -> PathBuf {
    let mut part = target.as_os_str().to_owned();
    part.push(".part");
    PathBuf::from(part)
}

// ---- progress --------------------------------------------------------------

/// Progress reporting, cancellation and what is left behind for one transfer.
struct Tracker {
    id: TransferId,
    sink: ProgressSink,
    cancelled: Arc<AtomicBool>,
    total: u64,
    transferred: u64,
    resumed: u64,
    current: String,
    last_report: Instant,
    leftover: Leftover,
    saved_as: Option<String>,
}

impl Tracker {
    fn new(
        id: TransferId,
        sink: ProgressSink,
        cancelled: Arc<AtomicBool>,
        leftover: Leftover,
    ) -> Self {
        Self {
            id,
            sink,
            cancelled,
            total: 0,
            transferred: 0,
            resumed: 0,
            current: String::new(),
            last_report: Instant::now(),
            leftover,
            saved_as: None,
        }
    }

    fn emit(&mut self, state: TransferState, error: Option<Described>, partial: Option<String>) {
        self.last_report = Instant::now();
        (self.sink)(TransferProgress {
            id: self.id,
            state,
            transferred: self.transferred,
            total: self.total,
            current: self.current.clone(),
            error,
            partial,
            resumed: self.resumed,
            saved_as: self.saved_as.clone(),
        });
    }

    fn start_file(&mut self, name: String) -> Result<()> {
        self.check()?;
        self.current = name;
        self.emit(TransferState::Running, None, None);
        Ok(())
    }

    fn advance(&mut self, bytes: u64) {
        self.transferred += bytes;
        if self.last_report.elapsed() >= PROGRESS_INTERVAL {
            self.emit(TransferState::Running, None, None);
        }
    }

    /// Counts bytes an earlier attempt copied, which this one does not move.
    fn reuse(&mut self, bytes: u64) {
        self.resumed += bytes;
        self.advance(bytes);
    }

    fn check(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Relaxed) {
            return Err(Error::Cancelled);
        }
        Ok(())
    }

    /// Notes that `target` is being copied into `part` from a source as
    /// `stamp` describes.
    fn copying(&mut self, target: String, stamp: Stamp, part: PartFile, name: String) {
        self.leftover.partial = Some(Partial {
            target,
            stamp,
            part,
            name,
        });
    }

    /// Notes that `target` is complete.
    fn copied(&mut self, target: String, stamp: Stamp) {
        self.leftover.partial = None;
        self.leftover.copied.insert(target, stamp);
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
        tracker.advance(read as u64);
    }
    writer.flush().await?;
    Ok(())
}

// ---- uploads ---------------------------------------------------------------

/// What a transfer has to do, worked out up front so the total is known.
#[derive(Default)]
struct Plan<Src, Dst> {
    dirs: Vec<Dst>,
    files: Vec<(Src, Dst, Stamp)>,
    total: u64,
}

fn plan_upload(local: &Path, remote: String) -> Result<Plan<PathBuf, String>> {
    let mut plan = Plan::default();
    let metadata = std::fs::metadata(local)?;
    if !metadata.is_dir() {
        plan.total = metadata.len();
        plan.files
            .push((local.to_path_buf(), remote, Stamp::local(&metadata)));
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
                plan.files.push((path, target, Stamp::local(&metadata)));
            }
        }
        plan.dirs.push(remote_dir);
    }
    Ok(plan)
}

/// Copies `local` to `remote`, the path it goes to on the server.
async fn upload_tree(
    sftp: &SftpSession,
    local: &Path,
    remote: &str,
    on_existing: OnExisting,
    tracker: &mut Tracker,
) -> Result<()> {
    let top = remote.to_string();
    let source = local.to_path_buf();
    let plan = tokio::task::spawn_blocking(move || plan_upload(&source, top))
        .await
        .map_err(|e| Error::invalid(format!("upload: {e}")))??;
    tracker.total = plan.total;

    for dir in &plan.dirs {
        tracker.check()?;
        if !sftp.try_exists(dir.as_str()).await.unwrap_or(false) {
            sftp.create_dir(dir.as_str()).await?;
        }
    }
    for (source, target, stamp) in &plan.files {
        let mode = within_copy(on_existing, *target == remote);
        upload_file(sftp, source, target, *stamp, mode, tracker).await?;
    }
    Ok(())
}

async fn remote_size(sftp: &SftpSession, path: &str) -> Option<u64> {
    sftp.metadata(path).await.ok().and_then(|m| m.size)
}

async fn upload_file(
    sftp: &SftpSession,
    source: &Path,
    target: &str,
    stamp: Stamp,
    on_existing: OnExisting,
    tracker: &mut Tracker,
) -> Result<()> {
    tracker.start_file(file_name(source)?)?;
    let earlier = tracker.leftover.copied.get(target).copied();
    if earlier.is_some() && already_copied(stamp, earlier, remote_size(sftp, target).await) {
        tracker.reuse(stamp.size);
        return Ok(());
    }

    let part = remote_part(target);
    let then = tracker.leftover.partial_of(target);
    let held = match then {
        Some(_) => remote_size(sftp, &part).await,
        None => None,
    };
    let start = start_at(stamp, then, held);
    let mut writer = match start {
        Start::Fresh => sftp.create(part.as_str()).await?,
        Start::From(_) => {
            sftp.open_with_flags(part.as_str(), OpenFlags::WRITE)
                .await?
        }
    };
    let name = format!("{}.part", file_name(source)?);
    tracker.copying(
        target.to_string(),
        stamp,
        PartFile::Remote(part.clone()),
        name,
    );

    let mut reader = tokio::fs::File::open(source).await?;
    let offset = start.offset();
    if offset > 0 {
        reader.seek(SeekFrom::Start(offset)).await?;
        writer.seek(SeekFrom::Start(offset)).await?;
        tracker.reuse(offset);
    }
    pump(&mut reader, &mut writer, tracker).await?;
    writer.shutdown().await?;

    // A file that is replaced keeps who may read, write and run it, as it
    // did when it was overwritten in place.
    if let Ok(existing) = sftp.metadata(target).await
        && let Some(permissions) = existing.permissions
    {
        let attributes = FileAttributes {
            permissions: Some(permissions & 0o7777),
            ..FileAttributes::default()
        };
        let _ = sftp.set_metadata(part.as_str(), attributes).await;
    }
    match on_existing {
        OnExisting::Replace => replace_remote(sftp, &part, target).await?,
        OnExisting::KeepBoth => {
            // A plain SFTP rename does not replace a file; the look first is
            // for servers that do it anyway.
            if sftp.symlink_metadata(target).await.is_ok() {
                return Err(name_taken(target));
            }
            sftp.rename(part.as_str(), target).await?;
        }
    }
    tracker.copied(target.to_string(), stamp);
    Ok(())
}

/// How a file of a transfer is put in place: the top name of a copy that
/// keeps both is never written over, but what is inside a folder it made
/// is its own, so a file there that an earlier attempt copied may be copied
/// again over itself.
fn within_copy(on_existing: OnExisting, top: bool) -> OnExisting {
    if top {
        on_existing
    } else {
        OnExisting::Replace
    }
}

/// The refusal of a copy that keeps both when a file of its name turned up
/// while it was being copied.
fn name_taken(target: &str) -> Error {
    let (folder, name) = target.rsplit_once(['/', '\\']).unwrap_or(("", target));
    let folder = if folder.is_empty() { "/" } else { folder };
    Error::coded(
        "nameTaken",
        format!("{name} turned up in {folder} while it was being copied, and was left as it is"),
        [("name", name.to_owned()), ("folder", folder.to_owned())],
    )
}

/// Renames `from` to `to`, replacing `to` if it is there.
async fn replace_remote(sftp: &SftpSession, from: &str, to: &str) -> Result<()> {
    // posix-rename@openssh.com replaces in one step; plain SFTP renames refuse
    // to replace a file, so without it the old file goes first.
    if sftp.posix_rename(from, to).await? {
        return Ok(());
    }
    if sftp.symlink_metadata(to).await.is_ok() {
        sftp.remove_file(to).await?;
    }
    Ok(sftp.rename(from, to).await?)
}

// ---- downloads -------------------------------------------------------------

async fn plan_download(
    sftp: &SftpSession,
    remote: &str,
    local: PathBuf,
) -> Result<Plan<String, PathBuf>> {
    let mut plan = Plan::default();
    let metadata = sftp.metadata(remote).await?;
    if !metadata.is_dir() {
        plan.total = metadata.size.unwrap_or(0);
        plan.files
            .push((remote.to_string(), local, Stamp::remote(&metadata)));
        return Ok(plan);
    }

    let mut pending = vec![(remote.to_string(), local)];
    while let Some((dir, local_dir)) = pending.pop() {
        // In the order of the names, so that the clashes found before a
        // download come in the order the download copies them.
        let mut entries: Vec<_> = sftp.read_dir(dir.as_str()).await?.collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let name = entry.file_name();
            let source = join_remote(&dir, &name);
            let target = local_dir.join(&name);
            match entry.file_type() {
                FileType::Dir => pending.push((source, target)),
                FileType::File => {
                    let stamp = Stamp::remote(&entry.metadata());
                    plan.total += stamp.size;
                    plan.files.push((source, target, stamp));
                }
                // Links and devices are left out, as with uploads.
                FileType::Symlink | FileType::Other => {}
            }
        }
        plan.dirs.push(local_dir);
    }
    Ok(plan)
}

/// Copies `remote` to `local`, the path it goes to here.
async fn download_tree(
    sftp: &SftpSession,
    remote: &str,
    local: &Path,
    on_existing: OnExisting,
    collisions: &HashMap<String, Collision>,
    tracker: &mut Tracker,
) -> Result<()> {
    let plan = plan_download(sftp, remote, local.to_path_buf()).await?;
    let plan = settle_plan(plan, collisions, |path| {
        std::fs::symlink_metadata(path).is_ok()
            || std::fs::symlink_metadata(local_part(path)).is_ok()
    });
    tracker.total = plan.total;

    for dir in &plan.dirs {
        tracker.check()?;
        tokio::fs::create_dir_all(dir).await?;
    }
    for (source, target, stamp) in &plan.files {
        let mode = within_copy(on_existing, target == local);
        download_file(sftp, source, target, *stamp, mode, tracker).await?;
    }
    Ok(())
}

/// Pairs of files (later, earlier) of a download, by their place in
/// `files`, that land on one name here by `rules`.
fn batch_clashes(files: &[(String, PathBuf, Stamp)], rules: NameRules) -> Vec<(usize, usize)> {
    let mut first: HashMap<String, usize> = HashMap::new();
    let mut pairs = Vec::new();
    for (index, (_, target, _)) in files.iter().enumerate() {
        match first.entry(rules.key(&target.to_string_lossy())) {
            std::collections::hash_map::Entry::Occupied(earlier) => {
                pairs.push((index, *earlier.get()))
            }
            std::collections::hash_map::Entry::Vacant(slot) => {
                slot.insert(index);
            }
        }
    }
    pairs
}

/// A file of a download plan as a list shows it.
fn remote_entry((source, _, stamp): &(String, PathBuf, Stamp)) -> FileEntry {
    FileEntry {
        name: source.rsplit('/').next().unwrap_or(source).to_string(),
        path: source.clone(),
        kind: FileKind::File,
        is_link: false,
        size: stamp.size,
        modified: stamp.modified,
        permissions: None,
    }
}

/// A target of the plan as the disk tells names apart: folded, and by its
/// parts, so that `C:\docs\a` and `C:/docs/a` (Windows takes both, and a
/// joined path mixes them) are one name.
fn plan_key(path: &Path) -> String {
    let parts: Vec<_> = path
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect();
    files::fold_fully(&parts.join("/"))
}

/// Applies what was decided about files that land on an earlier one's
/// name: one left out goes from the plan, one kept as well gets the first
/// numbered name that neither the plan (folded every way a disk might) nor
/// the folder (`taken`) has.
fn settle_plan(
    mut plan: Plan<String, PathBuf>,
    collisions: &HashMap<String, Collision>,
    taken: impl Fn(&Path) -> bool,
) -> Plan<String, PathBuf> {
    if collisions.is_empty() {
        return plan;
    }
    let mut keys: std::collections::HashSet<String> = plan
        .files
        .iter()
        .map(|(_, target, _)| plan_key(target))
        .collect();
    let mut settled = Vec::with_capacity(plan.files.len());
    for (source, target, stamp) in std::mem::take(&mut plan.files) {
        match collisions.get(&source) {
            Some(Collision::Skip) => plan.total = plan.total.saturating_sub(stamp.size),
            Some(Collision::KeepBoth) => {
                let name = target
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let parent = target.parent().map(Path::to_path_buf).unwrap_or_default();
                let free = (2..=MAX_COPIES)
                    .map(|n| parent.join(numbered_name(&name, n, false)))
                    .find(|candidate| !keys.contains(&plan_key(candidate)) && !taken(candidate))
                    .unwrap_or(target);
                keys.insert(plan_key(&free));
                settled.push((source, free, stamp));
            }
            Some(Collision::Replace) | None => settled.push((source, target, stamp)),
        }
    }
    plan.files = settled;
    plan
}

async fn local_size(path: &Path) -> Option<u64> {
    tokio::fs::metadata(path).await.ok().map(|m| m.len())
}

async fn download_file(
    sftp: &SftpSession,
    source: &str,
    target: &Path,
    stamp: Stamp,
    on_existing: OnExisting,
    tracker: &mut Tracker,
) -> Result<()> {
    tracker.start_file(file_name(target)?)?;
    let key = target.to_string_lossy().into_owned();
    let earlier = tracker.leftover.copied.get(&key).copied();
    if earlier.is_some() && already_copied(stamp, earlier, local_size(target).await) {
        tracker.reuse(stamp.size);
        return Ok(());
    }

    let part = local_part(target);
    let then = tracker.leftover.partial_of(&key);
    let held = match then {
        Some(_) => local_size(&part).await,
        None => None,
    };
    let start = start_at(stamp, then, held);
    let mut writer = match start {
        Start::Fresh => tokio::fs::File::create(&part).await?,
        Start::From(offset) => {
            let file = tokio::fs::OpenOptions::new()
                .write(true)
                .open(&part)
                .await?;
            file.set_len(offset).await?;
            file
        }
    };
    tracker.copying(
        key.clone(),
        stamp,
        PartFile::Local(part.clone()),
        file_name(&part)?,
    );

    let mut reader = sftp.open(source).await?;
    let offset = start.offset();
    if offset > 0 {
        reader.seek(SeekFrom::Start(offset)).await?;
        writer.seek(SeekFrom::Start(offset)).await?;
        tracker.reuse(offset);
    }
    let pumped = pump(&mut reader, &mut writer, tracker).await;
    if pumped.is_err() {
        // Writes still on their way to the disk belong in the `.part` the
        // next attempt measures.
        let _ = writer.flush().await;
    }
    pumped?;
    drop(writer);

    // As with uploads, a file that is replaced keeps its permissions.
    if let Ok(existing) = tokio::fs::metadata(target).await {
        let _ = tokio::fs::set_permissions(&part, existing.permissions()).await;
    }
    match on_existing {
        OnExisting::Replace => tokio::fs::rename(&part, target).await?,
        OnExisting::KeepBoth => place_local(&part, target).await?,
    }
    tracker.copied(key, stamp);
    Ok(())
}

/// Deletes a `.part` nothing will carry on with; one that is gone already,
/// or cannot be deleted, is only logged.
async fn remove_part(sftp: &SftpSession, part: &PartFile) {
    let removed = match part {
        PartFile::Remote(path) => sftp
            .remove_file(path.as_str())
            .await
            .map_err(|e| e.to_string()),
        PartFile::Local(path) => tokio::fs::remove_file(path)
            .await
            .map_err(|e| e.to_string()),
    };
    if let Err(e) = removed {
        log::debug!("cannot remove {part:?}: {e}");
    }
}

/// Renames `part` to `target` unless something is there already. A hard
/// link makes the new name in one step that fails if it is taken; a file
/// system without hard links gets a look first.
async fn place_local(part: &Path, target: &Path) -> Result<()> {
    let taken = || name_taken(&target.to_string_lossy());
    match tokio::fs::hard_link(part, target).await {
        Ok(()) => {
            // The copy is in place already; a `.part` left beside it is only untidy.
            if let Err(e) = tokio::fs::remove_file(part).await {
                log::warn!("cannot remove {}: {e}", part.display());
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(taken()),
        Err(_) => {
            if tokio::fs::symlink_metadata(target).await.is_ok() {
                return Err(taken());
            }
            Ok(tokio::fs::rename(part, target).await?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: Stamp = Stamp {
        size: 1000,
        modified: Some(1_700_000_000),
    };

    #[test]
    fn carries_on_after_what_the_part_holds() {
        assert_eq!(start_at(NOW, Some(NOW), Some(400)), Start::From(400));
        assert_eq!(start_at(NOW, Some(NOW), Some(1000)), Start::From(1000));
        assert_eq!(Start::From(400).offset(), 400);
    }

    #[test]
    fn starts_over_without_an_earlier_attempt() {
        assert_eq!(start_at(NOW, None, Some(400)), Start::Fresh);
        assert_eq!(start_at(NOW, None, None), Start::Fresh);
        assert_eq!(Start::Fresh.offset(), 0);
    }

    #[test]
    fn starts_over_when_the_part_is_gone_or_empty() {
        assert_eq!(start_at(NOW, Some(NOW), None), Start::Fresh);
        assert_eq!(start_at(NOW, Some(NOW), Some(0)), Start::Fresh);
    }

    #[test]
    fn starts_over_when_the_source_changed() {
        let resized = Stamp { size: 1200, ..NOW };
        assert_eq!(start_at(resized, Some(NOW), Some(400)), Start::Fresh);
        let touched = Stamp {
            modified: Some(1_700_000_060),
            ..NOW
        };
        assert_eq!(start_at(touched, Some(NOW), Some(400)), Start::Fresh);
        let unknown = Stamp {
            modified: None,
            ..NOW
        };
        assert_eq!(start_at(unknown, Some(NOW), Some(400)), Start::Fresh);
    }

    #[test]
    fn starts_over_when_the_part_is_longer_than_the_source() {
        assert_eq!(start_at(NOW, Some(NOW), Some(1001)), Start::Fresh);
    }

    #[test]
    fn leaves_alone_what_was_copied_and_did_not_change() {
        assert!(already_copied(NOW, Some(NOW), Some(1000)));
        assert!(!already_copied(NOW, None, Some(1000)));
        assert!(!already_copied(NOW, Some(NOW), None), "the copy is gone");
        assert!(
            !already_copied(NOW, Some(NOW), Some(999)),
            "the copy changed"
        );
        let resized = Stamp { size: 999, ..NOW };
        assert!(!already_copied(resized, Some(NOW), Some(999)));
    }

    #[test]
    fn finds_the_part_of_the_file_it_stopped_in() {
        let mut leftover = Leftover::new(Id::nil(), Direction::Upload);
        assert!(leftover.is_empty());
        assert_eq!(leftover.partial_of("/srv/a"), None);
        leftover.partial = Some(Partial {
            target: "/srv/a".into(),
            stamp: NOW,
            part: PartFile::Remote(remote_part("/srv/a")),
            name: "a.part".into(),
        });
        assert!(!leftover.is_empty());
        assert_eq!(leftover.partial_of("/srv/a"), Some(NOW));
        assert_eq!(leftover.partial_of("/srv/b"), None);
    }

    #[test]
    fn transfers_to_the_same_place_overlap() {
        let host = Id::new_v4();
        let remote = |path: &str| Target::new(host, TargetPath::Remote(path.into()));
        let file = remote("/srv/my files/a b ü.bin");
        assert!(file.overlaps(&remote("/srv/my files/a b ü.bin")));
        assert!(
            file.overlaps(&remote("/srv/my files")),
            "into a folder being copied"
        );
        assert!(
            remote("/srv/my files/").overlaps(&file),
            "a folder holding it"
        );
        assert!(!file.overlaps(&remote("/srv/my files/a b ü.bin.txt")));
        assert!(
            !file.overlaps(&remote("/srv/my")),
            "a name that only starts the same"
        );
        assert!(!file.overlaps(&Target::new(
            Id::new_v4(),
            TargetPath::Remote("/srv/my files/a b ü.bin".into())
        )));

        let local = |path: &str| Target::new(host, TargetPath::Local(path.into()));
        let download = local("/Users/me/Downloads/данные");
        assert!(download.overlaps(&local("/Users/me/Downloads/данные")));
        assert!(download.overlaps(&local("/Users/me/Downloads/данные/x.log")));
        assert!(!download.overlaps(&local("/Users/me/Downloads/данные-2")));
        assert!(!download.overlaps(&remote("/Users/me/Downloads/данные")));
        assert_eq!(download.name(), "данные");
        assert_eq!(file.name(), "a b ü.bin");
    }

    #[test]
    fn a_claim_holds_its_target_until_it_is_dropped() {
        let manager = SftpManager::default();
        let host = Id::new_v4();
        let target = || TargetPath::Remote("/srv/a.bin".into());
        let first = manager.claim(host, target()).unwrap();
        let refused = manager.claim(host, TargetPath::Remote("/srv".into()));
        let message = refused.err().expect("a second claim").to_string();
        assert!(message.contains("still copying srv"), "{message}");
        assert!(
            manager.claim(Id::new_v4(), target()).is_ok(),
            "another host"
        );
        drop(first);
        assert!(manager.claim(host, target()).is_ok());
    }

    #[test]
    fn part_files_sit_next_to_their_target() {
        assert_eq!(remote_part("/srv/my file ü.bin"), "/srv/my file ü.bin.part");
        assert_eq!(
            local_part(Path::new("/tmp/out/данные.tar.gz")),
            PathBuf::from("/tmp/out/данные.tar.gz.part")
        );
    }

    #[test]
    fn numbers_a_copy_before_the_extension_of_a_file() {
        assert_eq!(
            numbered_name("config.production.toml", 1, false),
            "config.production.toml"
        );
        assert_eq!(
            numbered_name("config.production.toml", 2, false),
            "config.production 2.toml"
        );
        assert_eq!(
            numbered_name("orders-service", 2, false),
            "orders-service 2"
        );
        assert_eq!(numbered_name("данные.tar.gz", 3, false), "данные.tar 3.gz");
    }

    #[test]
    fn numbers_a_folder_and_a_dot_file_at_the_end() {
        assert_eq!(numbered_name("release.v2", 2, true), "release.v2 2");
        assert_eq!(numbered_name(".bashrc", 2, false), ".bashrc 2");
        assert_eq!(numbered_name("trailing.", 2, false), "trailing. 2");
        assert_eq!(numbered_name("my file.txt", 12, false), "my file 12.txt");
    }

    #[test]
    fn available_space_counts_fragments_for_unprivileged_users() {
        let info = |block_size, fragment_size, blocks_avail: u64| russh_sftp::extensions::Statvfs {
            block_size,
            fragment_size,
            blocks: 1 << 30,
            blocks_free: blocks_avail.saturating_add(100),
            blocks_avail,
            inodes: 0,
            inodes_free: 0,
            inodes_avail: 0,
            fs_id: 0,
            flags: 0,
            name_max: 255,
        };
        assert_eq!(available_bytes(&info(4096, 4096, 10)), Some(40_960));
        assert_eq!(available_bytes(&info(1 << 20, 4096, 10)), Some(40_960));
        // Old servers leave the fragment size out.
        assert_eq!(available_bytes(&info(512, 0, 4)), Some(2048));
        assert_eq!(available_bytes(&info(0, 0, 4)), None);
        assert_eq!(available_bytes(&info(4096, 4096, u64::MAX)), Some(u64::MAX));
    }

    #[test]
    fn a_name_taken_meanwhile_names_its_folder() {
        let described = name_taken("/srv/orders/current/config.toml").describe();
        assert_eq!(described.code, "nameTaken");
        assert_eq!(
            described.args.get("name").map(String::as_str),
            Some("config.toml")
        );
        assert_eq!(
            described.args.get("folder").map(String::as_str),
            Some("/srv/orders/current")
        );
        let at_root = name_taken("/RELEASE").describe();
        assert_eq!(at_root.args.get("folder").map(String::as_str), Some("/"));
    }

    #[tokio::test]
    async fn keeping_both_never_writes_over_a_local_file() {
        let dir = std::env::temp_dir().join(format!("elti-keep-both-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join("notes 2.txt.part");
        let target = dir.join("notes 2.txt");

        std::fs::write(&part, b"new").unwrap();
        std::fs::write(&target, b"there first").unwrap();
        let refused = place_local(&part, &target).await.unwrap_err();
        assert_eq!(refused.describe().code, "nameTaken");
        assert_eq!(std::fs::read(&target).unwrap(), b"there first");
        assert!(part.exists(), "the .part stays for another attempt");

        std::fs::remove_file(&target).unwrap();
        place_local(&part, &target).await.unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!part.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_the_top_name_of_a_kept_copy_is_never_written_over() {
        assert_eq!(
            within_copy(OnExisting::KeepBoth, true),
            OnExisting::KeepBoth
        );
        assert_eq!(
            within_copy(OnExisting::KeepBoth, false),
            OnExisting::Replace
        );
        assert_eq!(within_copy(OnExisting::Replace, true), OnExisting::Replace);
        assert_eq!(within_copy(OnExisting::Replace, false), OnExisting::Replace);
    }

    fn planned(names: &[&str]) -> Plan<String, PathBuf> {
        let mut plan = Plan::default();
        for name in names {
            plan.total += 10;
            plan.files.push((
                format!("/srv/docs/{name}"),
                PathBuf::from(format!("/here/docs/{name}")),
                Stamp {
                    size: 10,
                    modified: None,
                },
            ));
        }
        plan
    }

    const APFS: NameRules = NameRules {
        ignores_case: true,
        ignores_normalization: true,
    };

    #[test]
    fn files_of_one_download_clash_where_the_disk_takes_their_names_as_one() {
        let plan = planned(&[
            "README",
            "Readme",
            "Caf\u{e9}.md",
            "Cafe\u{301}.md",
            "notes",
            "readme",
        ]);
        assert_eq!(batch_clashes(&plan.files, APFS), [(1, 0), (3, 2), (5, 0)]);
        let ntfs = NameRules {
            ignores_case: true,
            ignores_normalization: false,
        };
        assert_eq!(batch_clashes(&plan.files, ntfs), [(1, 0), (5, 0)]);
        // A disk that tells every name apart (ext4) has none.
        assert_eq!(batch_clashes(&plan.files, NameRules::default()), []);
    }

    #[test]
    fn a_settled_plan_leaves_out_skips_and_numbers_what_is_kept_as_well() {
        let plan = planned(&["README", "Readme", "readme", "notes"]);
        let collisions = HashMap::from([
            ("/srv/docs/Readme".to_string(), Collision::KeepBoth),
            ("/srv/docs/readme".to_string(), Collision::Skip),
        ]);
        // "Readme 2" is taken here already.
        let settled = settle_plan(plan, &collisions, |path| path.ends_with("Readme 2"));
        let targets: Vec<_> = settled
            .files
            .iter()
            .map(|(_, t, _)| t.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(targets, ["README", "Readme 3", "notes"]);
        assert_eq!(settled.total, 30);
    }

    #[test]
    fn a_kept_copy_takes_no_name_another_file_of_the_plan_has() {
        // "Readme 2" comes in the same download: the kept copy goes past it.
        let plan = planned(&["README", "Readme", "README 2"]);
        let collisions = HashMap::from([("/srv/docs/Readme".to_string(), Collision::KeepBoth)]);
        let settled = settle_plan(plan, &collisions, |_| false);
        assert_eq!(settled.files[1].1, PathBuf::from("/here/docs/Readme 3"));
    }

    #[test]
    fn a_target_is_one_name_however_its_path_was_put_together() {
        let joined = Path::new("/here/docs").join("README 2");
        assert_eq!(
            plan_key(&joined),
            plan_key(Path::new("/here/docs/Readme 2"))
        );
        assert_ne!(
            plan_key(&joined),
            plan_key(Path::new("/here/docs/Readme 3"))
        );
        #[cfg(windows)]
        assert_eq!(
            plan_key(Path::new(r"C:\here\docs/README")),
            plan_key(Path::new("C:/here/docs/readme"))
        );
    }

    #[test]
    fn replace_and_nothing_said_copy_as_they_come() {
        let plan = planned(&["README", "Readme"]);
        let collisions = HashMap::from([("/srv/docs/Readme".to_string(), Collision::Replace)]);
        let settled = settle_plan(plan, &collisions, |_| true);
        assert_eq!(settled.files.len(), 2);
        assert_eq!(settled.files[1].1, PathBuf::from("/here/docs/Readme"));
        let read = |json: &str| serde_json::from_str::<Collision>(json).unwrap();
        assert_eq!(read("\"keepBoth\""), Collision::KeepBoth);
        assert_eq!(read("\"skip\""), Collision::Skip);
    }

    #[test]
    fn on_existing_reads_as_the_app_sends_it() {
        let read = |json: &str| serde_json::from_str::<OnExisting>(json).unwrap();
        assert_eq!(read("\"replace\""), OnExisting::Replace);
        assert_eq!(read("\"keepBoth\""), OnExisting::KeepBoth);
        assert_eq!(OnExisting::default(), OnExisting::Replace);
    }
}
