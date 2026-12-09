//! Proxmox LXC: the containers of a Proxmox VE node, asked through its own
//! `pct` over SSH ([`super::host_engines::HostEngine`]).
//!
//! `pct list` gives the VMID, the state, the lock and the name of each; the
//! operating system and the addresses come from each container's config.
//! Every `pct` is a Perl program that takes a good part of a second to
//! start, so one is run for the list and none for the configs where their
//! files can be read (`/etc/pve/lxc/<vmid>.conf`, as root); where they
//! cannot (`sudo -n pct`), `pct config` is run for each, for a few seconds
//! at most, and not at all when the host is only asked again.
//!
//! A shell is `pct exec <vmid> -- <shell>`, not `pct enter`: both run
//! `lxc-attach` in the same way, but `enter` takes whatever shell root has
//! in the container, and `exec` lets the profile choose it (bash where
//! there is one, sh, or another) and the folder it starts in.
//!
//! Proxmox tells of no changes as Docker's `events` does, so its list is
//! asked again while it is on the screen.

use std::collections::HashMap;
use std::time::Duration;

use super::host_engines::{HostEngine, Said, quote};
use super::said::classify;
use super::{
    Container, ContainerAction, ContainerState, EngineAction, EngineKind, EngineSpec, Failure,
    Inspected, Listing, Problem,
};
use crate::error::Described;
use crate::model::Host;

/// How long a container is given to shut down by itself (`--timeout`),
/// in seconds: Proxmox's own default, said out loud so that Elti knows it.
pub const SHUTDOWN_SECONDS: u64 = 60;

/// A shutdown that failed after at least this long ran out of that time;
/// one that failed sooner was refused, and says why itself. (Short in
/// tests, where the stand-in for `pct` waits a moment and not a minute.)
#[cfg(not(test))]
pub const SHUTDOWN_WAITED: std::time::Duration =
    std::time::Duration::from_secs(SHUTDOWN_SECONDS - 5);
#[cfg(test)]
pub const SHUTDOWN_WAITED: std::time::Duration = std::time::Duration::from_millis(1500);

/// How long the configs may be asked for through `pct config`, where
/// their files cannot be read, in seconds.
pub(crate) const CONFIGS_WITHIN: u64 = 8;

/// The config of `$i`, up to its first snapshot or pending section.
pub(crate) const READ_CONFIG: &str = "sed -n \"/^[[]/q;p\" $f";

pub(crate) struct Pct;

/// One line of `pct list`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Row {
    pub id: String,
    pub status: String,
    pub lock: Option<String>,
    pub name: String,
}

/// What a container's config says that Elti shows.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Config {
    pub hostname: Option<String>,
    pub ostype: Option<String>,
    pub lock: Option<String>,
    /// The addresses its network devices are given, IPv4 first.
    pub addresses: Vec<String>,
    /// Its network devices (`net0`, `net1`, …), in that order.
    pub nets: Vec<Net>,
}

/// A network device of a container, as its config has it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Net {
    /// What it is called inside the container (`name=eth0`).
    pub name: String,
    /// The address it is given, where the config names one.
    pub v4: Option<String>,
    pub v6: Option<String>,
    /// It gets one by itself (`ip=dhcp`; `ip6=dhcp` or `auto`): only the
    /// running container knows which.
    pub asks_v4: bool,
    pub asks_v6: bool,
}

/// The columns of `pct list` begin here (`"%-10s %-10s %-12s %-20s\n"`).
const LOCK_AT: usize = 22;

/// The rows of `pct list`. Its header, and whatever else got in with it (a
/// warning `pct` wrote beside the list), are not rows: a row begins with a
/// VMID. A name longer than its column is whole; one with spaces too.
pub(crate) fn parse_list(text: &str) -> Vec<Row> {
    text.lines().filter_map(parse_row).collect()
}

