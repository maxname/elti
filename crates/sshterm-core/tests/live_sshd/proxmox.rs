//! Proxmox LXC on a saved host, against a real OpenSSH server whose `PATH`
//! has a stand-in `pct` first: the node is listed, a shell in a container
//! is `pct exec` in a terminal over SSH, it is told when the container
//! stops under it, and the container is started, shut down and stopped
//! through `pct`. The stand-in keeps its containers in files and runs the
//! shell it is asked for on this computer; no Proxmox is needed.
//!
//! And its virtual machines, with a stand-in `qm`: listed with what their
//! configs say, the address asked of the guest agent after the list, the
//! serial console opened in a terminal (`qm terminal`, left with Ctrl+O,
//! one at a time), a machine without a serial port refused with what adds
//! one, and the machine started, suspended, shut down and stopped.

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

/// `qm`, as far as Elti uses it: a machine per `state/vm/<vmid>` (its
/// state and its name, a line each), its config in `state/qconf/<vmid>`,
/// what its guest agent answers in `state/agent-<vmid>` (none: it does not
/// answer). `terminal` attaches as the real one does: a process whose
/// command line has the socket of the machine's serial port, which is how
/// Elti finds a console that is taken; stopping the machine ends it.
const QM: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/qm-calls"
st() { sed -n 1p "$d/vm/$1"; }
set_state() { sed "1s/.*/$2/" "$d/vm/$1" > "$d/tmp-$1" && mv "$d/tmp-$1" "$d/vm/$1"; }
missing() { echo "Configuration file 'nodes/pve/qemu-server/$1.conf' does not exist" >&2; exit 2; }
row() { printf '%10s %-20s %-10s %-10s %12s %-10s\n' "$@"; }
case "$1" in
  list) row VMID NAME STATUS 'MEM(MiB)' 'BOOTDISK(GiB)' PID
    for f in "$d"/vm/*; do
      row "$(basename "$f")" "$(sed -n 2p "$f")" "$(sed -n 1p "$f")" 65536 300.00 4242
    done ;;
  status) [ -f "$d/vm/$2" ] || missing "$2"
    s=$(st "$2"); echo "name: $(sed -n 2p "$d/vm/$2")"; echo "qmpstatus: $s"
    case $s in stopped) echo "status: stopped" ;; *) echo "status: running" ;; esac ;;
  config) [ -f "$d/vm/$2" ] || missing "$2"; cat "$d/qconf/$2" ;;
  guest) [ "$(st "$3")" = stopped ] && { echo "VM $3 is not running" >&2; exit 2; }
    if [ -f "$d/agent-$3" ]; then cat "$d/agent-$3"; exit 0; fi
    echo "QEMU guest agent is not running" >&2; exit 255 ;;
  start|shutdown|stop|reboot|suspend|resume) [ -f "$d/vm/$2" ] || missing "$2"
    case "$1" in
      start|resume) set_state "$2" running ;;
      suspend) set_state "$2" paused ;;
      reboot) ;;
      *) set_state "$2" stopped
        if [ -f "$d/console-pid-$2" ]; then kill -TERM "$(cat "$d/console-pid-$2")" 2>/dev/null; rm -f "$d/console-pid-$2"; fi ;;
    esac ;;
  terminal) id=$2
    [ "$(st "$id")" = stopped ] && { echo "VM $id not running" >&2; exit 255; }
    grep -q '^serial[0-3]: socket' "$d/qconf/$id" || { echo "unable to find a serial interface" >&2; exit 255; }
    echo "starting serial terminal on interface serial0 (press Ctrl+O to exit)"
    echo $$ > "$d/console-pid-$id"
    exec "$d/../socat" "UNIX-CONNECT:/var/run/qemu-server/$id.serial0" "STDIO,raw,echo=0,escape=0x0f" "$id" ;;
esac
"##;

/// What `qm terminal` attaches with, under its real name and arguments
/// (`socat UNIX-CONNECT:/var/run/qemu-server/<vmid>.serial0 STDIO,…`), so
/// that the real `pgrep` of the check for a taken console finds it by its
/// command line: every byte goes to the guest as it is, and Ctrl+O alone
/// ends it.
const SOCAT: &str = r##"#!/bin/sh
stty raw -echo 2>/dev/null
printf 'login: '
while :; do
  c=$(dd bs=1 count=1 2>/dev/null | od -An -to1 | tr -d ' \n')
  [ -n "$c" ] || break
  [ "$c" = 017 ] && break
  [ "$c" = 015 ] && printf '\r\nguest %s heard enter\r\nlogin: ' "$3"
done
stty sane 2>/dev/null
exit 0
"##;

const PVEVERSION: &str =
    "#!/bin/sh\necho \"pve-manager/9.3.1/0123456789abcdef (running kernel: 6.14.11-4-pve)\"\n";

/// A process with the command line of a machine's QEMU, as `pgrep -f` on a
/// node sees it, until it is dropped.
struct Qemu(std::process::Child);

impl Qemu {
    fn of(id: &str) -> Self {
        let child = std::process::Command::new("sh")
            .args(["-c", "while :; do sleep 1; done", "/usr/bin/kvm", "-id", id])
            .args(["-name", &format!("vm{id},debug-threads=on")])
            .args([
                "-chardev",
                &format!(
                    "socket,id=serial0,path=/var/run/qemu-server/{id}.serial0,server=on,wait=off"
                ),
            ])
            .args(["-device", "isa-serial,chardev=serial0"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("a stand-in for QEMU");
        Self(child)
    }
}

impl Drop for Qemu {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A folder with the stand-ins, first on the server's `PATH`.
struct Node {
    dir: PathBuf,
}

impl Node {
    async fn on(env: &mut Env) -> Self {
        let dir = env.dir.join("pve");
        std::fs::create_dir_all(dir.join("state/ct")).unwrap();
        std::fs::create_dir_all(dir.join("state/conf")).unwrap();
        std::fs::create_dir_all(dir.join("state/vm")).unwrap();
        std::fs::create_dir_all(dir.join("state/qconf")).unwrap();
        for (name, text) in [
            ("pct", PCT),
            ("pveversion", PVEVERSION),
            ("qm", QM),
            ("socat", SOCAT),
        ] {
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

    fn vm(&self, id: &str, state: &str, name: &str, config: &str) {
        std::fs::write(
            self.dir.join(format!("state/vm/{id}")),
            format!("{state}\n{name}\n"),
        )
        .unwrap();
        std::fs::write(
            self.dir.join(format!("state/qconf/{id}")),
            format!("name: {name}\n{config}"),
        )
        .unwrap();
    }

    fn qm_calls(&self) -> String {
        std::fs::read_to_string(self.dir.join("state/qm-calls")).unwrap_or_default()
    }

    fn vm_state(&self, id: &str) -> String {
        std::fs::read_to_string(self.dir.join(format!("state/vm/{id}")))
            .unwrap_or_default()
            .lines()
            .next()
            .unwrap_or_default()
            .to_owned()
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

/// The profile of the virtual machine with this VMID on the host's Proxmox.
fn vm<'a>(list: &'a EnvironmentList, host: Id, id: &str) -> Option<&'a ProfileView> {
    let engine = format!("ssh:{host}:qm");
    list.profiles.iter().find(|p| {
        p.engine.as_deref() == Some(engine.as_str())
            && p.container
                .as_ref()
                .and_then(|c| c.current.as_ref())
                .is_some_and(|c| c.id == id)
    })
}

fn current(profile: &ProfileView) -> &sshterm_core::containers::Container {
    profile
        .container
        .as_ref()
        .and_then(|c| c.current.as_ref())
        .unwrap()
}

/// Reads a terminal until it closes: how it ended, and why.
async fn closed(
    events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
) -> (Option<u32>, Option<sshterm_core::error::Described>) {
    timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Closed {
                    exit_code, error, ..
                }) => return (exit_code, error),
                Some(_) => {}
                None => panic!("the terminal went without a Closed event"),
            }
        }
    })
    .await
    .expect("the terminal did not close")
}

const AGENT_ANSWER: &str =
    include_str!("../../src/containers/pve-samples/qm-guest-network-get-interfaces-running.json");

#[tokio::test(flavor = "multi_thread")]
async fn the_machines_of_a_proxmox_node_are_listed_entered_by_their_console_and_run() {
    let Some(mut env) = Env::start().await else {
        return;
    };
    let node = Node::on(&mut env).await;
    node.ct("101", "running", "", "web");
    node.vm(
        "113",
        "stopped",
        "win11",
        "agent: enabled=0,fstrim_cloned_disks=1\nnet0: virtio=BC:24:11:00:00:01,bridge=vmbr0\nostype: win11\n",
    );
    node.vm(
        "119",
        "running",
        "win10",
        "agent: 1\nnet0: virtio=BC:24:11:00:00:02,bridge=vmbr0\nostype: win10\n",
    );
    node.vm(
        "200",
        "running",
        "k8s-vm.example.test",
        "agent: 1\nnet0: virtio=BC:24:11:00:00:03,bridge=vmbr0\nostype: l26\nserial0: socket\n",
    );
    std::fs::write(node.dir.join("state/agent-200"), AGENT_ANSWER).unwrap();

    // Listed beside the node's containers, as Proxmox VM; the address
    // comes from the guest agent a moment after the list.
    env.core.look_on_host(env.host).unwrap();
    let linux = list_until(&env.core, |list| {
        vm(list, env.host, "200")
            .filter(|p| !current(p).addresses.is_empty())
            .cloned()
    })
    .await;
    assert_eq!(linux.name, "k8s-vm.example.test");
    assert_eq!(
        linux.program, "",
        "a console is no program of the profile's"
    );
    let now = current(&linux);
    assert_eq!(now.image, "Linux");
    // Among 47 devices, most of them Kubernetes's: the machine's own.
    assert_eq!(now.addresses, ["192.0.2.8"]);
    let facts = now.vm.as_ref().unwrap();
    assert!(facts.serial && facts.agent);
    assert_eq!(facts.agent_answers, Some(true));
    assert_eq!(
        (facts.memory_mb, facts.disk_mb),
        (Some(65536), Some(307_200))
    );

    let list = env.core.environments(false).await.unwrap();
    // (The Docker of the computer the test runs on, if it has one, is
    // listed before them, here and on the "host", which is this computer.)
    let on_host: Vec<_> = list
        .engines
        .iter()
        .filter(|e| e.spec.host == Some(env.host))
        .filter(|e| matches!(e.spec.kind, EngineKind::ProxmoxLxc | EngineKind::ProxmoxVm))
        .collect();
    let kinds: Vec<_> = on_host.iter().map(|e| e.spec.kind).collect();
    assert_eq!(kinds, [EngineKind::ProxmoxLxc, EngineKind::ProxmoxVm]);
    let engine = on_host[1];
    assert!(engine.problem.is_none(), "{:?}", engine.problem);
    assert_eq!(engine.version.as_deref(), Some("9.3.1"));
    assert_eq!((engine.running, engine.stopped), (2, 1));
    assert_eq!(engine.actions.len(), 6);
    assert!(engine.asked_again && engine.console && engine.own_user_only);
    assert!(!on_host[0].console);
    assert!(ct(&list, env.host, "101").is_some());

    // Windows with its agent on and silent: no address, and no error.
    let win10 = list_until(&env.core, |list| {
        vm(list, env.host, "119")
            .filter(|p| current(p).vm.as_ref().unwrap().agent_answers == Some(false))
            .cloned()
    })
    .await;
    assert!(current(&win10).addresses.is_empty());
    let win11 = vm(&list, env.host, "113").cloned().unwrap();
    assert_eq!(current(&win11).image, "Windows 11");
    assert!(!current(&win11).vm.as_ref().unwrap().agent);
    let asked = node.qm_calls();
    assert!(
        !asked.contains("guest cmd 113"),
        "a stopped one is not asked: {asked}"
    );
    assert!(!asked.contains("guest exec"), "{asked}");

    // No serial port: nothing to open, and what adds one is said.
    let (sink, _events) = collector();
    let refused = env
        .core
        .open_environment(Some(win10.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(refused.code, "vmNoSerial");
    assert_eq!(refused.args["command"], "qm set 119 -serial0 socket");
    assert!(!node.qm_calls().contains("terminal 119"));
    // Stopped: not running, as any container.
    let (sink, _events) = collector();
    let refused = env
        .core
        .open_environment(Some(win11.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap_err();
    assert_eq!(refused.describe().code, "containerNotRunning");

    // The machine's own QEMU runs all the while, and its command line names
    // the socket of the serial port as a real one's does: the real `pgrep`
    // of the check must not take it for someone attached to the console.
    let _qemu = Qemu::of("200");

    // The serial console, in a terminal: the tab says first how it is
    // left, and what is typed goes to the guest as it is.
    let (sink, mut events) = collector();
    let terminal = env
        .core
        .open_environment(Some(linux.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    let note = timeout(WAIT, async {
        loop {
            match events.recv().await {
                Some(TerminalEvent::Note(note)) => return note,
                Some(_) => {}
                None => panic!("no note"),
            }
        }
    })
    .await
    .expect("the tab says how the console is left");
    assert_eq!(note.code, "vmConsoleNote");
    expect_output(&mut events, "login: ").await;
    env.core.terminals.write(terminal, b"\r".to_vec()).unwrap();
    expect_output(&mut events, "guest 200 heard enter").await;

    // A second one while this is attached: said at once, not left to hang.
    let (sink, mut second) = collector();
    env.core
        .open_environment(Some(linux.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    let (code, error) = closed(&mut second).await;
    assert_eq!(code, Some(75));
    assert_eq!(error.expect("why").code, "vmConsoleBusy");
    assert_eq!(node.qm_calls().matches("terminal 200").count(), 1);

    // Ctrl+O leaves it, and nothing is said of an end of the user's own.
    env.core.terminals.write(terminal, vec![0x0f]).unwrap();
    assert_eq!(closed(&mut events).await, (Some(0), None));
    assert_eq!(node.vm_state("200"), "running");

    // Stopped under the console (by force, here): the tab is told so, of
    // a virtual machine.
    let (sink, mut events) = collector();
    env.core
        .open_environment(Some(linux.id), &std::env::temp_dir(), SIZE, sink)
        .await
        .unwrap();
    expect_output(&mut events, "login: ").await;
    env.core
        .container_action(linux.id, ContainerAction::ForceStop)
        .await
        .unwrap();
    let (_, error) = closed(&mut events).await;
    let error = error.expect("the stop is told");
    assert_eq!(error.code, "containerStopped");
    assert_eq!(error.args["kind"], "vm");
    assert_eq!(node.vm_state("200"), "stopped");

    // Started, suspended (nothing to shut down in one that is held),
    // let go on, and shut down with the time it is given.
    env.core.start_container(linux.id).await.unwrap();
    assert_eq!(node.vm_state("200"), "running");
    env.core
        .container_action(linux.id, ContainerAction::Suspend)
        .await
        .unwrap();
    assert_eq!(node.vm_state("200"), "paused");
    let held = env
        .core
        .container_action(linux.id, ContainerAction::Shutdown)
        .await
        .unwrap_err()
        .describe();
    assert_eq!(held.code, "containerNotRunning");
    env.core
        .container_action(linux.id, ContainerAction::Resume)
        .await
        .unwrap();
    assert_eq!(node.vm_state("200"), "running");
    env.core
        .container_action(linux.id, ContainerAction::Shutdown)
        .await
        .unwrap();
    assert_eq!(node.vm_state("200"), "stopped");
    let calls = node.qm_calls();
    assert!(calls.contains("shutdown 200 --timeout 120"), "{calls}");
    // A container cannot be suspended: not offered, so not run.
    let web = ct(
        &env.core.environments(false).await.unwrap(),
        env.host,
        "101",
    )
    .cloned()
    .unwrap();
    assert!(
        env.core
            .container_action(web.id, ContainerAction::Suspend)
            .await
            .is_err()
    );
}
