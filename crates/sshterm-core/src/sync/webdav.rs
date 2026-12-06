//! A folder on a WebDAV server: Nextcloud, ownCloud, a NAS, Fastmail's
//! files, `rclone serve webdav` in front of anything rclone reaches. Elti
//! keeps its files in a folder named "Elti Sync" in the folder the URL
//! names, as it does in a cloud drive's folder.
//!
//! Five requests are all it takes: `PROPFIND` (a folder's files), `GET`,
//! `PUT`, `DELETE` and `MKCOL` (a folder). A write over a version carries
//! `If-Match: <ETag>`, or `If-None-Match: *` for a file to be made, and a
//! server that checks them answers `412` when the file is not as expected.
//! Not every server does (rclone's does not): [`WebDavStore::writes`] tries.
//!
//! A busy server (`429`, `503`), a gateway that timed out and a connection
//! that dropped are tried again with backoff (`super::retry`).

use std::time::Duration;

use async_trait::async_trait;
use reqwest::{Method, RequestBuilder, Response, StatusCode, Url};

use super::retry::{BACKOFF, Try, retry, retry_after};
use super::transport::{BlobStore, FOLDER_NAME, Over, Writes, Written, checked, try_writes};
use crate::error::{Error, Result};

const TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub struct WebDavStore {
    client: reqwest::Client,
    /// The "Elti Sync" folder, ending in `/`.
    root: Url,
    username: String,
    password: String,
}

fn url_invalid(url: &str) -> Error {
    Error::coded(
        "syncWebdavUrl",
        format!("sync: {url} is not the address of a WebDAV folder"),
        [("url", url.to_owned())],
    )
}