fn parse_row(line: &str) -> Option<Row> {
    let mut words = line.split_whitespace();
    let id = words.next()?;
    if !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let status = words.next()?;
    let chars: Vec<char> = line.chars().collect();
    let aligned = chars.get(10) == Some(&' ') && chars.get(21) == Some(&' ');
    let (lock, name) = if aligned {
        let rest: String = chars.iter().skip(LOCK_AT).collect();
        if rest.starts_with(|c: char| !c.is_whitespace()) {
            // Something in the Lock column: a word, then the name.
            let (lock, name) = rest.split_once(char::is_whitespace).unwrap_or((&rest, ""));
            (Some(lock.to_owned()), name.trim().to_owned())
        } else {
            (None, rest.trim().to_owned())
        }
    } else {
        // Not in its columns (a VMID or a state wider than them): by words.
        let rest: Vec<&str> = words.collect();
        match rest.as_slice() {
            [lock, name @ ..] if !name.is_empty() && LOCKS.contains(lock) => {
                (Some((*lock).to_owned()), name.join(" "))
            }
            name => (None, name.join(" ")),
        }
    };
    Some(Row {
        id: id.to_owned(),
        status: status.to_owned(),
        lock,
        name,
    })
}

/// What Proxmox locks a container for (pct(1), `--lock`).
const LOCKS: &[&str] = &[
    "backup",
    "create",
    "destroyed",
    "disk",
    "fstrim",
    "migrate",
    "mounted",
    "rollback",
    "snapshot",
    "snapshot-delete",
];

/// A container's config, as `pct config` prints it or as its file has it
/// (`key: value` a line; the file's `#` lines are its description).
pub(crate) fn parse_config(text: &str) -> Config {
    let mut config = Config::default();
    let mut nets: Vec<(u32, Net)> = Vec::new();
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        match key.trim() {
            "hostname" => config.hostname = Some(value.to_owned()).filter(|v| !v.is_empty()),
            "ostype" => config.ostype = Some(value.to_owned()).filter(|v| !v.is_empty()),
            "lock" => config.lock = Some(value.to_owned()).filter(|v| !v.is_empty()),
            key => {
                let Some(number) = key.strip_prefix("net").and_then(|n| n.parse::<u32>().ok())
                else {
                    continue;
                };
                let mut net = Net::default();
                for field in value.split(',') {
                    match field.trim().split_once('=') {
                        Some(("name", name)) => net.name = name.trim().to_owned(),
                        Some(("ip", ip)) => {
                            net.v4 = given_address(ip);
                            net.asks_v4 = ip.trim() == "dhcp";
                        }
                        Some(("ip6", ip)) => {
                            net.v6 = given_address(ip);
                            net.asks_v6 = matches!(ip.trim(), "dhcp" | "auto");
                        }
                        _ => {}
                    }
                }
                nets.push((number, net));
            }
        }
    }
    nets.sort_by_key(|(number, _)| *number);
    config.nets = nets.into_iter().map(|(_, net)| net).collect();
    config.addresses = (config.nets.iter().filter_map(|n| n.v4.clone()))
        .chain(config.nets.iter().filter_map(|n| n.v6.clone()))
        .collect();
    config
}

/// An address a network device is given, without its prefix length; none
/// for `dhcp`, `auto` and `manual`, which name no address.
fn given_address(value: &str) -> Option<String> {
    let address = value.split('/').next().unwrap_or(value).trim();
    address
        .parse::<std::net::IpAddr>()
        .is_ok()
        .then(|| address.to_owned())
}

/// How many addresses of one kind a device shows at most: a device with
/// IPv6 has its temporary ones beside the one it is known by.
const LIVE_EACH: usize = 2;

/// The addresses a running container's own devices have now, for those
/// its config gives none: what `ip -o addr show` says inside its network
/// namespace (`2: eth0    inet 192.0.2.202/24 … scope global …` a line),
/// taken only from the devices the config names and only of the kind each
/// asks for, so the bridges of a Docker that runs in the container
/// (`docker0`, `br-…`) and its loopback are never among them. IPv4 first,
/// in the order of `net0`, `net1`, …, beside the addresses the config gives.
fn addresses_now(config: &Config, live: &str) -> Vec<String> {
    let found: Vec<(&str, std::net::IpAddr)> = live
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let device = words.nth(1)?.trim_end_matches(':');
            let device = device.split('@').next().unwrap_or(device);
            let family = words.next()?;
            let address = words.next()?.split('/').next()?.parse().ok()?;
            let global = words.skip_while(|w| *w != "scope").nth(1) == Some("global");
            (matches!(family, "inet" | "inet6") && global).then_some((device, address))
        })
        .collect();
    let of = |net: &Net, v4: bool| -> Vec<String> {
        let (given, asks) = if v4 {
            (&net.v4, net.asks_v4)
        } else {
            (&net.v6, net.asks_v6)
        };
        match given {
            Some(address) => vec![address.clone()],
            None if asks && !net.name.is_empty() => found
                .iter()
                .filter(|(device, ip)| *device == net.name && ip.is_ipv4() == v4)
                .take(LIVE_EACH)
                .map(|(_, ip)| ip.to_string())
                .collect(),
            None => Vec::new(),
        }
    };
    (config.nets.iter().flat_map(|net| of(net, true)))
        .chain(config.nets.iter().flat_map(|net| of(net, false)))
        .collect()
}

