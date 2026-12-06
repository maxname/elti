//! A branch of a Git repository: one on this device (a path, `file://`),
//! or one on an SSH host of the vault, reached the way a session to that
//! host is (its key or password, its jump hosts, its known host key).
//!
//! Elti keeps a bare copy of the branch in its own folder. Each operation
//! of sync begins by fetching the branch (reading the manifest), and so
//! does a pull (a listing); other reads take the copy fetched a moment ago,
//! one view of the branch. Writing a file makes
//! a commit on top of the branch as fetched and pushes it. A push that does
//! not fast-forward is refused by Git itself, so a write never undoes
//! another device's: Elti fetches, makes its commit again on the new tip and
//! pushes again, a little later each time. A write over a version (the
//! manifest) is checked against the tip it is committed on: Git gives the
//! guarantee that a WebDAV server may not ([`super::transport::Writes::Checked`]).
//!
//! libgit2 is built without OpenSSL and libssh2. Over SSH it talks to
//! `git-upload-pack` and `git-receive-pack` on a channel of Elti's own
//! connection ([`EltiSsh`]), the same commands `git` runs over `ssh`; so a
//! server that allows only those (GitHub, GitLab, `git-shell`) works.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Once, OnceLock};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use git2::transport::{Service, SmartSubtransport, SmartSubtransportStream, Transport};
use git2::{ErrorClass, ErrorCode, FetchOptions, Oid, PushOptions, RemoteCallbacks, Repository};
use russh::ChannelMsg;
use uuid::Uuid;

use super::retry::BACKOFF;
use super::transport::{Access, BlobStore, Over, Writes, Written, checked, content_version};
use crate::error::{Error, Result};
use crate::model::Id;
use crate::ssh::{SshClient, SshContext};

/// A copy fetched this recently is read as it is.
const FRESH: Duration = Duration::from_millis(1500);

/// The branch when none is given.
pub const DEFAULT_BRANCH: &str = "elti-sync";

const SCHEME: &str = "elti-ssh";
const TRACKING: &str = "refs/remotes/elti/sync";
const OUTGOING: &str = "refs/elti/outgoing";

enum Remote {
    /// A path or `file://` URL on this device.
    Local(String),
    /// A path on an SSH host of the vault.
    Ssh { host: Id, path: String },
}

pub struct GitStore {
    remote: Remote,
    branch: String,
    /// The bare copy, in Elti's folder.
    cache: PathBuf,
    ssh: Option<SshContext>,
    state: tokio::sync::Mutex<State>,
    /// For messages: the repository and branch.
    shown: String,
}

#[derive(Default)]
struct State {
    fetched_at: Option<Instant>,
    tunnel: Option<TunnelGuard>,
}

impl GitStore {
    pub fn open(repo: &str, host: Option<Id>, branch: &str, access: &Access) -> Result<Self> {
        let repo = repo.trim();
        let branch = match branch.trim() {
            "" => DEFAULT_BRANCH,
            branch => branch,
        };
        if !git2::Branch::name_is_valid(branch).unwrap_or(false) {
            return Err(Error::coded(
                "syncGitBranch",
                format!("sync: {branch} is not a name Git takes for a branch"),
                [("branch", branch.to_owned())],
            ));
        }
        let invalid = || {
            Error::coded(
                "syncGitRepo",
                format!("sync: {repo} is not a repository Elti can use"),
                [("repo", repo.to_owned())],
            )
        };
        if repo.is_empty() || repo.contains('\n') || repo.contains('\0') {
            return Err(invalid());
        }
        let remote = match host {
            Some(host) => Remote::Ssh {
                host,
                path: repo.to_owned(),
            },
            None => {
                let path = repo.strip_prefix("file://").unwrap_or(repo);
                let path = super::transport::expand_home(path);
                if !path.is_absolute() {
                    return Err(invalid());
                }
                Remote::Local(path.display().to_string())
            }
        };
        let key = content_version(
            format!(
                "{}\n{}\n{branch}",
                host.map(|h| h.to_string()).unwrap_or_default(),
                repo
            )
            .as_bytes(),
        );
        Ok(Self {
            remote,
            branch: branch.to_owned(),
            cache: access.cache_dir.join("git").join(key),
            ssh: access.ssh.clone(),
            state: tokio::sync::Mutex::default(),
            shown: format!("{repo} ({branch})"),
        })
    }

