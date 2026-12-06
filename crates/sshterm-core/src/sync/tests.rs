//! Sync between devices, each with its own vault, settings and key store,
//! through a folder that stands for a cloud drive.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::model::{HostInput, VaultData};
use crate::vault::keystore::MemoryKeyStore;
use crate::vault::lock::LockEvent;

struct Device {
    dir: PathBuf,
    engine: Arc<SyncEngine>,
    vault: Arc<Vault>,
    settings: Arc<SettingsStore>,
}

impl Drop for Device {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn scratch(what: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("elti-sync-{what}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn device(name: &str) -> Device {
    let dir = scratch("device");
    let vault = Arc::new(Vault::open(&dir, &MemoryKeyStore::default()).unwrap());
    let settings = Arc::new(SettingsStore::open(&dir));
    let engine = SyncEngine::new(SyncConfig {
        data_dir: dir.clone(),
        keystore: Box::new(MemoryKeyStore::default()),
        vault: vault.clone(),
        settings: settings.clone(),
        default_name: name.to_owned(),
        interaction: None,
    });
    engine
        .lookup_for
        .store(300, std::sync::atomic::Ordering::Relaxed);
    Device {
        dir,
        engine,
        vault,
        settings,
    }
}

struct Cloud(PathBuf);

impl Cloud {
    fn new() -> Self {
        Self(scratch("cloud"))
    }

    fn storage(&self) -> Storage {
        Storage::Folder {
            path: self.0.to_string_lossy().into_owned(),
        }
    }

    /// Every byte the storage holds.
    fn everything(&self) -> Vec<u8> {
        fn walk(dir: &Path, out: &mut Vec<u8>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, out);
                } else {
                    out.extend(std::fs::read(path).unwrap());
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.0, &mut out);
        out
    }
}

impl Drop for Cloud {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn host(label: &str, port: u16) -> HostInput {
    serde_json::from_value(json!({
        "label": label,
        "address": "203.0.113.10",
        "port": port,
        "username": "deploy",
        "password": { "action": "set", "value": "hunter2-secret" },
    }))
    .unwrap()
}

fn edit(vault: &Vault, id: Uuid, change: impl FnOnce(&mut serde_json::Value)) {
    let h = vault.host(id).unwrap();
    let mut input = json!({
        "id": id,
        "label": h.label,
        "address": h.address,
        "port": h.port,
        "username": h.username,
        "groupId": h.group_id,
        "tags": h.tags,
    });
    change(&mut input);
    vault
        .save_host(serde_json::from_value(input).unwrap())
        .unwrap();
}

fn labels(vault: &Vault) -> Vec<String> {
    let mut labels: Vec<String> = vault.hosts().into_iter().map(|h| h.label).collect();
    labels.sort();
    labels
}

async fn synced(d: &Device) -> SyncStatus {
    let status = d.engine.sync_now().await;
    assert_eq!(status.phase, Phase::Idle, "{:?}", status.error);
    status
}

/// A wall clock that has moved on: the next write is later.
async fn tick() {
    tokio::time::sleep(Duration::from_millis(5)).await;
}

async fn started(a: &Device, cloud: &Cloud) -> Vec<String> {
    let words = a.engine.start(cloud.storage(), "MacBook").await.unwrap();
    assert_eq!(words.len(), 24);
    words
}

#[tokio::test]
async fn two_devices_merge_without_loss_and_journal_what_met() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let web = a.vault.save_host(host("web-01", 22)).unwrap().id;
    b.vault.save_host(host("db-01", 5432)).unwrap();
    let words = started(&a, &cloud).await;

    // B joins with the phrase: its own host stays, A's comes in.
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    assert_eq!(labels(&b.vault), ["db-01", "web-01"]);
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["db-01", "web-01"]);
    // The password came too, sealed all the way.
    let on_b = b.vault.hosts().into_iter().find(|h| h.id == web).unwrap();
    assert_eq!(on_b.password.as_deref(), Some("hunter2-secret"));

