//! A bucket of Amazon S3, or of a storage that speaks its API: MinIO,
//! Cloudflare R2, Backblaze B2, Wasabi, Garage, Ceph. Elti's files go under
//! a prefix of the bucket ("elti-sync" unless another is given).
//!
//! Through `object_store`, which signs the requests, tries a busy or
//! unreachable server again with backoff, and writes over an ETag:
//! `If-None-Match: *` for a file to be made, `If-Match` for one to be
//! changed. Amazon S3 checks both since 2024, as MinIO and R2 do; a storage
//! that ignores them is found out by [`S3Store::writes`].

use std::time::Duration;

use async_trait::async_trait;
use object_store::aws::{AmazonS3, AmazonS3Builder, S3ConditionalPut};
use object_store::path::Path;
use object_store::{
    BackoffConfig, ClientOptions, ObjectStore, ObjectStoreExt, PutMode, PutOptions, PutPayload,
    RetryConfig, UpdateVersion,
};

use super::transport::{BlobStore, Over, Writes, Written, checked, try_writes};
use crate::error::{Error, Result};

/// Where in which storage, all but the keys.
pub struct S3Place<'a> {
    pub endpoint: &'a str,
    pub region: &'a str,
    pub bucket: &'a str,
    pub prefix: &'a str,
}

/// The prefix when none is given.
pub const DEFAULT_PREFIX: &str = "elti-sync";

pub struct S3Store {
    store: AmazonS3,
    prefix: String,
    /// `s3://bucket/prefix`, for messages.
    shown: String,
}

impl S3Store {
    pub fn open(place: &S3Place<'_>, access_key: &str, secret_key: &str) -> Result<Self> {
        let bucket = place.bucket.trim();
        let endpoint = place.endpoint.trim().trim_end_matches('/');
        let prefix = prefix_of(place.prefix);
        let shown = Self::place(place);
        let invalid = || {
            Error::coded(
                "syncS3Invalid",
                format!("sync: {shown} is not a bucket Elti can use"),
                [("place", shown.clone())],
            )
        };
        if bucket.is_empty()
            || !bucket
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.' || b == b'_')
            || prefix.split('/').any(|part| checked(part).is_err())
        {
            return Err(invalid());
        }
        let region = match place.region.trim() {
            "" => "us-east-1",
            region => region,
        };
        let retry = RetryConfig {
            backoff: BackoffConfig {
                init_backoff: Duration::from_millis(250),
                max_backoff: Duration::from_secs(4),
                base: 2.0,
            },
            max_retries: 4,
            retry_timeout: Duration::from_secs(30),
        };
        let mut builder = AmazonS3Builder::new()
            .with_bucket_name(bucket)
            .with_region(region)
            .with_access_key_id(access_key.trim())
            .with_secret_access_key(secret_key)
            .with_conditional_put(S3ConditionalPut::ETagMatch)
            .with_retry(retry)
            .with_client_options(
                ClientOptions::new()
                    .with_timeout(Duration::from_secs(60))
                    .with_connect_timeout(Duration::from_secs(15)),
            );
        if !endpoint.is_empty() {
            let url = reqwest::Url::parse(endpoint).map_err(|_| invalid())?;
            if !matches!(url.scheme(), "http" | "https") {
                return Err(invalid());
            }
            builder = builder
                .with_endpoint(endpoint)
                .with_allow_http(url.scheme() == "http")
                .with_virtual_hosted_style_request(false);
        }
        let store = builder.build().map_err(|_| invalid())?;
        Ok(Self {
            store,
            prefix,
            shown,
        })
    }

    /// `s3://bucket/prefix`, and the endpoint where it is not Amazon's.
    pub fn place(place: &S3Place<'_>) -> String {
        let bucket = format!("s3://{}/{}", place.bucket.trim(), prefix_of(place.prefix));
        match place.endpoint.trim().trim_end_matches('/') {
            "" => bucket,
            endpoint => format!("{bucket} ({endpoint})"),
        }
    }

    fn key(&self, path: &str) -> Result<Path> {
        Ok(Path::from(format!("{}/{}", self.prefix, checked(path)?)))
    }

