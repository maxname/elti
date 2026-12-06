//! Sync through a Git repository on an SSH host of the vault: libgit2 talks
//! to `git-upload-pack` and `git-receive-pack` on a channel of Elti's own
//! connection, signed in with the vault's key. A second device reaches the
//! same bare repository by its path, so both ways of reaching it meet.

use super::*;
use sshterm_core::settings::SettingsStore;
use sshterm_core::sync::transport::{Storage, Writes};
use sshterm_core::sync::{Phase, SyncConfig, SyncEngine};
use sshterm_core::vault::Vault;

fn labels(vault: &Vault) -> Vec<String> {
    let mut labels: Vec<String> = vault.hosts().into_iter().map(|h| h.label).collect();
    labels.sort();
    labels
}

#[tokio::test(flavor = "multi_thread")]
async fn sync_goes_through_a_git_repository_on_a_host_over_ssh() {
    let Some(env) = Env::start().await else {
        return;
    };
    let repo = env.dir.join("sync.git");
    git2::Repository::init_bare(&repo).unwrap();
    let path = repo.display().to_string();

    let a = SyncEngine::new(SyncConfig {
        data_dir: env.dir.join("data"),
        keystore: Box::new(MemoryKeyStore::default()),
        vault: env.core.vault.clone(),
        settings: env.core.settings.clone(),
        default_name: "MacBook".into(),
        interaction: Some(env.interaction.clone()),
    });
    let over_ssh = Storage::Git {
        repo: path.clone(),
        host: Some(env.host),
        branch: String::new(),
    };
    let found = a.inspect(&over_ssh).await.unwrap();
    assert!(!found.in_use);
    assert_eq!(found.writes, Some(Writes::Checked));
    assert!(
        found
            .place
            .ends_with(&format!("@127.0.0.1:{path} (elti-sync)")),
        "{}",
        found.place
    );
    let words = a.start(over_ssh.clone(), "MacBook").await.unwrap();
    assert_eq!(a.status().phase, Phase::Idle, "{:?}", a.status().error);

    // The other device: its own vault, the repository by its path.
    let b_dir = env.dir.join("b");
    let b_vault = Arc::new(Vault::open(&b_dir, &MemoryKeyStore::default()).unwrap());
    let b = SyncEngine::new(SyncConfig {
        data_dir: b_dir.clone(),
        keystore: Box::new(MemoryKeyStore::default()),
        vault: b_vault.clone(),
        settings: Arc::new(SettingsStore::open(&b_dir)),
        default_name: "Pixel".into(),
        interaction: None,
    });
    b.join_with_phrase(
        Storage::Git {
            repo: path.clone(),
            host: None,
            branch: String::new(),
        },
        "Pixel",
        &words.join(" "),
    )
    .await
    .unwrap();
    assert_eq!(labels(&b_vault), ["local"]);
    b_vault
        .save_host(HostInput {
            id: None,
            label: "from-pixel".into(),
            address: "203.0.113.7".into(),
            port: 22,
            username: "deploy".into(),
            password: SecretChange::Keep,
            key_id: None,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
            journal: None,
        })
        .unwrap();
    assert_eq!(b.sync_now().await.phase, Phase::Idle);
    let status = a.sync_now().await;
    assert_eq!(status.phase, Phase::Idle, "{:?}", status.error);
    assert_eq!(labels(&env.core.vault), ["from-pixel", "local"]);

    // The commits are on the branch, made over SSH and by path.
    let server = git2::Repository::open_bare(&repo).unwrap();
    let head = server
        .find_reference("refs/heads/elti-sync")
        .unwrap()
        .peel_to_commit()
        .unwrap();
    let mut walk = server.revwalk().unwrap();
    walk.push(head.id()).unwrap();
    assert!(walk.count() >= 4);

    // A path on the host that is not a repository: what Git said there.
    let error = a
        .inspect(&Storage::Git {
            repo: env.dir.join("nothing.git").display().to_string(),
            host: Some(env.host),
            branch: String::new(),
        })
        .await
        .unwrap_err()
        .describe();
    assert_eq!(error.code, "syncGitFailed");
    assert!(error.args["reason"].contains("not"), "{:?}", error.args);
}