    // Both edit the same host before hearing of each other.
    edit(&a.vault, web, |h| h["port"] = json!(2222));
    tick().await;
    edit(&b.vault, web, |h| {
        h["port"] = json!(2200);
        h["tags"] = json!(["prod"]);
    });
    synced(&a).await;
    synced(&b).await;
    let status_a = synced(&a).await;
    for d in [&a, &b] {
        let h = d.vault.host(web).unwrap();
        assert_eq!(h.port, 2200, "the later edit wins");
        assert_eq!(h.tags, ["prod"], "a field edited on one side only is kept");
    }
    // The losing value is in the journal, on both devices.
    for status in [status_a, b.engine.status()] {
        let conflict = status
            .conflicts
            .iter()
            .find(|c| c.field == "port")
            .unwrap_or_else(|| panic!("a conflict on the port in {:#?}", status.conflicts));
        assert_eq!(conflict.kept.as_deref(), Some("2200"));
        assert_eq!(conflict.lost.as_deref(), Some("2222"));
        assert_eq!(conflict.kept_by.as_deref(), Some("Pixel"));
        assert_eq!(conflict.lost_by.as_deref(), Some("MacBook"));
        assert_eq!(conflict.label.as_deref(), Some("web-01"));
        assert_eq!(conflict.kind, "host");
    }

    // A deletion reaches the other device and stays deleted.
    a.vault.delete_host(web).unwrap();
    synced(&a).await;
    synced(&b).await;
    assert_eq!(labels(&b.vault), ["db-01"]);
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["db-01"]);

    // The storage never saw a name, an address or a password.
    let stored = cloud.everything();
    for secret in ["web-01", "db-01", "203.0.113", "hunter2", "deploy"] {
        assert!(
            !stored.windows(secret.len()).any(|w| w == secret.as_bytes()),
            "{secret} is in the storage"
        );
    }
    // Both devices are listed on each.
    let devices = a.engine.status().devices;
    assert_eq!(devices.len(), 2);
    assert!(devices[0].this_device);
    assert_eq!(devices[1].name, "Pixel");
    assert!(devices[1].last_sync_at.is_some());
}

#[tokio::test]
async fn a_deletion_meeting_an_edit_wins_and_is_journalled_with_the_name() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let web = a.vault.save_host(host("web-01", 22)).unwrap().id;
    let words = started(&a, &cloud).await;
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    a.vault.delete_host(web).unwrap();
    tick().await;
    edit(&b.vault, web, |h| h["port"] = json!(2022));
    synced(&a).await;
    let status = synced(&b).await;
    assert!(b.vault.host(web).is_none(), "the deletion wins");
    let conflict = status
        .conflicts
        .iter()
        .find(|c| c.field == model::DELETED)
        .expect("the deletion is in the journal");
    assert_eq!(conflict.edited.as_deref(), Some("port"));
    assert_eq!(conflict.label.as_deref(), Some("web-01"));
    assert_eq!(conflict.kept, None);
    assert!(
        b.engine
            .clear_conflicts()
            .await
            .unwrap()
            .conflicts
            .is_empty()
    );
    // Cleared on every device.
    assert!(synced(&a).await.conflicts.is_empty());
}

#[tokio::test]
async fn settings_that_are_the_same_everywhere_sync_and_the_rest_stays() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let words = started(&a, &cloud).await;
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    let mut s = a.settings.get();
    s.terminal.font_size = 17;
    s.general.appearance = crate::settings::Appearance::Light;
    s.vault.idle_minutes = 3;
    a.settings.set(s).unwrap();
    synced(&a).await;
    synced(&b).await;
    let there = b.settings.get();
    assert_eq!(there.terminal.font_size, 17);
    assert_eq!(
        there.general.appearance,
        crate::settings::Appearance::System
    );
    assert_eq!(there.vault.idle_minutes, 15);
}

