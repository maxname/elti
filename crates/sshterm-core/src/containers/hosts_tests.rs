//! Containers on hosts: what the script asks and how its answer is read, and
//! then against the SSH server of the tests, which runs commands for real
//! with a fake `docker` (and `sudo`) as the only ones on `PATH`.

use super::*;

#[test]
fn an_engine_on_a_host_is_named_by_the_host_and_the_program() {
    let host = Id::new_v4();
    let id = host_engine_id(host, EngineKind::Podman);
    assert_eq!(id, format!("ssh:{host}:podman"));
    assert_eq!(host_of_engine(&id), Some((host, EngineKind::Podman)));
    assert_eq!(host_of_engine("docker:desktop-linux"), None);
    assert_eq!(host_of_engine("ssh:not-an-id:docker"), None);
    assert_eq!(host_of_engine(&format!("ssh:{host}:lxc")), None);
    // Proxmox LXC is named by its program in the id, and by itself in the list.
    let pve = host_engine_id(host, EngineKind::ProxmoxLxc);
    assert_eq!(pve, format!("ssh:{host}:pct"));
    assert_eq!(host_of_engine(&pve), Some((host, EngineKind::ProxmoxLxc)));
    assert_eq!(
        host_engine(&saved_host(false), EngineKind::ProxmoxLxc).name,
        "Proxmox LXC"
    );
    // A key splits at its first slash: an engine id has none.
    let key = super::super::container_key(&id, "compose:acme/api");
    assert_eq!(
        super::super::split_key(&key),
        Some((id.as_str(), "compose:acme/api"))
    );
}

#[test]
fn words_are_quoted_for_sh_only_where_they_need_it() {
    assert_eq!(quote("3f2a9c1be7d4"), "3f2a9c1be7d4");
    assert_eq!(quote("TERM=xterm-256color"), "TERM=xterm-256color");
    assert_eq!(quote("/srv/my app"), "'/srv/my app'");
    assert_eq!(quote(""), "''");
    assert_eq!(quote("it's"), "'it'\"'\"'s'");
}

#[test]
fn the_look_script_is_one_line_for_any_login_shell() {
    for sudo in [false, true] {
        let script = look_script(sudo, &[]);
        // Single quotes go around it, and csh takes no newline in them; fish
        // reads a backslash in them as an escape.
        assert!(!script.contains('\n'));
        assert!(!script.contains('\''));
        assert!(!script.contains('\\'));
        assert_eq!(script.contains("sudo -n docker ps"), sudo);
        assert_eq!(script.contains("sudo -n podman ps"), sudo);
        assert_eq!(script.contains("sudo -n pct list"), sudo);
        // Every engine Elti knows is looked for, each by its program.
        for engine in host_engines::ALL {
            let program = engine.kind().program();
            assert!(script.contains(&format!("command -v {program} ")));
            assert!(script.contains(&format!("@elti engine {program}")));
        }
    }
    let command = in_sh(&look_script(false, &[]));
    assert!(command.starts_with("sh -c '"));
    assert!(command.contains("/usr/local/bin"));
    // Where pct is, and a session without a terminal may not look.
    assert!(command.contains(":/usr/sbin:"));
}

#[test]
fn what_the_host_printed_is_read_engine_by_engine() {
    let printed = concat!(
        "@elti engine docker\n",
        "@elti version\n27.3.1\n",
        "@elti inspect\n",
        r#"[{"Id":"aaa","Name":"/api","State":{"Status":"running"},"Config":{"Image":"nginx:1.27"}}]"#,
        "\n@elti end\n",
        "@elti engine podman\n",
        "@elti failed\n",
        "Error: cannot connect to Podman socket\n",
        "@elti found yes\n",
    );
    let Some(Answer::Engines(found)) = parse_look(printed) else {
        panic!("no engines in {printed}");
    };
    assert_eq!(found.len(), 2);
    let (kind, listed) = &found[0];
    assert_eq!(*kind, EngineKind::Docker);
    let listing = listed.as_ref().unwrap();
    assert_eq!(listing.version.as_deref(), Some("27.3.1"));
    assert_eq!(listing.containers[0].name, "api");
    assert_eq!(found[1], (EngineKind::Podman, Err(Failure::NotRunning)));

    assert_eq!(parse_look("@elti found no\n"), Some(Answer::NoEngine));
    // No sh to run it: a Windows host.
    assert_eq!(parse_look(""), None);
    // An engine with no containers prints nothing to inspect.
    let Some(Answer::Engines(found)) = parse_look(
        "@elti engine docker\n@elti version\n27.3.1\n@elti inspect\n@elti end\n@elti found yes\n",
    ) else {
        panic!();
    };
    assert!(found[0].1.as_ref().unwrap().containers.is_empty());
}

#[test]
fn the_host_says_its_time_before_it_lists() {
    let script = look_script(false, &[]);
    assert!(script.find("@elti now").unwrap() < script.find(" ps ").unwrap());
    assert_eq!(
        host_clock("@elti now 1796392931\n@elti engine docker\n"),
        Some(1_796_392_931)
    );
    // A `date` that cannot say: followed from when it is asked, as before.
    assert_eq!(host_clock("@elti now \n@elti found no\n"), None);
    assert_eq!(host_clock("@elti found no\n"), None);
}

#[test]
fn bash_answers_are_read_by_engine_and_container() {
    let found = parse_bash(
        "@elti bash ssh:x:docker aaa elti-bash-yes\n@elti bash ssh:x:docker bbb elti-bash-no\n@elti bash ssh:x:docker ccc \nnoise\n",
    );
    assert_eq!(
        found,
        [
            ("ssh:x:docker".to_owned(), "aaa".to_owned(), true),
            ("ssh:x:docker".to_owned(), "bbb".to_owned(), false),
        ]
    );
}

fn saved_host(sudo: bool) -> Host {
    Host {
        id: Id::new_v4(),
        label: "staging-api".into(),
        address: "10.0.0.5".into(),
        port: 22,
        username: "deploy".into(),
        password: None,
        key_id: None,
        group_id: None,
        jump_host_id: None,
        tags: vec![],
        color: None,
        agent_access: false,
        forward_agent: false,
        agent_socket: None,
        containers_sudo: sudo,
        shell_integration: true,
        journal: false,
        monitor_off: false,
        transport: Default::default(),
        persistent_session: Default::default(),
        last_connected_at: None,
        updated_at: 0,
    }
}

#[test]
fn what_helps_on_a_host_names_its_user_and_its_way_of_starting_docker() {
    let host = saved_host(false);
    let docker = host_engine(&host, EngineKind::Docker);
    let denied = host_problem(&docker, &Failure::NoAccess, &host);
    assert_eq!(denied.reason.code, "hostNoAccessGroup");
    assert_eq!(denied.reason.args["host"], "staging-api");
    assert_eq!(denied.reason.args["user"], "deploy");
    assert_eq!(
        denied.actions[0],
        EngineAction::CopyCommand {
            command: "sudo usermod -aG docker deploy".into()
        }
    );
    let down = host_problem(&docker, &Failure::NotRunning, &host);
    assert_eq!(down.reason.code, "hostEngineNotRunning");
    assert_eq!(down.reason.args["start"], "sudo systemctl start docker");
    let sudo = host_problem(&docker, &Failure::SudoRefused, &host);
    assert_eq!(sudo.reason.code, "hostSudoRefused");
    // Podman has no group to join: the engine's own words.
    let podman = host_engine(&host, EngineKind::Podman);
    assert_eq!(
        host_problem(&podman, &Failure::NoAccess, &host).reason.code,
        "engineNoAccess"
    );
}

#[test]
fn a_shell_in_a_container_on_a_host_is_docker_exec_with_sudo_where_allowed() {
    let host = saved_host(true);
    let spec = host_engine(&host, EngineKind::Docker);
    assert!(spec.sudo);
    let shell = super::super::bash_then_sh(None).0;
    let command = exec_command(&spec, "3f2a9c1be7d4", "0", "/srv/my app", &shell);
    assert!(command.starts_with("sh -c '"), "{command}");
    assert!(
        command.contains("exec sudo -n docker exec -it -e TERM=xterm-256color"),
        "{command}"
    );
    assert!(command.contains("-u 0"), "{command}");
    assert!(command.contains("/srv/my app"), "{command}");
    // A socket is never forwarded: it is the host's own command line.
    assert!(!command.contains("DOCKER_HOST"));
    let plain = exec_command(
        &host_engine(&saved_host(false), EngineKind::Podman),
        "x",
        "",
        "",
        &["sh".into()],
    );
    assert!(plain.contains("exec podman exec -it"), "{plain}");
    assert!(!plain.contains("sudo"));
}

#[cfg(unix)]
mod on_a_server {
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::Duration;

    use tokio::sync::mpsc;

    use super::*;
    use crate::containers::{KILLED_WITH_ITS_CONTAINER, STOP_TOLD_WITHIN};
    use crate::model::{HostInput, SecretChange};
    use crate::ssh::test_server::{Client, Script, Seen, TestServer};
    use crate::terminal::{TerminalEvent, TerminalSink, TerminalSize};

    const WAIT: Duration = Duration::from_secs(15);
    const SIZE: TerminalSize = TerminalSize { cols: 80, rows: 24 };

    /// A `docker` that answers from the files in `state/`: a container per
    /// `state/c/<id>.json`, `state/mode` to be denied or down, `state/bash-<id>`
    /// for one with bash. Every call is noted in `state/calls`. With
    /// `state/hold`, `ps` notes in `state/listed` that it has listed, then
    /// waits for `state/go` before it answers (or until the folder is gone,
    /// a test that ended early). In a shell by `exec -it`, `stop` stops
    /// the container; `stop-late` too, but the engine says so only once
    /// it is waited on (`wait`, which notes `state/waiting-<id>` while it
    /// waits); `killed` ends the shell alone as killed. `events --since` tells first what
    /// `state/events` has from then on (`<seconds> <event>` a line).
    const FAKE_DOCKER: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/calls"
mode=$(cat "$d/mode" 2>/dev/null)
case "$mode" in
  denied) echo "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: dial unix /var/run/docker.sock: connect: permission denied" >&2; exit 1 ;;
  down) echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1 ;;