/// `pve-manager/9.3.1/0123abcd (running kernel: 6.14.11-4-pve)` → `9.3.1`.
pub(crate) fn parse_version(text: &str) -> Option<String> {
    text.lines()
        .find_map(|line| line.trim().strip_prefix("pve-manager/"))
        .and_then(|rest| rest.split(['/', ' ']).next())
        .map(str::to_owned)
        .filter(|v| !v.is_empty())
}

/// A container from its row, and its config where that was read.
fn container(row: &Row, config: Option<&Config>, live: Option<&str>) -> Container {
    let name = Some(row.name.clone())
        .filter(|n| !n.is_empty())
        .or_else(|| config.and_then(|c| c.hostname.clone()))
        // As Proxmox names one without a hostname.
        .unwrap_or_else(|| format!("CT{}", row.id));
    let addresses = match (config, live) {
        (Some(config), Some(live)) => addresses_now(config, live),
        (Some(config), None) => config.addresses.clone(),
        _ => Vec::new(),
    };
    Container {
        id: row.id.clone(),
        name,
        image: config.and_then(|c| c.ostype.clone()).unwrap_or_default(),
        state: match row.status.as_str() {
            "running" => ContainerState::Running,
            _ => ContainerState::Exited,
        },
        // Proxmox keeps neither how a container ended nor, cheaply, when
        // it started.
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
        addresses,
        lock: row
            .lock
            .clone()
            .or_else(|| config.and_then(|c| c.lock.clone())),
        by_id: true,
        vm: None,
    }
}

/// The config of `$i` (in state `$st`) as a part `@elti config $i`, and for
/// a running one whose config gives it no IPv4 address, those it has now
/// (`@elti addresses $i …`). From its file where that can be read; else
/// through `pct config`, while there is time, and not for those `known`
/// (their VMIDs, with a space between and around them).
fn details_script(run: &str, known: &str) -> String {
    let through_pct = format!(
        "elif case \"{known}\" in *\" $i \"*) false ;; esac && [ $(( $(date +%s 2>/dev/null) - ${{t0:-0}} )) -lt {CONFIGS_WITHIN} ]; then echo \"@elti config $i\"; {run} config $i 2>/dev/null; "
    );
    format!(
        "f=/etc/pve/lxc/$i.conf; if [ -r $f ]; then echo \"@elti config $i\"; {READ_CONFIG}; \
         if [ \"$st\" = running ] && {READ_CONFIG} | grep -Eq \"^net[0-9]+:.*ip6?=(dhcp|auto)\"; \
         then echo \"@elti addresses $i\"; p=$(lxc-info -n $i -pH 2>/dev/null); \
         case $p in \"\"|*[!0-9]*) ;; *) nsenter -t $p -n ip -o addr show 2>/dev/null ;; esac; fi; {through_pct}fi"
    )
}

impl HostEngine for Pct {
    fn kind(&self) -> EngineKind {
        EngineKind::ProxmoxLxc
    }

    /// Either `@elti failed` and what `pct list` said, or the version of
    /// Proxmox VE, the list, and a config for each container.
    fn list_script(&self, sudo: &str, known: &[&Container]) -> String {
        let run = format!("{sudo}pct");
        // Those whose config was read before: it is not asked for again.
        let known: String = known
            .iter()
            .filter(|c| !c.image.is_empty() && c.id.bytes().all(|b| b.is_ascii_digit()))
            .map(|c| format!(" {}", c.id))
            .chain([" ".to_owned()])
            .collect();
        [
            // With what pct complains of: said when it fails, and read past
            // when it does not (a warning about a container's config).
            format!("list=$({run} list 2>&1)"),
            "if [ $? -ne 0 ]; then echo \"@elti failed\"; echo \"$list\"; else echo \"@elti version\"".to_owned(),
            "pveversion 2>/dev/null".to_owned(),
            "echo \"@elti list\"; echo \"$list\"; t0=$(date +%s 2>/dev/null)".to_owned(),
            format!(
                "echo \"$list\" | while read -r i st rest; do case $i in *[!0-9]*) continue ;; esac; [ -n \"$i\" ] || continue; {}; done; fi",
                details_script(&run, &known)
            ),
        ]
        .join("; ")
    }

