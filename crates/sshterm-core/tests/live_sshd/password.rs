//! A password and the server's questions (keyboard-interactive), checked by
//! a real OpenSSH server.
//!
//! An sshd running as the current user cannot check a password: the
//! passwords are in /etc/shadow, which only root reads, and PAM needs root
//! too. These tests start sshd as root (`sudo -n`), for an account made for
//! them whose name and password come from `ELTI_TEST_PASSWORD_USER` and
//! `ELTI_TEST_PASSWORD` (CI makes one). The password is checked against the
//! shadow file with `UsePAM no`; the server's questions come from PAM's own
//! password module (`UsePAM yes`, the system's sshd stack). Without the
//! account the tests are skipped with a message, or fail when
//! `ELTI_REQUIRE_PASSWORD_SSHD` is set (CI sets it). The rounds PAM cannot be
//! made to send (empty ones, several questions, a key first) are covered
//! against a scripted server in `ssh/auth_server_tests.rs`.

use super::*;

/// The account made for these tests.
struct Account {
    user: String,
    password: String,
}

fn account() -> Option<Account> {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    if let (Some(user), Some(password)) =
        (var("ELTI_TEST_PASSWORD_USER"), var("ELTI_TEST_PASSWORD"))
        && sshd_available()
    {
        return Some(Account { user, password });
    }
    let required = var("ELTI_REQUIRE_PASSWORD_SSHD").is_some_and(|v| v != "0");
    assert!(
        !required,
        "ELTI_REQUIRE_PASSWORD_SSHD says the password tests must run, but \
         ELTI_TEST_PASSWORD_USER and ELTI_TEST_PASSWORD do not name an account"
    );
    let _ = writeln!(
        std::io::stderr(),
        "skipped: set ELTI_TEST_PASSWORD_USER and ELTI_TEST_PASSWORD to an account made for \
         the password tests (sshd runs as root through `sudo -n` to check it)"
    );
    None
}

/// An sshd run as root, for the account only.
struct RootSshd {
    dir: PathBuf,
    port: u16,
    sudo: Child,
}