#[tokio::test]
async fn a_device_is_added_by_its_code_once_the_other_says_yes() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    a.vault.save_host(host("web-01", 22)).unwrap();
    started(&a, &cloud).await;

    let start = b
        .engine
        .pair_begin(cloud.storage(), "Pixel 9")
        .await
        .unwrap();
    assert!(!start.qr.is_empty() && start.qr.len() == start.qr[0].len());
    assert!(start.expires_at > now_ms());
    let waiting = {
        let engine = b.engine.clone();
        tokio::spawn(async move { engine.pair_wait().await })
    };
    // A typo in the secret part of the code: the request is found, not opened.
    let mut wrong = start.code.clone();
    let last = wrong.pop().unwrap();
    wrong.push(if last == 'A' { 'B' } else { 'A' });
    assert_eq!(
        a.engine
            .pair_lookup(&wrong)
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncCodeWrong"
    );
    let ask = a
        .engine
        .pair_lookup(&start.code.to_lowercase())
        .await
        .unwrap();
    assert_eq!(ask.name, "Pixel 9");
    assert_eq!(ask.platform, std::env::consts::OS);
    a.engine.pair_approve().await.unwrap();
    waiting.await.unwrap().unwrap();

    let status = b.engine.status();
    assert_eq!(status.phase, Phase::Idle, "{:?}", status.error);
    assert_eq!(status.device_name, "Pixel 9");
    assert_eq!(labels(&b.vault), ["web-01"]);
    // The request and the answer are gone from the storage.
    assert!(
        std::fs::read_dir(cloud.0.join(transport::FOLDER_NAME).join("pair"))
            .unwrap()
            .next()
            .is_none()
    );
    synced(&a).await;
    assert_eq!(a.engine.status().devices.len(), 2);
    // Approving again with nothing looked up does nothing.
    assert!(matches!(
        a.engine.pair_approve().await,
        Err(Error::Cancelled)
    ));
}

#[tokio::test]
async fn adding_a_device_can_be_cancelled_and_a_code_runs_out() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    started(&a, &cloud).await;

    let start = b.engine.pair_begin(cloud.storage(), "Pixel").await.unwrap();
    let waiting = {
        let engine = b.engine.clone();
        tokio::spawn(async move { engine.pair_wait().await })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    b.engine.pair_cancel().await;
    assert!(matches!(waiting.await.unwrap(), Err(Error::Cancelled)));
    // Its request went with it: the other device does not find it.
    assert_eq!(
        a.engine
            .pair_lookup(&start.code)
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncRequestMissing"
    );
    assert_eq!(b.engine.status().phase, Phase::Off);

    b.engine.pair_begin(cloud.storage(), "Pixel").await.unwrap();
    lock(&b.engine.joining).as_mut().unwrap().expires_at = now_ms() - 1;
    assert_eq!(
        b.engine.pair_wait().await.unwrap_err().describe().code,
        "syncCodeExpired"
    );
    // A code typed wrong is said so before anything is looked for.
    assert_eq!(
        a.engine
            .pair_lookup("not a code")
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncCodeInvalid"
    );
    // A storage with no sync in it has nothing to join.
    let empty = Cloud::new();
    assert_eq!(
        b.engine
            .pair_begin(empty.storage(), "Pixel")
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncStorageEmpty"
    );
}

#[tokio::test]
async fn the_recovery_phrase_is_the_only_way_back_and_can_be_replaced() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    a.vault.save_host(host("web-01", 22)).unwrap();
    let words = started(&a, &cloud).await;

    let b = device("Pixel");
    // Another sync's phrase, and one mistyped.
    let other: Vec<&str> = keys::phrase(&[9; 32]);
    assert_eq!(
        b.engine
            .join_with_phrase(cloud.storage(), "Pixel", &other.join(" "))
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncWrongPhrase"
    );
    assert_eq!(
        b.engine
            .join_with_phrase(cloud.storage(), "Pixel", "one two three")
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncPhraseLength"
    );
    assert_eq!(
        b.engine
            .join_with_phrase(cloud.storage(), " ", &words.join(" "))
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncNameRequired"
    );
    // Starting a second sync where there is one is refused.
    assert_eq!(
        b.engine
            .start(cloud.storage(), "Pixel")
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncStorageInUse"
    );
    assert!(b.engine.inspect(&cloud.storage()).await.unwrap().in_use);

    // A new phrase: the old one no longer opens anything.
    let fresh = a.engine.new_recovery_phrase().await.unwrap();
    assert_ne!(fresh, words);
    assert_eq!(
        b.engine
            .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncWrongPhrase"
    );
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &fresh.join(" "))
        .await
        .unwrap();
    assert_eq!(labels(&b.vault), ["web-01"]);
}