    fn failed(&self, reason: impl std::fmt::Display) -> Error {
        let reason = reason.to_string();
        Error::coded(
            "syncGitFailed",
            format!("sync: {}: {reason}", self.shown),
            [("place", self.shown.clone()), ("reason", reason)],
        )
    }

    /// The URL libgit2 is given: the path, or the tunnel to the host,
    /// connected first if it is not.
    async fn url(&self, state: &mut State) -> Result<(String, Option<Arc<Tunnel>>)> {
        match &self.remote {
            Remote::Local(path) => Ok((path.clone(), None)),
            Remote::Ssh { host, path } => {
                if let Some(guard) = &state.tunnel
                    && !guard.tunnel.client.is_closed()
                {
                    return Ok((guard.url(), Some(guard.tunnel.clone())));
                }
                state.tunnel = None;
                let ctx = self
                    .ssh
                    .as_ref()
                    .ok_or_else(|| self.failed("no SSH connections here"))?;
                let client = SshClient::connect(ctx, *host).await?;
                let guard = TunnelGuard::new(Tunnel {
                    client: Arc::new(client),
                    runtime: tokio::runtime::Handle::current(),
                    path: path.clone(),
                    said: Mutex::default(),
                });
                let found = (guard.url(), Some(guard.tunnel.clone()));
                state.tunnel = Some(guard);
                Ok(found)
            }
        }
    }

    /// Runs `work` on the bare copy, on a thread of its own (libgit2
    /// blocks), and with what the server said on failure.
    async fn on_copy<T: Send + 'static>(
        &self,
        state: &mut State,
        work: impl FnOnce(&Repository, &str) -> std::result::Result<T, GitFailure> + Send + 'static,
    ) -> std::result::Result<T, GitFailure> {
        let (url, tunnel) = self.url(state).await.map_err(GitFailure::Elti)?;
        let cache = self.cache.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            let repo = open_copy(&cache)?;
            work(&repo, &url)
        })
        .await
        .map_err(|e| GitFailure::Elti(self.failed(e)))?;
        if outcome.is_err()
            && let Some(tunnel) = tunnel
        {
            let said = std::mem::take(&mut *tunnel.said.lock().unwrap_or_else(|e| e.into_inner()));
            if !said.trim().is_empty() {
                return outcome.map_err(|failure| failure.with_server(said.trim()));
            }
        }
        outcome
    }

    /// Fetches the branch unless the copy is fresh (or `always`).
    async fn fresh(&self, state: &mut State, always: bool) -> Result<()> {
        if !always && state.fetched_at.is_some_and(|at| at.elapsed() < FRESH) {
            return Ok(());
        }
        let mut n = 1;
        loop {
            let branch = self.branch.clone();
            match self
                .on_copy(state, move |repo, url| fetch(repo, url, &branch))
                .await
            {
                Ok(()) => break,
                Err(failure) if failure.transient() && n < BACKOFF.tries => {
                    // A dropped connection is made again on the next try.
                    state.tunnel = None;
                    tokio::time::sleep(BACKOFF.wait(n, None)).await;
                    n += 1;
                }
                Err(failure) => return Err(failure.into_error(self)),
            }
        }
        state.fetched_at = Some(Instant::now());
        Ok(())
    }

    /// Writes (or with `None` removes) a file in a commit of its own,
    /// pushed; again on the new tip when the branch moved meanwhile.
    async fn change(
        &self,
        path: &str,
        bytes: Option<Vec<u8>>,
        over: Option<Over<'_>>,
    ) -> Result<Written> {
        let path = checked(path)?.to_owned();
        let over = over.map(|over| match over {
            Over::Nothing => None,
            Over::Version(version) => Some(version.to_owned()),
        });
        let mut state = self.state.lock().await;
        let mut refetch = false;
        let mut n = 1;
        loop {
            self.fresh(&mut state, refetch).await?;
            let (path, bytes, over, branch) = (
                path.clone(),
                bytes.clone(),
                over.clone(),
                self.branch.clone(),
            );
            let failure = match self
                .on_copy(&mut state, move |repo, url| {
                    commit_and_push(repo, url, &branch, &path, bytes, over)
                })
                .await
            {
                Ok(written) => {
                    state.fetched_at = Some(Instant::now());
                    return Ok(written);
                }
                Err(failure) => failure,
            };
            let again = match &failure {
                GitFailure::Moved => true,
                failure if failure.transient() => {
                    state.tunnel = None;
                    true
                }
                _ => false,
            };
            if !again || n >= BACKOFF.tries {
                return Err(match failure {
                    GitFailure::Moved => Error::coded(
                        "syncBusy",
                        "sync: other devices kept publishing first. It will try again shortly",
                        [],
                    ),
                    failure => failure.into_error(self),
                });
            }
            refetch = true;
            tokio::time::sleep(BACKOFF.wait(n, None)).await;
            n += 1;
        }
    }
}