    fn failed(&self, error: object_store::Error) -> Error {
        let text = describe(&error);
        let denied = matches!(
            error,
            object_store::Error::Unauthenticated { .. }
                | object_store::Error::PermissionDenied { .. }
        ) || DENIED.iter().any(|code| text.contains(code));
        if denied {
            return Error::coded(
                "syncS3Denied",
                format!("sync: {} did not take the access key", self.shown),
                [("place", self.shown.clone())],
            );
        }
        let reason = short_reason(&text);
        Error::coded(
            "syncS3Failed",
            format!("sync: {}: {reason}", self.shown),
            [("place", self.shown.clone()), ("reason", reason)],
        )
    }
}

/// The prefix as Elti uses it: no slashes around it, the default for none.
fn prefix_of(prefix: &str) -> String {
    match prefix.trim().trim_matches('/') {
        "" => DEFAULT_PREFIX.to_owned(),
        prefix => prefix.to_owned(),
    }
}

/// What S3 says of keys it does not take, in the errors `object_store`
/// passes on as they are (a listing's, for one).
const DENIED: &[&str] = &[
    "SignatureDoesNotMatch",
    "InvalidAccessKeyId",
    "AccessDenied",
    "401 Unauthorized",
    "403 Forbidden",
];

/// The status and S3's own code and message where the error has them, in
/// place of the whole XML answer and the request's URL.
fn short_reason(text: &str) -> String {
    let tag = |name: &str| {
        let open = format!("<{name}>");
        let start = text.find(&open)? + open.len();
        let end = text[start..].find(&format!("</{name}>"))? + start;
        Some(text[start..end].to_owned())
    };
    let status = text
        .find("status code: ")
        .map(|at| &text[at + "status code: ".len()..])
        .and_then(|rest| rest.split(':').next())
        .map(str::trim);
    match (status, tag("Code"), tag("Message")) {
        (status, Some(code), message) => [status.map(str::to_owned), Some(code), message]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(": "),
        (Some(status), None, _) => status.to_owned(),
        _ => text.to_owned(),
    }
}

/// The error and what it says came of it, without the debug noise.
fn describe(error: &object_store::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        let more = inner.to_string();
        if !text.contains(&more) {
            text = format!("{text}: {more}");
        }
        source = inner.source();
    }
    text
}

#[async_trait]
impl BlobStore for S3Store {
    async fn list(&self, dir: &str) -> Result<Vec<String>> {
        let folder = self.key(dir)?;
        let listed = self
            .store
            .list_with_delimiter(Some(&folder))
            .await
            .map_err(|e| self.failed(e))?;
        let mut names: Vec<String> = listed
            .objects
            .iter()
            .filter_map(|o| o.location.filename().map(str::to_owned))
            .collect();
        names.sort();
        Ok(names)
    }

    async fn get_versioned(&self, path: &str) -> Result<Option<(Vec<u8>, Option<String>)>> {
        let got = match self.store.get(&self.key(path)?).await {
            Ok(got) => got,
            Err(object_store::Error::NotFound { .. }) => return Ok(None),
            Err(e) => return Err(self.failed(e)),
        };
        let version = got.meta.e_tag.clone();
        let bytes = got.bytes().await.map_err(|e| self.failed(e))?;
        Ok(Some((bytes.to_vec(), version)))
    }

    async fn put(&self, path: &str, bytes: Vec<u8>) -> Result<()> {
        self.store
            .put(&self.key(path)?, PutPayload::from(bytes))
            .await
            .map(|_| ())
            .map_err(|e| self.failed(e))
    }

    async fn put_if(&self, path: &str, bytes: Vec<u8>, over: Over<'_>) -> Result<Written> {
        let mode = match over {
            Over::Nothing => PutMode::Create,
            Over::Version(version) => PutMode::Update(UpdateVersion {
                e_tag: Some(version.to_owned()),
                version: None,
            }),
        };
        let options = PutOptions {
            mode,
            ..PutOptions::default()
        };
        match self
            .store
            .put_opts(&self.key(path)?, PutPayload::from(bytes), options)
            .await
        {
            Ok(_) => Ok(Written::Done),
            Err(
                object_store::Error::AlreadyExists { .. }
                | object_store::Error::Precondition { .. },
            ) => Ok(Written::Changed),
            Err(e) => Err(self.failed(e)),
        }
    }

