use super::*;

use sshterm_core::sftp::editor::{CompareSource, EditAction, EditEvent, EditStatus};

async fn next(
    events: &mut mpsc::UnboundedReceiver<EditEvent>,
    want: impl Fn(&EditStatus) -> bool,
) -> EditEvent {
    timeout(WAIT, async {
        loop {
            let event = events.recv().await.expect("watch ended");
            if want(&event.status) {
                return event;
            }
            if let EditStatus::Failed { error } = event.status {
                panic!("{error}");
            }
        }
    })
    .await
    .expect("watch event")
}

fn fake_save(path: &Path, text: &str) {
    // Editors often save by renaming a sibling over the open name.
    let part = path.with_extension("editor-part");
    std::fs::write(&part, text).unwrap();
    std::fs::rename(part, path).unwrap();
}

#[tokio::test]
async fn working_copy_uploads_saves_and_resolves_remote_conflicts() {
    use std::os::unix::fs::PermissionsExt;

    let Some(env) = Env::start().await else {
        return;
    };
    let sftp = &env.core.sftp;
    let id = sftp.open(&env.core.ssh(), env.host).await.unwrap().id;
    let path = env.dir.join("settings.txt");
    std::fs::write(&path, "start").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
    let remote = path.to_string_lossy().into_owned();
    let watch = Id::new_v4();
    let (send, mut events) = mpsc::unbounded_channel();
    let mut local = PathBuf::new();
    sftp.edit_file(
        id,
        remote.clone(),
        watch,
        true,
        |working| {
            assert_eq!(std::fs::read_to_string(working).unwrap(), "start");
            local = working.to_owned();
            fake_save(working, "first");
            Ok(())
        },
        Arc::new(move |event| {
            let _ = send.send(event);
        }),
    )
    .await
    .unwrap();
    let saved = |state: &EditStatus| matches!(state, EditStatus::Watching { saved: true });
    let conflict = |state: &EditStatus| {
        matches!(
            state,
            EditStatus::Conflict {
                remote: Some(_),
                ..
            }
        )
    };
    next(&mut events, saved).await;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "first");
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o640
    );

    // Same size and timestamp as before: the watcher must look at content.
    let metadata = std::fs::metadata(&path).unwrap();
    std::fs::write(&path, "other").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(metadata.modified().unwrap())
        .unwrap();
    fake_save(&local, "mine");
    next(&mut events, conflict).await;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "other");

    // A second change while the conflict is open has to be reviewed too.
    std::fs::write(&path, "last on server").unwrap();
    sftp.edit_action(id, watch, EditAction::Replace).unwrap();
    next(&mut events, conflict).await;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "last on server");
    sftp.edit_action(id, watch, EditAction::KeepBoth).unwrap();
    let alternate = next(&mut events, saved).await.path;
    assert_ne!(alternate, remote);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "last on server");
    assert_eq!(std::fs::read_to_string(&alternate).unwrap(), "mine");
    assert_eq!(
        std::fs::metadata(&alternate).unwrap().permissions().mode() & 0o777,
        0o640
    );
    fake_save(&local, "continued");
    assert_eq!(next(&mut events, saved).await.path, alternate);
    assert_eq!(std::fs::read_to_string(&alternate).unwrap(), "continued");

    std::fs::write(&alternate, "authoritative").unwrap();
    fake_save(&local, "discarded");
    next(&mut events, conflict).await;
    sftp.edit_action(id, watch, EditAction::Reload).unwrap();
    next(&mut events, |state| {
        matches!(state, EditStatus::Watching { saved: false })
    })
    .await;
    assert_eq!(std::fs::read_to_string(&local).unwrap(), "authoritative");

    // An oversized save pauses; after correcting the working copy, Retry
    // opens a new channel and still checks the original remote version.
    std::fs::write(&local, vec![b'x'; 8 * 1024 * 1024 + 1]).unwrap();
    let failed = next(&mut events, |state| {
        matches!(state, EditStatus::Failed { .. })
    })
    .await;
    assert!(
        matches!(failed.status, EditStatus::Failed { error } if error.code == "fileEditTooLarge")
    );
    fake_save(&local, "short again");
    sftp.retry_edit(&env.core.ssh(), id, watch).await.unwrap();
    next(&mut events, saved).await;
    assert_eq!(std::fs::read_to_string(&alternate).unwrap(), "short again");

    std::fs::remove_file(&alternate).unwrap();
    fake_save(&local, "re-created");
    let removed = |state: &EditStatus| matches!(state, EditStatus::Conflict { remote: None, .. });
    next(&mut events, removed).await;
    sftp.edit_action(id, watch, EditAction::Reload).unwrap();
    next(&mut events, removed).await;
    assert_eq!(std::fs::read_to_string(&local).unwrap(), "re-created");
    sftp.edit_action(id, watch, EditAction::Replace).unwrap();
    next(&mut events, saved).await;
    assert_eq!(std::fs::read_to_string(&alternate).unwrap(), "re-created");

    sftp.close(id).await;
    assert!(timeout(WAIT, events.recv()).await.unwrap().is_none());
    assert!(!local.parent().unwrap().exists());
}

#[tokio::test]
async fn compares_across_sftp_sessions_and_local_files() {
    let Some(env) = Env::start().await else {
        return;
    };
    let sftp = &env.core.sftp;
    let left = sftp.open(&env.core.ssh(), env.host).await.unwrap().id;
    let right = sftp.open(&env.core.ssh(), env.host).await.unwrap().id;
    let a = env.dir.join("a.txt");
    let b = env.dir.join("b.txt");
    std::fs::write(&a, "left\n").unwrap();
    std::fs::write(&b, "right\n").unwrap();
    for other in [
        CompareSource::Local { path: b.clone() },
        CompareSource::Remote {
            id: right,
            path: b.to_string_lossy().into_owned(),
        },
    ] {
        let result = sftp
            .compare_files(
                left,
                &a.to_string_lossy(),
                other,
                None::<fn(&Path, &Path) -> sshterm_core::error::Result<()>>,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (result.left.as_str(), result.right.as_str()),
            ("left\n", "right\n")
        );
    }
    let mut staged = PathBuf::new();
    let external = sftp
        .compare_files(
            left,
            &a.to_string_lossy(),
            CompareSource::Local { path: b },
            Some(|a: &Path, b: &Path| {
                assert_eq!(std::fs::read(a).unwrap(), b"left\n");
                assert_eq!(std::fs::read(b).unwrap(), b"right\n");
                staged = a.to_owned();
                Ok(())
            }),
        )
        .await
        .unwrap();
    assert!(external.is_none());
    assert!(staged.exists());
    sftp.close(left).await;
    assert!(!staged.exists());
    sftp.close(right).await;
}