#[async_trait]
impl BlobStore for GitStore {
    async fn list(&self, dir: &str) -> Result<Vec<String>> {
        let dir = checked(dir)?.to_owned();
        let mut state = self.state.lock().await;
        // A listing starts a pull: always what the server has now. The
        // reads that follow take the same fetch, one view of the branch.
        self.fresh(&mut state, true).await?;
        self.on_copy(&mut state, move |repo, _| {
            let Some(tree) = tip_tree(repo)? else {
                return Ok(Vec::new());
            };
            let Ok(entry) = tree.get_path(Path::new(&dir)) else {
                return Ok(Vec::new());
            };
            let Ok(folder) = repo.find_tree(entry.id()) else {
                return Ok(Vec::new());
            };
            let mut names: Vec<String> = folder
                .iter()
                .filter(|e| e.kind() == Some(git2::ObjectType::Blob))
                .filter_map(|e| e.name().ok().map(str::to_owned))
                .collect();
            names.sort();
            Ok(names)
        })
        .await
        .map_err(|f| f.into_error(self))
    }

    async fn refresh(&self) -> Result<()> {
        let mut state = self.state.lock().await;
        self.fresh(&mut state, true).await
    }

    async fn get_versioned(&self, path: &str) -> Result<Option<(Vec<u8>, Option<String>)>> {
        let path = checked(path)?.to_owned();
        let mut state = self.state.lock().await;
        self.fresh(&mut state, false).await?;
        self.on_copy(&mut state, move |repo, _| read_file(repo, &path))
            .await
            .map_err(|f| f.into_error(self))
    }

    async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()> {
        self.change(path, Some(bytes), None).await.map(|_| ())
    }

    async fn put_if(&self, path: &str, bytes: Vec<u8>, over: Over<'_>) -> Result<Written> {
        self.change(path, Some(bytes), Some(over)).await
    }

    async fn delete(&self, path: &str) -> Result<()> {
        self.change(path, None, None).await.map(|_| ())
    }

    async fn writes(&self) -> Result<Option<Writes>> {
        // Reaching the repository is what is worth finding out here.
        let mut state = self.state.lock().await;
        self.fresh(&mut state, true).await?;
        Ok(Some(Writes::Checked))
    }
}

// ---- on the bare copy ------------------------------------------------------------

/// A file and its version (the blob's id), if the branch has it.
type Found = Option<(Vec<u8>, Option<String>)>;

/// How a step with libgit2 failed.
enum GitFailure {
    /// The branch moved on the server since it was fetched.
    Moved,
    Git(git2::Error, Option<String>),
    Elti(Error),
}

impl From<git2::Error> for GitFailure {
    fn from(error: git2::Error) -> Self {
        GitFailure::Git(error, None)
    }
}

impl GitFailure {
    fn transient(&self) -> bool {
        match self {
            GitFailure::Git(error, _) => {
                matches!(
                    error.class(),
                    ErrorClass::Net | ErrorClass::Ssh | ErrorClass::Os
                ) && error.code() != ErrorCode::Auth
            }
            _ => false,
        }
    }

    fn with_server(self, said: &str) -> Self {
        match self {
            GitFailure::Git(error, _) => GitFailure::Git(error, Some(said.to_owned())),
            other => other,
        }
    }

    fn into_error(self, store: &GitStore) -> Error {
        match self {
            GitFailure::Moved => store.failed("the branch kept moving"),
            GitFailure::Elti(error) => error,
            GitFailure::Git(error, said) => {
                let mut reason = error.message().trim().to_owned();
                if let Some(said) = said {
                    reason = format!("{reason}: {said}");
                }
                store.failed(reason)
            }
        }
    }
}