    async fn delete(&self, path: &str) -> Result<()> {
        match self.store.delete(&self.key(path)?).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(e) => Err(self.failed(e)),
        }
    }

    async fn writes(&self) -> Result<Option<Writes>> {
        try_writes(self).await.map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::transport::{Shared, SyncTransport};
    use crate::sync::webdav::test_server;

    fn place<'a>(endpoint: &'a str, bucket: &'a str, prefix: &'a str) -> S3Place<'a> {
        S3Place {
            endpoint,
            region: "",
            bucket,
            prefix,
        }
    }

    #[test]
    fn the_place_says_bucket_prefix_and_endpoint() {
        assert_eq!(
            S3Store::place(&place("", "mine", "")),
            "s3://mine/elti-sync"
        );
        assert_eq!(
            S3Store::place(&place("http://127.0.0.1:9000/", "mine", "/a/b/")),
            "s3://mine/a/b (http://127.0.0.1:9000)"
        );
    }

    #[test]
    fn an_answer_of_s3_is_said_in_short() {
        let text = "Generic S3 error: Error performing GET http://x/b?list in 2ms - Server returned non-2xx status code: 507 Insufficient Storage: <?xml version=\"1.0\"?><Error><Code>XMinioStorageFull</Code><Message>Storage backend has reached its minimum free drive threshold.</Message></Error>";
        assert_eq!(
            short_reason(text),
            "507 Insufficient Storage: XMinioStorageFull: Storage backend has reached its minimum free drive threshold."
        );
        assert_eq!(
            short_reason("Server returned non-2xx status code: 500 Internal Server Error: "),
            "500 Internal Server Error"
        );
        assert_eq!(short_reason("connection refused"), "connection refused");
    }

    #[test]
    fn a_bucket_or_prefix_elti_cannot_use_is_refused() {
        for (endpoint, bucket, prefix) in [
            ("", "", ""),
            ("", "has space", ""),
            ("", "ok", "../up"),
            ("", "ok", "a//b"),
            ("ftp://x", "ok", ""),
            ("not a url", "ok", ""),
        ] {
            let error = S3Store::open(&place(endpoint, bucket, prefix), "k", "s")
                .err()
                .unwrap()
                .describe();
            assert_eq!(error.code, "syncS3Invalid", "{endpoint} {bucket} {prefix}");
        }
        assert!(S3Store::open(&place("http://127.0.0.1:9000", "ok", "x/y"), "k", "s").is_ok());
    }

    /// The WebDAV test server, answering as a bucket does.
    async fn bucket() -> (test_server::Dav, S3Store) {
        let server = test_server::start(true, 0).await;
        server.state.lock().unwrap().s3 = true;
        let endpoint = format!("http://{}", server.addr);
        let store = S3Store::open(&place(&endpoint, "bucket", ""), "key", "secret").unwrap();
        (server, store)
    }

    #[tokio::test]
    async fn a_lost_answer_is_not_a_conflict() {
        let (_server, store) = bucket().await;
        crate::sync::transport::lost_answers::a_lost_answer_is_not_a_conflict(store, true).await;
    }

    /// The bucket takes the PUT and closes the connection without an
    /// answer; `object_store` sends it again and is refused (412), the
    /// manifest being there already: ours, so written.
    #[tokio::test]
    async fn a_put_whose_answer_never_came_is_found_written() {
        use crate::sync::transport::lost_answers::manifest;
        let (server, store) = bucket().await;
        let shared = Shared::new(store);
        server.state.lock().unwrap().lose = Some("/manifest.json".into());
        shared.set_manifest(&manifest(1), None).await.unwrap();
        assert!(server.state.lock().unwrap().lose.is_none());
        server.state.lock().unwrap().lose = Some("/manifest.json".into());
        shared
            .set_manifest(&manifest(2), Some(&manifest(1)))
            .await
            .unwrap();
        assert!(server.state.lock().unwrap().lose.is_none());
        assert_eq!(shared.manifest().await.unwrap(), Some(manifest(2)));
        let puts = server.count("PUT /bucket/elti-sync/manifest.json");
        assert_eq!(puts, 4, "each write taken, then sent again");
    }
}