    fn read_list(&self, said: &Said) -> Listing {
        let configs: HashMap<&str, Config> = said
            .parts("config")
            .map(|(id, text)| (id, parse_config(text)))
            .collect();
        let live: HashMap<&str, &str> = said.parts("addresses").collect();
        Listing {
            version: said.part("version").and_then(parse_version),
            containers: parse_list(said.part("list").unwrap_or_default())
                .iter()
                .map(|row| {
                    container(
                        row,
                        configs.get(row.id.as_str()),
                        live.get(row.id.as_str()).copied(),
                    )
                })
                .collect(),
        }
    }

    fn classify(&self, said: &str) -> Failure {
        classify_pve(said)
    }

    /// `pct status`, and when the container is there, its config.
    fn inspect_script(&self, run: &str, container: &str) -> String {
        let id = quote(container);
        format!(
            "i={id}; out=$({run} status $i 2>&1); rc=$?; echo \"@elti status $i\"; echo \"$out\"; \
             st=$(echo \"$out\" | sed -n \"s/^status: //p\"); t0=$(date +%s 2>/dev/null); \
             if [ $rc -eq 0 ]; then {}; fi; exit $rc",
            details_script(run, " ")
        )
    }

    fn read_inspect(&self, _ok: bool, printed: &str, said: &str) -> Inspected {
        let parts = Said::read(printed);
        let Some((id, told)) = parts.parts("status").next() else {
            return Err(self.classify(said));
        };
        let Some(status) = told.lines().find_map(|l| l.trim().strip_prefix("status: ")) else {
            // "Configuration file 'nodes/pve/lxc/999.conf' does not exist".
            if told.contains("does not exist") {
                return Ok(None);
            }
            return Err(self.classify(told));
        };
        let config = parts
            .parts("config")
            .next()
            .map(|(_, text)| parse_config(text));
        let live = parts
            .parts("addresses")
            .find_map(|(rest, _)| rest.split_once(' '))
            .map(|(_, words)| words);
        let row = Row {
            id: id.to_owned(),
            status: status.trim().to_owned(),
            lock: None,
            name: String::new(),
        };
        Ok(Some(container(&row, config.as_ref(), live)))
    }

    /// The operating system and the addresses of a container whose config
    /// was not asked for this time.
    fn keep(&self, now: &mut Container, before: &Container) {
        if now.image.is_empty() {
            now.image.clone_from(&before.image);
            if now.addresses.is_empty() && now.running() == before.running() {
                now.addresses.clone_from(&before.addresses);
            }
        }
        // `pct status` names nobody: the name the list gave stays.
        if now.name == format!("CT{}", now.id) && !before.name.is_empty() {
            now.name.clone_from(&before.name);
        }
    }

    /// `exec <vmid> -- env TERM=… <shell>`: the terminal's kind is said in
    /// the container, whatever of the host's environment `pct` passes on
    /// (all of it up to Proxmox VE 9, none later). In a folder, by `cd`
    /// in the container's `sh`. As root: `pct` knows no other user.
    fn shell_words(
        &self,
        container: &str,
        _user: &str,
        cwd: &str,
        shell: &[String],
    ) -> Vec<String> {
        let mut words: Vec<String> = [
            "exec",
            container,
            "--",
            "env",
            "TERM=xterm-256color",
            "COLORTERM=truecolor",
        ]
        .map(String::from)
        .to_vec();
        if !cwd.trim().is_empty() {
            words.extend(
                [
                    "sh",
                    "-c",
                    "cd \"$1\" || exit; shift; exec \"$@\"",
                    "sh",
                    cwd.trim(),
                ]
                .map(String::from),
            );
        }
        words.extend(shell.iter().cloned());
        words
    }

    fn takes_user(&self) -> bool {
        false
    }

    fn events_script(&self, _run: &str, _since: Option<u64>) -> Option<String> {
        None
    }

    fn tells_changes(&self) -> bool {
        false
    }