#[tokio::test]
async fn a_removed_device_gets_no_new_key_and_the_rest_carry_on() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let c = device("Old laptop");
    a.vault.save_host(host("web-01", 22)).unwrap();
    let words = started(&a, &cloud).await;
    for (d, name) in [(&b, "Pixel"), (&c, "Old laptop")] {
        d.engine
            .join_with_phrase(cloud.storage(), name, &words.join(" "))
            .await
            .unwrap();
    }
    synced(&a).await;
    let lost = c.engine.status().device;
    let manifest_before =
        std::fs::read(cloud.0.join(transport::FOLDER_NAME).join("manifest.json")).unwrap();

    let status = a.engine.remove_device(lost).await.unwrap();
    assert_eq!(status.phase, Phase::Idle, "{:?}", status.error);
    assert!(status.devices.iter().all(|d| d.id != lost));
    let manifest_after =
        std::fs::read(cloud.0.join(transport::FOLDER_NAME).join("manifest.json")).unwrap();
    let (before, after): (Manifest, Manifest) = (
        serde_json::from_slice(&manifest_before).unwrap(),
        serde_json::from_slice(&manifest_after).unwrap(),
    );
    assert_eq!(after.epoch, before.epoch + 1);
    assert_ne!(after.key_id, before.key_id);

    // The removed device is told, and keeps what it had.
    let gone = c.engine.sync_now().await;
    assert_eq!(gone.phase, Phase::Removed);
    assert_eq!(labels(&c.vault), ["web-01"]);
    // What it writes now reaches no one.
    c.vault.save_host(host("evil", 22)).unwrap();
    c.engine.sync_now().await;

    // B takes the new key from its envelope and syncs on.
    b.vault.save_host(host("db-01", 5432)).unwrap();
    synced(&b).await;
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["db-01", "web-01"]);
    // The recovery phrase opens the new key too.
    let d = device("New phone");
    d.engine
        .join_with_phrase(cloud.storage(), "New phone", &words.join(" "))
        .await
        .unwrap();
    assert_eq!(labels(&d.vault), ["db-01", "web-01"]);
    // A device cannot remove itself that way.
    let me = a.engine.status().device;
    assert_eq!(
        a.engine
            .remove_device(me)
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncRemoveSelf"
    );
    // Turning off on the removed device cleans it up.
    assert_eq!(c.engine.turn_off().await.unwrap().phase, Phase::Off);
}

#[tokio::test]
async fn a_locked_vault_waits_and_an_erased_one_stops_sync_here_only() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    a.vault.save_host(host("web-01", 22)).unwrap();
    let words = started(&a, &cloud).await;
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();

    b.vault.lock(LockEvent::Manual).unwrap();
    assert_eq!(b.engine.sync_now().await.phase, Phase::Locked);
    b.vault.unlock(LockEvent::Manual).unwrap();
    synced(&b).await;

    b.vault.erase().unwrap();
    b.engine.vault_erased();
    assert_eq!(b.engine.status().phase, Phase::Off);
    synced(&a).await;
    assert_eq!(
        labels(&a.vault),
        ["web-01"],
        "erasing elsewhere deletes nothing here"
    );
}

