//! Proxmox VM: the virtual machines of a Proxmox VE node, asked through its
//! own `qm` over SSH ([`super::host_engines::HostEngine`]), beside its
//! containers ([`super::pct`]).
//!
//! `qm list` gives the VMID, the name, the state, the memory and the boot
//! disk of each. What can be done with one is in its config: the operating
//! system (`ostype`), whether it has a serial port that is a socket
//! (`serial0: socket`), whether the guest agent is on (`agent: 1`), what
//! holds it locked. The configs are read from their files where they can
//! be (`/etc/pve/qemu-server/<vmid>.conf`, as root), and through
//! `qm config` otherwise, for a few seconds at most, as for containers.
//!
//! The addresses of a machine are known only to its guest agent. It is
//! asked after the list is on the screen ([`Qm::after_script`]), never
//! while it is made: an agent that is turned on and does not answer (a
//! Windows guest without its service) holds `qm` for seconds. Of what it
//! answers, the addresses of the machine's own network devices are taken,
//! found by the MAC addresses its config gives them: a guest that runs
//! Kubernetes has dozens of devices of its own making before and after.
//! No answer is no address, and no error.
//!
//! What opens in a terminal is the machine's serial console,
//! `qm terminal <vmid>`: it needs the serial port in the config and a getty
//! on it in the guest. Ctrl+O leaves it. One at a time can be attached to
//! a machine; a second would hang without a word, so it is refused first
//! ([`CONSOLE_BUSY`]). A machine without the port has nothing to open:
//! `qm guest exec` runs a command, and is no terminal.

use std::collections::HashMap;
use std::time::Duration;

use super::host_engines::{HostEngine, Said, quote};
use super::pct::{CONFIGS_WITHIN, READ_CONFIG, classify_pve, needs_root, parse_version};
use super::{
    Container, ContainerAction, ContainerState, EngineKind, EngineSpec, Failure, Inspected,
    Listing, Machine, Problem,
};
use crate::error::{Described, Error};
use crate::model::{Host, now_ms};

/// How long a machine is given to shut down by itself (`--timeout`), in
/// seconds: a guest that installs updates on its way down takes its time.
pub const SHUTDOWN_SECONDS: u64 = 120;

/// A shutdown that failed after at least this long ran out of that time
/// ([`super::pct::SHUTDOWN_WAITED`]).
#[cfg(not(test))]
const SHUTDOWN_WAITED: Duration = Duration::from_secs(SHUTDOWN_SECONDS - 5);
#[cfg(test)]
const SHUTDOWN_WAITED: Duration = Duration::from_millis(1500);

/// What the console's script ends with when the machine's serial console
/// is attached to already (EX_TEMPFAIL of sysexits).
pub const CONSOLE_BUSY: u32 = 75;

/// How long one machine's agent may take to answer, in seconds: `qm` gives
/// it three by itself, and takes one to start.
#[cfg(not(test))]
const AGENT_WITHIN: u64 = 6;
/// (Short in tests, where the stand-in for `qm` is waited out.)
#[cfg(test)]
const AGENT_WITHIN: u64 = 1;
/// An agent that did not answer is asked again after this long.
const ASK_SILENT_AFTER: i64 = 60_000;
/// One that answered is asked again after this long: addresses change seldom.
const ASK_ANSWERING_AFTER: i64 = 300_000;
/// How many addresses of one kind a device shows at most.
const EACH: usize = 2;

pub(crate) struct Qm;

/// One line of `qm list`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Row {
    pub id: String,
    pub name: String,
    pub status: String,
    pub memory_mb: Option<u64>,
    pub disk_mb: Option<u64>,
}

/// What a machine's config says that Elti shows or goes by.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Config {
    pub name: Option<String>,
    pub ostype: Option<String>,
    pub lock: Option<String>,
    /// A serial port that is a socket: `qm terminal` attaches to the first.
    pub serial: bool,
    /// The guest agent is turned on.
    pub agent: bool,
    pub template: bool,
    /// The MAC addresses of `net0`, `net1`, …, in lower case.
    pub macs: Vec<String>,
}

/// The rows of `qm list`
/// (`"%10s %-20s %-10s %-10s %12s %-10s\n"`: VMID, NAME, STATUS, MEM(MiB),
/// BOOTDISK(GiB), PID). A row begins with a VMID; its header and whatever
/// got in beside it are not rows. The name is what is between the VMID and
/// the last four words: one longer than its column is whole, and so is the
/// `VM 113` of a machine that has none.
pub(crate) fn parse_list(text: &str) -> Vec<Row> {
    text.lines().filter_map(parse_row).collect()
}