esac
case "$1" in
  ps) listed=$(ls "$d/c" | sed 's/[.]json$//')
    if [ -f "$d/hold" ]; then : > "$d/listed"; while [ ! -f "$d/go" ] && [ -d "$d" ]; do sleep 0.02; done; fi
    echo "WARN[0000] The cgroupv2 manager is set to systemd but there is no systemd user session available" >&2
    echo "$listed" ;;
  version) echo 27.3.1 ;;
  inspect) shift; sep=""; miss=0; printf '['
    for a in "$@"; do
      if [ -f "$d/c/$a.json" ]; then printf '%s' "$sep"; cat "$d/c/$a.json"; sep=","
      else echo "Error: No such object: $a" >&2; miss=1; fi
    done
    echo ']'; exit $miss ;;
  start) sed 's/"exited"/"running"/' "$d/c/$2.json" > "$d/tmp" && mv "$d/tmp" "$d/c/$2.json"; echo "$2" ;;
  wait) : > "$d/waiting-$2"; trap 'rm -f "$d/waiting-$2"; exit 143' TERM
    while [ -d "$d" ]; do
      if [ -f "$d/stopping-$2" ]; then rm "$d/stopping-$2"
        sed -e 's/"running"/"exited"/' -e 's/"ExitCode":0/"ExitCode":137/' "$d/c/$2.json" > "$d/tmp" && mv "$d/tmp" "$d/c/$2.json"
        rm -f "$d/waiting-$2"; echo 137; exit 0; fi
      if ! grep -q '"running"' "$d/c/$2.json"; then rm -f "$d/waiting-$2"; echo 0; exit 0; fi
      sleep 0.05
    done ;;
  events) if [ "$2" = --since ] && [ -f "$d/events" ]; then
      while read -r at line; do [ "$at" -ge "$3" ] && echo "$line"; done < "$d/events"; fi
    sleep 60 ;;
  exec) shift
    if [ "$1" = "-it" ]; then shift
      while [ $# -gt 0 ]; do
        case "$1" in -e|-u|-w) echo "$1 $2" >> "$d/exec-args"; shift 2 ;; *) break ;; esac
      done
      id=$1; shift; echo "inside $id: $*"
      read line
      case "$line" in
        stop-late*) : > "$d/stopping-$id"; exit 137 ;;
        killed*) exit 137 ;;
        stop*) sed -e 's/"running"/"exited"/' -e 's/"ExitCode":0/"ExitCode":137/' "$d/c/$id.json" > "$d/tmp" && mv "$d/tmp" "$d/c/$id.json"; exit 137 ;;
        *) exit 0 ;;
      esac
    else
      if [ -f "$d/bash-$1" ]; then echo elti-bash-yes; else echo elti-bash-no; fi
    fi ;;
esac
"##;

    /// A `sudo -n` that runs what it is given, or wants a password.
    const FAKE_SUDO: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/sudo"
if [ -f "$d/sudo-password" ]; then echo "sudo: a password is required" >&2; exit 1; fi
[ "$1" = "-n" ] && shift
exec "$@"
"##;

    /// A `pct` that answers from the files in `state/`: a container per
    /// `state/ct/<vmid>` (its state, its lock and its name, a line each)
    /// with its config in `state/conf/<vmid>`. Every call is noted in
    /// `state/pct-calls`. `state/pct-mode` `nonroot` has it refuse as it
    /// does anyone but root; `state/pct-warning` is written to stderr
    /// beside the list. A locked container refuses every action;
    /// `state/stubborn-<vmid>` has one not shut down, after a wait (at
    /// once when the file says `at-once`). In a shell by
    /// `exec`, `stop` stops the container; `hup-late` hangs the shell up
    /// while `status` still says it runs, once more.
    const FAKE_PCT: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/pct-calls"
if [ "$(cat "$d/pct-mode" 2>/dev/null)" = nonroot ]; then
  echo "ipcc_send_rec[1] failed: Permission denied" >&2
  echo "Unable to load access control list: Permission denied" >&2; exit 13