#[tokio::test]
async fn turning_off_tells_the_others_and_forgets_the_keys() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let words = started(&a, &cloud).await;
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    synced(&a).await;
    assert_eq!(a.engine.status().devices.len(), 2);
    let off = b.engine.turn_off().await.unwrap();
    assert_eq!(off.phase, Phase::Off);
    assert!(off.storage.is_none());
    assert!(!b.dir.join(LOCAL_FILE).exists());
    assert!(b.engine.keystore.load().unwrap().is_none());
    assert_eq!(synced(&a).await.devices.len(), 1);
    // Turned off, sync does nothing; things that need it on say it is off.
    assert_eq!(b.engine.sync_now().await.phase, Phase::Off);
    assert_eq!(
        b.engine
            .pair_lookup(&PairingCode::generate().text())
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncOff"
    );
}

#[tokio::test]
async fn a_storage_that_goes_away_or_holds_junk_is_survived() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let words = started(&a, &cloud).await;
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    // Junk beside the snapshots, and a snapshot cut short.
    let devices = cloud.0.join(transport::FOLDER_NAME).join("devices");
    std::fs::write(
        devices.join(format!("{}.snap", Uuid::new_v4())),
        b"ELTISNAP\0\0\0\x09{",
    )
    .unwrap();
    std::fs::write(devices.join("notes.txt"), b"hello").unwrap();
    synced(&a).await;

    // The cloud drive unmounted: sync fails, says why, and comes back.
    let away = cloud.0.with_extension("away");
    std::fs::rename(&cloud.0, &away).unwrap();
    let failed = a.engine.sync_now().await;
    assert_eq!(failed.phase, Phase::Failed);
    assert_eq!(failed.error.unwrap().code, "syncFolderMissing");
    std::fs::rename(&away, &cloud.0).unwrap();
    synced(&a).await;

    // Very long values travel whole.
    let long = "x".repeat(100_000);
    let id = a.vault.save_host(host(&long, 22)).unwrap().id;
    synced(&a).await;
    synced(&b).await;
    assert_eq!(b.vault.host(id).unwrap().label.len(), 100_000);
}

#[tokio::test]
async fn the_status_names_the_folder_and_the_device() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let off = a.engine.status();
    assert_eq!(off.phase, Phase::Off);
    assert_eq!(off.device_name, "MacBook");
    assert!(!a.engine.inspect(&cloud.storage()).await.unwrap().in_use);
    started(&a, &cloud).await;
    let on = a.engine.status();
    assert_eq!(
        on.place.as_deref(),
        Some(cloud.0.join(transport::FOLDER_NAME).to_str().unwrap())
    );
    assert_eq!(
        a.engine
            .rename_device("  Work Mac ")
            .await
            .unwrap()
            .device_name,
        "Work Mac"
    );
    assert_eq!(
        a.engine
            .rename_device("")
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncNameRequired"
    );
    // Starting again while on is refused.
    assert_eq!(
        a.engine
            .start(cloud.storage(), "x")
            .await
            .unwrap_err()
            .describe()
            .code,
        "syncAlreadyOn"
    );
    // A new engine on the same directory reads the setup back.
    let again = SyncEngine::new(SyncConfig {
        data_dir: a.dir.clone(),
        keystore: Box::new(MemoryKeyStore::default()),
        vault: a.vault.clone(),
        settings: a.settings.clone(),
        default_name: "ignored".into(),
        interaction: None,
    });
    assert_eq!(again.status().device_name, "Work Mac");
    assert_eq!(again.status().device, on.device);
    let _ = VaultData::default();
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap().flatten() {
        std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
    }
}