    /// A container shutting down ends its shells with a signal (hung up,
    /// terminated, killed) while `pct status` still says it runs; an end
    /// by Ctrl-C (130) is the shell's own.
    fn may_have_stopped(&self, code: Option<u32>) -> bool {
        code.is_none_or(|code| code > 128 && code != 130)
    }

    fn stop_told_within(&self) -> Duration {
        Duration::from_secs(5)
    }

    /// `pct status` until it no longer says `running`, a few times.
    fn stopped_script(&self, run: &str, container: &str) -> String {
        format!(
            "n=0; while [ $n -lt 6 ] && {run} status {} 2>/dev/null | grep -q running; do sleep 0.5; n=$((n+1)); done",
            quote(container)
        )
    }

    /// Not asked: a `pct exec` for each running container would take
    /// longer than the list itself.
    fn bash_script(&self, _run: &str, _engine: &str, _ids: &[String]) -> Option<String> {
        None
    }

    fn actions(&self) -> &'static [ContainerAction] {
        &[
            ContainerAction::Start,
            ContainerAction::Shutdown,
            ContainerAction::Restart,
            ContainerAction::ForceStop,
        ]
    }

    fn action(&self, action: ContainerAction, container: &str) -> Option<(String, Duration)> {
        let id = quote(container);
        let within = SHUTDOWN_SECONDS;
        Some(match action {
            ContainerAction::Start => (format!("start {id}"), Duration::from_secs(60)),
            ContainerAction::Shutdown => (
                format!("shutdown {id} --timeout {within}"),
                Duration::from_secs(within + 20),
            ),
            ContainerAction::Restart => (
                format!("reboot {id} --timeout {within}"),
                Duration::from_secs(within + 60),
            ),
            ContainerAction::ForceStop => (format!("stop {id}"), Duration::from_secs(45)),
            ContainerAction::Suspend | ContainerAction::Resume => return None,
        })
    }

    fn problem(&self, spec: &EngineSpec, failure: &Failure, host: &Host) -> Option<Problem> {
        needs_root(spec, failure, host)
    }
}

/// What a complaint of `pct` or `qm` means.
pub(crate) fn classify_pve(said: &str) -> Failure {
    // `sudo -n`, before pct is asked at all.
    if classify(said) == Failure::SudoRefused {
        return Failure::SudoRefused;
    }
    if let Some(lock) = said
        .split_once("is locked (")
        .and_then(|(_, rest)| rest.split_once(')'))
        .map(|(lock, _)| lock.trim())
    {
        return Failure::Locked(lock.to_owned());
    }
    let lower = said.to_lowercase();
    // The cluster file system is down, and root is told so in the same
    // two lines anyone else gets ("ipcc_send_rec[1] failed: Connection
    // refused", "Unable to load access control list: Connection
    // refused"): looked at before those, or root would be told to be root.
    if lower.contains("connection refused") {
        return Failure::NotRunning;
    }
    // pct and qm answer only to root: anyone else cannot read /etc/pve
    // ("ipcc_send_rec[1] failed: Transport endpoint is not connected",
    // "Unable to load access control list: …", from PVE 9.3.1).
    let root_only = [
        "please run as root",
        "permission denied",
        "unable to load access control list",
        "must be root",
    ];
    if root_only.iter().any(|said| lower.contains(said)) {
        return Failure::NoAccess;
    }
    // The cluster file system did not answer for some other reason.
    if lower.contains("ipcc_send_rec") {
        return Failure::NotRunning;
    }
    let first = said
        .lines()
        .map(str::trim)
        // A warning about a config is not why.
        .find(|line| !line.is_empty() && !line.contains("is deprecated"))
        .unwrap_or("it did not say why");
    Failure::Failed(first.to_owned())
}

/// What helps where Proxmox answers only to root, and the user is not.
pub(crate) fn needs_root(spec: &EngineSpec, failure: &Failure, host: &Host) -> Option<Problem> {
    (*failure == Failure::NoAccess).then(|| Problem {
        reason: Described {
            code: "hostNeedsRoot".into(),
            args: [
                ("user", host.username.clone()),
                ("name", spec.name.clone()),
                ("host", host.label.clone()),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v))
            .collect(),
            message: format!(
                "{} on {} answers only to root, and {} is not",
                spec.kind.program(),
                host.label,
                host.username
            ),
            cause: None,
        },
        actions: vec![EngineAction::TryAgain],
    })
}

#[cfg(test)]
#[path = "pct_tests.rs"]
mod tests;
