//! Sync through real servers, where the environment names them. CI starts
//! `rclone serve webdav` and MinIO beside the tests and sets
//! `ELTI_REQUIRE_SYNC_SERVERS`, which makes a server that is not named a
//! failure rather than a skip. Each run works in a folder of its own.
//!
//! - `ELTI_TEST_WEBDAV_URL`, `_USER`, `_PASSWORD`; `ELTI_TEST_WEBDAV_WRITES`
//!   says what the server promises (`checked` or `unchecked`: rclone's
//!   WebDAV does not check `If-Match`).
//! - `ELTI_TEST_S3_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY`, `_SECRET_KEY`.

use uuid::Uuid;

use super::s3::{S3Place, S3Store};
use super::tests::round_trip;
use super::transport::lost_answers::a_lost_answer_is_not_a_conflict;
use super::transport::{BlobStore, Over, Storage, Writes, Written};
use super::webdav::WebDavStore;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

/// The settings named, or `None` (a skip, said) when they are not there.
fn server(names: &[&str]) -> Option<Vec<String>> {
    let found: Vec<Option<String>> = names.iter().map(|n| env(n)).collect();
    if found.iter().all(Option::is_some) {
        return Some(found.into_iter().flatten().collect());
    }
    if env("ELTI_REQUIRE_SYNC_SERVERS").as_deref() == Some("1") {
        panic!("ELTI_REQUIRE_SYNC_SERVERS is set, but {names:?} are not all set");
    }
    eprintln!("skipped: set {names:?} to run against a real server");
    None
}

fn run() -> String {
    format!("run-{}", Uuid::new_v4().simple())
}

/// What every store must do, whatever the server.
async fn store_basics(store: &dyn BlobStore) {
    assert!(store.list("devices").await.unwrap().is_empty());
    assert_eq!(store.get("devices/a.snap").await.unwrap(), None);
    store.put("devices/a.snap", b"one".to_vec()).await.unwrap();
    store.put("devices/b.snap", vec![7; 300_000]).await.unwrap();
    store.put("devices/a.snap", b"two".to_vec()).await.unwrap();
    assert_eq!(store.get("devices/a.snap").await.unwrap().unwrap(), b"two");
    assert_eq!(
        store.get("devices/b.snap").await.unwrap().unwrap().len(),
        300_000
    );
    assert_eq!(
        store.list("devices").await.unwrap(),
        vec!["a.snap", "b.snap"]
    );
    assert_eq!(
        store
            .put_if("keys/k/r.env", b"e".to_vec(), Over::Nothing)
            .await
            .unwrap(),
        Written::Done
    );
    store.delete("devices/a.snap").await.unwrap();
    store.delete("devices/a.snap").await.unwrap();
    assert_eq!(store.list("devices").await.unwrap(), vec!["b.snap"]);
}

#[tokio::test]
async fn sync_goes_through_a_real_webdav_server() {
    let Some(found) = server(&[
        "ELTI_TEST_WEBDAV_URL",
        "ELTI_TEST_WEBDAV_USER",
        "ELTI_TEST_WEBDAV_PASSWORD",
    ]) else {
        return;
    };
    let writes = match env("ELTI_TEST_WEBDAV_WRITES").as_deref() {
        Some("checked") => Writes::Checked,
        _ => Writes::Unchecked,
    };
    let base = found[0].trim_end_matches('/');
    let store = WebDavStore::open(&format!("{base}/{}", run()), &found[1], &found[2]).unwrap();
    store_basics(&store).await;
    assert_eq!(store.writes().await.unwrap(), Some(writes));
    // A write whose answer is lost, sent again: refused where the server
    // checks versions, written again where it does not; ours either way.
    a_lost_answer_is_not_a_conflict(
        WebDavStore::open(&format!("{base}/{}", run()), &found[1], &found[2]).unwrap(),
        writes == Writes::Checked,
    )
    .await;
    let wrong = WebDavStore::open(&format!("{base}/{}", run()), &found[1], "not it").unwrap();
    assert_eq!(
        wrong.list("devices").await.unwrap_err().describe().code,
        "syncWebdavDenied"
    );

    round_trip(
        Storage::WebDav {
            url: format!("{base}/{}", run()),
            username: found[1].clone(),
            password: Some(found[2].clone()),
        },
        Some(writes),
    )
    .await;
}

#[tokio::test]
async fn sync_goes_through_a_real_s3_bucket() {
    let Some(found) = server(&[
        "ELTI_TEST_S3_ENDPOINT",
        "ELTI_TEST_S3_BUCKET",
        "ELTI_TEST_S3_ACCESS_KEY",
        "ELTI_TEST_S3_SECRET_KEY",
    ]) else {
        return;
    };
    let prefix = run();
    let place = S3Place {
        endpoint: &found[0],
        region: "",
        bucket: &found[1],
        prefix: &prefix,
    };
    let store = S3Store::open(&place, &found[2], &found[3]).unwrap();
    store_basics(&store).await;
    // MinIO, like Amazon S3, checks `If-Match` and `If-None-Match`.
    assert_eq!(store.writes().await.unwrap(), Some(Writes::Checked));
    let lost = run();
    a_lost_answer_is_not_a_conflict(
        S3Store::open(
            &S3Place {
                prefix: &lost,
                ..place
            },
            &found[2],
            &found[3],
        )
        .unwrap(),
        true,
    )
    .await;
    let wrong = S3Store::open(&place, &found[2], "not it").unwrap();
    assert_eq!(
        wrong.list("devices").await.unwrap_err().describe().code,
        "syncS3Denied"
    );

    round_trip(
        Storage::S3 {
            endpoint: found[0].clone(),
            region: String::new(),
            bucket: found[1].clone(),
            prefix: run(),
            access_key: found[2].clone(),
            secret_key: Some(found[3].clone()),
        },
        Some(Writes::Checked),
    )
    .await;
}