#[tokio::test]
async fn a_removed_device_that_still_has_the_key_is_rotated_out_again() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let c = device("Old laptop");
    a.vault.save_host(host("web-01", 22)).unwrap();
    let words = started(&a, &cloud).await;
    for (d, name) in [(&b, "Pixel"), (&c, "Old laptop")] {
        d.engine
            .join_with_phrase(cloud.storage(), name, &words.join(" "))
            .await
            .unwrap();
    }
    synced(&a).await;
    let root = cloud.0.join(transport::FOLDER_NAME);
    let manifest_path = root.join("manifest.json");
    let stale = std::fs::read(&manifest_path).unwrap();
    let old: Manifest = serde_json::from_slice(&stale).unwrap();
    let saved = scratch("old-keys");
    copy_dir(&root.join("keys").join(&old.key_id), &saved);

    let lost = c.engine.status().device;
    a.engine.remove_device(lost).await.unwrap();
    // Another device's rotation, made on a replica that had not seen the
    // removal, lands last: the manifest names a key the removed one has.
    std::fs::write(&manifest_path, &stale).unwrap();
    copy_dir(&saved, &root.join("keys").join(&old.key_id));
    let _ = std::fs::remove_dir_all(&saved);

    synced(&a).await;
    let now: Manifest = serde_json::from_slice(&std::fs::read(&manifest_path).unwrap()).unwrap();
    assert_ne!(now.key_id, old.key_id, "the leaked key was replaced");
    assert!(now.epoch > old.epoch);
    assert!(
        !root
            .join("keys")
            .join(&now.key_id)
            .join(format!("{lost}.env"))
            .exists(),
        "no envelope for the removed device"
    );
    assert_eq!(c.engine.sync_now().await.phase, Phase::Removed);
    b.vault.save_host(host("db-01", 5432)).unwrap();
    synced(&b).await;
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["db-01", "web-01"]);
}

#[tokio::test]
async fn a_snapshot_in_another_devices_place_is_skipped() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let c = device("Pixel");
    a.vault.save_host(host("web-01", 22)).unwrap();
    let words = started(&a, &cloud).await;
    c.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    c.vault.save_host(host("from-pixel", 22)).unwrap();
    synced(&c).await;
    let devices = cloud.0.join(transport::FOLDER_NAME).join("devices");
    let own = devices.join(format!("{}.snap", c.engine.status().device));
    // The same snapshot, moved to the place of a device that never was.
    std::fs::rename(&own, devices.join(format!("{}.snap", Uuid::new_v4()))).unwrap();
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["web-01"]);
}

/// Whether the device still keeps the record, deleted or not.
fn keeps(d: &Device, id: Uuid) -> bool {
    d.engine
        .read_local()
        .unwrap()
        .replica
        .objects
        .contains_key(&id)
}

#[tokio::test]
async fn a_deletion_is_forgotten_once_every_device_has_seen_it() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let c = device("Old laptop");
    let web = a.vault.save_host(host("web-01", 22)).unwrap().id;
    a.vault.save_host(host("db-01", 5432)).unwrap();
    let words = started(&a, &cloud).await;
    for (d, name) in [(&b, "Pixel"), (&c, "Old laptop")] {
        d.engine
            .join_with_phrase(cloud.storage(), name, &words.join(" "))
            .await
            .unwrap();
    }
    for d in [&a, &b, &c] {
        synced(d).await;
    }

    a.vault.delete_host(web).unwrap();
    synced(&a).await;
    synced(&b).await;
    synced(&a).await;
    // C has not seen the deletion: the others keep the tombstone, which
    // keeps C's copy of the host from coming back.
    assert!(keeps(&a, web) && keeps(&b, web));
    synced(&c).await;
    assert_eq!(labels(&c.vault), ["db-01"]);
    // A reads that C has it now: forgotten. B's older snapshot still has
    // the tombstone; taken in and forgotten again, it changes nothing.
    synced(&a).await;
    assert!(!keeps(&a, web));
    synced(&b).await;
    synced(&c).await;
    synced(&a).await;
    for d in [&a, &b, &c] {
        assert!(!keeps(d, web), "{} keeps it", d.engine.status().device_name);
        assert_eq!(labels(&d.vault), ["db-01"]);
    }
    // A new device never hears of it.
    let d = device("New phone");
    d.engine
        .join_with_phrase(cloud.storage(), "New phone", &words.join(" "))
        .await
        .unwrap();
    assert!(!keeps(&d, web));
    assert_eq!(labels(&d.vault), ["db-01"]);
}