fn open_copy(cache: &Path) -> std::result::Result<Repository, GitFailure> {
    match Repository::open_bare(cache) {
        Ok(repo) => Ok(repo),
        Err(_) => {
            std::fs::create_dir_all(cache)
                .map_err(|e| GitFailure::Git(git2::Error::from_str(&e.to_string()), None))?;
            Ok(Repository::init_bare(cache)?)
        }
    }
}

fn fetch(repo: &Repository, url: &str, branch: &str) -> std::result::Result<(), GitFailure> {
    register_tunnel();
    let mut remote = repo.remote_anonymous(url)?;
    let mut options = FetchOptions::new();
    options.download_tags(git2::AutotagOption::None);
    let spec = format!("+refs/heads/{branch}:{TRACKING}");
    remote.fetch(&[spec.as_str()], Some(&mut options), None)?;
    // A branch that is not there (a new repository, or one removed): the
    // copy forgets it too.
    let there = remote
        .list()?
        .iter()
        .any(|head| head.name() == format!("refs/heads/{branch}"));
    if !there && let Ok(mut tracking) = repo.find_reference(TRACKING) {
        tracking.delete()?;
    }
    Ok(())
}

fn tip(repo: &Repository) -> Option<git2::Commit<'_>> {
    repo.find_reference(TRACKING).ok()?.peel_to_commit().ok()
}

fn tip_tree(repo: &Repository) -> std::result::Result<Option<git2::Tree<'_>>, GitFailure> {
    Ok(match tip(repo) {
        Some(commit) => Some(commit.tree()?),
        None => None,
    })
}

fn read_file(repo: &Repository, path: &str) -> std::result::Result<Found, GitFailure> {
    let Some(tree) = tip_tree(repo)? else {
        return Ok(None);
    };
    let Ok(entry) = tree.get_path(Path::new(path)) else {
        return Ok(None);
    };
    let Ok(blob) = repo.find_blob(entry.id()) else {
        return Ok(None);
    };
    Ok(Some((blob.content().to_vec(), Some(blob.id().to_string()))))
}

/// The tree `base` with the file at `parts` set to `blob`, or taken out;
/// `None` for a tree left empty.
fn with_file(
    repo: &Repository,
    base: Option<&git2::Tree<'_>>,
    parts: &[&str],
    blob: Option<Oid>,
) -> std::result::Result<Option<Oid>, git2::Error> {
    let mut builder = repo.treebuilder(base)?;
    let (name, rest) = parts.split_first().expect("a path has a name");
    if rest.is_empty() {
        match blob {
            Some(blob) => {
                builder.insert(name, blob, git2::FileMode::Blob.into())?;
            }
            None => {
                if builder.get(name)?.is_some() {
                    builder.remove(name)?;
                }
            }
        }
    } else {
        let below = match builder.get(name)? {
            Some(entry) if entry.kind() == Some(git2::ObjectType::Tree) => {
                Some(repo.find_tree(entry.id())?)
            }
            _ => None,
        };
        match with_file(repo, below.as_ref(), rest, blob)? {
            Some(tree) => {
                builder.insert(name, tree, git2::FileMode::Tree.into())?;
            }
            None => {
                if builder.get(name)?.is_some() {
                    builder.remove(name)?;
                }
            }
        }
    }
    if builder.is_empty() {
        return Ok(None);
    }
    builder.write().map(Some)
}