fn parse_row(line: &str) -> Option<Row> {
    let words: Vec<&str> = line.split_whitespace().collect();
    let (id, rest) = words.split_first()?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // Fewer words than columns: the state is what follows the name.
    if rest.len() < 5 {
        let (status, name) = rest.split_last()?;
        return Some(Row {
            id: (*id).to_owned(),
            name: name.join(" "),
            status: (*status).to_owned(),
            memory_mb: None,
            disk_mb: None,
        });
    }
    let (name, tail) = rest.split_at(rest.len() - 4);
    Some(Row {
        id: (*id).to_owned(),
        name: name.join(" "),
        status: tail[0].to_owned(),
        memory_mb: tail[1].parse().ok(),
        disk_mb: gib_to_mib(tail[2]),
    })
}

/// `300.00` (GiB, two decimals) in MiB, without floating point.
fn gib_to_mib(text: &str) -> Option<u64> {
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    let whole: u64 = whole.parse().ok()?;
    let hundredths: u64 = match part.len() {
        0 => 0,
        1 => part.parse::<u64>().ok()? * 10,
        _ => part.get(..2)?.parse().ok()?,
    };
    Some(whole * 1024 + hundredths * 1024 / 100)
}

/// A machine's config, as `qm config` prints it or as its file has it
/// (`key: value` a line; the file's `#` lines are its description).
pub(crate) fn parse_config(text: &str) -> Config {
    let mut config = Config::default();
    let mut macs: Vec<(u32, String)> = Vec::new();
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        let some = || Some(value.to_owned()).filter(|v| !v.is_empty());
        match key.trim() {
            "name" => config.name = some(),
            "ostype" => config.ostype = some(),
            "lock" => config.lock = some(),
            "template" => config.template = value == "1",
            "agent" => config.agent = agent_enabled(value),
            key if key.starts_with("serial") => {
                // `/dev/ttyS0` is a port of the node's passed through: no
                // console to attach to.
                let numbered = key["serial".len()..].parse::<u8>().is_ok_and(|n| n < 4);
                config.serial |= numbered && value == "socket";
            }
            key => {
                let Some(number) = key.strip_prefix("net").and_then(|n| n.parse::<u32>().ok())
                else {
                    continue;
                };
                // `virtio=BC:24:11:00:00:03,bridge=vmbr0`, or `macaddr=…`.
                let mac = value
                    .split(',')
                    .filter_map(|field| field.split_once('='))
                    .map(|(_, value)| value.trim())
                    .find(|value| is_mac(value));
                if let Some(mac) = mac {
                    macs.push((number, mac.to_ascii_lowercase()));
                }
            }
        }
    }
    macs.sort_by_key(|(number, _)| *number);
    config.macs = macs.into_iter().map(|(_, mac)| mac).collect();
    config
}

/// Whether `agent:` turns the agent on: `1`, `enabled=1`, either with more
/// after a comma (`enabled=0,fstrim_cloned_disks=1` turns it off, though
/// the line is there). A value that names no `enabled` leaves it off, as
/// Proxmox does.
fn agent_enabled(value: &str) -> bool {
    value
        .split(',')
        .map(str::trim)
        .enumerate()
        .find_map(|(at, field)| match field.split_once('=') {
            Some((key, on)) if key.trim() == "enabled" => Some(on.trim() == "1"),
            // The first field may be the value alone.
            None if at == 0 => Some(field == "1"),
            _ => None,
        })
        .unwrap_or(false)
}