impl WebDavStore {
    /// The store in the folder `url` names (`https://`, or `http://` for a
    /// server on this network). Nothing is asked of the server yet.
    pub fn open(url: &str, username: &str, password: &str) -> Result<Self> {
        let root = root_of(url)?;
        let client = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT)
            .user_agent(concat!("Elti/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| failed(url, &e.to_string()))?;
        Ok(Self {
            client,
            root,
            username: username.trim().to_owned(),
            password: password.to_owned(),
        })
    }

    /// The "Elti Sync" folder, as an address to show.
    pub fn place(url: &str) -> String {
        root_of(url)
            .map(|root| decode(root.as_str()))
            .unwrap_or_else(|_| url.to_owned())
    }

    fn url(&self, path: &str) -> Result<Url> {
        self.root
            .join(checked(path)?)
            .map_err(|_| url_invalid(self.root.as_str()))
    }

    /// A folder's address, ending in `/` as WebDAV wants it.
    fn folder_url(&self, dir: &str) -> Result<Url> {
        self.root
            .join(&format!("{}/", checked(dir)?))
            .map_err(|_| url_invalid(self.root.as_str()))
    }

    fn shown(&self) -> String {
        decode(self.root.as_str())
    }

    fn request(&self, method: Method, url: &Url) -> RequestBuilder {
        let request = self.client.request(method, url.clone());
        if self.username.is_empty() && self.password.is_empty() {
            request
        } else {
            request.basic_auth(&self.username, Some(&self.password))
        }
    }

    /// Sends what `make` builds, again after a while where that may help,
    /// and hands back the answer whatever its status, but for a refusal of
    /// the password, which no request here can do anything about.
    async fn send(&self, make: impl Fn() -> RequestBuilder) -> Result<Response> {
        let response = retry(BACKOFF, |_| {
            let request = make();
            async move {
                match request.send().await {
                    Err(e) if e.is_connect() || e.is_timeout() || e.is_request() => {
                        Try::Again(failed(&self.shown(), &reason(&e)), None)
                    }
                    Err(e) => Try::Fail(failed(&self.shown(), &reason(&e))),
                    Ok(response) => {
                        let status = response.status();
                        if busy(status) {
                            let asked = retry_after(
                                response
                                    .headers()
                                    .get(reqwest::header::RETRY_AFTER)
                                    .and_then(|v| v.to_str().ok()),
                            );
                            Try::Again(failed(&self.shown(), &status_text(status)), asked)
                        } else {
                            Try::Done(response)
                        }
                    }
                }
            }
        })
        .await?;
        if matches!(
            response.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) {
            return Err(Error::coded(
                "syncWebdavDenied",
                format!(
                    "sync: {} did not take the user name and password",
                    self.shown()
                ),
                [("url", self.shown())],
            ));
        }
        Ok(response)
    }

    fn unexpected(&self, status: StatusCode) -> Error {
        failed(&self.shown(), &status_text(status))
    }

    /// Makes the folders of `path` that are not there, from the root down.
    async fn make_folders(&self, path: &str) -> Result<()> {
        let mut folders = vec![self.root.clone()];
        let parts: Vec<&str> = path.split('/').collect();
        for depth in 1..parts.len() {
            folders.push(self.folder_url(&parts[..depth].join("/"))?);
        }
        for (n, folder) in folders.iter().enumerate() {
            let mut status = self.make_folder(folder).await?;
            // The folder the address names is not there either: made first.
            if n == 0
                && status == StatusCode::CONFLICT
                && let Ok(named) = folder.join("..")
            {
                let made = self.make_folder(&named).await?;
                if made.is_success() || made == StatusCode::METHOD_NOT_ALLOWED {
                    status = self.make_folder(folder).await?;
                }
            }
            // 405: there already.
            if !(status.is_success() || status == StatusCode::METHOD_NOT_ALLOWED) {
                return Err(self.unexpected(status));
            }
        }
        Ok(())
    }

    async fn make_folder(&self, folder: &Url) -> Result<StatusCode> {
        let response = self
            .send(|| self.request(Method::from_bytes(b"MKCOL").expect("a method"), folder))
            .await?;
        Ok(response.status())
    }

    async fn write(&self, path: &str, bytes: Vec<u8>, over: Option<Over<'_>>) -> Result<Written> {
        let url = self.url(path)?;
        let body = bytes::Bytes::from(bytes);
        let put = || {
            let request = self
                .request(Method::PUT, &url)
                .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                .body(body.clone());
            match over {
                None => request,
                Some(Over::Nothing) => request.header(reqwest::header::IF_NONE_MATCH, "*"),
                Some(Over::Version(version)) => request.header(reqwest::header::IF_MATCH, version),
            }
        };
        let mut response = self.send(put).await?;
        // A folder on the way that is not there yet: 409 says so, and some
        // servers say 404.
        if matches!(
            response.status(),
            StatusCode::CONFLICT | StatusCode::NOT_FOUND
        ) {
            self.make_folders(path).await?;
            response = self.send(put).await?;
        }
        match response.status() {
            status if status.is_success() => Ok(Written::Done),
            StatusCode::PRECONDITION_FAILED if over.is_some() => Ok(Written::Changed),
            status => Err(self.unexpected(status)),
        }
    }
}

#[async_trait]
impl BlobStore for WebDavStore {
    async fn list(&self, dir: &str) -> Result<Vec<String>> {
        let url = self.folder_url(dir)?;
        let response = self
            .send(|| {
                self.request(Method::from_bytes(b"PROPFIND").expect("a method"), &url)
                    .header("Depth", "1")
                    .header(reqwest::header::CONTENT_TYPE, "application/xml")
                    .body(PROPFIND)
            })
            .await?;
        match response.status() {
            StatusCode::NOT_FOUND => Ok(Vec::new()),
            StatusCode::MULTI_STATUS => {
                let text = response
                    .text()
                    .await
                    .map_err(|e| failed(&self.shown(), &reason(&e)))?;
                let mut names = files_in(&text).map_err(|why| failed(&self.shown(), &why))?;
                names.sort();
                names.dedup();
                Ok(names)
            }
            status => Err(self.unexpected(status)),
        }
    }