fn commit_and_push(
    repo: &Repository,
    url: &str,
    branch: &str,
    path: &str,
    bytes: Option<Vec<u8>>,
    over: Option<Option<String>>,
) -> std::result::Result<Written, GitFailure> {
    let parent = tip(repo);
    let base = match &parent {
        Some(commit) => Some(commit.tree()?),
        None => None,
    };
    if let Some(expected) = over {
        let now = read_file(repo, path)?.and_then(|(_, version)| version);
        if now != expected {
            return Ok(Written::Changed);
        }
    }
    let blob = match &bytes {
        Some(bytes) => Some(repo.blob(bytes)?),
        None => None,
    };
    let parts: Vec<&str> = path.split('/').collect();
    let tree = match with_file(repo, base.as_ref(), &parts, blob)? {
        Some(tree) => tree,
        None => repo.treebuilder(None)?.write()?,
    };
    if base.as_ref().map(|t| t.id()) == Some(tree) || (base.is_none() && bytes.is_none()) {
        // Nothing to change: the file is as it should be already.
        return Ok(Written::Done);
    }
    let tree = repo.find_tree(tree)?;
    let who = git2::Signature::now("Elti", "sync@elti.invalid")?;
    let message = match bytes {
        Some(_) => format!("Elti sync: {path}"),
        None => format!("Elti sync: remove {path}"),
    };
    let parents: Vec<&git2::Commit<'_>> = parent.iter().collect();
    let commit = repo.commit(None, &who, &who, &message, &tree, &parents)?;
    repo.reference(OUTGOING, commit, true, "Elti sync")?;

    register_tunnel();
    let mut remote = repo.remote_anonymous(url)?;
    let refused: Mutex<Option<String>> = Mutex::default();
    let mut callbacks = RemoteCallbacks::new();
    callbacks.push_update_reference(|_, status| {
        if let Some(status) = status {
            *refused.lock().unwrap_or_else(|e| e.into_inner()) = Some(status.to_owned());
        }
        Ok(())
    });
    let mut options = PushOptions::new();
    options.remote_callbacks(callbacks);
    let spec = format!("{OUTGOING}:refs/heads/{branch}");
    match remote.push(&[spec.as_str()], Some(&mut options)) {
        Ok(()) => {}
        Err(e) if e.code() == ErrorCode::NotFastForward || moved_message(e.message()) => {
            return Err(GitFailure::Moved);
        }
        Err(e) => return Err(e.into()),
    }
    drop(options);
    if let Some(status) = refused.into_inner().unwrap_or_else(|e| e.into_inner()) {
        return Err(if moved_message(&status) {
            GitFailure::Moved
        } else {
            GitFailure::Git(git2::Error::from_str(&status), None)
        });
    }
    repo.reference(TRACKING, commit, true, "Elti sync: pushed")?;
    Ok(Written::Done)
}

/// What servers and libgit2 say of a push over a branch that moved.
fn moved_message(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    [
        "non-fast-forward",
        "fetch first",
        "stale info",
        "not fastforward",
        "nonfastforward",
        "failed to update ref",
        "cannot lock ref",
    ]
    .iter()
    .any(|said| text.contains(said))
}

// ---- over Elti's SSH connection --------------------------------------------------

/// A connection to a host, for libgit2's transport to open channels on.
struct Tunnel {
    client: Arc<SshClient>,
    runtime: tokio::runtime::Handle,
    /// The repository's path on the host.
    path: String,
    /// What the commands wrote to their standard error: why they failed.
    said: Mutex<String>,
}

fn tunnels() -> &'static Mutex<HashMap<String, Arc<Tunnel>>> {
    static TUNNELS: OnceLock<Mutex<HashMap<String, Arc<Tunnel>>>> = OnceLock::new();
    TUNNELS.get_or_init(Mutex::default)
}

/// A tunnel known to the transport while the store holds it.
struct TunnelGuard {
    token: String,
    tunnel: Arc<Tunnel>,
}

impl TunnelGuard {
    fn new(tunnel: Tunnel) -> Self {
        let token = Uuid::new_v4().simple().to_string();
        let tunnel = Arc::new(tunnel);
        tunnels()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(token.clone(), tunnel.clone());
        Self { token, tunnel }
    }

    fn url(&self) -> String {
        format!("{SCHEME}://{}/", self.token)
    }
}

impl Drop for TunnelGuard {
    fn drop(&mut self) {
        tunnels()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.token);
        let client = self.tunnel.client.clone();
        let runtime = self.tunnel.runtime.clone();
        // Said goodbye to on the runtime; nobody waits for it.
        runtime.spawn(async move {
            client.disconnect().await;
        });
    }
}

/// libgit2's transport for `elti-ssh://<tunnel>/`, registered once.
fn register_tunnel() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // SAFETY: registered once, before any fetch or push that could use
        // it; libgit2 keeps the factory for the life of the process.
        let registered = unsafe {
            git2::transport::register(SCHEME, |remote| Transport::smart(remote, false, EltiSsh))
        };
        if let Err(e) = registered {
            log::warn!("sync: the SSH transport for Git was not registered: {e}");
        }
    });
}

struct EltiSsh;