fn is_mac(text: &str) -> bool {
    let parts: Vec<&str> = text.split(':').collect();
    parts.len() == 6
        && parts
            .iter()
            .all(|p| p.len() == 2 && p.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// An operating system as Proxmox's `ostype` names it, in words: `l26` is
/// Linux with a 2.6 kernel or later, which is every Linux there is.
pub(crate) fn os_name(ostype: &str) -> String {
    match ostype {
        "l26" => "Linux",
        "l24" => "Linux 2.4",
        "win11" => "Windows 11",
        "win10" => "Windows 10",
        "win8" => "Windows 8",
        "win7" => "Windows 7",
        "wvista" => "Windows Vista",
        "w2k8" => "Windows Server 2008",
        "w2k3" => "Windows Server 2003",
        "wxp" => "Windows XP",
        "w2k" => "Windows 2000",
        "solaris" => "Solaris",
        other => other,
    }
    .to_owned()
}

/// The addresses of a machine from what its guest agent answered to
/// `network-get-interfaces` (a JSON array of devices, each with its
/// `hardware-address` and `ip-addresses`): those of the devices whose MAC
/// address is one of `macs`, compared without regard to case, in the order
/// of `macs`, IPv4 first. Loopback and link-local addresses are no way to
/// reach it and are left out. `None` when the answer is not what the agent
/// gives.
pub(crate) fn agent_addresses(answer: &str, macs: &[String]) -> Option<Vec<String>> {
    let devices: serde_json::Value = serde_json::from_str(answer.trim()).ok()?;
    let devices = devices.as_array()?;
    let of = |mac: &str, v4: bool| -> Vec<String> {
        devices
            .iter()
            .filter(|device| {
                device["hardware-address"]
                    .as_str()
                    .is_some_and(|has| has.eq_ignore_ascii_case(mac))
            })
            .flat_map(|device| {
                device["ip-addresses"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            })
            .filter_map(|address| {
                address["ip-address"]
                    .as_str()?
                    .parse::<std::net::IpAddr>()
                    .ok()
            })
            .filter(|ip| ip.is_ipv4() == v4 && reaches(ip))
            .take(EACH)
            .map(|ip| ip.to_string())
            .collect()
    };
    let mut out: Vec<String> = (macs.iter().flat_map(|mac| of(mac, true)))
        .chain(macs.iter().flat_map(|mac| of(mac, false)))
        .collect();
    // Two devices given the same MAC answer twice.
    let mut seen = std::collections::HashSet::new();
    out.retain(|address| seen.insert(address.clone()));
    Some(out)
}

/// Whether `ip` is an address something else can reach the machine at.
fn reaches(ip: &std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => {
            !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified()
        }
        std::net::IpAddr::V6(ip) => {
            !ip.is_loopback() && !ip.is_unspecified() && (ip.segments()[0] & 0xffc0) != 0xfe80
        }
    }
}

/// A machine's state as `qm list` and `qm status --verbose` say it
/// (`qmpstatus`): stopped, running, paused, or what QEMU is in between.
fn state_of(status: &str) -> ContainerState {
    match status {
        "running" => ContainerState::Running,
        "stopped" => ContainerState::Exited,
        // Frozen where it is: by `qm suspend`, before a migration lets it
        // go, or by a disk that is full.
        "paused" | "suspended" | "prelaunch" | "inmigrate" | "postmigrate" | "io-error" => {
            ContainerState::Paused
        }
        // Anything else has a QEMU that runs.
        _ => ContainerState::Running,
    }
}

/// A machine from its row, and its config where that was read.
fn machine(row: &Row, config: Option<&Config>) -> Container {
    let name = Some(row.name.clone())
        .filter(|n| !n.is_empty())
        .or_else(|| config.and_then(|c| c.name.clone()))
        // As Proxmox names one without a name.
        .unwrap_or_else(|| format!("VM {}", row.id));
    Container {
        id: row.id.clone(),
        name,
        image: config
            .and_then(|c| c.ostype.as_deref())
            .map(os_name)
            .unwrap_or_default(),
        state: state_of(&row.status),
        exit_code: None,
        oom_killed: false,
        restarts: 0,
        started_at: None,
        finished_at: None,
        ports: Vec::new(),
        compose: None,
        user: String::new(),
        workdir: String::new(),
        has_bash: None,
        // Only its agent knows them, and it is asked after the list.
        addresses: Vec::new(),
        lock: config.and_then(|c| c.lock.clone()),
        by_id: true,
        vm: Some(Machine {
            config_known: config.is_some(),
            serial: config.is_some_and(|c| c.serial),
            agent: config.is_some_and(|c| c.agent),
            agent_answers: None,
            template: config.is_some_and(|c| c.template),
            memory_mb: row.memory_mb,
            disk_mb: row.disk_mb,
            macs: config.map(|c| c.macs.clone()).unwrap_or_default(),
            agent_asked_at: None,
        }),
    }
}

/// The config of `$i` as a part `@elti config $i`: from its file where
/// that can be read; else through `qm config`, while there is time, and
/// not for those `known` (their VMIDs, with a space between and around).
fn config_script(run: &str, known: &str) -> String {
    format!(
        "f=/etc/pve/qemu-server/$i.conf; if [ -r $f ]; then echo \"@elti config $i\"; {READ_CONFIG}; \
         elif case \"{known}\" in *\" $i \"*) false ;; esac && [ $(( $(date +%s 2>/dev/null) - ${{t0:-0}} )) -lt {CONFIGS_WITHIN} ]; \
         then echo \"@elti config $i\"; {run} config $i 2>/dev/null; fi"
    )
}

/// Whether the agent of `machine` is asked now: it runs, its agent is on,
/// its devices are known, and it was not asked a moment ago (`asked`: the
/// user asked, so that does not count).
fn agent_due(machine: &Container, asked: bool, now: i64) -> bool {
    let Some(vm) = &machine.vm else {
        return false;
    };
    if !machine.running() || !vm.agent || vm.macs.is_empty() {
        return false;
    }
    let numbered = machine.id.bytes().all(|b| b.is_ascii_digit());
    let after = match vm.agent_answers {
        None => 0,
        Some(false) => ASK_SILENT_AFTER,
        Some(true) => ASK_ANSWERING_AFTER,
    };
    numbered && (asked || vm.agent_asked_at.is_none_or(|at| now - at >= after))
}

impl HostEngine for Qm {
    fn kind(&self) -> EngineKind {
        EngineKind::ProxmoxVm
    }

    /// Either `@elti failed` and what `qm list` said, or the version of
    /// Proxmox VE, the list, and a config for each machine.
    fn list_script(&self, sudo: &str, known: &[&Container]) -> String {
        let run = format!("{sudo}qm");
        // Those whose config was read before: it is not asked for again.
        let known: String = known
            .iter()
            .filter(|c| c.vm.as_ref().is_some_and(|vm| vm.config_known))
            .filter(|c| c.id.bytes().all(|b| b.is_ascii_digit()))
            .map(|c| format!(" {}", c.id))
            .chain([" ".to_owned()])
            .collect();
        [
            format!("list=$({run} list 2>&1)"),
            "if [ $? -ne 0 ]; then echo \"@elti failed\"; echo \"$list\"; else echo \"@elti version\"".to_owned(),
            "pveversion 2>/dev/null".to_owned(),
            "echo \"@elti list\"; echo \"$list\"; t0=$(date +%s 2>/dev/null)".to_owned(),
            format!(
                "echo \"$list\" | while read -r i rest; do case $i in *[!0-9]*) continue ;; esac; [ -n \"$i\" ] || continue; {}; done; fi",
                config_script(&run, &known)
            ),
        ]
        .join("; ")
    }

    fn read_list(&self, said: &Said) -> Listing {
        let configs: HashMap<&str, Config> = said
            .parts("config")
            .map(|(id, text)| (id, parse_config(text)))
            .collect();
        Listing {
            version: said.part("version").and_then(parse_version),
            containers: parse_list(said.part("list").unwrap_or_default())
                .iter()
                .map(|row| machine(row, configs.get(row.id.as_str())))
                .collect(),
        }
    }

    fn classify(&self, said: &str) -> Failure {
        classify_pve(said)
    }

    /// `qm status --verbose` (its `qmpstatus` tells a paused machine from
    /// a running one, and it names the machine), and when the machine is
    /// there, its config.
    fn inspect_script(&self, run: &str, container: &str) -> String {
        let id = quote(container);
        format!(
            "i={id}; out=$({run} status $i --verbose 2>&1); rc=$?; echo \"@elti status $i\"; echo \"$out\"; \
             t0=$(date +%s 2>/dev/null); if [ $rc -eq 0 ]; then {}; fi; exit $rc",
            config_script(run, " ")
        )
    }

    fn read_inspect(&self, _ok: bool, printed: &str, said: &str) -> Inspected {
        let parts = Said::read(printed);
        let Some((id, told)) = parts.parts("status").next() else {
            return Err(self.classify(said));
        };
        // Its own lines, not those of the blocks under them (a tab each).
        let own = |key: &str| {
            told.lines()
                .filter(|line| !line.starts_with(char::is_whitespace))
                .find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))
                .map(str::trim)
                .filter(|value| !value.is_empty())
        };
        let Some(status) = own("qmpstatus").or_else(|| own("status")) else {
            // "Configuration file 'nodes/pve/qemu-server/999.conf' does not exist".
            if told.contains("does not exist") {
                return Ok(None);
            }
            return Err(self.classify(told));
        };
        let mib = |key: &str| {
            own(key)?
                .parse::<u64>()
                .ok()
                .map(|bytes| bytes / (1024 * 1024))
        };
        let config = parts
            .parts("config")
            .next()
            .map(|(_, text)| parse_config(text));
        let row = Row {
            id: id.to_owned(),
            name: own("name").unwrap_or_default().to_owned(),
            status: status.to_owned(),
            memory_mb: mib("maxmem"),
            disk_mb: mib("maxdisk"),
        };
        let mut now = machine(&row, config.as_ref());
        if now.lock.is_none() {
            now.lock = own("lock").map(str::to_owned);
        }
        Ok(Some(now))
    }

    /// What its config said, where that was not asked for this time, and
    /// what its agent answered, while it is in the state it answered in.
    fn keep(&self, now: &mut Container, before: &Container) {
        let (Some(vm), Some(was)) = (now.vm.as_mut(), before.vm.as_ref()) else {
            return;
        };
        if !vm.config_known && was.config_known {
            vm.config_known = true;
            vm.serial = was.serial;
            vm.agent = was.agent;
            vm.template = was.template;
            vm.macs.clone_from(&was.macs);
            now.image.clone_from(&before.image);
            // As the config said when it was last read; a look the user
            // asks for reads it again.
            now.lock = now.lock.take().or_else(|| before.lock.clone());
        }
        vm.memory_mb = vm.memory_mb.or(was.memory_mb);
        vm.disk_mb = vm.disk_mb.or(was.disk_mb);
        if now.state == before.state && vm.agent {
            vm.agent_answers = was.agent_answers;
            vm.agent_asked_at = was.agent_asked_at;
            now.addresses.clone_from(&before.addresses);
        }
        if now.name == format!("VM {}", now.id) && !before.name.is_empty() {
            now.name.clone_from(&before.name);
        }
    }

    /// `terminal <vmid>`: the serial console. No shell, user or folder is
    /// said to it: what answers there is the guest's own getty.
    fn shell_words(
        &self,
        container: &str,
        _user: &str,
        _cwd: &str,
        _shell: &[String],
    ) -> Vec<String> {
        vec!["terminal".to_owned(), container.to_owned()]
    }

    /// The console, unless something is attached to it already: `qm
    /// terminal` runs `socat UNIX-CONNECT:/var/run/qemu-server/<vmid>.serial0
    /// STDIO,raw,echo=0,escape=0x0f`, QEMU serves one at a time, and a second
    /// would wait without a word until the first is gone.
    ///
    /// It is that `socat` that is looked for, by its whole beginning: the
    /// path of the socket alone is in the command line of the machine's own
    /// QEMU too (`-chardev socket,id=serial0,path=…`), which runs whether
    /// anyone is attached or not. The `/` before the VMID and the dot after
    /// it keep machine 20 apart from 200, and the brackets keep `pgrep` from
    /// finding the shell that runs this very line.
    fn shell_script(
        &self,
        run: &str,
        container: &str,
        _user: &str,
        _cwd: &str,
        _shell: &[String],
    ) -> String {
        let id = quote(container);
        format!(
            "if pgrep -f \"socat UNIX-CONNECT:/var/run/qemu-server/{id}[.]serial[0-3]\" >/dev/null 2>&1; then exit {CONSOLE_BUSY}; fi; exec {run} terminal {id}"
        )
    }

    fn takes_user(&self) -> bool {
        false
    }

    fn console(&self) -> bool {
        true
    }

    fn shell_refused(&self, code: Option<u32>, name: &str, container: &str) -> Option<Described> {
        (code == Some(CONSOLE_BUSY)).then(|| {
            Error::coded(
                "vmConsoleBusy",
                format!("the serial console of {name} is open already"),
                [("name", name.to_owned()), ("id", container.to_owned())],
            )
            .describe()
        })
    }

    /// Said of a virtual machine, not of a container.
    fn told(&self, mut ended: Described) -> Described {
        ended.args.insert("kind".to_owned(), "vm".to_owned());
        ended
    }

    fn events_script(&self, _run: &str, _since: Option<u64>) -> Option<String> {
        None
    }

    fn tells_changes(&self) -> bool {
        false
    }

    /// The console ends when QEMU does, and `qm status` says so by then:
    /// only an end by a signal may come before it.
    fn may_have_stopped(&self, code: Option<u32>) -> bool {
        code.is_none_or(|code| code > 128 && code != 130)
    }

    fn stop_told_within(&self) -> Duration {
        Duration::from_secs(5)
    }

    fn stopped_script(&self, run: &str, container: &str) -> String {
        format!(
            "n=0; while [ $n -lt 6 ] && {run} status {} 2>/dev/null | grep -q running; do sleep 0.5; n=$((n+1)); done",
            quote(container)
        )
    }

    /// There is no shell to ask about.
    fn bash_script(&self, _run: &str, _engine: &str, _ids: &[String]) -> Option<String> {
        None
    }

    /// Asks the agents of the running machines that have one for their
    /// network devices, one after another, each for [`AGENT_WITHIN`]
    /// seconds at most: a part `@elti agent <vmid>` with the answer, then
    /// `@elti asked <vmid> <how it ended>`. Whatever `qm` complains of is
    /// not kept: any end but 0 is an agent that did not answer.
    fn after_script(&self, run: &str, containers: &[Container], asked: bool) -> Option<String> {
        let now = now_ms();
        let ids: Vec<&str> = containers
            .iter()
            .filter(|machine| agent_due(machine, asked, now))
            .map(|machine| machine.id.as_str())
            .collect();
        (!ids.is_empty()).then(|| {
            format!(
                "for i in {}; do echo \"@elti agent $i\"; timeout {AGENT_WITHIN} {run} guest cmd $i network-get-interfaces 2>/dev/null; rc=$?; echo; echo \"@elti asked $i $rc\"; done",
                ids.join(" ")
            )
        })
    }

    fn read_after(&self, said: &Said, containers: &mut [Container]) -> bool {
        let answers: HashMap<&str, &str> = said.parts("agent").collect();
        let mut changed = false;
        for (asked, _) in said.parts("asked") {
            let mut words = asked.split_whitespace();
            let (Some(id), Some(ended)) = (words.next(), words.next()) else {
                continue;
            };
            let Some(machine) = containers.iter_mut().find(|c| c.id == id) else {
                continue;
            };
            let Some(vm) = machine.vm.as_mut() else {
                continue;
            };
            let addresses = (ended == "0")
                .then(|| {
                    answers
                        .get(id)
                        .and_then(|answer| agent_addresses(answer, &vm.macs))
                })
                .flatten();
            let answers = Some(addresses.is_some());
            let addresses = addresses.unwrap_or_default();
            changed |= vm.agent_answers != answers || machine.addresses != addresses;
            vm.agent_answers = answers;
            vm.agent_asked_at = Some(now_ms());
            machine.addresses = addresses;
        }
        changed
    }

    fn shutdown_seconds(&self) -> u64 {
        SHUTDOWN_SECONDS
    }

    fn shutdown_waited(&self) -> Duration {
        SHUTDOWN_WAITED
    }

    fn still_running(&self) -> &'static str {
        "vmStillRunning"
    }

    fn actions(&self) -> &'static [ContainerAction] {
        &[
            ContainerAction::Start,
            ContainerAction::Shutdown,
            ContainerAction::Restart,
            ContainerAction::Suspend,
            ContainerAction::Resume,
            ContainerAction::ForceStop,
        ]
    }

    fn action(&self, action: ContainerAction, container: &str) -> Option<(String, Duration)> {
        let id = quote(container);
        let within = SHUTDOWN_SECONDS;
        Some(match action {
            ContainerAction::Start => (format!("start {id}"), Duration::from_secs(90)),
            ContainerAction::Shutdown => (
                format!("shutdown {id} --timeout {within}"),
                Duration::from_secs(within + 20),
            ),
            ContainerAction::Restart => (
                format!("reboot {id} --timeout {within}"),
                Duration::from_secs(within + 90),
            ),
            ContainerAction::ForceStop => (format!("stop {id}"), Duration::from_secs(60)),
            ContainerAction::Suspend => (format!("suspend {id}"), Duration::from_secs(30)),
            ContainerAction::Resume => (format!("resume {id}"), Duration::from_secs(30)),
        })
    }

    fn problem(&self, spec: &EngineSpec, failure: &Failure, host: &Host) -> Option<Problem> {
        needs_root(spec, failure, host)
    }
}

#[cfg(test)]
#[path = "qm_tests.rs"]
mod tests;