fi
set_state() { sed "1s/.*/$2/" "$d/ct/$1" > "$d/tmp-$1" && mv "$d/tmp-$1" "$d/ct/$1"; }
missing() { echo "Configuration file 'nodes/pve/lxc/$1.conf' does not exist" >&2; exit 2; }
case "$1" in
  list) [ -f "$d/pct-warning" ] && cat "$d/pct-warning" >&2
    first=1
    for f in "$d"/ct/*; do [ -f "$f" ] || continue
      [ $first = 1 ] && printf '%-10s %-10s %-12s %-20s\n' VMID Status Lock Name; first=0
      printf '%-10s %-10s %-12s %-20s\n' "$(basename "$f")" "$(sed -n 1p "$f")" "$(sed -n 2p "$f")" "$(sed -n 3p "$f")"
    done ;;
  status) [ -f "$d/ct/$2" ] || missing "$2"
    echo "status: $(sed -n 1p "$d/ct/$2")"
    if [ -f "$d/stopping-$2" ]; then rm "$d/stopping-$2"; set_state "$2" stopped; fi ;;
  config) [ -f "$d/ct/$2" ] || missing "$2"
    [ -f "$d/pct-warning" ] && cat "$d/pct-warning" >&2
    cat "$d/conf/$2" 2>/dev/null ;;
  start|shutdown|stop|reboot) [ -f "$d/ct/$2" ] || missing "$2"
    lock=$(sed -n 2p "$d/ct/$2")
    if [ -n "$lock" ]; then echo "CT is locked ($lock)" >&2; exit 255; fi
    state=$(sed -n 1p "$d/ct/$2")
    case "$1" in
      start) [ "$state" = running ] && { echo "CT $2 already running" >&2; exit 255; }; set_state "$2" running ;;
      shutdown) [ "$state" = running ] || { echo "CT $2 not running" >&2; exit 255; }
        if [ -f "$d/stubborn-$2" ]; then [ "$(cat "$d/stubborn-$2")" = at-once ] || sleep 2; echo "command 'lxc-stop -n $2 --nokill --timeout 60' failed: exit code 1" >&2; exit 255; fi
        set_state "$2" stopped ;;
      stop) set_state "$2" stopped ;;
      reboot) [ "$state" = running ] || { echo "VM $2 not running" >&2; exit 255; } ;;
    esac ;;
  exec) id=$2; shift 2; [ "$1" = "--" ] && shift
    [ "$(sed -n 1p "$d/ct/$id")" = running ] || { echo "container '$id' not running!" >&2; exit 255; }
    echo "inside $id: $*"
    read line
    case "$line" in
      hup-late*) : > "$d/stopping-$id"; exit 129 ;;
      stop*) set_state "$id" stopped; exit 137 ;;
      *) exit 0 ;;
    esac ;;
esac
"##;

    /// A `qm` that answers from the files in `state/`: a machine per
    /// `state/vm/<vmid>` (its state and its name, a line each) with its
    /// config in `state/qconf/<vmid>` (a `lock:` there refuses every
    /// action). Every call is noted in `state/qm-calls`. The guest agent
    /// of a running machine answers what `state/agent-<vmid>` has; with
    /// no such file it does not answer, at once or (`state/agent-hangs`)
    /// never. `state/stubborn-<vmid>` has one not shut down, after a
    /// wait. `terminal` is the serial console: attached while
    /// `state/console-<vmid>` is there; a line with Ctrl+O leaves it,
    /// `stop` stops the machine under it.
    const FAKE_QM: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
echo "$*" >> "$d/qm-calls"
if [ "$(cat "$d/pct-mode" 2>/dev/null)" = nonroot ]; then
  echo "ipcc_send_rec[1] failed: Permission denied" >&2
  echo "Unable to load access control list: Permission denied" >&2; exit 13
fi
st() { sed -n 1p "$d/vm/$1"; }
set_state() { sed "1s/.*/$2/" "$d/vm/$1" > "$d/tmp-$1" && mv "$d/tmp-$1" "$d/vm/$1"; }
missing() { echo "Configuration file 'nodes/pve/qemu-server/$1.conf' does not exist" >&2; exit 2; }
row() { printf '%10s %-20s %-10s %-10s %12s %-10s\n' "$@"; }
case "$1" in
  list) first=1
    for f in "$d"/vm/*; do [ -f "$f" ] || continue
      [ $first = 1 ] && row VMID NAME STATUS 'MEM(MiB)' 'BOOTDISK(GiB)' PID; first=0
      row "$(basename "$f")" "$(sed -n 2p "$f")" "$(sed -n 1p "$f")" 2048 32.00 0
    done ;;
  status) [ -f "$d/vm/$2" ] || missing "$2"
    s=$(st "$2"); echo "name: $(sed -n 2p "$d/vm/$2")"; echo "qmpstatus: $s"
    case $s in stopped) echo "status: stopped" ;; *) echo "status: running" ;; esac ;;
  config) [ -f "$d/vm/$2" ] || missing "$2"; cat "$d/qconf/$2" 2>/dev/null ;;
  guest) [ -f "$d/vm/$3" ] || missing "$3"
    [ "$(st "$3")" = stopped ] && { echo "VM $3 is not running" >&2; exit 2; }
    grep -q '^agent:' "$d/qconf/$3" || { echo "No QEMU guest agent configured" >&2; exit 255; }
    if [ -f "$d/agent-$3" ]; then cat "$d/agent-$3"; exit 0; fi
    [ -f "$d/agent-hangs" ] && sleep 30
    echo "QEMU guest agent is not running" >&2; exit 255 ;;
  start|shutdown|stop|reboot|suspend|resume) [ -f "$d/vm/$2" ] || missing "$2"
    lock=$(sed -n 's/^lock: //p' "$d/qconf/$2")
    if [ -n "$lock" ]; then echo "VM is locked ($lock)" >&2; exit 255; fi
    s=$(st "$2")
    case "$1" in
      start) [ "$s" = stopped ] || { echo "VM $2 already running" >&2; exit 255; }; set_state "$2" running ;;
      shutdown) [ "$s" = running ] || { echo "VM $2 not running" >&2; exit 255; }
        if [ -f "$d/stubborn-$2" ]; then sleep 2; echo "VM quit/powerdown failed - got timeout" >&2; exit 255; fi
        set_state "$2" stopped ;;
      stop) set_state "$2" stopped ;;
      reboot) [ "$s" = running ] || { echo "VM $2 not running" >&2; exit 255; } ;;
      suspend) [ "$s" = running ] || { echo "VM $2 not running" >&2; exit 255; }; set_state "$2" paused ;;
      resume) set_state "$2" running ;;
    esac ;;
  terminal) id=$2; [ -f "$d/vm/$id" ] || missing "$id"
    [ "$(st "$id")" = stopped ] && { echo "VM $id not running" >&2; exit 255; }
    grep -q '^serial[0-3]: socket' "$d/qconf/$id" || { echo "unable to find a serial interface" >&2; exit 255; }
    echo "socat UNIX-CONNECT:/var/run/qemu-server/$id.serial0 STDIO,raw,echo=0,escape=0x0f" > "$d/console-$id"
    echo "starting serial terminal on interface serial0 (press Ctrl+O to exit)"
    while read line; do
      case "$line" in
        *$(printf '\017')*) break ;;
        stop*) set_state "$id" stopped; break ;;
        *) echo "guest $id heard: $line" ;;
      esac
    done
    rm -f "$d/console-$id"; exit 0 ;;
esac
"##;

    /// `pgrep -f <pattern>` over the command lines a node has: the QEMU
    /// of every machine, which names the socket of its serial port whether
    /// anyone is attached or not; the `socat` of each console that is open
    /// (`state/console-<vmid>`, written by the stand-in `qm terminal` or by
    /// a test for someone else on the node); and the shell that runs the
    /// check, with the pattern itself in its line.
    const FAKE_PGREP: &str = r##"#!/bin/sh
d=$(dirname "$0")/state
{
  for c in "$d"/qconf/*; do
    [ -f "$c" ] || continue
    i=${c##*/}
    echo "/usr/bin/kvm -id $i -name vm$i,debug-threads=on -chardev socket,id=serial0,path=/var/run/qemu-server/$i.serial0,server=on,wait=off -device isa-serial,chardev=serial0"
    echo "/usr/bin/perl /usr/sbin/qm terminal $i"
  done
  for f in "$d"/console-*; do [ -f "$f" ] && cat "$f"; done
  echo "sh -c if pgrep -f \"$2\" >/dev/null 2>&1; then exit 75; fi; exec qm terminal"
} | grep -E -q -- "$2"
"##;

    const FAKE_PVEVERSION: &str =
        "#!/bin/sh\necho \"pve-manager/9.3.1/0123456789abcdef (running kernel: 6.14.11-4-pve)\"\n";

    /// What a container's own addresses are asked of, as root.
    /// `lxc-info -n <vmid> -pH`: the container's first process.
    const FAKE_LXC_INFO: &str = "#!/bin/sh\necho 4242\n";
    /// `nsenter -t 4242 -n ip -o addr show`, in a container that runs
    /// Docker: its bridges first, its own device after five of them.
    const FAKE_NSENTER: &str = concat!(
        "#!/bin/sh\n[ \"$*\" = \"-t 4242 -n ip -o addr show\" ] || exit 1\ncat <<'END'\n",
        include_str!("pve-samples/ip-addr-docker-inside-SYNTHETIC.txt"),
        "END\n"
    );

    /// The tools the fakes and the script use.
    const TOOLS: &[&str] = &[
        "sh", "cat", "dirname", "ls", "sed", "mv", "rm", "sleep", "grep", "head", "date",
        "basename", "timeout",
    ];

    /// A directory that is all there is on `PATH`: the tools, a fake
    /// `docker` (unless `docker` is false) and `sudo`, and their state.
    struct Bin {
        dir: PathBuf,
    }

    impl Bin {
        fn new(docker: bool) -> Self {
            Self::with(docker, false)
        }

        /// With a fake `pct` (and `pveversion`) too, when `pct`.
        fn with(docker: bool, pct: bool) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let dir = std::env::temp_dir().join(format!("elti-fake-docker-{}", Id::new_v4()));
            std::fs::create_dir_all(dir.join("state/c")).unwrap();
            std::fs::create_dir_all(dir.join("state/ct")).unwrap();
            std::fs::create_dir_all(dir.join("state/conf")).unwrap();
            std::fs::create_dir_all(dir.join("state/vm")).unwrap();
            std::fs::create_dir_all(dir.join("state/qconf")).unwrap();
            for tool in TOOLS {
                let found = std::process::Command::new("/bin/sh")
                    .args(["-c", &format!("command -v {tool}")])
                    .output()
                    .unwrap();
                let path = String::from_utf8_lossy(&found.stdout).trim().to_owned();
                assert!(!path.is_empty(), "{tool} is not on this computer");
                std::os::unix::fs::symlink(path, dir.join(tool)).unwrap();
            }
            let mut fakes = vec![("sudo", FAKE_SUDO)];
            if docker {
                fakes.push(("docker", FAKE_DOCKER));
            }
            if pct {
                fakes.push(("pct", FAKE_PCT));
                fakes.push(("pveversion", FAKE_PVEVERSION));
            }
            for (name, text) in fakes {
                let path = dir.join(name);
                std::fs::write(&path, text).unwrap();
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            Self { dir }
        }

        fn state(&self) -> PathBuf {
            self.dir.join("state")
        }

        /// A container, running or not.
        fn container(&self, id: &str, name: &str, running: bool, bash: bool) {
            let status = if running { "running" } else { "exited" };
            let json = format!(
                r#"{{"Id":"{id}","Name":"/{name}","State":{{"Status":"{status}","ExitCode":0,"OOMKilled":false,"StartedAt":"2026-12-05T08:47:00Z","FinishedAt":"2026-12-05T09:00:00Z"}},"Config":{{"Image":"ghcr.io/acme/{name}:1.42","User":"node","WorkingDir":"/app","Labels":{{"com.docker.compose.project":"acme","com.docker.compose.service":"{name}"}}}},"RestartCount":0,"NetworkSettings":{{"Ports":{{}}}}}}"#
            );
            std::fs::write(self.state().join(format!("c/{id}.json")), json).unwrap();
            if bash {
                std::fs::write(self.state().join(format!("bash-{id}")), "").unwrap();
            }
        }

        /// A Proxmox container: its state, its lock (empty: none), its
        /// name, and what its config says besides.
        fn ct(&self, id: &str, state: &str, lock: &str, name: &str, config: &str) {
            self.set(&format!("ct/{id}"), &format!("{state}\n{lock}\n{name}\n"));
            self.set(
                &format!("conf/{id}"),
                &format!("arch: amd64\nhostname: {name}\n{config}"),
            );
        }

        /// A Proxmox node with virtual machines: `pct`, `qm`, and the
        /// `pgrep` that tells whether a console is attached.
        fn node() -> Self {
            let bin = Self::with(false, true);
            bin.add("qm", FAKE_QM);
            bin.add("pgrep", FAKE_PGREP);
            bin
        }

        /// One more program on `PATH`.
        fn add(&self, name: &str, text: &str) {
            use std::os::unix::fs::PermissionsExt;
            let path = self.dir.join(name);
            std::fs::write(&path, text).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        /// A virtual machine: its state, its name, and its config.
        fn vm(&self, id: &str, state: &str, name: &str, config: &str) {
            self.set(&format!("vm/{id}"), &format!("{state}\n{name}\n"));
            self.set(&format!("qconf/{id}"), &format!("name: {name}\n{config}"));
        }

        /// How many times `qm` was run with a command line beginning so.
        fn qm_calls(&self, begins: &str) -> usize {
            self.read("qm-calls")
                .lines()
                .filter(|l| l.starts_with(begins))
                .count()
        }

        /// How many times `pct` was run with a command line beginning so.
        fn pct_calls(&self, begins: &str) -> usize {
            self.read("pct-calls")
                .lines()
                .filter(|l| l.starts_with(begins))
                .count()
        }

        /// The engine tells that something happened to a container, now.
        fn told(&self, action: &str) {
            use std::io::Write;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs();
            let mut events = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.state().join("events"))
                .unwrap();
            writeln!(
                events,
                r#"{now} {{"Type":"container","Action":"{action}"}}"#
            )
            .unwrap();
        }

        fn set(&self, file: &str, text: &str) {
            std::fs::write(self.state().join(file), text).unwrap();
        }

        fn read(&self, file: &str) -> String {
            std::fs::read_to_string(self.state().join(file)).unwrap_or_default()
        }
    }

    impl Drop for Bin {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    struct Setup {
        bin: Bin,
        server: TestServer,
        client: Client,
        terminals: Arc<TerminalManager>,
        hosts: Arc<HostContainers>,
        host: Id,
        changes: mpsc::UnboundedReceiver<()>,
    }

    async fn setup(docker: bool) -> Setup {
        setup_on(Bin::new(docker)).await
    }

    /// A host that is a Proxmox node: `pct` and no Docker.
    async fn setup_pve() -> Setup {
        setup_on(Bin::with(false, true)).await
    }

    async fn setup_on(bin: Bin) -> Setup {
        let server = TestServer::start(Script {
            path: Some(bin.dir.clone()),
            ..Script::open()
        })
        .await;
        let client = Client::new();
        let host = client.host(&server, None, None);
        let terminals: Arc<TerminalManager> = Arc::default();
        let ctx = client.ctx.clone();
        let hosts = HostContainers::new(
            client.ctx.vault.clone(),
            terminals.clone(),
            move || ctx.clone(),
            None,
        );
        let seen = Arc::downgrade(&hosts);
        terminals.on_connected(move |host| {
            if let Some(hosts) = seen.upgrade() {
                hosts.session_opened(host);
            }
        });
        let (tx, changes) = mpsc::unbounded_channel();
        hosts.on_change(move || {
            let _ = tx.send(());
        });
        Setup {
            bin,
            server,
            client,
            terminals,
            hosts,
            host,
            changes,
        }
    }

    fn sink() -> (TerminalSink, mpsc::UnboundedReceiver<TerminalEvent>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
            rx,
        )
    }

    impl Setup {
        fn look(&self) -> Option<HostLook> {
            self.hosts
                .snapshot(&[self.host])
                .into_iter()
                .find(|h| h.host == self.host)
        }

        /// Waits until the host's look passes `ready`.
        async fn until(&mut self, ready: impl Fn(&HostLook) -> bool) -> HostLook {
            tokio::time::timeout(WAIT, async {
                loop {
                    if let Some(look) = self.look().filter(|l| ready(l)) {
                        return look;
                    }
                    tokio::select! {
                        _ = self.changes.recv() => {}
                        () = tokio::time::sleep(Duration::from_millis(50)) => {}
                    }
                }
            })
            .await
            .unwrap_or_else(|_| panic!("the host never got there: {:?}", self.look()))
        }

        async fn looked(&mut self) -> HostLook {
            self.until(|l| !matches!(l.state, HostState::NotLooked | HostState::Looking))
                .await
        }

        fn execs(&self) -> usize {
            self.server.seen_where(|s| matches!(s, Seen::Exec(_))).len()
        }

        fn sudo(&self, on: bool) {
            let saved = self.client.vault().host(self.host).unwrap();
            self.client
                .vault()
                .save_host(HostInput {
                    id: Some(saved.id),
                    label: saved.label,
                    address: saved.address,
                    port: saved.port,
                    username: saved.username,
                    password: SecretChange::Keep,
                    key_id: None,
                    group_id: None,
                    jump_host_id: None,
                    tags: vec![],
                    color: None,
                    agent_access: false,
                    forward_agent: None,
                    agent_socket: None,
                    containers_sudo: Some(on),
                    shell_integration: None,
                    journal: None,
                    monitor_off: None,
                    transport: None,
                    persistent_session: None,
                })
                .unwrap();
        }
    }

    async fn output_until(events: &mut mpsc::UnboundedReceiver<TerminalEvent>, wanted: &str) {
        let mut seen = String::new();
        tokio::time::timeout(WAIT, async {
            while !seen.contains(wanted) {
                match events.recv().await {
                    Some(TerminalEvent::Output(bytes)) => {
                        seen.push_str(&String::from_utf8_lossy(&bytes));
                    }
                    Some(TerminalEvent::Note(_)) => {}
                    other => panic!("{other:?} before {wanted:?}; output: {seen}"),
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("no {wanted:?} in {seen:?}"));
    }

    fn engine_of(look: &HostLook) -> &EngineReport {
        look.engines
            .iter()
            .find(|e| e.spec.kind == EngineKind::Docker)
            .expect("Docker on the host")
    }

    #[tokio::test]
    async fn a_session_to_a_host_lists_its_containers_over_that_session() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.bin.container("bbb222", "worker", false, false);
        s.bin.container("ccc333", "pg", true, false);
        assert!(s.look().unwrap().state == HostState::NotLooked);

        let (sink, _events) = sink();
        let _shell = s
            .terminals
            .open_ssh(&s.client.ctx, s.host, SIZE, sink, false)
            .await
            .unwrap();
        let look = s.looked().await;
        assert!(matches!(look.state, HostState::Looked { .. }), "{look:?}");
        assert!(look.session);
        let docker = engine_of(&look);
        assert_eq!(docker.version.as_deref(), Some("27.3.1"));
        assert!(docker.problem.is_none());
        assert_eq!(docker.spec.host, Some(s.host));
        assert_eq!(docker.spec.id, host_engine_id(s.host, EngineKind::Docker));
        let mut names: Vec<_> = docker.containers.iter().map(|c| c.name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, ["api", "pg", "worker"]);
        // Over the session's connection: no second one was made for it.
        assert_eq!(s.server.connections(), 1);
        // A warning ps printed beside its IDs is not asked about as one.
        let calls = s.bin.read("calls");
        let inspect = calls.lines().find(|l| l.starts_with("inspect")).unwrap();
        assert_eq!(inspect, "inspect aaa111 bbb222 ccc333", "{calls}");

        // The running ones are asked whether they have bash.
        let look = s
            .until(|l| {
                l.engines
                    .iter()
                    .flat_map(|e| &e.containers)
                    .filter(|c| c.running())
                    .all(|c| c.has_bash.is_some())
            })
            .await;
        let bash: Vec<_> = engine_of(&look)
            .containers
            .iter()
            .map(|c| (c.name.as_str(), c.has_bash))
            .collect();
        assert!(bash.contains(&("api", Some(true))), "{bash:?}");
        assert!(bash.contains(&("pg", Some(false))), "{bash:?}");
        assert!(bash.contains(&("worker", None)), "{bash:?}");
    }

    #[tokio::test]
    async fn a_container_started_while_a_host_was_listed_is_not_missed() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.bin.set("hold", "");
        let (sink, _events) = sink();
        let _shell = s
            .terminals
            .open_ssh(&s.client.ctx, s.host, SIZE, sink, false)
            .await
            .unwrap();
        tokio::time::timeout(WAIT, async {
            while !s.bin.state().join("listed").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("never listed");
        // Started once `ps` has listed, before the engine is asked for its
        // events: only the events from the look's own start tell it.
        s.bin.container("bbb222", "worker", true, false);
        s.bin.told("start");
        s.bin.set("go", "");
        let look = s
            .until(|l| {
                matches!(l.state, HostState::Looked { .. })
                    && l.engines.iter().any(|e| e.containers.len() == 2)
            })
            .await;
        assert!(look.session);
        let calls = s.bin.read("calls");
        assert!(calls.contains("events --since "), "{calls}");
        // Listed by the look, then once more for what the engine told.
        let lists = calls.lines().filter(|l| l.starts_with("ps")).count();
        assert_eq!(lists, 2, "{calls}");
    }

    #[tokio::test]
    async fn asking_for_a_host_without_a_session_connects_and_says_what_helps() {
        let mut s = setup(true).await;
        s.bin.set("mode", "denied");
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        assert!(!look.session);
        let docker = engine_of(&look);
        let problem = docker.problem.as_ref().expect("no access");
        assert_eq!(problem.reason.code, "hostNoAccessGroup");
        // The user of that host, as saved.
        assert_eq!(
            problem.actions[0],
            EngineAction::CopyCommand {
                command: "sudo usermod -aG docker tester".into()
            }
        );
        // The connection made for it is closed again.
        assert_eq!(s.server.connections(), 1);
        tokio::time::timeout(WAIT, async {
            while s.terminals.hosts_open().contains(&s.host) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();

        // Docker not running there.
        s.bin.set("mode", "down");
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| {
                l.engines
                    .first()
                    .and_then(|e| e.problem.as_ref())
                    .map(|p| p.reason.code.as_str())
                    == Some("hostEngineNotRunning")
            })
            .await;
        assert!(matches!(look.state, HostState::Looked { .. }));
    }

    #[tokio::test]
    async fn sudo_n_is_used_only_where_the_user_allowed_it_and_a_password_is_said() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.hosts.look_on(s.host);
        s.looked().await;
        assert!(s.bin.read("sudo").is_empty(), "sudo without being allowed");

        s.sudo(true);
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| l.engines.first().is_some_and(|e| e.spec.sudo))
            .await;
        assert!(engine_of(&look).problem.is_none());
        assert!(
            s.bin.read("sudo").contains("-n docker ps"),
            "{}",
            s.bin.read("sudo")
        );

        s.bin.set("sudo-password", "");
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| l.engines.first().is_some_and(|e| e.problem.is_some()))
            .await;
        assert_eq!(
            engine_of(&look).problem.as_ref().unwrap().reason.code,
            "hostSudoRefused"
        );
    }

    #[tokio::test]
    async fn a_host_without_docker_or_podman_is_not_looked_at_again_until_asked() {
        // Where an engine is installed for real, the script would find it.
        let installed = [
            "/usr/local/bin",
            "/opt/homebrew/bin",
            "/snap/bin",
            "/usr/sbin",
            "/sbin",
        ]
        .iter()
        .flat_map(|dir| {
            host_engines::ALL
                .iter()
                .map(move |engine| Path::new(dir).join(engine.kind().program()))
        })
        .any(|path| path.exists());
        if installed {
            return;
        }
        let s = setup(false).await;
        let file = s.bin.dir.join("memory.json");
        let remembering = HostContainers::new(
            s.client.ctx.vault.clone(),
            s.terminals.clone(),
            {
                let ctx = s.client.ctx.clone();
                move || ctx.clone()
            },
            Some(file.clone()),
        );
        remembering.look_on(s.host);
        tokio::time::timeout(WAIT, async {
            while !matches!(
                remembering.snapshot(&[s.host]).first().map(|h| &h.state),
                Some(HostState::NoEngine { .. })
            ) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("never found that there is no engine");
        assert!(file.exists());

        // A later run: a session to the host does not ask it by itself, and
        // the host is not listed for nothing.
        let later = HostContainers::new(
            s.client.ctx.vault.clone(),
            s.terminals.clone(),
            {
                let ctx = s.client.ctx.clone();
                move || ctx.clone()
            },
            Some(file),
        );
        let before = s.execs();
        later.session_opened(s.host);
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(
            s.execs(),
            before,
            "a host with no engine was asked by itself"
        );
        assert!(
            later.snapshot(&[]).is_empty(),
            "listed, though it has nothing"
        );

        // Asked, it is looked at again.
        later.look_on(s.host);
        tokio::time::timeout(WAIT, async {
            while s.execs() == before {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("not asked when the user asked");
    }

    #[tokio::test]
    async fn a_shell_in_a_container_on_a_host_says_when_the_container_stopped() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = engine_of(&look).spec.clone();
        let command = exec_command(&spec, "aaa111", "0", "/app", &["bash".into()]);
        let check = s
            .hosts
            .end_check(spec, "aaa111".into(), "api".into(), "staging-api".into());
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, Some(check))
            .await
            .unwrap();
        // A terminal of its own size, and docker exec -it of the container.
        output_until(&mut events, "inside aaa111: bash").await;
        // A container's tab is not a session to the host: nothing else is
        // asked over it, and the host is not called followed for it.
        assert!(s.terminals.connection(s.host).is_none());
        assert!(s.terminals.hosts_open().is_empty());
        assert!(s.server.seen().contains(&Seen::Pty { cols: 80, rows: 24 }));
        let args = s.bin.read("exec-args");
        assert!(args.contains("-e TERM=xterm-256color"), "{args}");
        assert!(args.contains("-u 0") && args.contains("-w /app"), "{args}");

        s.terminals.write(id, b"stop\n".to_vec()).unwrap();
        let closed = tokio::time::timeout(WAIT, async {
            loop {
                match events.recv().await {
                    Some(TerminalEvent::Closed {
                        exit_code, error, ..
                    }) => return (exit_code, error),
                    Some(_) => {}
                    None => panic!("no end"),
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(closed.0, Some(137));
        let error = closed.1.expect("why it ended");
        assert_eq!(error.code, "containerStopped");
        assert_eq!(error.args["code"], "137");
        assert_eq!(error.args["why"], "killed");
        assert_eq!(error.args["name"], "api");

        // The list says it at once, though nothing follows the engine there.
        let now = s.hosts.reports();
        let api = &now[0].containers[0];
        assert!(!api.running() && api.exit_code == Some(137));
        assert_eq!(api.has_bash, Some(true), "what was known of bash is kept");
    }

    /// A shell in container aaa111 on the host, by `docker exec -it`, told
    /// when the container stopped; `typed` is written into it once it runs.
    /// The exit code, the reason given, and how long the end took.
    async fn host_shell_ended(
        s: &mut Setup,
        typed: &str,
    ) -> (Option<u32>, Option<Described>, Duration) {
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = engine_of(&look).spec.clone();
        let command = exec_command(&spec, "aaa111", "0", "/app", &["bash".into()]);
        let check = s
            .hosts
            .end_check(spec, "aaa111".into(), "api".into(), "staging-api".into());
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, Some(check))
            .await
            .unwrap();
        output_until(&mut events, "inside aaa111: bash").await;
        let typed_at = std::time::Instant::now();
        s.terminals
            .write(id, format!("{typed}\n").into_bytes())
            .unwrap();
        tokio::time::timeout(WAIT, async {
            loop {
                match events.recv().await {
                    Some(TerminalEvent::Closed {
                        exit_code, error, ..
                    }) => return (exit_code, error, typed_at.elapsed()),
                    Some(_) => {}
                    None => panic!("no end"),
                }
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_container_whose_stop_the_host_tells_late_is_still_told_stopped() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        // The shell ends killed while the engine still says it runs.
        let (code, error, took) = host_shell_ended(&mut s, "stop-late").await;
        assert_eq!(code, Some(KILLED_WITH_ITS_CONTAINER));
        let error = error.expect("the stop is told");
        assert_eq!(error.code, "containerStopped");
        assert_eq!(error.args["code"], "137");
        assert!(s.bin.read("calls").contains("wait aaa111"));
        assert!(took < STOP_TOLD_WITHIN, "waited out the bound: {took:?}");
    }

    #[tokio::test]
    async fn a_shell_killed_alone_on_a_host_leaves_nothing_waiting_there() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        let (code, error, took) = host_shell_ended(&mut s, "killed").await;
        assert_eq!(code, Some(KILLED_WITH_ITS_CONTAINER));
        // It runs on: the shell's own end, told after at most the bound.
        assert_eq!(error, None);
        assert!(took >= STOP_TOLD_WITHIN, "{took:?}");
        // The host ended its `wait` itself.
        tokio::time::timeout(WAIT, async {
            while s.bin.state().join("waiting-aaa111").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("a wait was left running on the host");
        // An exit of its own (0, or 130 after Ctrl-C) waits for nothing.
        let calls = s.bin.read("calls");
        let (code, error, _) = host_shell_ended(&mut s, "bye").await;
        assert_eq!((code, error), (Some(0), None));
        assert_eq!(
            s.bin.read("calls").matches("wait ").count(),
            calls.matches("wait ").count()
        );
    }

    #[tokio::test]
    async fn asked_while_it_is_being_looked_at_a_host_is_looked_at_again() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, true);
        s.bin.set("hold", "");
        s.hosts.look_on(s.host);
        s.until(|l| l.state == HostState::Looking).await;
        // Not merely called: `ps` has listed, and waits to answer.
        tokio::time::timeout(WAIT, async {
            while !s.bin.state().join("listed").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("never listed");
        // A change on the host comes after that look listed: so, asked
        // meanwhile, the host is looked at once more when it is done.
        s.bin.container("bbb222", "worker", true, false);
        s.hosts.look_on(s.host);
        // Answered only once that ask is left for the look under way, so it
        // is that look that takes it up, not a fresh one after it.
        tokio::time::timeout(WAIT, async {
            while !lock(&s.hosts.state).again.contains_key(&s.host) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the second ask was never left for the look under way");
        s.bin.set("go", "");
        let look = s
            .until(|l| {
                matches!(l.state, HostState::Looked { .. })
                    && l.engines.iter().any(|e| e.containers.len() == 2)
            })
            .await;
        assert!(engine_of(&look).problem.is_none());
        let lists = s
            .bin
            .read("calls")
            .lines()
            .filter(|l| l.starts_with("ps"))
            .count();
        assert_eq!(lists, 2, "asked twice, so looked twice, and no more");
    }

    #[tokio::test]
    async fn start_runs_docker_start_on_the_host_and_lists_it_again() {
        let mut s = setup(true).await;
        s.bin.container("bbb222", "worker", false, false);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = engine_of(&look).spec.clone();
        assert!(!engine_of(&look).containers[0].running());
        s.hosts.start(&spec, "bbb222").await.unwrap();
        assert!(s.bin.read("calls").contains("start bbb222"));
        // Listed as running at once, though no session follows the host.
        assert!(s.hosts.reports()[0].containers[0].running());
        let now = s.hosts.inspect(&spec, "bbb222").await.unwrap().unwrap();
        assert!(now.running());
        assert_eq!(s.hosts.inspect(&spec, "gone").await, Ok(None));
    }

    #[tokio::test]
    async fn look_on_hosts_asks_every_host_and_cancel_stops_it() {
        let mut s = setup(true).await;
        s.bin.container("aaa111", "api", true, false);
        // The first host's key is known from a look before.
        s.hosts.look_on(s.host);
        s.looked().await;
        // A second host that never gets past its host key: someone who
        // walked away from the question.
        let stalled = TestServer::start(Script::open()).await;
        let other = s.client.host(&stalled, None, None);
        s.client
            .person
            .stall
            .store(true, std::sync::atomic::Ordering::SeqCst);
        s.hosts.sweep_all();
        assert_eq!(s.hosts.sweep().map(|w| w.total), Some(2));
        // Started again while it runs: the same one.
        s.hosts.sweep_all();
        tokio::time::timeout(WAIT, async {
            while s.hosts.sweep().map(|w| w.done) != Some(1) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the first host was not done");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            s.hosts.sweep(),
            Some(Sweep { done: 1, total: 2 }),
            "done while a host waits on a question"
        );
        s.hosts.cancel_sweep();
        tokio::time::timeout(WAIT, async {
            while s.hosts.sweep().is_some() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("Cancel did not stop it");
        // The question was withdrawn, and the host is as it was.
        let snapshot = s.hosts.snapshot(&[other]);
        let left = snapshot.iter().find(|h| h.host == other).unwrap();
        assert_eq!(left.state, HostState::NotLooked);
        // Both hosts' keys were asked about: the second never answered.
        assert_eq!(s.client.person.host_keys.lock().unwrap().len(), 2);
        drop(stalled);
    }

    fn pve_of(look: &HostLook) -> &EngineReport {
        look.engines
            .iter()
            .find(|e| e.spec.kind == EngineKind::ProxmoxLxc)
            .expect("Proxmox LXC on the host")
    }

    fn ct<'a>(report: &'a EngineReport, id: &str) -> &'a Container {
        report
            .containers
            .iter()
            .find(|c| c.id == id)
            .unwrap_or_else(|| panic!("no container {id} in {:?}", report.containers))
    }

    const STATIC_NET: &str = "net0: name=eth0,bridge=vmbr0,gw=192.0.2.1,hwaddr=BC:24:11:00:00:01,ip=192.0.2.10/24,type=veth\nostype: debian\n";
    const DHCP_NET: &str =
        "net0: name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:00:02,ip=dhcp,type=veth\nostype: alpine\n";

    /// Three containers: a running one, a stopped one whose name has a
    /// space, and a running one locked by a backup.
    fn three(s: &Setup) {
        s.bin.ct("100", "running", "", "web", STATIC_NET);
        s.bin.ct("101", "stopped", "", "my db", STATIC_NET);
        s.bin.ct(
            "102",
            "running",
            "backup",
            "mail.example.test-with-a-long-name",
            DHCP_NET,
        );
    }

    async fn closed(
        events: &mut mpsc::UnboundedReceiver<TerminalEvent>,
    ) -> (Option<u32>, Option<Described>) {
        tokio::time::timeout(WAIT, async {
            loop {
                match events.recv().await {
                    Some(TerminalEvent::Closed {
                        exit_code, error, ..
                    }) => return (exit_code, error),
                    Some(_) => {}
                    None => panic!("no end"),
                }
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_proxmox_node_lists_its_containers_with_what_their_configs_say() {
        let mut s = setup_pve().await;
        three(&s);
        // What pct writes beside its list about one container's config.
        s.bin.set(
            "pct-warning",
            "vm 100 - lxc.cgroup.devices.allow is deprecated, this will be a hard error in the future!\n",
        );
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        assert!(matches!(look.state, HostState::Looked { .. }), "{look:?}");
        let pve = pve_of(&look);
        assert!(pve.problem.is_none(), "{:?}", pve.problem);
        assert_eq!(pve.spec.name, "Proxmox LXC");
        assert_eq!(pve.spec.id, host_engine_id(s.host, EngineKind::ProxmoxLxc));
        assert_eq!(pve.version.as_deref(), Some("9.3.1"));
        assert_eq!(pve.containers.len(), 3, "the warning is not a container");
        let web = ct(pve, "100");
        assert_eq!((web.name.as_str(), web.image.as_str()), ("web", "debian"));
        assert!(web.running());
        assert_eq!(web.addresses, ["192.0.2.10"]);
        assert_eq!(web.target(), "id:100");
        let db = ct(pve, "101");
        assert_eq!(db.name, "my db");
        assert!(!db.running());
        assert_eq!(db.exit_code, None);
        let mail = ct(pve, "102");
        assert_eq!(mail.name, "mail.example.test-with-a-long-name");
        assert_eq!(mail.lock.as_deref(), Some("backup"));
        assert_eq!(mail.image, "alpine");
        assert!(mail.addresses.is_empty(), "DHCP names no address");
        // One pct for the list, one for each config (their files cannot
        // be read here), and none to ask about bash.
        assert_eq!(s.bin.pct_calls("list"), 1);
        assert_eq!(s.bin.pct_calls("config"), 3);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(s.bin.pct_calls("exec"), 0);
        // What can be done to them, and that they are asked again.
        assert_eq!(crate::containers::actions_of(&pve.spec).len(), 4);
        assert!(crate::containers::asked_again(&pve.spec));
        assert!(!crate::containers::takes_user(&pve.spec));
    }

    #[tokio::test]
    async fn a_node_without_containers_and_a_very_long_list_are_both_read() {
        let mut s = setup_pve().await;
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        // pct list prints nothing at all then, not even its header.
        let pve = pve_of(&look);
        assert!(pve.problem.is_none() && pve.containers.is_empty());

        for id in 1000..1300 {
            let state = if id % 4 == 0 { "stopped" } else { "running" };
            s.bin.set(
                &format!("ct/{id}"),
                &format!("{state}\n\nct-{id}.example.test\n"),
            );
        }
        s.hosts.look_on(s.host);
        let look = s.until(|l| pve_of_len(l) == 300).await;
        let pve = pve_of(&look);
        assert_eq!(pve.containers.iter().filter(|c| c.running()).count(), 225);
        assert_eq!(ct(pve, "1299").name, "ct-1299.example.test");
    }

    fn pve_of_len(look: &HostLook) -> usize {
        look.engines
            .iter()
            .filter(|e| e.spec.kind == EngineKind::ProxmoxLxc)
            .map(|e| e.containers.len())
            .sum()
    }

    /// Runs `command` as the host's login shell would, with `path` alone
    /// on `PATH`; what it printed.
    fn run_here(command: &str, path: &Path) -> String {
        let output = std::process::Command::new(path.join("sh"))
            .args(["-c", command])
            .env_clear()
            .env("PATH", path)
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    #[test]
    fn pct_is_found_in_usr_sbin_where_the_path_does_not_have_it() {
        use std::os::unix::fs::PermissionsExt;
        // Nothing but the tools on PATH; pct where root's tools are.
        let bin = Bin::new(false);
        let sbin = bin.dir.join("sbin");
        std::fs::create_dir_all(&sbin).unwrap();
        std::os::unix::fs::symlink(bin.state(), sbin.join("state")).unwrap();
        std::fs::write(sbin.join("pct"), FAKE_PCT).unwrap();
        std::fs::set_permissions(sbin.join("pct"), std::fs::Permissions::from_mode(0o755)).unwrap();
        bin.ct("100", "running", "", "web", STATIC_NET);

        let command = in_sh(&look_script(false, &[]));
        let Some(Answer::NoEngine) = parse_look(&run_here(&command, &bin.dir)) else {
            // pct (or Docker) is installed on this computer for real.
            return;
        };
        let there = command.replace(":/usr/sbin:", &format!(":{}:", sbin.display()));
        assert_ne!(there, command);
        let Some(Answer::Engines(found)) = parse_look(&run_here(&there, &bin.dir)) else {
            panic!("pct in /usr/sbin was not found");
        };
        let (kind, listed) = &found[0];
        assert_eq!(*kind, EngineKind::ProxmoxLxc);
        assert_eq!(listed.as_ref().unwrap().containers[0].name, "web");
    }

    #[test]
    fn as_root_the_configs_are_read_from_their_files_without_pct() {
        use std::os::unix::fs::PermissionsExt;
        let bin = Bin::with(false, true);
        let lxc_info = bin.dir.join("lxc-info");
        std::fs::write(&lxc_info, FAKE_LXC_INFO).unwrap();
        std::fs::set_permissions(&lxc_info, std::fs::Permissions::from_mode(0o755)).unwrap();
        let nsenter = bin.dir.join("nsenter");
        std::fs::write(&nsenter, FAKE_NSENTER).unwrap();
        std::fs::set_permissions(&nsenter, std::fs::Permissions::from_mode(0o755)).unwrap();
        bin.ct("100", "running", "", "web", "");
        bin.ct("101", "running", "", "dhcp", "");
        bin.ct("102", "stopped", "", "off", "");
        // /etc/pve/lxc, as root reads it: the description first, the
        // snapshots after the config itself.
        let files = bin.dir.join("etc-pve-lxc");
        std::fs::create_dir_all(&files).unwrap();
        std::fs::write(
            files.join("100.conf"),
            format!("#A description%3A with a colon\n#net9: name=x,ip=203.0.113.9/24\narch: amd64\nhostname: web\n{STATIC_NET}\n[before-upgrade]\nhostname: old\nostype: centos\nnet0: name=eth0,ip=198.51.100.1/24\n"),
        )
        .unwrap();
        std::fs::write(
            files.join("101.conf"),
            format!("hostname: dhcp\n{DHCP_NET}"),
        )
        .unwrap();
        std::fs::write(files.join("102.conf"), format!("hostname: off\n{DHCP_NET}")).unwrap();

        let command = in_sh(&look_script(false, &[]))
            .replace("/etc/pve/lxc/", &format!("{}/", files.display()));
        let printed = run_here(&command, &bin.dir);
        let Some(Answer::Engines(found)) = parse_look(&printed) else {
            panic!("no engines in {printed}");
        };
        let listing = found
            .iter()
            .find(|(kind, _)| *kind == EngineKind::ProxmoxLxc)
            .and_then(|(_, listed)| listed.as_ref().ok())
            .unwrap_or_else(|| panic!("no Proxmox LXC in {printed}"));
        let by_id = |id: &str| listing.containers.iter().find(|c| c.id == id).unwrap();
        // The config, not a snapshot of it, and not its description.
        assert_eq!(by_id("100").image, "debian");
        assert_eq!(by_id("100").addresses, ["192.0.2.10"]);
        // A running one on DHCP, with Docker inside: the address its own
        // device has now, not the first of Docker's bridges.
        assert_eq!(by_id("101").addresses, ["192.0.2.202"]);
        // A stopped one has none.
        assert!(by_id("102").addresses.is_empty());
        assert_eq!(by_id("102").image, "alpine");
        assert_eq!(bin.pct_calls("list"), 1);
        assert_eq!(bin.pct_calls("config"), 0, "{}", bin.read("pct-calls"));
    }

    #[tokio::test]
    async fn pct_runs_with_sudo_n_where_allowed_and_nothing_else_does() {
        let mut s = setup_pve().await;
        three(&s);
        // Not root, and no sudo: pct refuses, and what helps is said.
        s.bin.set("pct-mode", "nonroot");
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let problem = pve_of(&look).problem.clone().expect("not root");
        assert_eq!(problem.reason.code, "hostNeedsRoot");
        assert_eq!(problem.reason.args["user"], "tester");
        assert_eq!(problem.reason.args["name"], "Proxmox LXC");
        assert!(s.bin.read("sudo").is_empty(), "sudo without being allowed");

        s.bin.set("pct-mode", "");
        s.sudo(true);
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| {
                l.engines
                    .first()
                    .is_some_and(|e| e.spec.sudo && e.problem.is_none())
            })
            .await;
        assert_eq!(pve_of(&look).containers.len(), 3);
        let sudo = s.bin.read("sudo");
        assert!(sudo.contains("-n pct list"), "{sudo}");
        assert!(sudo.contains("-n pct config 100"), "{sudo}");
        // Only pct: a sudo that allows nothing else is not asked for more
        // (every refusal is logged on the host).
        assert!(sudo.lines().all(|l| l.starts_with("-n pct ")), "{sudo}");

        s.bin.set("sudo-password", "");
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| l.engines.first().is_some_and(|e| e.problem.is_some()))
            .await;
        assert_eq!(
            pve_of(&look).problem.as_ref().unwrap().reason.code,
            "hostSudoRefused"
        );
    }

    #[tokio::test]
    async fn a_shell_in_a_proxmox_container_is_pct_exec_and_says_when_it_stopped() {
        let mut s = setup_pve().await;
        three(&s);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = pve_of(&look).spec.clone();
        let command = exec_command(&spec, "100", "ignored", "", &["bash".into()]);
        assert!(
            command.contains("exec pct exec 100 -- env TERM=xterm-256color"),
            "{command}"
        );
        let check = s
            .hosts
            .end_check(spec.clone(), "100".into(), "web".into(), "pve".into());
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, Some(check))
            .await
            .unwrap();
        output_until(
            &mut events,
            "inside 100: env TERM=xterm-256color COLORTERM=truecolor bash",
        )
        .await;
        assert!(s.server.seen().contains(&Seen::Pty { cols: 80, rows: 24 }));

        s.terminals.write(id, b"stop\n".to_vec()).unwrap();
        let (code, error) = closed(&mut events).await;
        assert_eq!(code, Some(137));
        let error = error.expect("why it ended");
        assert_eq!(error.code, "containerStopped");
        assert_eq!(error.args["name"], "web");
        // Proxmox keeps no exit code of a container.
        assert_eq!(error.args["code"], "");
        // The list says it at once, with what was known of it kept.
        let reports = s.hosts.reports();
        let web = ct(&reports[0], "100");
        assert!(!web.running());
        assert_eq!((web.name.as_str(), web.image.as_str()), ("web", "debian"));

        // A folder to start in: by cd in the container's own sh.
        let command = exec_command(&spec, "102", "", "/srv/my app", &["sh".into()]);
        let (second, mut events) = self::sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, second, command, None)
            .await
            .unwrap();
        output_until(&mut events, "sh /srv/my app sh").await;
        s.terminals.write(id, b"bye\n".to_vec()).unwrap();
        assert_eq!(closed(&mut events).await, (Some(0), None));
    }

    #[tokio::test]
    async fn a_shell_hung_up_while_pct_still_says_running_is_told_stopped_once_it_is() {
        let mut s = setup_pve().await;
        three(&s);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = pve_of(&look).spec.clone();
        let command = exec_command(&spec, "100", "", "", &["bash".into()]);
        let check = s
            .hosts
            .end_check(spec, "100".into(), "web".into(), "pve".into());
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, Some(check))
            .await
            .unwrap();
        output_until(&mut events, "inside 100:").await;
        let statuses = s.bin.pct_calls("status");
        s.terminals.write(id, b"hup-late\n".to_vec()).unwrap();
        let (code, error) = closed(&mut events).await;
        assert_eq!(code, Some(129));
        assert_eq!(error.expect("the stop is told").code, "containerStopped");
        // Asked, waited for with pct status, and asked again.
        assert!(s.bin.pct_calls("status") >= statuses + 3);
    }

    #[tokio::test]
    async fn a_proxmox_container_is_started_shut_down_restarted_and_stopped_by_pct() {
        let mut s = setup_pve().await;
        three(&s);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = pve_of(&look).spec.clone();
        let running = |s: &Setup, id: &str| ct(&s.hosts.reports()[0], id).running();

        s.hosts
            .act(&spec, "101", "my db", ContainerAction::Start)
            .await
            .unwrap();
        assert_eq!(s.bin.pct_calls("start 101"), 1);
        // The list is right at once: nothing tells of it otherwise.
        assert!(running(&s, "101"));
        assert_eq!(ct(&s.hosts.reports()[0], "101").name, "my db");

        s.hosts
            .act(&spec, "101", "my db", ContainerAction::Restart)
            .await
            .unwrap();
        assert_eq!(s.bin.pct_calls("reboot 101 --timeout 60"), 1);
        assert!(running(&s, "101"));

        s.hosts
            .act(&spec, "101", "my db", ContainerAction::Shutdown)
            .await
            .unwrap();
        assert_eq!(s.bin.pct_calls("shutdown 101 --timeout 60"), 1);
        assert!(!running(&s, "101"));

        // One that does not shut down: said so, and it still runs.
        s.bin.set("stubborn-100", "");
        let error = s
            .hosts
            .act(&spec, "100", "web", ContainerAction::Shutdown)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerStillRunning");
        assert_eq!(error.args["seconds"], "60");
        assert!(running(&s, "100"));
        // A shutdown that fails at once was not waited for: why it failed
        // is said, not that the time ran out.
        s.bin.set("stubborn-100", "at-once");
        let error = s
            .hosts
            .act(&spec, "100", "web", ContainerAction::Shutdown)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerShutdownFailed");
        assert!(error.args["reason"].contains("lxc-stop"), "{error:?}");
        // Nor is a refusal: pct that answers only to root.
        s.bin.set("pct-mode", "nonroot");
        let error = s
            .hosts
            .act(&spec, "100", "web", ContainerAction::Shutdown)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerShutdownFailed");
        s.bin.set("pct-mode", "");
        assert!(running(&s, "100"));
        // Only by force, which is asked for by itself.
        assert_eq!(s.bin.pct_calls("stop 100"), 0);
        s.hosts
            .act(&spec, "100", "web", ContainerAction::ForceStop)
            .await
            .unwrap();
        assert_eq!(s.bin.pct_calls("stop 100"), 1);
        assert!(!running(&s, "100"));

        // Locked by a backup: nothing is done to it, and why is said.
        for action in [
            ContainerAction::Shutdown,
            ContainerAction::Restart,
            ContainerAction::ForceStop,
        ] {
            let error = s
                .hosts
                .act(&spec, "102", "mail", action)
                .await
                .unwrap_err()
                .describe();
            assert_eq!(error.code, "containerLocked", "{action:?}");
            assert_eq!(error.args["lock"], "backup");
            assert_eq!(error.args["name"], "mail");
        }
        assert!(running(&s, "102"));

        // Started already, by someone else: pct's own words.
        s.bin.ct("101", "running", "", "my db", STATIC_NET);
        let error = s
            .hosts
            .act(&spec, "101", "my db", ContainerAction::Start)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerStartFailed");
        assert_eq!(error.args["reason"], "CT 101 already running");
        // Gone meanwhile.
        let error = s
            .hosts
            .act(&spec, "999", "gone", ContainerAction::ForceStop)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerStopFailed");
        assert_eq!(error.args["action"], "forceStop");
        // Docker on a host offers no stop: it is not run as one.
        let docker = host_engine(&saved_host(false), EngineKind::Docker);
        assert!(
            s.hosts
                .act(&docker, "x", "x", ContainerAction::Shutdown)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_proxmox_list_is_asked_again_only_over_a_connection_already_open() {
        let mut s = setup_pve().await;
        three(&s);
        s.sudo(true);
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let spec = pve_of(&look).spec.clone();
        assert_eq!(s.bin.pct_calls("list"), 1);
        assert_eq!(s.bin.pct_calls("config"), 3);
        let connections = s.server.connections();

        // Nothing is open to the host: asking again connects to nothing.
        s.hosts.look_again(s.host);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(s.bin.pct_calls("list"), 1);
        assert_eq!(s.server.connections(), connections);

        // A tab in a container is a connection to the host: over that.
        let command = exec_command(&spec, "100", "", "", &["bash".into()]);
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, None)
            .await
            .unwrap();
        output_until(&mut events, "inside 100:").await;
        let connections = s.server.connections();
        // Someone starts one container, and makes another, on the node.
        s.bin.ct("101", "running", "", "my db", STATIC_NET);
        s.bin.ct("103", "running", "", "new", DHCP_NET);
        s.hosts.look_again(s.host);
        let look = s
            .until(|l| matches!(l.state, HostState::Looked { .. }) && pve_of_len(l) == 4)
            .await;
        let pve = pve_of(&look);
        assert!(ct(pve, "101").running());
        assert_eq!(
            s.server.connections(),
            connections,
            "no connection of its own"
        );
        assert_eq!(s.bin.pct_calls("list"), 2);
        // The configs known already are not asked for again (a pct each);
        // the new container's is.
        assert_eq!(s.bin.pct_calls("config"), 4, "{}", s.bin.read("pct-calls"));
        assert_eq!(s.bin.pct_calls("config 103"), 1);
        assert_eq!(ct(pve, "100").image, "debian");
        assert_eq!(ct(pve, "100").addresses, ["192.0.2.10"]);
        assert_eq!(ct(pve, "103").image, "alpine");
        // Not followed as a session is: no events to follow.
        assert!(lock(&s.hosts.state).following.is_empty());

        // The tab closed: nothing more is asked.
        s.terminals.write(id, b"bye\n".to_vec()).unwrap();
        closed(&mut events).await;
        tokio::time::timeout(WAIT, async {
            while s.terminals.any_connection(s.host).is_some() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the tab's connection never closed");
        s.hosts.look_again(s.host);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(s.bin.pct_calls("list"), 2);
    }

    fn vms_of(look: &HostLook) -> &EngineReport {
        look.engines
            .iter()
            .find(|e| e.spec.kind == EngineKind::ProxmoxVm)
            .expect("Proxmox VM on the host")
    }

    const AGENT_ANSWER: &str =
        include_str!("pve-samples/qm-guest-network-get-interfaces-running.json");
    const LINUX_VM: &str =
        "agent: 1\nnet0: virtio=BC:24:11:00:00:03,bridge=vmbr0\nostype: l26\nserial0: socket\n";
    const WINDOWS_VM: &str =
        "agent: 1\nnet0: virtio=BC:24:11:00:00:02,bridge=vmbr0\nostype: win10\n";

    /// The machines of the samples' node, and one more: a Windows one that
    /// is stopped with its agent turned off, a running Windows one whose
    /// agent is on and does not answer, a Linux one whose agent does and
    /// that has a serial port, and a running one locked by a backup.
    fn machines(s: &Setup) {
        s.bin.vm(
            "113",
            "stopped",
            "win11",
            "agent: enabled=0,fstrim_cloned_disks=1\nnet0: virtio=BC:24:11:00:00:01,bridge=vmbr0\nostype: win11\n",
        );
        s.bin.vm("119", "running", "win10", WINDOWS_VM);
        s.bin.vm("200", "running", "k8s-vm.example.test", LINUX_VM);
        s.bin.set("agent-200", AGENT_ANSWER);
        s.bin.vm(
            "201",
            "running",
            "db",
            "lock: backup\nostype: l26\nserial0: socket\n",
        );
    }

    async fn setup_node() -> Setup {
        setup_on(Bin::node()).await
    }

    /// Looks, and waits until every agent that is asked has been.
    async fn looked_and_asked(s: &mut Setup) -> HostLook {
        s.hosts.look_on(s.host);
        s.until(|l| {
            matches!(l.state, HostState::Looked { .. })
                && l.engines
                    .iter()
                    .filter(|e| e.spec.kind == EngineKind::ProxmoxVm)
                    .flat_map(|e| &e.containers)
                    .filter_map(|c| c.vm.as_ref().filter(|vm| vm.agent && c.running()))
                    .all(|vm| vm.agent_answers.is_some())
        })
        .await
    }

    #[tokio::test]
    async fn a_proxmox_node_lists_its_machines_and_asks_their_agents_after_the_list() {
        let mut s = setup_node().await;
        machines(&s);
        s.bin.ct("100", "running", "", "web", STATIC_NET);
        let look = looked_and_asked(&mut s).await;
        // Beside its containers, in a group of their own.
        assert_eq!(pve_of(&look).containers.len(), 1);
        let vms = vms_of(&look);
        assert!(vms.problem.is_none(), "{:?}", vms.problem);
        assert_eq!(vms.spec.name, "Proxmox VM");
        assert_eq!(vms.spec.id, host_engine_id(s.host, EngineKind::ProxmoxVm));
        assert_eq!(vms.spec.id, format!("ssh:{}:qm", s.host));
        assert_eq!(vms.version.as_deref(), Some("9.3.1"));
        assert_eq!(vms.containers.len(), 4);

        let win11 = ct(vms, "113");
        assert_eq!(
            (win11.name.as_str(), win11.image.as_str()),
            ("win11", "Windows 11")
        );
        assert!(!win11.running());
        let facts = win11.vm.as_ref().unwrap();
        // The line is there; the agent is off, and a stopped one is not asked.
        assert!(!facts.agent && !facts.serial && facts.config_known);
        assert_eq!(facts.agent_answers, None);
        assert_eq!(
            (facts.memory_mb, facts.disk_mb),
            (Some(2048), Some(32 * 1024))
        );

        // An agent that is on and does not answer: no address, no error.
        let win10 = ct(vms, "119");
        assert!(win10.running() && win10.addresses.is_empty());
        assert_eq!(win10.vm.as_ref().unwrap().agent_answers, Some(false));

        // One that answers: the address of the machine's own device.
        let linux = ct(vms, "200");
        assert_eq!(linux.name, "k8s-vm.example.test");
        assert_eq!(linux.image, "Linux");
        assert_eq!(linux.addresses, ["192.0.2.8"]);
        assert_eq!(linux.target(), "id:200");
        let facts = linux.vm.as_ref().unwrap();
        assert!(facts.serial && facts.agent);
        assert_eq!(facts.agent_answers, Some(true));

        let db = ct(vms, "201");
        assert_eq!(db.lock.as_deref(), Some("backup"));
        assert_eq!(db.vm.as_ref().unwrap().agent_answers, None, "no agent line");

        // One qm for the list, one for each config (their files cannot be
        // read here), and an agent asked only where it is on in a machine
        // that runs.
        assert_eq!(s.bin.qm_calls("list"), 1);
        assert_eq!(s.bin.qm_calls("config"), 4);
        assert_eq!(s.bin.qm_calls("guest cmd"), 2, "{}", s.bin.read("qm-calls"));
        assert_eq!(s.bin.qm_calls("guest cmd 119 network-get-interfaces"), 1);
        assert_eq!(s.bin.qm_calls("guest cmd 200 network-get-interfaces"), 1);
        assert_eq!(s.bin.qm_calls("guest exec"), 0);

        assert_eq!(crate::containers::actions_of(&vms.spec).len(), 6);
        assert!(crate::containers::asked_again(&vms.spec));
        assert!(crate::containers::is_console(&vms.spec));
        assert!(!crate::containers::is_console(&pve_of(&look).spec));
    }

    #[tokio::test]
    async fn an_agent_that_never_answers_does_not_hold_the_list() {
        let mut s = setup_node().await;
        machines(&s);
        s.bin.set("agent-hangs", "");
        let began = std::time::Instant::now();
        s.hosts.look_on(s.host);
        // Listed before the agents are done with.
        let look = s
            .until(|l| matches!(l.state, HostState::Looked { .. }))
            .await;
        assert!(
            began.elapsed() < Duration::from_millis(900),
            "{:?}",
            began.elapsed()
        );
        assert_eq!(vms_of(&look).containers.len(), 4);
        assert_eq!(
            ct(vms_of(&look), "119").vm.as_ref().unwrap().agent_answers,
            None
        );
        // Given up on after its time: no address, and the one after it is
        // asked all the same.
        let look = s
            .until(|l| ct(vms_of(l), "119").vm.as_ref().unwrap().agent_answers == Some(false))
            .await;
        assert!(ct(vms_of(&look), "119").addresses.is_empty());
        let look = s
            .until(|l| !ct(vms_of(l), "200").addresses.is_empty())
            .await;
        assert_eq!(ct(vms_of(&look), "200").addresses, ["192.0.2.8"]);
        assert!(vms_of(&look).problem.is_none());
    }

    #[test]
    fn as_root_the_machines_configs_are_read_from_their_files_without_qm() {
        let bin = Bin::node();
        bin.vm("200", "running", "k8s-vm.example.test", "");
        bin.vm("113", "stopped", "win11", "");
        let files = bin.dir.join("etc-pve-qemu-server");
        std::fs::create_dir_all(&files).unwrap();
        // The description first, the snapshots and what is pending after.
        std::fs::write(
            files.join("200.conf"),
            format!("#serial9%3A socket\n#agent: 0\n{LINUX_VM}\n[PENDING]\nserial0: /dev/ttyS0\n[before]\nostype: win10\nagent: 0\n"),
        )
        .unwrap();
        std::fs::write(files.join("113.conf"), "ostype: win11\nlock: snapshot\n").unwrap();
        let command = in_sh(&look_script(false, &[]))
            .replace("/etc/pve/qemu-server/", &format!("{}/", files.display()));
        let printed = run_here(&command, &bin.dir);
        let Some(Answer::Engines(found)) = parse_look(&printed) else {
            panic!("no engines in {printed}");
        };
        let listing = found
            .iter()
            .find(|(kind, _)| *kind == EngineKind::ProxmoxVm)
            .and_then(|(_, listed)| listed.as_ref().ok())
            .unwrap_or_else(|| panic!("no Proxmox VM in {printed}"));
        let by_id = |id: &str| listing.containers.iter().find(|c| c.id == id).unwrap();
        let linux = by_id("200");
        assert_eq!(linux.image, "Linux");
        let facts = linux.vm.as_ref().unwrap();
        assert!(facts.serial && facts.agent);
        assert_eq!(facts.macs, ["bc:24:11:00:00:03"]);
        assert_eq!(by_id("113").lock.as_deref(), Some("snapshot"));
        assert_eq!(bin.qm_calls("list"), 1);
        assert_eq!(bin.qm_calls("config"), 0, "{}", bin.read("qm-calls"));
    }

    #[tokio::test]
    async fn qm_runs_with_sudo_n_where_allowed_and_says_what_helps_where_not() {
        let mut s = setup_node().await;
        machines(&s);
        s.bin.set("pct-mode", "nonroot");
        s.hosts.look_on(s.host);
        let look = s.looked().await;
        let problem = vms_of(&look).problem.clone().expect("not root");
        assert_eq!(problem.reason.code, "hostNeedsRoot");
        assert_eq!(problem.reason.args["name"], "Proxmox VM");
        assert!(s.bin.read("sudo").is_empty(), "sudo without being allowed");

        s.bin.set("pct-mode", "");
        s.sudo(true);
        s.hosts.look_on(s.host);
        let look = s
            .until(|l| {
                l.engines
                    .iter()
                    .filter(|e| e.spec.kind == EngineKind::ProxmoxVm)
                    .flat_map(|e| &e.containers)
                    .any(|c| c.id == "200" && !c.addresses.is_empty())
            })
            .await;
        assert_eq!(ct(vms_of(&look), "200").addresses, ["192.0.2.8"]);
        let sudo = s.bin.read("sudo");
        assert!(sudo.contains("-n qm list"), "{sudo}");
        assert!(sudo.contains("-n qm config 200"), "{sudo}");
        assert!(
            sudo.contains("-n qm guest cmd 200 network-get-interfaces"),
            "{sudo}"
        );
        // Only pct and qm: a sudo that allows nothing else is asked no more.
        assert!(
            sudo.lines()
                .all(|l| l.starts_with("-n pct ") || l.starts_with("-n qm ")),
            "{sudo}"
        );
        let command = exec_command(&vms_of(&look).spec, "200", "", "", &[]);
        assert!(
            command.contains("exec sudo -n qm terminal 200"),
            "{command}"
        );
    }

    #[tokio::test]
    async fn the_console_of_a_machine_is_qm_terminal_left_with_ctrl_o_and_one_at_a_time() {
        let mut s = setup_node().await;
        machines(&s);
        let look = looked_and_asked(&mut s).await;
        let spec = vms_of(&look).spec.clone();
        let command = exec_command(&spec, "200", "ignored", "/ignored", &["bash".into()]);
        assert!(command.contains("exec qm terminal 200"), "{command}");
        let open = |s: &Setup| {
            let check =
                s.hosts
                    .end_check(spec.clone(), "200".into(), "k8s-vm".into(), "pve".into());
            let (sink, events) = sink();
            let terminals = s.terminals.clone();
            let ctx = s.client.ctx.clone();
            let (host, command) = (s.host, command.clone());
            async move {
                let id = terminals
                    .open_ssh_command(&ctx, host, SIZE, sink, command, Some(check))
                    .await
                    .unwrap();
                (id, events)
            }
        };
        let (id, mut events) = open(&s).await;
        output_until(&mut events, "starting serial terminal on interface serial0").await;
        assert!(s.server.seen().contains(&Seen::Pty { cols: 80, rows: 24 }));
        // What is typed goes to the guest as it is.
        s.terminals.write(id, b"root\n".to_vec()).unwrap();
        output_until(&mut events, "guest 200 heard: root").await;

        // A second one, while the first is attached: said, not left hanging.
        let (_, mut second) = open(&s).await;
        let (code, error) = closed(&mut second).await;
        assert_eq!(code, Some(75));
        let error = error.expect("why it did not open");
        assert_eq!(error.code, "vmConsoleBusy");
        assert_eq!(error.args["name"], "k8s-vm");
        assert_eq!(s.bin.qm_calls("terminal 200"), 1, "qm was not run for it");

        // Ctrl+O leaves it: an end of the user's own, with nothing to say.
        s.terminals.write(id, b"\x0f\n".to_vec()).unwrap();
        assert_eq!(closed(&mut events).await, (Some(0), None));
        assert!(ct(vms_of(&s.look().unwrap()), "200").running());

        // Free again; and the machine stopping under it is told as that.
        let (id, mut events) = open(&s).await;
        output_until(&mut events, "starting serial terminal").await;
        s.terminals.write(id, b"stop\n".to_vec()).unwrap();
        let (code, error) = closed(&mut events).await;
        assert_eq!(code, Some(0));
        let error = error.expect("why it ended");
        assert_eq!(error.code, "containerStopped");
        assert_eq!(error.args["kind"], "vm");
        assert_eq!(error.args["name"], "k8s-vm");
        let now = s.look().unwrap();
        let linux = ct(vms_of(&now), "200");
        assert!(!linux.running());
        // What its config said is kept; what its agent said is not.
        assert!(linux.vm.as_ref().unwrap().serial);
        assert!(linux.addresses.is_empty());
    }

    /// The check for a console that is taken finds the `socat` of that
    /// machine's console and nothing else: not the machine's own QEMU, whose
    /// command line names the same socket, and not the console of a machine
    /// whose VMID only begins the same.
    #[tokio::test]
    async fn a_console_is_taken_only_while_socat_holds_the_socket_of_that_machine() {
        let mut s = setup_node().await;
        machines(&s);
        let look = looked_and_asked(&mut s).await;
        let spec = vms_of(&look).spec.clone();
        let open = |s: &Setup| {
            let command = exec_command(&spec, "200", "", "", &[]);
            let check =
                s.hosts
                    .end_check(spec.clone(), "200".into(), "k8s-vm".into(), "pve".into());
            let (sink, events) = sink();
            let terminals = s.terminals.clone();
            let ctx = s.client.ctx.clone();
            let host = s.host;
            async move {
                let id = terminals
                    .open_ssh_command(&ctx, host, SIZE, sink, command, Some(check))
                    .await
                    .unwrap();
                (id, events)
            }
        };
        let state = s.bin.dir.join("state");
        let socat = |id: &str| {
            format!(
                "socat UNIX-CONNECT:/var/run/qemu-server/{id}.serial0 STDIO,raw,echo=0,escape=0x0f\n"
            )
        };

        // Someone on the node holds the console of machine 2000 and of 20:
        // neither is this one's, though both begin or end as its VMID does.
        std::fs::write(state.join("console-2000"), socat("2000")).unwrap();
        std::fs::write(state.join("console-20"), socat("20")).unwrap();
        let (id, mut events) = open(&s).await;
        output_until(&mut events, "starting serial terminal on interface serial0").await;
        s.terminals.write(id, b"\x0f\n".to_vec()).unwrap();
        assert_eq!(closed(&mut events).await, (Some(0), None));

        // Someone on the node holds this one's: said, and qm is not run.
        let before = s.bin.qm_calls("terminal 200");
        std::fs::write(state.join("console-200"), socat("200")).unwrap();
        let (_, mut events) = open(&s).await;
        let (code, error) = closed(&mut events).await;
        assert_eq!(code, Some(75));
        assert_eq!(error.expect("why it did not open").code, "vmConsoleBusy");
        assert_eq!(s.bin.qm_calls("terminal 200"), before);

        // Gone: it opens again.
        std::fs::remove_file(state.join("console-200")).unwrap();
        let (id, mut events) = open(&s).await;
        output_until(&mut events, "starting serial terminal on interface serial0").await;
        s.terminals.write(id, b"\x0f\n".to_vec()).unwrap();
        assert_eq!(closed(&mut events).await, (Some(0), None));
    }

    #[tokio::test]
    async fn a_machine_is_started_suspended_shut_down_and_stopped_by_qm() {
        let mut s = setup_node().await;
        machines(&s);
        let look = looked_and_asked(&mut s).await;
        let spec = vms_of(&look).spec.clone();
        let state = |s: &Setup, id: &str| ct(vms_of(&s.look().unwrap()), id).state;
        use crate::containers::ContainerState;

        s.hosts
            .act(&spec, "113", "win11", ContainerAction::Start)
            .await
            .unwrap();
        assert_eq!(s.bin.qm_calls("start 113"), 1);
        assert_eq!(state(&s, "113"), ContainerState::Running);
        assert_eq!(ct(vms_of(&s.look().unwrap()), "113").name, "win11");

        s.hosts
            .act(&spec, "200", "k8s", ContainerAction::Suspend)
            .await
            .unwrap();
        assert_eq!(state(&s, "200"), ContainerState::Paused);
        // Its agent is not there to answer while it is held.
        assert!(ct(vms_of(&s.look().unwrap()), "200").addresses.is_empty());
        s.hosts
            .act(&spec, "200", "k8s", ContainerAction::Resume)
            .await
            .unwrap();
        assert_eq!(state(&s, "200"), ContainerState::Running);
        assert_eq!(s.bin.qm_calls("suspend 200"), 1);
        assert_eq!(s.bin.qm_calls("resume 200"), 1);

        s.hosts
            .act(&spec, "200", "k8s", ContainerAction::Restart)
            .await
            .unwrap();
        assert_eq!(s.bin.qm_calls("reboot 200 --timeout 120"), 1);
        s.hosts
            .act(&spec, "200", "k8s", ContainerAction::Shutdown)
            .await
            .unwrap();
        assert_eq!(s.bin.qm_calls("shutdown 200 --timeout 120"), 1);
        assert_eq!(state(&s, "200"), ContainerState::Exited);

        // A guest that does not react: said so, with the time it was
        // given, and nothing is stopped by force for it.
        s.bin.set("stubborn-119", "");
        let error = s
            .hosts
            .act(&spec, "119", "win10", ContainerAction::Shutdown)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "vmStillRunning");
        assert_eq!(error.args["seconds"], "120");
        assert_eq!(error.args["name"], "win10");
        assert_eq!(state(&s, "119"), ContainerState::Running);
        assert_eq!(s.bin.qm_calls("stop"), 0);
        s.hosts
            .act(&spec, "119", "win10", ContainerAction::ForceStop)
            .await
            .unwrap();
        assert_eq!(s.bin.qm_calls("stop 119"), 1);
        assert_eq!(state(&s, "119"), ContainerState::Exited);

        // Locked by a backup: nothing is done to it, and why is said.
        for action in [
            ContainerAction::Shutdown,
            ContainerAction::Restart,
            ContainerAction::Suspend,
            ContainerAction::ForceStop,
        ] {
            let error = s
                .hosts
                .act(&spec, "201", "db", action)
                .await
                .unwrap_err()
                .describe();
            assert_eq!(error.code, "containerLocked", "{action:?}");
            assert_eq!(error.args["lock"], "backup");
        }
        assert_eq!(state(&s, "201"), ContainerState::Running);
        // Started already, by someone else: qm's own words.
        let error = s
            .hosts
            .act(&spec, "113", "win11", ContainerAction::Start)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerStartFailed");
        assert_eq!(error.args["reason"], "VM 113 already running");
        // Not suspended: nothing to let go on is qm's to say, too.
        let error = s
            .hosts
            .act(&spec, "999", "gone", ContainerAction::Suspend)
            .await
            .unwrap_err()
            .describe();
        assert_eq!(error.code, "containerSuspendFailed");
        // Containers cannot be suspended.
        assert!(
            s.hosts
                .act(&pve_of(&look).spec, "100", "x", ContainerAction::Suspend)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn asked_again_the_machines_are_listed_without_their_configs_or_agents() {
        let mut s = setup_node().await;
        machines(&s);
        s.sudo(true);
        let look = looked_and_asked(&mut s).await;
        let spec = vms_of(&look).spec.clone();
        assert_eq!(s.bin.qm_calls("config"), 4);
        assert_eq!(s.bin.qm_calls("guest cmd"), 2);
        // A console is a connection to the host: asked again over it.
        let command = exec_command(&spec, "200", "", "", &[]);
        let (sink, mut events) = sink();
        let id = s
            .terminals
            .open_ssh_command(&s.client.ctx, s.host, SIZE, sink, command, None)
            .await
            .unwrap();
        output_until(&mut events, "starting serial terminal").await;
        s.bin.vm("202", "running", "new", WINDOWS_VM);
        s.hosts.look_again(s.host);
        let look = s
            .until(|l| {
                matches!(l.state, HostState::Looked { .. })
                    && vms_of(l).containers.len() == 5
                    && ct(vms_of(l), "202")
                        .vm
                        .as_ref()
                        .unwrap()
                        .agent_answers
                        .is_some()
            })
            .await;
        assert_eq!(s.bin.qm_calls("list"), 2);
        // Only the new one's config, and only the new one's agent: those
        // asked a moment ago keep what they said.
        assert_eq!(s.bin.qm_calls("config"), 5, "{}", s.bin.read("qm-calls"));
        assert_eq!(s.bin.qm_calls("guest cmd"), 3, "{}", s.bin.read("qm-calls"));
        assert_eq!(s.bin.qm_calls("guest cmd 202"), 1);
        let vms = vms_of(&look);
        assert_eq!(ct(vms, "200").addresses, ["192.0.2.8"]);
        assert_eq!(ct(vms, "200").image, "Linux");
        assert_eq!(ct(vms, "201").lock.as_deref(), Some("backup"));
        assert_eq!(
            ct(vms, "119").vm.as_ref().unwrap().agent_answers,
            Some(false)
        );
        s.terminals.write(id, b"\x0f\n".to_vec()).unwrap();
        closed(&mut events).await;
    }
}