impl SmartSubtransport for EltiSsh {
    fn action(
        &self,
        url: &str,
        action: Service,
    ) -> std::result::Result<Box<dyn SmartSubtransportStream>, git2::Error> {
        let token = url
            .strip_prefix(&format!("{SCHEME}://"))
            .unwrap_or_default()
            .trim_end_matches('/');
        let tunnel = tunnels()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(token)
            .cloned()
            .ok_or_else(|| git2::Error::from_str("the connection to the host is closed"))?;
        let program = match action {
            Service::UploadPackLs | Service::UploadPack => "git-upload-pack",
            Service::ReceivePackLs | Service::ReceivePack => "git-receive-pack",
        };
        let command = format!("{program} {}", shell_quote(&tunnel.path));
        let runtime = tunnel.runtime.clone();
        let channel = runtime
            .block_on(async {
                let channel = tunnel.client.handle.channel_open_session().await?;
                channel.exec(true, command).await?;
                Ok::<_, russh::Error>(channel)
            })
            .map_err(|e| ssh_error(&e.to_string()))?;
        Ok(Box::new(Pipe {
            channel,
            runtime,
            pending: Vec::new(),
            tunnel,
            ended: false,
        }))
    }

    fn close(&self) -> std::result::Result<(), git2::Error> {
        Ok(())
    }
}

fn ssh_error(message: &str) -> git2::Error {
    git2::Error::new(ErrorCode::GenericError, ErrorClass::Ssh, message)
}

/// The command's standard input and output, as libgit2 reads and writes
/// them (on its own thread, so blocking on the runtime is fine).
struct Pipe {
    channel: russh::Channel<russh::client::Msg>,
    runtime: tokio::runtime::Handle,
    pending: Vec<u8>,
    tunnel: Arc<Tunnel>,
    ended: bool,
}

impl Read for Pipe {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        while self.pending.is_empty() && !self.ended {
            match self.runtime.block_on(self.channel.wait()) {
                Some(ChannelMsg::Data { data }) => self.pending.extend_from_slice(&data),
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    let mut said = self.tunnel.said.lock().unwrap_or_else(|e| e.into_inner());
                    said.push_str(&String::from_utf8_lossy(&data));
                }
                Some(ChannelMsg::Failure) => {
                    return Err(std::io::Error::other("the host refused to run Git"));
                }
                Some(ChannelMsg::Eof | ChannelMsg::Close) | None => self.ended = true,
                Some(_) => {}
            }
        }
        let n = buf.len().min(self.pending.len());
        buf[..n].copy_from_slice(&self.pending[..n]);
        self.pending.drain(..n);
        Ok(n)
    }
}

