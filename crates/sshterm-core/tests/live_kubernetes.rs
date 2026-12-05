//! An explicitly provisioned disposable kind cluster, never the default
//! cluster from a developer's personal kubeconfig.
#![cfg(target_os = "linux")]

use std::io::Write;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use k8s_openapi::api::core::v1::{Namespace, Pod};
use kube::api::{DeleteParams, PostParams};
use kube::runtime::wait::{await_condition, conditions};
use kube::{Api, Client, Config};
use serde_json::json;
use sshterm_core::interaction::{
    AuthPrompt, HostKeyDecision, HostKeyRequest, Interaction, PromptReply,
};
use sshterm_core::kubernetes::{self, LogEvent, PodTarget};
use sshterm_core::model::{ForwardInput, ForwardKind, Id};
use sshterm_core::terminal::{TerminalEvent, TerminalSize};
use sshterm_core::vault::keystore::MemoryKeyStore;
use sshterm_core::{Core, CoreConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(30);

struct NoInteraction;

#[async_trait]
impl Interaction for NoInteraction {
    async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
        HostKeyDecision::Reject
    }
    async fn prompt(&self, _: AuthPrompt) -> Option<PromptReply> {
        None
    }
}

#[tokio::test]
async fn kind_watches_executes_streams_logs_and_forwards_tcp() {
    if std::env::var("ELTI_REQUIRE_KIND").as_deref() != Ok("1") {
        let _ = writeln!(
            std::io::stderr(),
            "skipped: set ELTI_REQUIRE_KIND=1 with an explicit kind kubeconfig"
        );
        return;
    }
    assert!(
        std::env::var_os("KUBECONFIG").is_some(),
        "point KUBECONFIG at the disposable cluster"
    );
    let context = kubernetes::contexts().await.unwrap().current.unwrap();
    assert!(
        context.starts_with("kind-"),
        "live Kubernetes test requires a kind context"
    );
    let config = Config::from_kubeconfig(&Default::default()).await.unwrap();
    let client = Client::try_from(config).unwrap();
    let namespaces: Api<Namespace> = Api::all(client.clone());
    let namespace = format!("elti-{}", &Id::new_v4().simple().to_string()[..10]);
    let ns: Namespace = serde_json::from_value(json!({"metadata":{"name":namespace}})).unwrap();
    namespaces
        .create(&PostParams::default(), &ns)
        .await
        .unwrap();

    let pods: Api<Pod> = Api::namespaced(client, &namespace);
    let watch_context = context.clone();
    let watch_namespace = namespace.clone();
    let (observed, mut updates) = mpsc::unbounded_channel();
    let watch = tokio::spawn(async move {
        kubernetes::watch(&watch_context, &watch_namespace, |event| {
            let _ = observed.send(serde_json::to_value(event).unwrap());
        })
        .await
    });
    let target = PodTarget {
        context,
        namespace: namespace.clone(),
        pod: "files".into(),
        container: Some("main".into()),
    };
    let pod: Pod = serde_json::from_value(json!({
        "metadata": {"name":target.pod},
        "spec": {
            "automountServiceAccountToken":false,
            "containers":[{
                "name":"main","image":"busybox:1.37.0","imagePullPolicy":"IfNotPresent",
                "ports":[{"containerPort":8080}],
                "command":["sh","-c","mkdir -p /www; printf 'from elti kind' > /www/index.html; while true; do echo elti-log-main; sleep 1; done"]
            }, {
                "name":"sidecar","image":"busybox:1.37.0","imagePullPolicy":"IfNotPresent",
                "command":["sh","-c","while true; do echo elti-log-sidecar; sleep 1; done"]
            }]
        }
    })).unwrap();
    pods.create(&PostParams::default(), &pod).await.unwrap();
    timeout(
        Duration::from_secs(90),
        await_condition(pods.clone(), &target.pod, conditions::is_pod_running()),
    )
    .await
    .expect("Pod running in kind")
    .unwrap();

    timeout(WAIT, async {
        while let Some(event) = updates.recv().await {
            if event["type"] == "failure" {
                panic!("watch failed: {event}");
            }
            if event["type"] != "pods" {
                continue;
            }
            let change = &event["change"];
            let running =
                |pod: &serde_json::Value| pod["name"] == "files" && pod["phase"] == "Running";
            if running(&change["item"])
                || change["items"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(running))
            {
                return;
            }
        }
        panic!("watch ended before the pod appeared");
    })
    .await
    .expect("watch sees the running pod");

    let temp = tempfile::tempdir().unwrap();
    let core = Core::new(CoreConfig {
        data_dir: temp.path().to_owned(),
        keystore: Box::new(MemoryKeyStore::default()),
        interaction: Arc::new(NoInteraction),
        on_forward_status: Arc::new(|_, _| {}),
    })
    .unwrap();
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let rule = core
        .vault
        .save_forward(ForwardInput {
            id: None,
            label: "kind HTTP".into(),
            host_id: Id::nil(),
            kind: ForwardKind::Kubernetes,
            kubernetes: Some(target.clone()),
            bind_address: "127.0.0.1".into(),
            bind_port: port,
            dest_host: String::new(),
            dest_port: 8080,
            start_on_launch: false,
        })
        .unwrap();
    core.forwards.start(&core.ssh(), rule.id).await.unwrap();
    let mut refused = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let mut empty = Vec::new();
    timeout(WAIT, refused.read_to_end(&mut empty))
        .await
        .unwrap()
        .unwrap();
    assert!(empty.is_empty());
    assert!(matches!(
        core.forwards.statuses().get(&rule.id),
        Some(sshterm_core::forward::ForwardStatus::Active { .. })
    ));

    let (out, mut output) = mpsc::unbounded_channel();
    let terminal = core
        .terminals
        .open_kubernetes(
            &target,
            TerminalSize { cols: 97, rows: 31 },
            Arc::new(move |event| {
                let _ = out.send(event);
            }),
        )
        .await
        .unwrap();
    assert!(
        matches!(output.recv().await.unwrap(), TerminalEvent::Note(note) if note.code == "noBash")
    );
    core.terminals
        .write(
            terminal,
            b"busybox httpd -p 8080 -h /www && stty size && printf 'PTY_%s\n' OK\n".to_vec(),
        )
        .unwrap();
    timeout(WAIT, async {
        let mut bytes = Vec::new();
        while let Some(event) = output.recv().await {
            match event {
                TerminalEvent::Output(chunk) => {
                    bytes.extend(chunk);
                    let text = String::from_utf8_lossy(&bytes);
                    if text.contains("PTY_OK") && text.contains("31 97") {
                        return;
                    }
                }
                TerminalEvent::Closed { error, .. } => panic!("shell closed: {error:?}"),
                TerminalEvent::Note(_)
                | TerminalEvent::Process { .. }
                | TerminalEvent::Journal(_) => {}
            }
        }
        panic!("shell output ended");
    })
    .await
    .expect("PTY echoes results and has the requested size");
    core.terminals.close(terminal);
    assert!(core.terminals.wait_closed(WAIT).await);

    let mut sidecar = target.clone();
    sidecar.container = Some("sidecar".into());
    let (send, mut lines) = mpsc::unbounded_channel();
    let logs = tokio::spawn(async move {
        kubernetes::logs(&sidecar, false, |event| {
            let _ = send.send(event);
        })
        .await
    });
    assert!(matches!(
        timeout(WAIT, lines.recv()).await.unwrap(),
        Some(LogEvent::Ready)
    ));
    let mut bytes = Vec::new();
    timeout(WAIT, async {
        while let Some(LogEvent::Output { bytes: chunk }) = lines.recv().await {
            bytes.extend(chunk);
            if String::from_utf8_lossy(&bytes)
                .matches("elti-log-sidecar")
                .count()
                >= 2
            {
                return;
            }
        }
        panic!("container log did not follow");
    })
    .await
    .unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("elti-log-main"));
    logs.abort();

    for _ in 0..2 {
        let mut http = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        http.write_all(b"GET / HTTP/1.0\r\n\r\n").await.unwrap();
        let mut response = Vec::new();
        timeout(WAIT, http.read_to_end(&mut response))
            .await
            .unwrap()
            .unwrap();
        let response = String::from_utf8_lossy(&response);
        assert!(
            response.ends_with("from elti kind"),
            "{response:?} {:?}",
            core.forwards.statuses()
        );
    }
    core.forwards.stop(rule.id);
    assert!(core.forwards.wait_stopped(WAIT).await);
    assert!(
        tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_err()
    );

    pods.delete(
        "files",
        &DeleteParams {
            grace_period_seconds: Some(0),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    timeout(WAIT, async {
        while let Some(event) = updates.recv().await {
            if event["type"] == "pods"
                && event["change"]["kind"] == "deleted"
                && event["change"]["name"] == "files"
            {
                return;
            }
        }
        panic!("watch ended before deletion");
    })
    .await
    .expect("watch sees pod deletion");
    watch.abort();
    namespaces
        .delete(&namespace, &DeleteParams::default())
        .await
        .unwrap();
}