#[tokio::test]
async fn a_device_never_heard_from_keeps_deletions_and_a_removed_one_does_not() {
    let cloud = Cloud::new();
    let a = device("MacBook");
    let b = device("Pixel");
    let web = a.vault.save_host(host("web-01", 22)).unwrap().id;
    let words = started(&a, &cloud).await;
    b.engine
        .join_with_phrase(cloud.storage(), "Pixel", &words.join(" "))
        .await
        .unwrap();
    // B's snapshot is there, A has not read it yet: A cannot know what B
    // has seen, so it keeps the tombstone.
    a.vault.delete_host(web).unwrap();
    synced(&a).await;
    assert!(keeps(&a, web));
    synced(&b).await;
    synced(&a).await;
    assert!(!keeps(&a, web));

    // A removed device that never saw a deletion does not hold it up.
    let c = device("Old laptop");
    c.engine
        .join_with_phrase(cloud.storage(), "Old laptop", &words.join(" "))
        .await
        .unwrap();
    synced(&a).await;
    let db = a.vault.save_host(host("db-01", 5432)).unwrap().id;
    synced(&a).await;
    synced(&b).await;
    synced(&c).await;
    a.engine
        .remove_device(c.engine.status().device)
        .await
        .unwrap();
    a.vault.delete_host(db).unwrap();
    synced(&a).await;
    synced(&b).await;
    synced(&a).await;
    assert!(!keeps(&a, db));
    assert!(labels(&a.vault).is_empty());
}

/// Sync through `storage` from start to removal: a device starts it, two
/// join, they merge both ways, one is removed (the manifest written over
/// the one read), and one turns off. Whatever the storage, the same must
/// hold; `writes` is what it should promise.
pub(super) async fn round_trip(storage: Storage, writes: Option<Writes>) {
    let a = device("MacBook");
    let b = device("Pixel");
    let c = device("Old laptop");
    a.vault.save_host(host("web-01", 22)).unwrap();
    b.vault.save_host(host("db-01", 5432)).unwrap();

    let found = a.engine.inspect(&storage).await.unwrap();
    assert!(!found.in_use);
    assert_eq!(found.writes, writes);
    let words = a.engine.start(storage.clone(), "MacBook").await.unwrap();
    let on = a.engine.status();
    assert_eq!(on.writes, writes);
    // The password is in the vault, never in sync.json or the status.
    if let Some(secret) = storage.secret() {
        let setup = std::fs::read_to_string(a.dir.join(SETUP_FILE)).unwrap();
        assert!(!setup.contains(secret), "{setup}");
        assert!(!serde_json::to_string(&on).unwrap().contains(secret));
        assert_eq!(
            a.vault
                .sync_read(|d| d.sync_secret.clone())
                .unwrap()
                .as_deref(),
            Some(secret)
        );
    }
    assert!(b.engine.inspect(&storage).await.unwrap().in_use);
    for (d, name) in [(&b, "Pixel"), (&c, "Old laptop")] {
        d.engine
            .join_with_phrase(storage.clone(), name, &words.join(" "))
            .await
            .unwrap();
    }
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["db-01", "web-01"]);
    assert_eq!(labels(&b.vault), ["db-01", "web-01"]);

    // Changes go both ways, from the storage written down without its
    // secret: the vault's is used.
    let web = a
        .vault
        .hosts()
        .into_iter()
        .find(|h| h.label == "web-01")
        .unwrap()
        .id;
    edit(&b.vault, web, |h| h["port"] = json!(2222));
    synced(&b).await;
    synced(&a).await;
    assert_eq!(a.vault.host(web).unwrap().port, 2222);

    // A removal moves the sync to a new key over the manifest read.
    let lost = c.engine.status().device;
    let status = a.engine.remove_device(lost).await.unwrap();
    assert_eq!(status.phase, Phase::Idle, "{:?}", status.error);
    assert_eq!(c.engine.sync_now().await.phase, Phase::Removed);
    b.vault.save_host(host("cache-01", 6379)).unwrap();
    synced(&b).await;
    synced(&a).await;
    assert_eq!(labels(&a.vault), ["cache-01", "db-01", "web-01"]);

    // Turned off: the storage's secret goes with the rest.
    b.engine.turn_off().await.unwrap();
    assert_eq!(b.vault.sync_read(|d| d.sync_secret.clone()).unwrap(), None);
    synced(&a).await;
}

