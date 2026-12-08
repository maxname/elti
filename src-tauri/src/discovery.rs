//! Provider requests never follow redirects or provider-supplied pagination URLs.
use crate::AppState;
use reqwest::{Client, StatusCode, Url};
use serde_json::Value;
use sshterm_core::{
    discovery::{
        Candidate, LastCheck, Preview, Provider, Source, SourceEdit, SourceView, cancelled, denied,
        file_missing, invalid, providers, source_gone, timed_out, tls, tool_missing, unauthorized,
        unavailable, unreachable,
    },
    error::{Described, Error, Result},
    model::Id,
    vault::Vault,
};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    path::Path,
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::State;
use tokio::{io::AsyncReadExt, sync::oneshot};
const MAX: usize = 4 * 1024 * 1024;
/// How long one look at a source may take, all its requests together.
const LIMIT: Duration = Duration::from_secs(90);
type Cmd<T> = std::result::Result<T, Described>;
fn vault<'a>(state: &'a State<'_, AppState>) -> Cmd<&'a Vault> {
    Ok(&state.core.as_ref().map_err(Clone::clone)?.vault)
}
/// Where the providers are asked: the clouds' own addresses, or a stand-in in tests.
#[derive(Clone)]
struct Net {
    hetzner: String,
    digital_ocean: String,
    /// One request's limit.
    timeout: Duration,
    /// Proxmox is asked over HTTPS only; a test's stand-in speaks plain HTTP.
    plain_http: bool,
}
impl Net {
    fn real() -> Self {
        Self {
            hetzner: "https://api.hetzner.cloud/v1/servers".into(),
            digital_ocean: "https://api.digitalocean.com/v2/droplets".into(),
            timeout: Duration::from_secs(15),
            plain_http: false,
        }
    }
}
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}
#[tauri::command]
pub fn sources(state: State<'_, AppState>) -> Cmd<Vec<SourceView>> {
    vault(&state)?.discovery_sources().map_err(|e| e.describe())
}
#[tauri::command]
pub fn source_save(state: State<'_, AppState>, source: Source) -> Cmd<()> {
    vault(&state)?
        .save_discovery_source(source)
        .map_err(|e| e.describe())
}
/// Changes a saved source: its fields, and its token when a new one is given.
#[tauri::command]
pub fn source_update(state: State<'_, AppState>, id: Id, edit: SourceEdit) -> Cmd<()> {
    vault(&state)?
        .update_discovery_source(id, edit)
        .map_err(|e| e.describe())
}
/// Forgets a source; with `remove_hosts`, the hosts it brought go with it.
#[tauri::command(async)]
pub fn source_forget(state: State<'_, AppState>, id: Id, remove_hosts: Option<bool>) -> Cmd<()> {
    let vault = vault(&state)?;
    cache().lock().unwrap().remove(&id);
    if remove_hosts == Some(true) {
        vault.forget_discovery_source_with_hosts(id)
    } else {
        vault.forget_discovery_source(id)
    }
    .map_err(|e| e.describe())
}
#[tauri::command]
pub fn source_periodic(state: State<'_, AppState>, id: Id, on: bool) -> Cmd<()> {
    vault(&state)?
        .set_discovery_periodic(id, on)
        .map_err(|e| e.describe())
}
/// What a CLI that ended badly said, as the error to show for it.
fn cli_failure(stderr: &str) -> Error {
    let has = |words: &[&str]| words.iter().any(|w| stderr.contains(w));
    if has(&["UnauthorizedOperation", "AccessDenied", "not authorized"]) {
        denied()
    } else if has(&[
        "AuthFailure",
        "InvalidClientTokenId",
        "SignatureDoesNotMatch",
        "ExpiredToken",
        "RequestExpired",
        "Unable to locate credentials",
        "could not be found",
        "Token has expired",
        "SSO session",
        "Logged out",
        "NeedsLogin",
    ]) {
        unauthorized()
    } else if has(&[
        "Could not connect to the endpoint",
        "EndpointConnectionError",
    ]) {
        unreachable()
    } else if has(&["timed out", "Timeout", "timeout"]) {
        timed_out()
    } else {
        unavailable()
    }
}
async fn cli(program: &str, args: &[&str]) -> Result<Vec<u8>> {
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("AWS_PAGER", "")
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                tool_missing(program)
            } else {
                unavailable()
            }
        })?;
    let mut out = vec![];
    let mut err = vec![];
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(unavailable)?
        .take((MAX + 1) as u64);
    let mut stderr = child.stderr.take().ok_or_else(unavailable)?;
    // Both are read at once: a tool that fills one while the other is waited on would hang.
    let answer = async {
        stdout
            .read_to_end(&mut out)
            .await
            .map_err(|_| unavailable())?;
        if out.len() > MAX {
            return Err(unavailable());
        }
        Ok(())
    };
    let complaint = async {
        let _ = (&mut stderr).take(64 * 1024).read_to_end(&mut err).await;
        // What is said past that is not kept, but is still taken, or the tool would wait to say it.
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        Ok(())
    };
    tokio::try_join!(answer, complaint)?;
    if !child.wait().await.map_err(|_| unavailable())?.success() {
        return Err(cli_failure(&String::from_utf8_lossy(&err)));
    }
    Ok(out)
}
#[tauri::command]
pub async fn aws_profiles() -> Cmd<Vec<String>> {
    let data = tokio::time::timeout(
        Duration::from_secs(15),
        cli("aws", &["configure", "list-profiles"]),
    )
    .await
    .map_err(|_| timed_out().describe())?
    .map_err(|e| e.describe())?;
    Ok(String::from_utf8_lossy(&data)
        .lines()
        .map(str::to_owned)
        .collect())
}
/// Whether TLS is why a request failed: a certificate not trusted, or no TLS at the address.
fn tls_refused(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut next = Some(error);
    while let Some(e) = next {
        if e.is::<rustls::Error>()
            || e.downcast_ref::<std::io::Error>()
                .and_then(std::io::Error::get_ref)
                .is_some_and(|inner| inner.is::<rustls::Error>() || tls_refused(inner))
        {
            return true;
        }
        next = e.source();
    }
    false
}
/// Whether a connection that was made was then cut: reset, closed or ended
/// early. Not a refusal to connect, which is nothing listening at the address.
fn cut_short(error: &(dyn std::error::Error + 'static)) -> bool {
    use std::io::ErrorKind::{BrokenPipe, ConnectionAborted, ConnectionReset, UnexpectedEof};
    let mut next = Some(error);
    while let Some(e) = next {
        if let Some(io) = e.downcast_ref::<std::io::Error>()
            && (matches!(
                io.kind(),
                ConnectionReset | ConnectionAborted | UnexpectedEof | BrokenPipe
            ) || io.get_ref().is_some_and(|inner| cut_short(inner)))
        {
            return true;
        }
        next = e.source();
    }
    false
}
/// Why a request got no answer.
fn transport(e: &reqwest::Error) -> Error {
    let https = e.url().is_some_and(|url| url.scheme() == "https");
    if e.is_timeout() {
        timed_out()
    } else if tls_refused(e) || https && e.is_connect() && cut_short(e) {
        // Something took the connection and dropped it during the TLS
        // handshake: a port that is not HTTPS, a proxy or firewall in between,
        // a server that refuses this client. The address answers; TLS does not.
        tls()
    } else if e.is_connect() {
        unreachable()
    } else {
        unavailable()
    }
}
async fn get(client: &Client, url: Url, auth: &str) -> Result<Value> {
    let mut response = client
        .get(url)
        .header("Authorization", auth)
        .send()
        .await
        .map_err(|e| transport(&e))?;
    match response.status() {
        StatusCode::UNAUTHORIZED => return Err(unauthorized()),
        StatusCode::FORBIDDEN => return Err(denied()),
        status if !status.is_success() => return Err(unavailable()),
        _ => {}
    }
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|e| transport(&e))? {
        if bytes.len() + chunk.len() > MAX {
            return Err(invalid());
        }
        bytes.extend(chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid())
}
async fn cloud(s: &Source, client: &Client, net: &Net) -> Result<Vec<Candidate>> {
    let mut all = vec![];
    let hetzner = s.provider == Provider::Hetzner;
    for page in 1..=100 {
        let base = if hetzner {
            &net.hetzner
        } else {
            &net.digital_ocean
        };
        let url = Url::parse_with_params(
            base,
            &[("page", page.to_string()), ("per_page", "50".into())],
        )
        .map_err(|_| invalid())?;
        let data = get(client, url, &format!("Bearer {}", s.token)).await?;
        let rows = if hetzner {
            providers::hetzner(&data, s)?
        } else {
            providers::digital_ocean(&data, s)?
        };
        all.extend(rows);
        let more = if hetzner {
            !data["meta"]["pagination"]["next_page"].is_null()
        } else {
            !data["links"]["pages"]["next"].is_null()
        };
        if !more {
            return Ok(all);
        }
    }
    Err(invalid())
}
async fn proxmox(s: &Source, client: &Client, net: &Net) -> Result<Vec<Candidate>> {
    let url = Url::parse(&s.location).map_err(|_| invalid())?;
    if !(url.scheme() == "https" || net.plain_http && url.scheme() == "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    let auth = format!("PVEAPIToken={}", s.token);
    let resources = get(
        client,
        url.join("/api2/json/cluster/resources?type=vm")
            .map_err(|_| invalid())?,
        &auth,
    )
    .await?;
    let mut out = vec![];
    for vm in resources["data"].as_array().ok_or_else(invalid)? {
        let kind = vm["type"].as_str().unwrap_or("");
        if !matches!(kind, "qemu" | "lxc") || vm["status"] != "running" {
            continue;
        }
        let node = vm["node"].as_str().ok_or_else(invalid)?;
        let id = vm["vmid"].as_u64().ok_or_else(invalid)?;
        let mut endpoint = url.join("/api2/json").map_err(|_| invalid())?;
        let lxc = kind == "lxc";
        {
            let mut seg = endpoint.path_segments_mut().map_err(|_| invalid())?;
            seg.extend(["nodes", node, kind, &id.to_string()]);
            if lxc {
                seg.push("interfaces");
            } else {
                seg.extend(["agent", "network-get-interfaces"]);
            }
        }
        let data = get(client, endpoint, &auth).await?;
        if let Some(address) = providers::guest_address(&data, lxc)? {
            out.push(Candidate {
                key: format!("{kind}:{id}"),
                name: vm["name"].as_str().unwrap_or(node).into(),
                address,
                port: 22,
                username: s.username.clone(),
                group: node.into(),
                tags: vec![kind.into()],
            });
        }
    }
    Ok(out)
}
async fn fetch(s: &Source, net: &Net) -> Result<Vec<Candidate>> {
    match s.provider {
        Provider::Aws => {
            let mut out = vec![];
            for region in s.location.split(',').map(str::trim) {
                if region.is_empty()
                    || !region
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || region.starts_with('-')
                {
                    return Err(invalid());
                }
                let bytes = cli(
                    "aws",
                    &[
                        "ec2",
                        "describe-instances",
                        "--profile",
                        &s.profile,
                        "--region",
                        region,
                        "--output",
                        "json",
                    ],
                )
                .await?;
                out.extend(providers::aws(
                    &serde_json::from_slice(&bytes).map_err(|_| invalid())?,
                    region,
                    s,
                )?);
            }
            Ok(out)
        }
        Provider::Tailscale => providers::tailscale(
            &serde_json::from_slice(&cli("tailscale", &["status", "--json"]).await?)
                .map_err(|_| invalid())?,
            s,
        ),
        Provider::Ansible => {
            let path = Path::new(&s.location);
            if !path.is_absolute() {
                return Err(invalid());
            }
            if !path.is_file() {
                return Err(file_missing());
            }
            let mut text = String::new();
            tokio::fs::File::open(path)
                .await?
                .take((MAX + 1) as u64)
                .read_to_string(&mut text)
                .await?;
            if text.len() > MAX {
                return Err(invalid());
            }
            sshterm_core::discovery::inventory::parse(
                &text,
                matches!(
                    path.extension().and_then(|x| x.to_str()),
                    Some("yaml" | "yml")
                ),
                s,
            )
        }
        _ => {
            let client = Client::builder()
                .timeout(net.timeout)
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| unavailable())?;
            if s.provider == Provider::Proxmox {
                proxmox(s, &client, net).await
            } else {
                cloud(s, &client, net).await
            }
        }
    }
}
/// The checks and previews under way, by the id the app gave each, so that one can be stopped.
fn attempts() -> &'static Mutex<HashMap<Id, oneshot::Sender<()>>> {
    static ATTEMPTS: OnceLock<Mutex<HashMap<Id, oneshot::Sender<()>>>> = OnceLock::new();
    ATTEMPTS.get_or_init(Default::default)
}
/// Runs a look at a source until it ends, its time is up, or it is cancelled
/// by its `attempt`. Dropping the look closes its connections and kills its CLI.
async fn bounded<T>(attempt: Option<Id>, look: impl Future<Output = Result<T>>) -> Result<T> {
    let (stop, stopped) = oneshot::channel();
    // Without an id nothing can stop it; the sender is kept so that the receiver waits.
    let _unstoppable = match attempt {
        Some(id) => {
            attempts().lock().unwrap().insert(id, stop);
            None
        }
        None => Some(stop),
    };
    let out = tokio::select! {
        out = tokio::time::timeout(LIMIT, look) => out.unwrap_or_else(|_| Err(timed_out())),
        _ = stopped => Err(cancelled()),
    };
    if let Some(id) = attempt {
        attempts().lock().unwrap().remove(&id);
    }
    out
}
fn is_cancelled(e: &Error) -> bool {
    e.describe().code == "discoveryCancelled"
}
/// The hosts a list names, each once.
fn count(hosts: &[Candidate]) -> usize {
    hosts.iter().map(|h| &h.key).collect::<HashSet<_>>().len()
}
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Checked {
    /// The hosts the source shows.
    hosts: usize,
}
/// Asks a source for its hosts and says how many it shows. No source and no
/// host is saved. With `draft` (a form, saved or not) nothing at all is
/// written; its empty token stands for the saved one, which goes to another
/// address than the saved one only with `send_saved_token` (the core checks
/// that itself). Without a draft, the saved source `id` is asked as it is,
/// and how the check ended is noted on it.
async fn check(
    vault: &Vault,
    draft: Option<Source>,
    id: Option<Id>,
    attempt: Option<Id>,
    send_saved_token: bool,
    net: &Net,
) -> Result<Checked> {
    let (source, record) = match (draft, id) {
        (Some(draft), _) => (vault.discovery_draft(draft, send_saved_token)?, None),
        (None, Some(id)) => (
            vault.discovery_source(id).map_err(|_| source_gone())?,
            Some(id),
        ),
        (None, None) => return Err(invalid()),
    };
    let outcome = bounded(attempt, fetch(&source, net))
        .await
        .map(|hosts| count(&hosts));
    if let Some(id) = record
        && !outcome.as_ref().is_err_and(is_cancelled)
    {
        // A vault locked meanwhile has nowhere to note it; the answer is still shown.
        let _ =
            vault.record_discovery_check(id, LastCheck::of(now_ms(), outcome.as_ref().copied()));
    }
    outcome.map(|hosts| Checked { hosts })
}
#[tauri::command]
pub async fn source_check(
    state: State<'_, AppState>,
    source: Option<Source>,
    id: Option<Id>,
    attempt: Id,
    send_saved_token: Option<bool>,
) -> Cmd<Checked> {
    check(
        vault(&state)?,
        source,
        id,
        Some(attempt),
        send_saved_token == Some(true),
        &Net::real(),
    )
    .await
    .map_err(|e| e.describe())
}
/// Stops a check or a preview under way; it then ends as cancelled.
#[tauri::command]
pub fn source_check_cancel(attempt: Id) {
    if let Some(stop) = attempts().lock().unwrap().remove(&attempt) {
        let _ = stop.send(());
    }
}
struct Cached {
    nonce: Id,
    hosts: Vec<Candidate>,
    vanished: HashSet<Id>,
    /// A source not saved yet: saved when its hosts are imported.
    draft: Option<Source>,
}
fn cache() -> &'static Mutex<HashMap<Id, Cached>> {
    static CACHE: OnceLock<Mutex<HashMap<Id, Cached>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