    async fn get_versioned(&self, path: &str) -> Result<Option<(Vec<u8>, Option<String>)>> {
        let url = self.url(path)?;
        let response = self.send(|| self.request(Method::GET, &url)).await?;
        match response.status() {
            StatusCode::NOT_FOUND | StatusCode::GONE => Ok(None),
            status if status.is_success() => {
                let version = response
                    .headers()
                    .get(reqwest::header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                let bytes = response
                    .bytes()
                    .await
                    .map_err(|e| failed(&self.shown(), &reason(&e)))?;
                Ok(Some((bytes.to_vec(), version)))
            }
            status => Err(self.unexpected(status)),
        }
    }

    async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()> {
        self.write(path, bytes, None).await.map(|_| ())
    }

    async fn put_if(&self, path: &str, bytes: Vec<u8>, over: Over<'_>) -> Result<Written> {
        self.write(path, bytes, Some(over)).await
    }

    async fn delete(&self, path: &str) -> Result<()> {
        let url = self.url(path)?;
        let response = self.send(|| self.request(Method::DELETE, &url)).await?;
        match response.status() {
            status if status.is_success() => Ok(()),
            StatusCode::NOT_FOUND | StatusCode::GONE => Ok(()),
            status => Err(self.unexpected(status)),
        }
    }

    async fn writes(&self) -> Result<Option<Writes>> {
        try_writes(self).await.map(Some)
    }
}

/// Only what a listing needs: whether each entry is a folder.
const PROPFIND: &str = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#;

fn root_of(url: &str) -> Result<Url> {
    let trimmed = url.trim();
    let mut root = Url::parse(trimmed).map_err(|_| url_invalid(trimmed))?;
    if !matches!(root.scheme(), "http" | "https") || root.host_str().is_none_or(str::is_empty) {
        return Err(url_invalid(trimmed));
    }
    root.set_query(None);
    root.set_fragment(None);
    if !root.path().ends_with('/') {
        let path = format!("{}/", root.path());
        root.set_path(&path);
    }
    let last = root
        .path_segments()
        .and_then(|segments| segments.rev().find(|s| !s.is_empty()).map(decode));
    if last.as_deref() != Some(FOLDER_NAME) {
        root = root
            .join(&format!("{}/", FOLDER_NAME.replace(' ', "%20")))
            .map_err(|_| url_invalid(trimmed))?;
    }
    Ok(root)
}

/// The names of the files (not folders) in a `207 Multi-Status` answer.
fn files_in(xml: &str) -> std::result::Result<Vec<String>, String> {
    let doc = roxmltree::Document::parse(xml).map_err(|e| format!("unreadable listing: {e}"))?;
    let mut names = Vec::new();
    for response in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "response")
    {
        let folder = response
            .descendants()
            .any(|n| n.tag_name().name() == "collection");
        if folder {
            continue;
        }
        let Some(href) = response
            .descendants()
            .find(|n| n.tag_name().name() == "href")
            .and_then(|n| n.text())
        else {
            continue;
        };
        let path = decode(href.trim());
        if let Some(name) = path.trim_end_matches('/').rsplit('/').next()
            && !name.is_empty()
        {
            names.push(name.to_owned());
        }
    }
    Ok(names)
}

/// `%20` and the like, as text; anything that is not valid stays as it is.
fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(high), Some(low)) = (hex(bytes[i + 1]), hex(bytes[i + 2]))
        {
            out.push((high * 16 + low) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

fn busy(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::REQUEST_TIMEOUT
            | StatusCode::TOO_MANY_REQUESTS
            | StatusCode::INTERNAL_SERVER_ERROR
            | StatusCode::BAD_GATEWAY
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT
    )
}

fn status_text(status: StatusCode) -> String {
    format!(
        "HTTP {} {}",
        status.as_u16(),
        status.canonical_reason().unwrap_or("")
    )
    .trim()
    .to_owned()
}

/// What went wrong with a request, without the URL (the message has it).
fn reason(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        text = format!("{text}: {inner}");
        source = inner.source();
    }
    text
}

fn failed(url: &str, reason: &str) -> Error {
    Error::coded(
        "syncWebdavFailed",
        format!("sync: {url}: {reason}"),
        [("url", url.to_owned()), ("reason", reason.to_owned())],
    )
}

#[cfg(test)]
/// A WebDAV server in the test, as small as it can be: files and
/// folders in memory, ETags, `If-Match` and `If-None-Match` checked or
/// not, `503` for the first requests when asked, and a password.
pub(crate) mod test_server {
    use std::collections::{BTreeMap, BTreeSet};
    use std::net::SocketAddr;
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    #[derive(Default)]
    pub struct State {
        pub files: BTreeMap<String, (Vec<u8>, u64)>,
        pub folders: BTreeSet<String>,
        pub checks: bool,
        pub busy: u32,
        pub next: u64,
        pub log: Vec<String>,
        /// The next PUT to a path ending so is taken, and the connection
        /// closed without an answer: an answer lost on the way.
        pub lose: Option<String>,
        /// After the answer is lost, so many requests answered 503: every
        /// retry of the write fails though the write landed.
        pub busy_after_lost: u32,
        /// Answers as an S3 bucket does to the requests of `object_store`
        /// (path-style): no folders, no password checked, an ETag for
        /// every write.
        pub s3: bool,
    }

    pub struct Dav {
        pub addr: SocketAddr,
        pub state: Arc<Mutex<State>>,
    }