#[tokio::test]
async fn sync_goes_through_a_git_repository() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("sync.git");
    git2::Repository::init_bare(&repo).unwrap();
    round_trip(
        Storage::Git {
            repo: format!("file://{}", repo.display()),
            host: None,
            branch: String::new(),
        },
        Some(Writes::Checked),
    )
    .await;
}

#[tokio::test]
async fn sync_goes_through_a_webdav_server_that_checks_versions() {
    let dav = webdav::test_server::start(true, 0).await;
    round_trip(
        Storage::WebDav {
            url: dav.url(),
            username: "elti".into(),
            password: Some("webdav-pw".into()),
        },
        Some(Writes::Checked),
    )
    .await;
}

#[tokio::test]
async fn sync_goes_through_a_webdav_server_that_does_not_and_says_so() {
    let dav = webdav::test_server::start(false, 0).await;
    round_trip(
        Storage::WebDav {
            url: dav.url(),
            username: "elti".into(),
            password: Some("webdav-pw".into()),
        },
        Some(Writes::Unchecked),
    )
    .await;
}

/// The manifest's write is taken by the server, and the connection closed
/// without an answer; after it, `busy` answers of 503, so that every retry
/// fails though the write landed.
fn lose_next_manifest_answer(dav: &webdav::test_server::Dav, busy: u32) {
    let mut state = dav.state.lock().unwrap();
    state.lose = Some("/manifest.json".into());
    state.busy_after_lost = busy;
}

/// Setting up and removing a device, each with the manifest's answer lost
/// on the way: neither fails, and the key the manifest names still opens
/// on every device left. (Taken as a conflict, the removal used to drop
/// that key's envelopes, which stopped sync on every device.) Then busy:
/// none (the retry is refused, 412); 4, every retry of the write failing;
/// 9, the read after it failing as well, so that the engine reads again.
#[tokio::test]
async fn a_lost_answer_to_the_manifests_write_neither_fails_nor_stops_the_sync() {
    for busy in [0, 4, 9] {
        let dav = webdav::test_server::start(true, 0).await;
        let storage = Storage::WebDav {
            url: dav.url(),
            username: "elti".into(),
            password: Some("webdav-pw".into()),
        };
        let a = device("MacBook");
        let b = device("Pixel");
        let c = device("Old laptop");
        a.vault.save_host(host("web-01", 22)).unwrap();

        lose_next_manifest_answer(&dav, busy);
        let words = a.engine.start(storage.clone(), "MacBook").await.unwrap();
        assert!(
            dav.state.lock().unwrap().lose.is_none(),
            "the answer was lost"
        );
        for (d, name) in [(&b, "Pixel"), (&c, "Old laptop")] {
            d.engine
                .join_with_phrase(storage.clone(), name, &words.join(" "))
                .await
                .unwrap();
        }
        synced(&a).await;

        lose_next_manifest_answer(&dav, busy);
        let status = a
            .engine
            .remove_device(c.engine.status().device)
            .await
            .unwrap();
        assert_eq!(status.phase, Phase::Idle, "{:?}", status.error);
        assert!(
            dav.state.lock().unwrap().lose.is_none(),
            "the answer was lost"
        );

        // The new key opens on the devices left, from its envelopes.
        b.vault.save_host(host("cache-01", 6379)).unwrap();
        synced(&b).await;
        synced(&a).await;
        assert_eq!(labels(&a.vault), ["cache-01", "web-01"]);
        assert_eq!(c.engine.sync_now().await.phase, Phase::Removed);
    }
}

#[tokio::test]
async fn a_storage_that_needs_a_password_and_has_none_says_so() {
    let dav = webdav::test_server::start(true, 0).await;
    let a = device("MacBook");
    let error = a
        .engine
        .inspect(&Storage::WebDav {
            url: dav.url(),
            username: "elti".into(),
            password: None,
        })
        .await
        .unwrap_err()
        .describe();
    assert_eq!(error.code, "syncSecretMissing");
}
