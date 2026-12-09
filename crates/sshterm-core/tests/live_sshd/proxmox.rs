//! Proxmox LXC on a saved host, against a real OpenSSH server whose `PATH`
//! has a stand-in `pct` first: the node is listed, a shell in a container
//! is `pct exec` in a terminal over SSH, it is told when the container
//! stops under it, and the container is started, shut down and stopped
//! through `pct`. The stand-in keeps its containers in files and runs the
//! shell it is asked for on this computer; no Proxmox is needed.

use std::os::unix::fs::PermissionsExt;

use sshterm_core::containers::{ContainerAction, EngineKind};
use sshterm_core::environments::{EnvironmentList, ProfileView};

use super::*;

/// `pct`, as far as Elti uses it: a container per `state/ct/<vmid>` (its
/// state, its lock, its name, a line each), its config in
/// `state/conf/<vmid>`. `exec` runs what it is given, for real; stopping
/// a container hangs up the shell that runs in it, as a container's own
/// end does.
const PCT: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/calls"
set_state() { sed "1s/.*/$2/" "$d/ct/$1" > "$d/tmp-$1" && mv "$d/tmp-$1" "$d/ct/$1"; }
missing() { echo "Configuration file 'nodes/pve/lxc/$1.conf' does not exist" >&2; exit 2; }
case "$1" in
  list) printf '%-10s %-10s %-12s %-20s\n' VMID Status Lock Name
    for f in "$d"/ct/*; do
      printf '%-10s %-10s %-12s %-20s\n' "$(basename "$f")" "$(sed -n 1p "$f")" "$(sed -n 2p "$f")" "$(sed -n 3p "$f")"
    done ;;
  status) [ -f "$d/ct/$2" ] || missing "$2"; echo "status: $(sed -n 1p "$d/ct/$2")" ;;
  config) [ -f "$d/ct/$2" ] || missing "$2"; cat "$d/conf/$2" ;;
  start|shutdown|stop|reboot) [ -f "$d/ct/$2" ] || missing "$2"
    lock=$(sed -n 2p "$d/ct/$2")
    if [ -n "$lock" ]; then echo "CT is locked ($lock)" >&2; exit 255; fi
    case "$1" in
      start) set_state "$2" running ;;
      reboot) ;;
      *) set_state "$2" stopped
        if [ -f "$d/pid-$2" ]; then kill -HUP "$(cat "$d/pid-$2")" 2>/dev/null; rm -f "$d/pid-$2"; fi ;;
    esac ;;
  exec) id=$2; shift 2; [ "$1" = "--" ] && shift
    [ "$(sed -n 1p "$d/ct/$id")" = running ] || { echo "container '$id' not running!" >&2; exit 255; }
    echo $$ > "$d/pid-$id"
    exec "$@" ;;
esac
"##;

const PVEVERSION: &str =
    "#!/bin/sh\necho \"pve-manager/9.3.1/0123456789abcdef (running kernel: 6.14.11-4-pve)\"\n";

/// A folder with the stand-ins, first on the server's `PATH`.
struct Node {
    dir: PathBuf,
}

impl Node {
    async fn on(env: &mut Env) -> Self {
        let dir = env.dir.join("pve");
        std::fs::create_dir_all(dir.join("state/ct")).unwrap();
        std::fs::create_dir_all(dir.join("state/conf")).unwrap();
        for (name, text) in [("pct", PCT), ("pveversion", PVEVERSION)] {
            let path = dir.join(name);
            std::fs::write(&path, text).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into());
        env.restart_with(&format!("SetEnv PATH={}:{path}\n", dir.display()))
            .await;
        Self { dir }
    }

    fn ct(&self, id: &str, state: &str, lock: &str, name: &str) {
        std::fs::write(
            self.dir.join(format!("state/ct/{id}")),
            format!("{state}\n{lock}\n{name}\n"),
        )
        .unwrap();
        std::fs::write(
            self.dir.join(format!("state/conf/{id}")),
            format!(
                "arch: amd64\nhostname: {name}\nnet0: name=eth0,bridge=vmbr0,ip=192.0.2.{}/24,type=veth\nostype: debian\n",
                id.trim_start_matches("10")
            ),
        )
        .unwrap();
    }

    fn calls(&self) -> String {
        std::fs::read_to_string(self.dir.join("state/calls")).unwrap_or_default()
    }

    fn state(&self, id: &str) -> String {
        std::fs::read_to_string(self.dir.join(format!("state/ct/{id}")))
            .unwrap_or_default()
            .lines()
            .next()
            .unwrap_or_default()
            .to_owned()
    }
}

/// Asks for the list until `found` finds what it waits for in it.
async fn list_until<T>(core: &Core, mut found: impl FnMut(&EnvironmentList) -> Option<T>) -> T {
    let mut last = String::new();
    let got = timeout(Duration::from_secs(60), async {
        loop {
            let list = core.environments(false).await.unwrap();
            if let Some(it) = found(&list) {
                return it;
            }
            last = format!("{:?}\n{:?}", list.hosts, list.engines);
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await;
    got.unwrap_or_else(|_| panic!("the list never showed it; last:\n{last}"))
}

/// The profile of the container with this VMID on the host's Proxmox.
fn ct<'a>(list: &'a EnvironmentList, host: Id, id: &str) -> Option<&'a ProfileView> {
    let engine = format!("ssh:{host}:pct");
    list.profiles.iter().find(|p| {
        p.engine.as_deref() == Some(engine.as_str())
            && p.container
                .as_ref()
                .and_then(|c| c.current.as_ref())
                .is_some_and(|c| c.id == id)
    })
}

fn running(profile: &ProfileView) -> bool {
    profile
        .container
        .as_ref()
        .and_then(|c| c.current.as_ref())
        .is_some_and(|c| c.running())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_proxmox_node_is_listed_entered_and_its_containers_stopped_and_started() {
    let Some(mut env) = Env::start().await else {
        return;
    };
    let node = Node::on(&mut env).await;
    node.ct("101", "running", "", "web");
    node.ct("102", "stopped", "", "db.example.test");
    node.ct("103", "running", "backup", "mail");

    // Looked at because the user asked: listed as Proxmox LXC, by VMID.
    env.core.look_on_host(env.host).unwrap();
    let web = list_until(&env.core, |list| ct(list, env.host, "101").cloned()).await;
    assert_eq!(web.name, "web");
    assert_eq!(web.group_label.as_deref(), Some("local"));
    let box_ = web.container.as_ref().unwrap();
    assert_eq!(box_.target, "id:101");
    let current = box_.current.as_ref().unwrap();
    assert_eq!(current.image, "debian");
    assert_eq!(current.addresses, ["192.0.2.1"]);
    let list = env.core.environments(false).await.unwrap();
    let engine = list
        .engines
        .iter()
        .find(|e| e.spec.kind == EngineKind::ProxmoxLxc)
        .expect("Proxmox LXC is listed");
    assert!(engine.problem.is_none(), "{:?}", engine.problem);
    assert_eq!(engine.version.as_deref(), Some("9.3.1"));
    assert_eq!((engine.running, engine.stopped), (2, 1));
    assert_eq!(engine.actions.len(), 4);
    assert!(engine.asked_again && engine.own_user_only);
    let db = ct(&list, env.host, "102").cloned().unwrap();
    assert_eq!(db.name, "db.example.test");
    assert!(!running(&db));
    let mail = ct(&list, env.host, "103").cloned().unwrap();
    assert_eq!(
        mail.container
            .as_ref()
            .unwrap()
            .current
            .as_ref()
            .unwrap()
            .lock
            .as_deref(),
        Some("backup")
    );

    // A shell in it: pct exec over SSH, in a terminal, with its kind said.
    let (sink, mut events) = collector();
    let terminal = env
        .core
        .open_environment(Some(web.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    env.core
        .terminals
        .write(terminal, b"echo answer=$((6*7)) term=$TERM\n".to_vec())
        .unwrap();
    expect_output(&mut events, "answer=42 term=xterm-256color").await;
    assert!(
        node.calls().contains("exec 101 -- env TERM=xterm-256color"),
        "{}",
        node.calls()
    );

    // Asked again while its list is on the screen: over the tab's
    // connection, as nothing else is open to the host.
    node.ct("104", "running", "", "new");
    env.core.look_again_on_host(env.host).unwrap();
    list_until(&env.core, |list| ct(list, env.host, "104").map(|_| ())).await;

    // Stopped under the shell (by force, here): the tab is told so.
    env.core
        .container_action(web.id, ContainerAction::ForceStop)
        .await
        .unwrap();
    assert_eq!(node.state("101"), "stopped");
    let closed = timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed { error, .. }) => return error,
                Some(_) => {}
                None => panic!("the terminal went without a Closed event"),
            }
        }
    })
    .await
    .expect("the terminal did not close")
    .expect("the stop is told");
    assert_eq!(closed.code, "containerStopped");
    assert_eq!(closed.args["name"], "web");

    // Listed as stopped at once; opening it is refused until it is started.
    let list = env.core.environments(false).await.unwrap();
    assert!(!running(ct(&list, env.host, "101").unwrap()));
    let (sink, _events) = collector();
    let refused = env
        .core
        .open_environment(Some(web.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap_err();
    assert_eq!(refused.describe().code, "containerNotRunning");
    env.core.start_container(web.id).await.unwrap();
    assert_eq!(node.state("101"), "running");
    let list = env.core.environments(false).await.unwrap();
    assert!(running(ct(&list, env.host, "101").unwrap()));

    // Shut down with the time it is given, restarted, and a locked one
    // left alone with why.
    env.core
        .container_action(web.id, ContainerAction::Restart)
        .await
        .unwrap();
    env.core
        .container_action(web.id, ContainerAction::Shutdown)
        .await
        .unwrap();
    assert_eq!(node.state("101"), "stopped");
    let calls = node.calls();
    assert!(calls.contains("reboot 101 --timeout 60"), "{calls}");
    assert!(calls.contains("shutdown 101 --timeout 60"), "{calls}");
    let locked = env
        .core
        .container_action(mail.id, ContainerAction::Shutdown)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(locked.code, "containerLocked");
    assert_eq!(locked.args["lock"], "backup");
    assert_eq!(node.state("103"), "running");
    // Stopped already: nothing to shut down, said before pct is asked.
    let stopped = env
        .core
        .container_action(db.id, ContainerAction::Shutdown)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(stopped.code, "containerNotRunning");
}