    impl Dav {
        pub fn url(&self) -> String {
            format!("http://{}/dav/", self.addr)
        }

        pub fn count(&self, method: &str) -> usize {
            let state = self.state.lock().unwrap();
            state
                .log
                .iter()
                .filter(|line| line.starts_with(method))
                .count()
        }
    }

    pub async fn start(checks: bool, busy: u32) -> Dav {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = Arc::new(Mutex::new(State {
            checks,
            busy,
            folders: ["/dav/".to_owned()].into(),
            ..State::default()
        }));
        let shared = state.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let state = shared.clone();
                tokio::spawn(async move {
                    let _ = serve(stream, state).await;
                });
            }
        });
        Dav { addr, state }
    }

    async fn serve(stream: tokio::net::TcpStream, state: Arc<Mutex<State>>) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream);
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).await? == 0 {
                return Ok(());
            }
            let mut parts = line.split_whitespace();
            let (method, path) = (
                parts.next().unwrap_or_default().to_owned(),
                parts.next().unwrap_or_default().to_owned(),
            );
            let mut headers = BTreeMap::new();
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).await?;
                let header = header.trim_end();
                if header.is_empty() {
                    break;
                }
                if let Some((name, value)) = header.split_once(':') {
                    headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
                }
            }
            let length: usize = headers
                .get("content-length")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let mut body = vec![0; length];
            reader.read_exact(&mut body).await?;
            let (status, extra, out) = answer(&state, &method, &path, &headers, body);
            if status == 0 {
                return Ok(());
            }
            let reply = format!(
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\n{extra}\r\n",
                out.len()
            );
            reader.get_mut().write_all(reply.as_bytes()).await?;
            reader.get_mut().write_all(&out).await?;
        }
    }

    fn parent(path: &str) -> String {
        let trimmed = path.trim_end_matches('/');
        format!("{}/", &trimmed[..trimmed.rfind('/').unwrap_or(0)])
    }

    fn answer(
        state: &Mutex<State>,
        method: &str,
        path: &str,
        headers: &BTreeMap<String, String>,
        body: Vec<u8>,
    ) -> (u16, String, Vec<u8>) {
        let mut state = state.lock().unwrap();
        state.log.push(format!("{method} {path}"));
        let auth = format!("Basic {}", data_encoding::BASE64.encode(b"elti:webdav-pw"));
        if !state.s3 && headers.get("authorization") != Some(&auth) {
            return (401, String::new(), vec![]);
        }
        if state.busy > 0 {
            state.busy -= 1;
            return (503, "Retry-After: 0\r\n".into(), vec![]);
        }
        let path = path.replace("%20", " ");
        match method {
            "MKCOL" => {
                if state.folders.contains(&path) {
                    (405, String::new(), vec![])
                } else if !state.folders.contains(&parent(&path)) {
                    (409, String::new(), vec![])
                } else {
                    state.folders.insert(path);
                    (201, String::new(), vec![])
                }
            }
            "PUT" => {
                if !state.s3 && !state.folders.contains(&parent(&path)) {
                    return (409, String::new(), vec![]);
                }
                let now = state.files.get(&path).map(|(_, tag)| format!("\"{tag}\""));
                if state.checks {
                    if headers.get("if-none-match").is_some() && now.is_some() {
                        return (412, String::new(), vec![]);
                    }
                    if let Some(wanted) = headers.get("if-match")
                        && now.as_ref() != Some(wanted)
                    {
                        return (412, String::new(), vec![]);
                    }
                }
                state.next += 1;
                let tag = state.next;
                let lost = state
                    .lose
                    .as_ref()
                    .is_some_and(|suffix| path.ends_with(suffix.as_str()));
                let made = state.files.insert(path, (body, tag)).is_none();
                if lost {
                    state.lose = None;
                    state.busy = state.busy_after_lost;
                    return (0, String::new(), vec![]);
                }
                let status = if state.s3 {
                    200
                } else if made {
                    201
                } else {
                    204
                };
                (status, format!("ETag: \"{tag}\"\r\n"), vec![])
            }
            "GET" => match state.files.get(&path) {
                Some((bytes, tag)) => (
                    200,
                    format!("ETag: \"{tag}\"\r\nLast-Modified: Sat, 05 Dec 2026 12:00:00 GMT\r\n"),
                    bytes.clone(),
                ),
                None => (404, String::new(), vec![]),
            },
            "DELETE" => match state.files.remove(&path) {
                Some(_) => (204, String::new(), vec![]),
                None => (404, String::new(), vec![]),
            },
            "PROPFIND" => {
                if !state.folders.contains(&path) {
                    return (404, String::new(), vec![]);
                }
                let entry = |href: &str, folder: bool| {
                    let kind = if folder { "<d:collection/>" } else { "" };
                    format!(
                        "<d:response><d:href>{}</d:href><d:propstat><d:prop><d:resourcetype>{kind}</d:resourcetype></d:prop></d:propstat></d:response>",
                        href.replace(' ', "%20")
                    )
                };
                let mut xml =
                    String::from(r#"<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">"#);
                xml.push_str(&entry(&path, true));
                for name in state.files.keys().filter(|f| parent(f) == path) {
                    xml.push_str(&entry(name, false));
                }
                for name in state
                    .folders
                    .iter()
                    .filter(|f| *f != &path && parent(f) == path)
                {
                    xml.push_str(&entry(name, true));
                }
                xml.push_str("</d:multistatus>");
                (207, String::new(), xml.into_bytes())
            }
            _ => (405, String::new(), vec![]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_server as server;
    use super::*;
    use crate::sync::transport::{Shared, SyncTransport};

    #[test]
    fn the_folder_is_elti_sync_in_the_one_named() {
        let place = |url| WebDavStore::place(url);
        assert_eq!(
            place("https://cloud.example/remote.php/dav/files/me"),
            "https://cloud.example/remote.php/dav/files/me/Elti Sync/"
        );
        assert_eq!(
            place("https://cloud.example/dav/?x=1#y"),
            "https://cloud.example/dav/Elti Sync/"
        );
        assert_eq!(
            place("https://nas.local:5006/Elti%20Sync"),
            "https://nas.local:5006/Elti Sync/"
        );
        assert_eq!(
            place(" http://127.0.0.1:8080 "),
            "http://127.0.0.1:8080/Elti Sync/"
        );
        for bad in [
            "",
            "nas.local/dav",
            "ftp://nas/dav",
            "https://",
            "file:///tmp",
        ] {
            let error = WebDavStore::open(bad, "", "").err().unwrap().describe();
            assert_eq!(error.code, "syncWebdavUrl", "{bad}");
        }
    }

    #[test]
    fn a_listing_names_the_files_and_leaves_out_folders() {
        let xml = r#"<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response><d:href>/dav/Elti%20Sync/devices/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
  <d:response><d:href>/dav/Elti%20Sync/devices/a.snap</d:href>
    <d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>
  <d:response><d:href>https://host/dav/Elti%20Sync/devices/b%20(conflicted).snap</d:href>
    <d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>
  <d:response><d:href>/dav/Elti%20Sync/devices/sub/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
</d:multistatus>"#;
        assert_eq!(
            files_in(xml).unwrap(),
            vec!["a.snap".to_owned(), "b (conflicted).snap".to_owned()]
        );
        assert!(files_in("not xml").is_err());
    }

    #[tokio::test]
    async fn a_server_that_checks_versions_refuses_a_write_over_a_changed_file() {
        let dav = server::start(true, 0).await;
        let store = WebDavStore::open(&dav.url(), "elti", "webdav-pw").unwrap();
        assert!(store.list("devices").await.unwrap().is_empty());
        assert_eq!(store.get("devices/a.snap").await.unwrap(), None);
        // The folders on the way are made when first written.
        store.put("devices/a.snap", b"one".to_vec()).await.unwrap();
        store.put("devices/b.snap", b"two".to_vec()).await.unwrap();
        assert_eq!(
            store.list("devices").await.unwrap(),
            vec!["a.snap", "b.snap"]
        );
        assert!(
            dav.state
                .lock()
                .unwrap()
                .folders
                .contains("/dav/Elti Sync/devices/")
        );
        let (bytes, version) = store
            .get_versioned("devices/a.snap")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(bytes, b"one");
        let version = version.unwrap();
        assert_eq!(
            store
                .put_if("devices/a.snap", b"x".to_vec(), Over::Nothing)
                .await
                .unwrap(),
            Written::Changed
        );
        assert_eq!(
            store
                .put_if("devices/a.snap", b"x".to_vec(), Over::Version("\"999\""))
                .await
                .unwrap(),
            Written::Changed
        );
        assert_eq!(
            store
                .put_if("devices/a.snap", b"three".to_vec(), Over::Version(&version))
                .await
                .unwrap(),
            Written::Done
        );
        assert_eq!(
            store.get("devices/a.snap").await.unwrap().unwrap(),
            b"three"
        );
        store.delete("devices/a.snap").await.unwrap();
        store.delete("devices/a.snap").await.unwrap();
        assert_eq!(store.list("devices").await.unwrap(), vec!["b.snap"]);
        assert_eq!(store.writes().await.unwrap(), Some(Writes::Checked));
        assert!(store.list("probe").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_server_that_ignores_versions_is_found_out() {
        let dav = server::start(false, 0).await;
        let store = WebDavStore::open(&dav.url(), "elti", "webdav-pw").unwrap();
        assert_eq!(store.writes().await.unwrap(), Some(Writes::Unchecked));
    }

    #[tokio::test]
    async fn a_busy_server_is_asked_again_and_a_wrong_password_is_said() {
        let dav = server::start(true, 2).await;
        let store = WebDavStore::open(&dav.url(), "elti", "webdav-pw").unwrap();
        assert_eq!(store.get("manifest.json").await.unwrap(), None);
        assert_eq!(dav.count("GET"), 3);

        let wrong = WebDavStore::open(&dav.url(), "elti", "nope").unwrap();
        let error = wrong.list("devices").await.unwrap_err().describe();
        assert_eq!(error.code, "syncWebdavDenied");
        assert!(error.args["url"].ends_with("/dav/Elti Sync/"));
        // Nothing listens here any more.
        let gone = WebDavStore::open("http://127.0.0.1:9/dav/", "", "").unwrap();
        let error = gone.get("manifest.json").await.unwrap_err().describe();
        assert_eq!(error.code, "syncWebdavFailed");
    }

    #[test]
    fn decoding_leaves_what_is_not_an_escape() {
        assert_eq!(decode("a%20b"), "a b");
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%zz"), "%zz");
        assert_eq!(decode("%E2%9C%93"), "✓");
    }

    fn manifest_puts(dav: &server::Dav) -> usize {
        let state = dav.state.lock().unwrap();
        state
            .log
            .iter()
            .filter(|line| line.starts_with("PUT ") && line.ends_with("/manifest.json"))
            .count()
    }

    fn lose_next_manifest_answer(dav: &server::Dav, then_busy: u32) {
        let mut state = dav.state.lock().unwrap();
        state.lose = Some("/manifest.json".into());
        state.busy_after_lost = then_busy;
    }

    #[tokio::test]
    async fn a_lost_answer_is_not_a_conflict_whether_the_server_checks_or_not() {
        for checks in [true, false] {
            let dav = server::start(checks, 0).await;
            let store = WebDavStore::open(&dav.url(), "elti", "webdav-pw").unwrap();
            crate::sync::transport::lost_answers::a_lost_answer_is_not_a_conflict(store, checks)
                .await;
        }
    }

    /// The server takes the PUT and closes the connection without an
    /// answer; the PUT is sent again and refused (412), the manifest being
    /// there already: ours, so written.
    #[tokio::test]
    async fn a_put_whose_answer_never_came_is_sent_again_and_found_written() {
        use crate::sync::transport::lost_answers::manifest;
        let dav = server::start(true, 0).await;
        let shared = Shared::new(WebDavStore::open(&dav.url(), "elti", "webdav-pw").unwrap());
        lose_next_manifest_answer(&dav, 0);
        shared.set_manifest(&manifest(1), None).await.unwrap();
        assert!(dav.state.lock().unwrap().lose.is_none());

        let before = manifest_puts(&dav);
        lose_next_manifest_answer(&dav, 0);
        shared
            .set_manifest(&manifest(2), Some(&manifest(1)))
            .await
            .unwrap();
        assert_eq!(manifest_puts(&dav) - before, 2, "taken, then sent again");
        assert_eq!(shared.manifest().await.unwrap(), Some(manifest(2)));

        // Every retry failing after it (503) changes nothing: the write
        // landed, and what is there says so.
        let before = manifest_puts(&dav);
        lose_next_manifest_answer(&dav, BACKOFF.tries - 1);
        shared
            .set_manifest(&manifest(3), Some(&manifest(2)))
            .await
            .unwrap();
        assert_eq!(manifest_puts(&dav) - before, BACKOFF.tries as usize);
        assert_eq!(shared.manifest().await.unwrap(), Some(manifest(3)));
    }
}