#[derive(serde::Serialize)]
pub struct Batch {
    nonce: Id,
    preview: Preview,
}
fn batch(vault: &Vault, id: Id, hosts: Vec<Candidate>, draft: Option<Source>) -> Result<Batch> {
    let preview = vault.preview_discovery(id, hosts.clone())?;
    let nonce = Id::new_v4();
    cache().lock().unwrap().insert(
        id,
        Cached {
            nonce,
            hosts,
            vanished: preview.vanished.iter().map(|v| v.0).collect(),
            draft,
        },
    );
    Ok(Batch { nonce, preview })
}
/// What a saved source shows against what is saved from it. Changes nothing
/// but the note of how the look ended.
async fn preview(vault: &Vault, id: Id, attempt: Option<Id>, net: &Net) -> Result<Batch> {
    let source = vault.discovery_source(id).map_err(|_| source_gone())?;
    let fetched = bounded(attempt, fetch(&source, net)).await;
    if !fetched.as_ref().is_err_and(is_cancelled) {
        let outcome = fetched.as_ref().map(|hosts| count(hosts));
        let _ = vault.record_discovery_check(id, LastCheck::of(now_ms(), outcome));
    }
    batch(vault, id, fetched?, None)
}
/// The same for a source not saved yet: it is read and compared, and stays unsaved.
async fn preview_draft(
    vault: &Vault,
    draft: Source,
    attempt: Option<Id>,
    net: &Net,
) -> Result<Batch> {
    if vault.discovery_source(draft.id).is_ok() {
        return Err(invalid());
    }
    let source = vault.discovery_draft(draft, false)?;
    let hosts = bounded(attempt, fetch(&source, net)).await?;
    batch(vault, source.id, hosts, Some(source))
}
#[tauri::command]
pub async fn source_preview(state: State<'_, AppState>, id: Id, attempt: Option<Id>) -> Cmd<Batch> {
    preview(vault(&state)?, id, attempt, &Net::real())
        .await
        .map_err(|e| e.describe())
}
#[tauri::command]
pub async fn source_preview_draft(
    state: State<'_, AppState>,
    source: Source,
    attempt: Option<Id>,
) -> Cmd<Batch> {
    preview_draft(vault(&state)?, source, attempt, &Net::real())
        .await
        .map_err(|e| e.describe())
}
/// Imports the chosen hosts of a preview and deletes the chosen missing
/// ones. A source that was previewed unsaved is saved first: importing is
/// the person's word to keep it.
fn apply(vault: &Vault, id: Id, nonce: Id, selected: Vec<String>, remove: Vec<Id>) -> Result<()> {
    let batch = {
        let mut map = cache().lock().unwrap();
        if map.get(&id).is_none_or(|c| c.nonce != nonce) {
            return Err(invalid());
        }
        map.remove(&id).unwrap()
    };
    if remove.iter().any(|id| !batch.vanished.contains(id)) {
        return Err(invalid());
    }
    let seen = count(&batch.hosts);
    if let Some(draft) = batch.draft {
        vault.save_discovery_source(draft)?;
        vault.record_discovery_check(id, LastCheck::of(now_ms(), Ok(seen)))?;
    }
    let keys: HashSet<_> = selected.into_iter().collect();
    vault.apply_discovery(
        id,
        batch
            .hosts
            .into_iter()
            .filter(|h| keys.contains(&h.key))
            .collect(),
    )?;
    for host in remove {
        vault.delete_host(host)?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn source_apply(
    state: State<'_, AppState>,
    id: Id,
    nonce: Id,
    selected: Vec<String>,
    remove: Vec<Id>,
) -> Cmd<()> {
    apply(vault(&state)?, id, nonce, selected, remove).map_err(|e| e.describe())
}

#[cfg(test)]
mod tests {
    //! The providers are a stand-in HTTP server on this machine: no test
    //! reaches the network.
    use super::*;
    use sshterm_core::vault::keystore::MemoryKeyStore;
    use std::sync::Arc;
    use tokio::{io::AsyncWriteExt, net::TcpListener};

    /// What a stand-in answers to a request for `path`: a status and a body, or nothing, ever.
    type Answer = dyn Fn(&str) -> Option<(u16, String)> + Send + Sync;
    struct Stub {
        port: u16,
        /// The path and the Authorization header of every request.
        seen: Arc<Mutex<Vec<(String, String)>>>,
    }
    impl Stub {
        fn url(&self, path: &str) -> String {
            format!("http://127.0.0.1:{}{path}", self.port)
        }
        fn net(&self) -> Net {
            Net {
                hetzner: self.url("/v1/servers"),
                digital_ocean: self.url("/v2/droplets"),
                timeout: Duration::from_secs(10),
                plain_http: true,
            }
        }
        fn seen(&self) -> Vec<(String, String)> {
            self.seen.lock().unwrap().clone()
        }
    }
    async fn stub(answer: impl Fn(&str) -> Option<(u16, String)> + Send + Sync + 'static) -> Stub {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(vec![]));
        let answer: Arc<Answer> = Arc::new(answer);
        let log = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let (answer, log) = (answer.clone(), log.clone());
                tokio::spawn(async move {
                    let mut request = vec![];
                    let mut buffer = [0u8; 2048];
                    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                        match socket.read(&mut buffer).await {
                            Ok(n) if n > 0 => request.extend(&buffer[..n]),
                            _ => return,
                        }
                    }
                    let text = String::from_utf8_lossy(&request).into_owned();
                    let path = text.split(' ').nth(1).unwrap_or("").to_owned();
                    let auth = text
                        .lines()
                        .find_map(|l| {
                            let (name, value) = l.split_once(':')?;
                            name.eq_ignore_ascii_case("authorization")
                                .then(|| value.trim().to_owned())
                        })
                        .unwrap_or_default();
                    log.lock().unwrap().push((path.clone(), auth));
                    let Some((status, body)) = answer(&path) else {
                        // Never answers: held open until the other side gives up.
                        let _ = socket.read(&mut buffer).await;
                        return;
                    };
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 {status} Stub\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                                body.len()
                            )
                            .as_bytes(),
                        )
                        .await;
                });
            }
        });
        Stub { port, seen }
    }
    fn server(id: u32, ip: &str) -> Value {
        serde_json::json!({"id": id, "name": format!("web-{id}"), "public_net": {"ipv4": {"ip": ip}}, "private_net": [], "labels": {}})
    }
    fn servers(list: &[Value], next: Option<u32>) -> String {
        serde_json::json!({"servers": list, "meta": {"pagination": {"next_page": next}}})
            .to_string()
    }
    /// One server, on one page.
    fn one(_: &str) -> Option<(u16, String)> {
        Some((200, servers(&[server(1, "192.0.2.1")], None)))
    }
    struct Home {
        dir: std::path::PathBuf,
        vault: Arc<Vault>,
    }
    impl Home {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("elti-sources-{}", Id::new_v4()));
            let vault = Arc::new(Vault::open(&dir, &MemoryKeyStore::default()).unwrap());
            Self { dir, vault }
        }
        /// The vault as it is on disk.
        fn file(&self) -> Option<Vec<u8>> {
            std::fs::read(self.dir.join("vault.bin")).ok()
        }
        fn last_check(&self, id: Id) -> Option<LastCheck> {
            self.vault
                .discovery_sources()
                .unwrap()
                .into_iter()
                .find(|s| s.id == id)
                .unwrap()
                .last_check
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
    fn source(provider: Provider, location: &str, token: &str) -> Source {
        Source {
            id: Id::new_v4(),
            name: "Lab".into(),
            provider,
            location: location.into(),
            username: "root".into(),
            profile: String::new(),
            private_ip: false,
            periodic: false,
            token: token.into(),
            last_check: None,
        }
    }
    fn code<T>(outcome: Result<T>) -> String {
        match outcome {
            Ok(_) => "ok".into(),
            Err(e) => e.describe().code,
        }
    }

    #[tokio::test]
    async fn a_check_of_a_form_counts_the_hosts_and_writes_nothing() {
        let stub = stub(|path| {
            Some((
                200,
                if path.contains("page=1&") {
                    servers(&[server(1, "192.0.2.1"), server(2, "192.0.2.2")], Some(2))
                } else {
                    // The second page names a server of the first again: counted once.
                    servers(&[server(2, "192.0.2.2"), server(3, "192.0.2.3")], None)
                },
            ))
        })
        .await;
        let home = Home::new();
        let before = home.file();
        let draft = source(Provider::Hetzner, "", "typed-token");
        let checked = check(&home.vault, Some(draft), None, None, false, &stub.net())
            .await
            .unwrap();
        assert_eq!(checked, Checked { hosts: 3 });
        assert_eq!(serde_json::to_string(&checked).unwrap(), r#"{"hosts":3}"#);
        let seen = stub.seen();
        assert_eq!(seen.len(), 2);
        assert!(seen.iter().all(|(_, auth)| auth == "Bearer typed-token"));
        assert!(home.vault.discovery_sources().unwrap().is_empty());
        assert!(home.vault.snapshot().hosts.is_empty());
        assert_eq!(home.file(), before);
    }

    #[tokio::test]
    async fn a_saved_source_is_checked_with_its_saved_token_and_only_its_own_check_is_noted() {
        let fails = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let failing = fails.clone();
        let stub = stub(move |path| {
            if failing.load(std::sync::atomic::Ordering::SeqCst) {
                Some((401, "{}".into()))
            } else {
                one(path)
            }
        })
        .await;
        let home = Home::new();
        let saved = source(Provider::Hetzner, "", "saved-secret");
        home.vault.save_discovery_source(saved.clone()).unwrap();

        let checked = check(&home.vault, None, Some(saved.id), None, false, &stub.net())
            .await
            .unwrap();
        assert_eq!(checked.hosts, 1);
        assert_eq!(stub.seen()[0].1, "Bearer saved-secret");
        let noted = home.last_check(saved.id).unwrap();
        assert_eq!((noted.hosts, noted.error.clone()), (Some(1), None));
        assert!(noted.at > 0);
        // Seeing a host is not importing it.
        assert!(home.vault.snapshot().hosts.is_empty());
        assert_eq!(home.vault.discovery_sources().unwrap()[0].hosts, 0);

        // Its form, the token left empty and the name changed: asked with the saved token, nothing noted or saved.
        fails.store(true, std::sync::atomic::Ordering::SeqCst);
        let on_disk = home.file();
        let mut form = saved.clone();
        form.token.clear();
        form.name = "Renamed".into();
        let refused = check(
            &home.vault,
            Some(form),
            Some(saved.id),
            None,
            false,
            &stub.net(),
        )
        .await;
        assert_eq!(code(refused), "discoveryAuth");
        assert_eq!(stub.seen().last().unwrap().1, "Bearer saved-secret");
        assert_eq!(home.last_check(saved.id), Some(noted));
        assert_eq!(home.file(), on_disk);
        assert_eq!(home.vault.discovery_source(saved.id).unwrap().name, "Lab");

        // The saved source itself, failing: that is how its last check ended.
        let refused = check(&home.vault, None, Some(saved.id), None, false, &stub.net()).await;
        assert_eq!(code(refused), "discoveryAuth");
        let noted = home.last_check(saved.id).unwrap();
        assert_eq!(
            (noted.hosts, noted.error.as_deref()),
            (None, Some("discoveryAuth"))
        );

        let gone = check(
            &home.vault,
            None,
            Some(Id::new_v4()),
            None,
            false,
            &stub.net(),
        )
        .await;
        assert_eq!(code(gone), "discoverySourceGone");
        let neither = check(&home.vault, None, None, None, false, &stub.net()).await;
        assert_eq!(code(neither), "discoveryInvalid");
    }

    #[tokio::test]
    async fn what_the_provider_answers_is_told_apart() {
        let home = Home::new();
        for (status, body, expected) in [
            (401, "{}", "discoveryAuth"),
            (403, "{}", "discoveryDenied"),
            (500, "{}", "discoveryUnavailable"),
            (404, "{}", "discoveryUnavailable"),
            (302, "{}", "discoveryUnavailable"),
            (200, "<html>", "discoveryInvalid"),
            (200, "{}", "discoveryInvalid"),
        ] {
            let stub = stub(move |_| Some((status, body.to_owned()))).await;
            for provider in [Provider::Hetzner, Provider::DigitalOcean] {
                let outcome = check(
                    &home.vault,
                    Some(source(provider, "", "t")),
                    None,
                    None,
                    false,
                    &stub.net(),
                )
                .await;
                assert_eq!(code(outcome), expected, "{status} {body}");
            }
        }
        assert!(home.vault.discovery_sources().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_address_that_does_not_answer_or_cannot_be_trusted_is_told_apart() {
        let home = Home::new();
        // Nothing listens there.
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            listener.local_addr().unwrap().port()
        };
        let mut net = Net::real();
        net.hetzner = format!("http://127.0.0.1:{closed}/v1/servers");
        net.timeout = Duration::from_secs(10);
        let outcome = check(
            &home.vault,
            Some(source(Provider::Hetzner, "", "t")),
            None,
            None,
            false,
            &net,
        )
        .await;
        assert_eq!(code(outcome), "discoveryUnreachable");

        // It takes the connection and never answers.
        let silent = stub(|_| None).await;
        let mut net = silent.net();
        net.timeout = Duration::from_millis(300);
        let outcome = check(
            &home.vault,
            Some(source(Provider::Hetzner, "", "t")),
            None,
            None,
            false,
            &net,
        )
        .await;
        assert_eq!(code(outcome), "discoveryTimeout");

        // It answers, but not in TLS: there is no certificate to trust.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let _ = socket.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n").await;
                    // Held open until the client hangs up: closing first can reach it as a reset before the answer.
                    let mut rest = [0u8; 1024];
                    while matches!(socket.read(&mut rest).await, Ok(n) if n > 0) {}
                });
            }
        });
        let pve = source(
            Provider::Proxmox,
            &format!("https://127.0.0.1:{port}"),
            "user@pam!elti=secret",
        );
        let outcome = check(&home.vault, Some(pve), None, None, false, &Net::real()).await;
        assert_eq!(code(outcome), "discoveryTls");

        // It takes the connection and drops it at once, mid-handshake: still TLS that failed, not an address that is not there.
        let dropping = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dropped = dropping.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((socket, _)) = dropping.accept().await {
                drop(socket);
            }
        });
        let pve = source(
            Provider::Proxmox,
            &format!("https://127.0.0.1:{dropped}"),
            "user@pam!elti=secret",
        );
        let outcome = check(&home.vault, Some(pve), None, None, false, &Net::real()).await;
        assert_eq!(code(outcome), "discoveryTls");
        // The same cut on plain HTTP is not about TLS.
        let mut net = Net::real();
        net.hetzner = format!("http://127.0.0.1:{dropped}/v1/servers");
        let outcome = check(
            &home.vault,
            Some(source(Provider::Hetzner, "", "t")),
            None,
            None,
            false,
            &net,
        )
        .await;
        // Which of the two it is called depends on how the system reports the cut.
        let said = code(outcome);
        assert!(
            said == "discoveryUnavailable" || said == "discoveryUnreachable",
            "{said}"
        );

        // Proxmox is not asked without TLS, and not with a password in the address.
        for location in [
            format!("http://127.0.0.1:{port}"),
            format!("https://root:secret@127.0.0.1:{port}"),
            "pve.example.test".to_owned(),
        ] {
            let pve = source(Provider::Proxmox, &location, "t");
            let outcome = check(&home.vault, Some(pve), None, None, false, &Net::real()).await;
            assert_eq!(code(outcome), "discoveryInvalid", "{location}");
        }
        assert!(home.vault.discovery_sources().unwrap().is_empty());
    }

    #[test]
    fn a_refused_certificate_is_found_under_the_errors_that_wrap_it() {
        let refused = rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        assert!(tls_refused(&refused));
        let wrapped = std::io::Error::other(refused);
        assert!(tls_refused(&wrapped));
        let twice = std::io::Error::other(wrapped);
        assert!(tls_refused(&twice));
        let other = std::io::Error::from(std::io::ErrorKind::ConnectionRefused);
        assert!(!tls_refused(&other));
        // A connection cut is told from one refused, however deep it is wrapped.
        assert!(!cut_short(&other));
        for kind in [
            std::io::ErrorKind::ConnectionReset,
            std::io::ErrorKind::ConnectionAborted,
            std::io::ErrorKind::UnexpectedEof,
        ] {
            assert!(cut_short(&std::io::Error::from(kind)));
            assert!(cut_short(&std::io::Error::other(std::io::Error::from(
                kind
            ))));
        }
    }

    #[tokio::test]
    async fn a_missing_tool_and_a_missing_inventory_say_so() {
        let missing = cli("elti-no-such-tool-for-discovery", &[])
            .await
            .unwrap_err();
        let described = missing.describe();
        assert_eq!(described.code, "discoveryToolMissing");
        assert_eq!(described.args["tool"], "elti-no-such-tool-for-discovery");

        for (stderr, expected) in [
            (
                "An error occurred (AuthFailure) when calling the DescribeInstances operation",
                "discoveryAuth",
            ),
            (
                "The config profile (prod) could not be found",
                "discoveryAuth",
            ),
            (
                "Unable to locate credentials. You can configure credentials by running \"aws configure\".",
                "discoveryAuth",
            ),
            (
                "An error occurred (UnauthorizedOperation) when calling the DescribeInstances operation: You are not authorized",
                "discoveryDenied",
            ),
            (
                "Could not connect to the endpoint URL: \"https://ec2.xx-nowhere-1.amazonaws.com/\"",
                "discoveryUnreachable",
            ),
            ("Connect timeout on endpoint URL", "discoveryTimeout"),
            ("something else", "discoveryUnavailable"),
            ("", "discoveryUnavailable"),
        ] {
            assert_eq!(cli_failure(stderr).describe().code, expected, "{stderr}");
        }

        let home = Home::new();
        let nowhere = home.dir.join("no-such-inventory.ini");
        let inventory = source(Provider::Ansible, nowhere.to_str().unwrap(), "");
        let outcome = check(
            &home.vault,
            Some(inventory),
            None,
            None,
            false,
            &Net::real(),
        )
        .await;
        assert_eq!(code(outcome), "discoveryFileMissing");
        let relative = source(Provider::Ansible, "hosts.ini", "");
        let outcome = check(&home.vault, Some(relative), None, None, false, &Net::real()).await;
        assert_eq!(code(outcome), "discoveryInvalid");

        // An inventory that is there is counted.
        let file = home.dir.join("hosts.ini");
        std::fs::write(
            &file,
            "[web]\nweb-1 ansible_host=192.0.2.1\nweb-2 ansible_host=192.0.2.2\n",
        )
        .unwrap();
        let inventory = source(Provider::Ansible, file.to_str().unwrap(), "");
        let checked = check(
            &home.vault,
            Some(inventory),
            None,
            None,
            false,
            &Net::real(),
        )
        .await
        .unwrap();
        assert_eq!(checked.hosts, 2);
    }

    #[tokio::test]
    async fn proxmox_is_asked_with_its_token_for_the_guests_that_run() {
        let stub = stub(|path| {
            let body = if path.starts_with("/api2/json/cluster/resources") {
                serde_json::json!({"data": [
                    {"type": "qemu", "status": "running", "node": "pve", "vmid": 100, "name": "web"},
                    {"type": "lxc", "status": "running", "node": "pve", "vmid": 101, "name": "db"},
                    {"type": "qemu", "status": "stopped", "node": "pve", "vmid": 102, "name": "off"},
                    {"type": "storage", "status": "available", "node": "pve"}
                ]})
            } else if path == "/api2/json/nodes/pve/qemu/100/agent/network-get-interfaces" {
                serde_json::json!({"data": {"result": [{"name": "eth0", "ip-addresses": [{"ip-address": "10.0.0.7"}]}]}})
            } else if path == "/api2/json/nodes/pve/lxc/101/interfaces" {
                serde_json::json!({"data": [{"name": "eth0", "inet": "10.0.0.8/24"}]})
            } else {
                return Some((404, "{}".into()));
            };
            Some((200, body.to_string()))
        })
        .await;
        let home = Home::new();
        let pve = source(Provider::Proxmox, &stub.url(""), "user@pam!elti=secret");
        let checked = check(&home.vault, Some(pve), None, None, false, &stub.net())
            .await
            .unwrap();
        assert_eq!(checked.hosts, 2);
        let seen = stub.seen();
        assert_eq!(seen.len(), 3);
        assert!(
            seen.iter()
                .all(|(_, auth)| auth == "PVEAPIToken=user@pam!elti=secret")
        );
    }

    #[tokio::test]
    async fn a_preview_notes_how_it_ended_and_imports_nothing_until_applied() {
        let denied = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let denying = denied.clone();
        let stub = stub(move |path| {
            if denying.load(std::sync::atomic::Ordering::SeqCst) {
                Some((403, "{}".into()))
            } else {
                one(path)
            }
        })
        .await;
        let home = Home::new();
        let saved = source(Provider::Hetzner, "", "saved-secret");
        home.vault.save_discovery_source(saved.clone()).unwrap();

        let shown = preview(&home.vault, saved.id, None, &stub.net())
            .await
            .unwrap();
        assert_eq!(shown.preview.rows.len(), 1);
        assert_eq!(shown.preview.rows[0].status, "new");
        assert!(home.vault.snapshot().hosts.is_empty());
        assert_eq!(home.last_check(saved.id).unwrap().hosts, Some(1));

        apply(&home.vault, saved.id, shown.nonce, vec!["1".into()], vec![]).unwrap();
        assert_eq!(home.vault.snapshot().hosts.len(), 1);
        assert_eq!(home.vault.discovery_sources().unwrap()[0].hosts, 1);

        denied.store(true, std::sync::atomic::Ordering::SeqCst);
        let refused = preview(&home.vault, saved.id, None, &stub.net()).await;
        assert_eq!(code(refused), "discoveryDenied");
        let noted = home.last_check(saved.id).unwrap();
        assert_eq!(noted.error.as_deref(), Some("discoveryDenied"));
        // A failed look deletes nothing.
        assert_eq!(home.vault.snapshot().hosts.len(), 1);

        let gone = preview(&home.vault, Id::new_v4(), None, &stub.net()).await;
        assert_eq!(code(gone), "discoverySourceGone");
    }

    #[tokio::test]
    async fn a_new_source_is_previewed_unsaved_and_saved_only_with_its_import() {
        let stub = stub(one).await;
        let home = Home::new();
        let before = home.file();
        let draft = source(Provider::Hetzner, "", "new-secret");

        let shown = preview_draft(&home.vault, draft.clone(), None, &stub.net())
            .await
            .unwrap();
        assert_eq!(shown.preview.rows[0].status, "new");
        assert!(shown.preview.vanished.is_empty());
        assert!(home.vault.discovery_sources().unwrap().is_empty());
        assert_eq!(home.file(), before);

        // Not the preview that was shown: nothing is saved.
        let stale = apply(
            &home.vault,
            draft.id,
            Id::new_v4(),
            vec!["1".into()],
            vec![],
        );
        assert_eq!(code(stale), "discoveryInvalid");
        assert!(home.vault.discovery_sources().unwrap().is_empty());

        apply(&home.vault, draft.id, shown.nonce, vec!["1".into()], vec![]).unwrap();
        let saved = home.vault.discovery_source(draft.id).unwrap();
        assert_eq!(saved.token, "new-secret");
        let view = &home.vault.discovery_sources().unwrap()[0];
        assert_eq!(view.hosts, 1);
        assert_eq!(view.last_check.as_ref().unwrap().hosts, Some(1));
        let snapshot = home.vault.snapshot();
        assert_eq!(snapshot.discovery_origins[&snapshot.hosts[0].id], draft.id);

        // A saved source is previewed as saved, not as a draft over it.
        let again = preview_draft(&home.vault, draft, None, &stub.net()).await;
        assert_eq!(code(again), "discoveryInvalid");
    }

    #[tokio::test]
    async fn a_check_under_way_is_cancelled_at_once_and_notes_nothing() {
        let stub = stub(|_| None).await;
        let home = Home::new();
        let saved = source(Provider::Hetzner, "", "saved-secret");
        home.vault.save_discovery_source(saved.clone()).unwrap();
        let attempt = Id::new_v4();
        let (vault, net, id) = (home.vault.clone(), stub.net(), saved.id);
        let started = std::time::Instant::now();
        let running =
            tokio::spawn(
                async move { check(&vault, None, Some(id), Some(attempt), false, &net).await },
            );
        while stub.seen().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        source_check_cancel(attempt);
        let outcome = tokio::time::timeout(Duration::from_secs(5), running)
            .await
            .expect("a cancelled check ends")
            .unwrap();
        assert_eq!(code(outcome), "discoveryCancelled");
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(home.last_check(saved.id), None);
        assert!(attempts().lock().unwrap().get(&attempt).is_none());
        // Cancelling what has ended, or never was, is nothing.
        source_check_cancel(attempt);
        source_check_cancel(Id::new_v4());
    }

    #[tokio::test]
    async fn a_saved_token_goes_to_a_new_address_only_with_the_persons_word() {
        let answers = |path: &str| {
            Some((
                200,
                if path.starts_with("/api2/json/cluster/resources") {
                    r#"{"data":[]}"#.to_owned()
                } else {
                    "{}".to_owned()
                },
            ))
        };
        let home_stub = stub(answers).await;
        let other = stub(answers).await;
        let home = Home::new();
        let saved = source(
            Provider::Proxmox,
            &home_stub.url(""),
            "user@pam!elti=secret",
        );
        home.vault.save_discovery_source(saved.clone()).unwrap();
        let form = |location: String| {
            let mut form = saved.clone();
            form.token.clear();
            form.location = location;
            form
        };

        // The form's address is another one, its token is empty: nothing is asked there at all.
        let refused = check(
            &home.vault,
            Some(form(other.url(""))),
            Some(saved.id),
            None,
            false,
            &other.net(),
        )
        .await;
        assert_eq!(code(refused), "discoveryTokenAddress");
        assert!(other.seen().is_empty());

        // The same address: as before, with the saved token.
        check(
            &home.vault,
            Some(form(home_stub.url("/"))),
            Some(saved.id),
            None,
            false,
            &home_stub.net(),
        )
        .await
        .unwrap();
        assert_eq!(home_stub.seen()[0].1, "PVEAPIToken=user@pam!elti=secret");

        // With the word, the saved token goes to the new address.
        check(
            &home.vault,
            Some(form(other.url(""))),
            Some(saved.id),
            None,
            true,
            &other.net(),
        )
        .await
        .unwrap();
        assert_eq!(other.seen()[0].1, "PVEAPIToken=user@pam!elti=secret");

        // A token typed for the new address needs no word, and is the one sent.
        let mut typed = form(other.url(""));
        typed.token = "user@pam!elti=typed".into();
        check(
            &home.vault,
            Some(typed),
            Some(saved.id),
            None,
            false,
            &other.net(),
        )
        .await
        .unwrap();
        assert_eq!(
            other.seen().last().unwrap().1,
            "PVEAPIToken=user@pam!elti=typed"
        );
        // None of it changed the saved source.
        assert_eq!(
            home.vault.discovery_source(saved.id).unwrap().location,
            saved.location
        );
    }
}