impl RootSshd {
    async fn start(account: &Account, how: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("sshterm-live-pw-{}", Id::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let host_key = dir.join("host_key");
        let status = Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-f"])
            .arg(&host_key)
            .status()
            .unwrap();
        assert!(status.success(), "ssh-keygen failed");

        // A port some other program took after `free_port` found it free is
        // given up for the next.
        for _ in 0..5 {
            let port = free_port();
            match Self::spawn(&dir, port, account, how).await {
                Ok(sudo) => return Self { dir, port, sudo },
                Err(log) if log.contains("Address already in use") => continue,
                Err(log) => panic!("sshd did not start as root:\n{log}"),
            }
        }
        panic!("sshd found every port it was given taken");
    }

    async fn spawn(dir: &Path, port: u16, account: &Account, how: &str) -> Result<Child, String> {
        let config = dir.join("sshd_config");
        std::fs::write(
            &config,
            format!(
                "Port {port}\n\
                 ListenAddress 127.0.0.1\n\
                 HostKey {host_key}\n\
                 PidFile {pid}\n\
                 AllowUsers {user}\n\
                 PermitRootLogin no\n\
                 PubkeyAuthentication no\n\
                 StrictModes no\n\
                 {how}",
                host_key = dir.join("host_key").display(),
                pid = dir.join("sshd.pid").display(),
                user = account.user,
            ),
        )
        .unwrap();
        let pid_file = dir.join("sshd.pid");
        let _ = std::fs::remove_file(&pid_file);
        let log_file = dir.join("sshd.log");
        let mut sudo = Command::new("sudo")
            .arg("-n")
            .arg(SSHD)
            .args(["-D", "-e", "-f"])
            .arg(&config)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::from(std::fs::File::create(&log_file).unwrap()))
            .spawn()
            .unwrap();

        // Up once this sshd has the port: it writes its pid file only once
        // it listens, and one that cannot have the port exits without
        // writing it. What answers on the port must then greet as SSH.
        let log = || std::fs::read_to_string(&log_file).unwrap_or_default();
        for _ in 0..200 {
            if let Ok(Some(status)) = sudo.try_wait() {
                return Err(format!("sudo sshd exited ({status}):\n{}", log()));
            }
            if std::fs::read_to_string(&pid_file).is_ok_and(|pid| !pid.trim().is_empty()) {
                let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                let mut greeting = [0u8; 8];
                let read = timeout(WAIT, socket.read_exact(&mut greeting)).await;
                assert!(
                    matches!(read, Ok(Ok(_))) && greeting.starts_with(b"SSH-2.0-"),
                    "something other than this sshd answers on {port}"
                );
                return Ok(sudo);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        stop_root_sshd(dir, &mut sudo);
        Err(format!("sshd did not start:\n{}", log()))
    }
}

/// Ends the root sshd: through its pid file, as signalling `sudo` itself
/// may not reach it.
fn stop_root_sshd(dir: &Path, sudo: &mut Child) {
    if let Ok(pid) = std::fs::read_to_string(dir.join("sshd.pid")) {
        let _ = Command::new("sudo")
            .args(["-n", "kill", "-TERM", pid.trim()])
            .status();
    }
    let _ = sudo.kill();
    let _ = sudo.wait();
}

impl Drop for RootSshd {
    fn drop(&mut self) {
        if std::thread::panicking() {
            let log = std::fs::read_to_string(self.dir.join("sshd.log")).unwrap_or_default();
            let _ = writeln!(std::io::stderr(), "sshd.log (root):\n{log}");
        }
        stop_root_sshd(&self.dir, &mut self.sudo);
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Trusts the host key, answers sign-in questions with what it holds, in
/// order, and cancels once nothing is left.
#[derive(Default)]
struct Typist {
    replies: Mutex<std::collections::VecDeque<PromptReply>>,
    asked: Mutex<Vec<AuthPrompt>>,
}

impl Typist {
    fn typing(&self, value: &str, remember: bool) {
        self.replies.lock().unwrap().push_back(PromptReply {
            values: vec![value.to_owned()],
            remember,
            keep: false,
        });
    }

    fn asked(&self) -> Vec<(AuthPromptKind, Option<u32>)> {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .map(|p| (p.kind, p.tries_left))
            .collect()
    }
}

#[async_trait]
impl Interaction for Typist {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        HostKeyDecision::Trust
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        self.asked.lock().unwrap().push(prompt);
        self.replies.lock().unwrap().pop_front()
    }
}

struct Signing {
    core: Core,
    typist: Arc<Typist>,
    host: Id,
    dir: PathBuf,
}

impl Signing {
    fn to(sshd: &RootSshd, account: &Account) -> Self {
        let dir = std::env::temp_dir().join(format!("sshterm-live-pw-core-{}", Id::new_v4()));
        let typist = Arc::new(Typist::default());
        let core = Core::new(CoreConfig {
            data_dir: dir.clone(),
            keystore: Box::new(MemoryKeyStore::default()),
            interaction: typist.clone(),
            on_forward_status: Arc::new(|_, _| {}),
        })
        .unwrap();
        // No agent of this machine's: only what the test types.
        let mut settings = core.settings.get();
        settings.connections.use_agent = false;
        core.settings.set(settings).unwrap();
        let host = core
            .vault
            .save_host(HostInput {
                id: None,
                label: "root sshd".into(),
                address: "127.0.0.1".into(),
                port: sshd.port,
                username: account.user.clone(),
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
                journal: None,
                monitor_off: None,
                transport: None,
                persistent_session: None,
            })
            .unwrap()
            .id;
        Self {
            core,
            typist,
            host,
            dir,
        }
    }

    async fn connect(&self) -> sshterm_core::Result<SshClient> {
        timeout(WAIT, SshClient::connect(&self.core.ssh(), self.host))
            .await
            .expect("signing in took too long")
    }
}

impl Drop for Signing {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Who the server says the session runs as.
async fn whoami(client: &SshClient) -> String {
    let mut out = Vec::new();
    let status = exec::run(client, "id -un", Some(WAIT), |stream, bytes| {
        if stream == Stream::Stdout {
            out.extend_from_slice(bytes);
        }
    })
    .await
    .unwrap();
    assert_eq!(status.exit_code, Some(0));
    String::from_utf8_lossy(&out).trim().to_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_password_typed_wrong_then_right_signs_in_and_is_saved_if_asked() {
    let Some(account) = account() else {
        return;
    };
    let sshd = RootSshd::start(
        &account,
        "UsePAM no\nPasswordAuthentication yes\nKbdInteractiveAuthentication no\n",
    )
    .await;
    let signing = Signing::to(&sshd, &account);

    signing.typist.typing("not the password", false);
    signing.typist.typing(&account.password, true);
    let client = signing.connect().await.unwrap();
    assert_eq!(whoami(&client).await, account.user);
    client.disconnect().await;
    assert_eq!(
        signing.typist.asked(),
        [
            (AuthPromptKind::Password, Some(3)),
            (AuthPromptKind::PasswordAgain, Some(2)),
        ]
    );
    // Remember was ticked: the next time it is the saved one, unasked.
    assert!(signing.core.vault.snapshot().hosts[0].has_password);
    let client = signing.connect().await.unwrap();
    client.disconnect().await;
    assert_eq!(signing.typist.asked().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn three_wrong_passwords_are_refused_and_a_stale_saved_one_says_so() {
    let Some(account) = account() else {
        return;
    };
    let sshd = RootSshd::start(
        &account,
        "UsePAM no\nPasswordAuthentication yes\nKbdInteractiveAuthentication no\nMaxAuthTries 10\n",
    )
    .await;
    let signing = Signing::to(&sshd, &account);

    for wrong in ["one", "two", "three"] {
        signing.typist.typing(wrong, false);
    }
    signing.typist.typing(&account.password, false);
    let refused = signing.connect().await.err().expect("signed in");
    assert!(matches!(refused, Error::AuthFailed { .. }), "{refused:?}");
    assert_eq!(refused.describe().code, "authFailed");
    assert_eq!(
        signing.typist.asked(),
        [
            (AuthPromptKind::Password, Some(3)),
            (AuthPromptKind::PasswordAgain, Some(2)),
            (AuthPromptKind::PasswordAgain, Some(1)),
        ]
    );

    // A saved password that no longer works: the question says so from the
    // start, and the one typed then signs in.
    signing
        .core
        .vault
        .set_host_password(signing.host, Some("changed since".into()))
        .unwrap();
    signing.typist.replies.lock().unwrap().clear();
    signing.typist.typing(&account.password, false);
    let client = signing.connect().await.unwrap();
    client.disconnect().await;
    assert_eq!(
        signing.typist.asked()[3..],
        [(AuthPromptKind::PasswordAgain, Some(3))]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_servers_password_question_through_pam_signs_in() {
    let Some(account) = account() else {
        return;
    };
    let sshd = RootSshd::start(
        &account,
        "UsePAM yes\nPasswordAuthentication no\nKbdInteractiveAuthentication yes\n",
    )
    .await;
    let signing = Signing::to(&sshd, &account);

    signing.typist.typing(&account.password, false);
    let client = signing.connect().await.unwrap();
    assert_eq!(whoami(&client).await, account.user);
    client.disconnect().await;

    // PAM's question, as the server put it: one hidden field.
    let asked = signing.typist.asked.lock().unwrap().clone();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].kind, AuthPromptKind::Server);
    assert_eq!(asked[0].fields.len(), 1);
    assert!(asked[0].fields[0].secret);
    assert!(
        asked[0].fields[0].label.to_lowercase().contains("password"),
        "{:?}",
        asked[0].fields[0].label
    );
    // The server's words, with Elti's count of tries beside them.
    assert_eq!(asked[0].tries_left, Some(3));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_answer_to_the_servers_question_is_asked_again_as_openssh_does() {
    let Some(account) = account() else {
        return;
    };
    let sshd = RootSshd::start(
        &account,
        "UsePAM yes\nPasswordAuthentication no\nKbdInteractiveAuthentication yes\nMaxAuthTries 10\n",
    )
    .await;
    let signing = Signing::to(&sshd, &account);

    // Wrong, then right: in, on the same question asked again.
    signing.typist.typing("not the password", false);
    signing.typist.typing(&account.password, false);
    let client = signing.connect().await.unwrap();
    assert_eq!(whoami(&client).await, account.user);
    client.disconnect().await;
    assert_eq!(
        signing.typist.asked(),
        [
            (AuthPromptKind::Server, Some(3)),
            (AuthPromptKind::ServerAgain, Some(2)),
        ]
    );
    let asked = signing.typist.asked.lock().unwrap().clone();
    assert_eq!(asked[0].question, asked[1].question);

    // Three wrong: refused, as with a password.
    signing.typist.asked.lock().unwrap().clear();
    for wrong in ["one", "two", "three"] {
        signing.typist.typing(wrong, false);
    }
    let refused = signing.connect().await.err().expect("signed in");
    assert!(matches!(refused, Error::AuthFailed { .. }), "{refused:?}");
    assert_eq!(
        signing.typist.asked(),
        [
            (AuthPromptKind::Server, Some(3)),
            (AuthPromptKind::ServerAgain, Some(2)),
            (AuthPromptKind::ServerAgain, Some(1)),
        ]
    );

    // Nothing to type: Cancel, and the attempt ends as cancelled.
    signing.typist.replies.lock().unwrap().clear();
    let cancelled = signing.connect().await.err().expect("signed in");
    assert!(matches!(cancelled, Error::Cancelled), "{cancelled:?}");
}