impl Write for Pipe {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.runtime
            .block_on(self.channel.data(buf))
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for Pipe {
    fn drop(&mut self) {
        let _ = self.runtime.block_on(self.channel.close());
    }
}

/// A path as one word of a POSIX shell command.
fn shell_quote(path: &str) -> String {
    format!("'{}'", path.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn access(dir: &Path) -> Access {
        Access {
            secret: None,
            ssh: None,
            cache_dir: dir.join("cache"),
        }
    }

    fn bare(dir: &Path) -> PathBuf {
        let repo = dir.join("remote.git");
        Repository::init_bare(&repo).unwrap();
        repo
    }

    #[tokio::test]
    async fn a_local_repository_keeps_files_in_commits_of_a_branch() {
        let dir = tempfile::tempdir().unwrap();
        let remote = bare(dir.path());
        let url = format!("file://{}", remote.display());
        let store = GitStore::open(&url, None, "", &access(dir.path())).unwrap();
        assert!(store.list("devices").await.unwrap().is_empty());
        assert_eq!(store.get("devices/a.snap").await.unwrap(), None);
        store.put("devices/a.snap", b"one".to_vec()).await.unwrap();
        store.put("devices/b.snap", b"two".to_vec()).await.unwrap();
        store
            .put("devices/a.snap", b"three".to_vec())
            .await
            .unwrap();
        assert_eq!(
            store.get("devices/a.snap").await.unwrap().unwrap(),
            b"three"
        );
        assert_eq!(
            store.list("devices").await.unwrap(),
            vec!["a.snap", "b.snap"]
        );
        store.delete("devices/a.snap").await.unwrap();
        store.delete("devices/a.snap").await.unwrap();
        assert_eq!(store.list("devices").await.unwrap(), vec!["b.snap"]);
        assert_eq!(store.writes().await.unwrap(), Some(Writes::Checked));

        // On the server: one commit per change, on the branch.
        let server = Repository::open_bare(&remote).unwrap();
        let head = server
            .find_reference(&format!("refs/heads/{DEFAULT_BRANCH}"))
            .unwrap()
            .peel_to_commit()
            .unwrap();
        assert_eq!(
            head.message().ok(),
            Some("Elti sync: remove devices/a.snap")
        );
        let mut walk = server.revwalk().unwrap();
        walk.push(head.id()).unwrap();
        assert_eq!(walk.count(), 4);
    }

    #[tokio::test]
    async fn two_copies_never_undo_each_other() {
        let dir = tempfile::tempdir().unwrap();
        let remote = bare(dir.path());
        let repo = remote.display().to_string();
        let a = GitStore::open(&repo, None, "sync", &access(&dir.path().join("a"))).unwrap();
        let b = GitStore::open(&repo, None, "sync", &access(&dir.path().join("b"))).unwrap();
        a.put("devices/a.snap", b"a".to_vec()).await.unwrap();
        // B has not fetched since A pushed: its push is refused, and made
        // again on A's commit.
        b.put("devices/b.snap", b"b".to_vec()).await.unwrap();
        a.put("devices/a.snap", b"a2".to_vec()).await.unwrap();
        let fresh = GitStore::open(&repo, None, "sync", &access(&dir.path().join("c"))).unwrap();
        assert_eq!(
            fresh.list("devices").await.unwrap(),
            vec!["a.snap", "b.snap"]
        );
        assert_eq!(fresh.get("devices/a.snap").await.unwrap().unwrap(), b"a2");

        // A write over a version: refused once the file changed.
        let (_, version) = a
            .get_versioned("manifest.json")
            .await
            .unwrap()
            .unwrap_or((vec![], None));
        assert_eq!(version, None);
        assert_eq!(
            a.put_if("manifest.json", b"1".to_vec(), Over::Nothing)
                .await
                .unwrap(),
            Written::Done
        );
        assert_eq!(
            b.put_if("manifest.json", b"2".to_vec(), Over::Nothing)
                .await
                .unwrap(),
            Written::Changed
        );
        let (_, version) = b.get_versioned("manifest.json").await.unwrap().unwrap();
        let version = version.unwrap();
        assert_eq!(
            a.put_if("manifest.json", b"3".to_vec(), Over::Version(&version))
                .await
                .unwrap(),
            Written::Done
        );
        assert_eq!(
            b.put_if("manifest.json", b"4".to_vec(), Over::Version(&version))
                .await
                .unwrap(),
            Written::Changed
        );
        let last = GitStore::open(&repo, None, "sync", &access(&dir.path().join("d"))).unwrap();
        assert_eq!(last.get("manifest.json").await.unwrap().unwrap(), b"3");
    }

    #[test]
    fn a_branch_or_repository_git_does_not_take_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        for branch in ["a b", "..", "x~1", "-"] {
            let error = GitStore::open("/srv/sync.git", None, branch, &access(dir.path()))
                .err()
                .unwrap()
                .describe();
            assert_eq!(error.code, "syncGitBranch", "{branch}");
        }
        for repo in ["", "relative/path", "file://relative"] {
            let error = GitStore::open(repo, None, "", &access(dir.path()))
                .err()
                .unwrap()
                .describe();
            assert_eq!(error.code, "syncGitRepo", "{repo}");
        }
    }

    #[test]
    fn a_path_is_one_word_for_the_shell() {
        assert_eq!(shell_quote("/srv/git/sync.git"), "'/srv/git/sync.git'");
        assert_eq!(shell_quote("it's.git"), r"'it'\''s.git'");
    }

    #[tokio::test]
    async fn a_repository_that_is_not_there_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let store = GitStore::open(
            &dir.path().join("nowhere.git").display().to_string(),
            None,
            "",
            &access(dir.path()),
        )
        .unwrap();
        let error = store.list("devices").await.unwrap_err().describe();
        assert_eq!(error.code, "syncGitFailed");
    }

    /// A push whose answer was lost is sent again (fetched first): the
    /// file is found changed at the tip, by our own write.
    #[tokio::test]
    async fn a_lost_answer_is_not_a_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let remote = bare(dir.path());
        let url = format!("file://{}", remote.display());
        let store = GitStore::open(&url, None, "", &access(dir.path())).unwrap();
        crate::sync::transport::lost_answers::a_lost_answer_is_not_a_conflict(store, true).await;
    }
}
