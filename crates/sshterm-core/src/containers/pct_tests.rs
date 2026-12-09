//! Proxmox LXC: what `pct` prints, read. The samples in `pve-samples/` are
//! from a Proxmox VE 9.3.1 node (see its README); what no node could be
//! asked for (a locked container, names with spaces, a list of thousands)
//! is written here by `pct`'s own format.

use super::*;

const LIST: &str = include_str!("pve-samples/pct-list.txt");
const WARNING: &str = include_str!("pve-samples/stderr-warning.txt");
const RUNNING: &str = include_str!("pve-samples/pct-config-running.txt");
const STOPPED: &str = include_str!("pve-samples/pct-config-stopped.txt");
const MULTI_NET: &str = include_str!("pve-samples/pct-config-multi-net-SYNTHETIC.txt");
const RAW_LXC: &str = include_str!("pve-samples/pct-config-privileged-raw-lxc.txt");
const LIMITS: &str = include_str!("pve-samples/pct-config-limits.txt");
const IP_ADDR: &str = include_str!("pve-samples/ip-addr-docker-inside-SYNTHETIC.txt");
const MISSING: &str = include_str!("pve-samples/pct-status-missing.txt");

/// A line as `pct list` prints it: `"%-10s %-10s %-12s %-20s\n"`.
fn line(id: &str, status: &str, lock: &str, name: &str) -> String {
    format!("{id:<10} {status:<10} {lock:<12} {name:<20}\n")
}

fn row(id: &str, status: &str, lock: Option<&str>, name: &str) -> Row {
    Row {
        id: id.into(),
        status: status.into(),
        lock: lock.map(str::to_owned),
        name: name.into(),
    }
}

#[test]
fn the_list_of_a_node_is_read_row_by_row() {
    let rows = parse_list(LIST);
    assert_eq!(rows.len(), 28, "the header is not a container");
    assert_eq!(rows[0], row("100", "running", None, "postgres-demo"));
    // A name longer than its column is whole, dots and all.
    assert_eq!(
        rows[2],
        row("102", "running", None, "containers.example.test")
    );
    let stopped: Vec<_> = rows.iter().filter(|r| r.status == "stopped").collect();
    assert_eq!(stopped, [&row("104", "stopped", None, "git.example.test")]);
    assert!(rows.iter().all(|r| r.lock.is_none()));
    // A container called as a lock is: the column tells which it is.
    assert_eq!(rows[13], row("114", "running", None, "backup"));
}

#[test]
fn locks_names_with_spaces_and_no_name_at_all_are_told_apart() {
    let text = [
        line("VMID", "Status", "Lock", "Name"),
        line("100", "running", "backup", "web"),
        line("101", "stopped", "", "backup"),
        line("102", "stopped", "snapshot-delete", "db"),
        line("103", "running", "", "my container"),
        line("104", "stopped", "migrate", "old name here"),
        line("105", "stopped", "", ""),
        line("106", "running", "mounted", ""),
        // Wider than its column: by words, a known lock before a name.
        "1000000000 running migrate far\n".to_owned(),
        "1000000001 stopped backup\n".to_owned(),
    ]
    .concat();
    assert_eq!(
        parse_list(&text),
        [
            row("100", "running", Some("backup"), "web"),
            row("101", "stopped", None, "backup"),
            // Longer than the Lock column: the name moves, and is still read.
            row("102", "stopped", Some("snapshot-delete"), "db"),
            row("103", "running", None, "my container"),
            row("104", "stopped", Some("migrate"), "old name here"),
            row("105", "stopped", None, ""),
            row("106", "running", Some("mounted"), ""),
            row("1000000000", "running", Some("migrate"), "far"),
            row("1000000001", "stopped", None, "backup"),
        ]
    );
}

#[test]
fn a_warning_beside_the_list_is_not_a_container() {
    // `pct list 2>&1`: the warning comes with the list, and it ended with 0.
    let rows = parse_list(&format!("{WARNING}{LIST}"));
    assert_eq!(rows.len(), 28);
    assert!(parse_list(WARNING).is_empty());
    assert!(
        parse_list("").is_empty(),
        "a node without containers prints nothing"
    );
}

#[test]
fn a_list_of_thousands_is_read_whole() {
    let mut text = line("VMID", "Status", "Lock", "Name");
    for id in 100..5100 {
        let status = if id % 3 == 0 { "stopped" } else { "running" };
        text.push_str(&line(
            &id.to_string(),
            status,
            "",
            &format!("ct-{id}.example.test"),
        ));
    }
    let rows = parse_list(&text);
    assert_eq!(rows.len(), 5000);
    assert_eq!(
        rows[4999],
        row("5099", "running", None, "ct-5099.example.test")
    );
}

#[test]
fn a_config_gives_the_system_and_the_addresses_it_names() {
    let running = parse_config(RUNNING);
    assert_eq!(running.hostname.as_deref(), Some("nfs"));
    assert_eq!(running.ostype.as_deref(), Some("debian"));
    assert_eq!(running.addresses, ["10.0.0.111"]);
    assert_eq!(running.lock, None);
    assert_eq!(
        parse_config(STOPPED).hostname.as_deref(),
        Some("git.example.test")
    );
    assert_eq!(parse_config(STOPPED).addresses, ["10.0.0.104"]);
    // Raw `lxc.*` lines (one with no value) and a description are read past.
    assert_eq!(parse_config(RAW_LXC).addresses, ["192.0.2.107"]);
    assert_eq!(parse_config(LIMITS).hostname.as_deref(), Some("app"));
    // DHCP and SLAAC name no address: none is made up for them.
    assert_eq!(
        parse_config(MULTI_NET).addresses,
        ["10.0.0.111", "192.0.2.50", "2001:db8::50"]
    );
    let dhcp =
        parse_config("hostname: x\nnet0: name=eth0,bridge=vmbr0,ip=dhcp,ip6=auto\nlock: backup\n");
    assert!(dhcp.addresses.is_empty());
    assert_eq!(dhcp.lock.as_deref(), Some("backup"));
    assert_eq!(parse_config(""), Config::default());
}

#[test]
fn what_the_host_printed_becomes_containers_followed_by_their_vmid() {
    let mut said = Said::default();
    said.begin("version");
    said.line("pve-manager/9.3.1/0123456789abcdef (running kernel: 6.14.11-4-pve)");
    said.begin("list");
    for l in format!("{WARNING}{LIST}").lines() {
        said.line(l);
    }
    for (id, config) in [("111", RUNNING), ("104", STOPPED)] {
        said.begin(&format!("config {id}"));
        config.lines().for_each(|l| said.line(l));
    }
    // One on DHCP that runs Docker: what its devices have, asked inside it.
    said.begin("config 100");
    said.line("net0: name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:02:02,ip=dhcp,ip6=auto,type=veth");
    said.begin("addresses 100");
    IP_ADDR.lines().for_each(|l| said.line(l));
    said.begin("addresses 101");
    let listing = Pct.read_list(&said);
    assert_eq!(listing.version.as_deref(), Some("9.3.1"));
    assert_eq!(listing.containers.len(), 28);
    let by_id = |id: &str| listing.containers.iter().find(|c| c.id == id).unwrap();
    let nfs = by_id("111");
    assert_eq!((nfs.name.as_str(), nfs.image.as_str()), ("nfs", "debian"));
    assert!(nfs.running());
    assert_eq!(nfs.addresses, ["10.0.0.111"]);
    assert_eq!(
        nfs.target(),
        "id:111",
        "by its VMID: names repeat, and change"
    );
    assert_eq!(super::super::name_of_target("id:111"), "111");
    let git = by_id("104");
    assert_eq!(git.state, ContainerState::Exited);
    assert_eq!(git.exit_code, None, "Proxmox keeps no exit code");
    // No config read: the list's own name, and nothing else.
    let media = by_id("101");
    assert_eq!((media.name.as_str(), media.image.as_str()), ("media", ""));
    assert!(media.addresses.is_empty());
    assert_eq!(
        by_id("100").addresses,
        ["192.0.2.202", "2001:db8::202"],
        "its own device's, not Docker's bridges, its loopback or a link-local one"
    );
}

#[test]
fn a_running_container_shows_the_addresses_of_the_devices_its_config_names() {
    let now = |config: &str| super::addresses_now(&parse_config(config), IP_ADDR);
    // DHCP for IPv4 alone: nothing is said of IPv6 it was not asked for.
    assert_eq!(now("net0: name=eth0,ip=dhcp"), ["192.0.2.202"]);
    // Two devices, the second first in the file: in the order of net0, net1,
    // IPv4 before IPv6, a given address beside one asked for.
    assert_eq!(
        now("net1: name=eth1,ip=dhcp\nnet0: name=eth0,ip=10.0.0.5/24,ip6=auto"),
        ["10.0.0.5", "198.51.100.7", "2001:db8::202"]
    );
    // A device called otherwise in the config: none of these is its own,
    // and none is made up.
    assert!(now("net0: name=lan,ip=dhcp").is_empty());
    // Nothing came back (no nsenter there, or the container just stopped).
    let config = parse_config("net0: name=eth0,ip=dhcp,ip6=dhcp");
    assert!(super::addresses_now(&config, "").is_empty());
    // A device name with what it is paired with, as some versions print it.
    assert_eq!(
        super::addresses_now(
            &config,
            "2: eth0@if12    inet 192.0.2.9/24 scope global eth0"
        ),
        ["192.0.2.9"]
    );
}

#[test]
fn a_locked_container_and_one_without_a_name_are_listed_as_such() {
    let mut said = Said::default();
    said.begin("list");
    said.line(line("100", "running", "backup", "web").trim_end());
    said.line(line("101", "stopped", "", "").trim_end());
    said.begin("config 101");
    said.line("lock: snapshot");
    let listing = Pct.read_list(&said);
    assert_eq!(listing.version, None);
    assert_eq!(listing.containers[0].lock.as_deref(), Some("backup"));
    assert_eq!(listing.containers[1].name, "CT101");
    assert_eq!(listing.containers[1].lock.as_deref(), Some("snapshot"));
}

#[test]
fn one_container_is_told_by_pct_status() {
    let printed = format!("@elti status 111\nstatus: running\n@elti config 111\n{RUNNING}");
    let now = Pct.read_inspect(true, &printed, "").unwrap().unwrap();
    assert!(now.running());
    assert_eq!((now.id.as_str(), now.name.as_str()), ("111", "nfs"));
    assert_eq!(now.addresses, ["10.0.0.111"]);
    // A warning before the answer, and no config read.
    let printed = format!("@elti status 104\n{WARNING}status: stopped\n");
    let now = Pct.read_inspect(true, &printed, "").unwrap().unwrap();
    assert!(!now.running());
    assert_eq!(now.name, "CT104");
    // Gone: pct ends with 2 and says there is no such config.
    let gone = format!("@elti status 999\n{}", MISSING.lines().next().unwrap());
    assert_eq!(Pct.read_inspect(false, &gone, ""), Ok(None));
    // sudo wants a password: nothing is known of the container.
    assert_eq!(
        Pct.read_inspect(
            false,
            "@elti status 100\nsudo: a password is required\n",
            ""
        ),
        Err(Failure::SudoRefused)
    );
    // No sh to run it at all.
    assert!(Pct.read_inspect(false, "", "sh: not found").is_err());
}

#[test]
fn what_was_not_asked_again_is_kept_from_the_listing_before() {
    let before = Pct.read_inspect(
        true,
        &format!("@elti status 111\nstatus: running\n@elti config 111\n{RUNNING}"),
        "",
    );
    let before = before.unwrap().unwrap();
    let mut now = Pct
        .read_inspect(true, "@elti status 111\nstatus: running\n", "")
        .unwrap()
        .unwrap();
    assert_eq!((now.name.as_str(), now.image.as_str()), ("CT111", ""));
    Pct.keep(&mut now, &before);
    assert_eq!((now.name.as_str(), now.image.as_str()), ("nfs", "debian"));
    assert_eq!(now.addresses, ["10.0.0.111"]);
}

#[test]
fn what_pct_complains_of_is_told_apart() {
    assert_eq!(
        Pct.classify("CT is locked (backup)\n"),
        Failure::Locked("backup".into())
    );
    assert_eq!(
        Pct.classify("sudo: a password is required\n"),
        Failure::SudoRefused
    );
    assert_eq!(
        Pct.classify("ipcc_send_rec[1] failed: Permission denied\nUnable to load access control list: Permission denied\n"),
        Failure::NoAccess
    );
    assert_eq!(Pct.classify("please run as root\n"), Failure::NoAccess);
    // Anyone but root on PVE 9.3.1 (`pct list` as nobody, exit code 107).
    assert_eq!(
        Pct.classify("ipcc_send_rec[1] failed: Transport endpoint is not connected\nipcc_send_rec[2] failed: Transport endpoint is not connected\nipcc_send_rec[3] failed: Transport endpoint is not connected\nUnable to load access control list: Transport endpoint is not connected\n"),
        Failure::NoAccess
    );
    // pmxcfs is down: root gets the same two lines, with why, and is not
    // told to be root.
    assert_eq!(
        Pct.classify("ipcc_send_rec[1] failed: Connection refused\nUnable to load access control list: Connection refused\n"),
        Failure::NotRunning
    );
    assert_eq!(
        Pct.classify("ipcc_send_rec[1] failed: Connection refused\n"),
        Failure::NotRunning
    );
    // The warning is not why it failed.
    assert_eq!(
        Pct.classify(&format!("{WARNING}CT 104 not running\n")),
        Failure::Failed("CT 104 not running".into())
    );
    assert_eq!(
        Pct.classify(""),
        Failure::Failed("it did not say why".into())
    );
}

#[test]
fn the_version_is_that_of_proxmox_ve() {
    assert_eq!(
        parse_version("pve-manager/9.3.1/0123456789abcdef (running kernel: 6.14.11-4-pve)\n"),
        Some("9.3.1".into())
    );
    assert_eq!(parse_version("pve-manager/8.2.4\n"), Some("8.2.4".into()));
    assert_eq!(parse_version("sh: pveversion: not found\n"), None);
    assert_eq!(parse_version(""), None);
}

#[test]
fn every_script_is_one_line_for_any_login_shell() {
    let known = Pct
        .read_inspect(
            true,
            &format!("@elti status 111\nstatus: running\n@elti config 111\n{RUNNING}"),
            "",
        )
        .unwrap()
        .unwrap();
    let scripts = [
        Pct.list_script("", &[]),
        Pct.list_script("sudo -n ", &[&known]),
        Pct.inspect_script("sudo -n pct", "111"),
        Pct.stopped_script("pct", "111"),
    ];
    for script in &scripts {
        assert!(!script.contains('\n'), "{script}");
        assert!(!script.contains('\''), "{script}");
        assert!(!script.contains('\\'), "{script}");
    }
    assert!(scripts[0].contains("list=$(pct list 2>&1)"));
    assert!(scripts[1].contains("sudo -n pct list"));
    // The config of one known already is not asked for through pct again.
    assert!(scripts[1].contains("case \" 111 \" in"), "{}", scripts[1]);
    assert!(scripts[0].contains("case \" \" in"), "{}", scripts[0]);
    // Only pct runs with sudo: nothing else is asked of it.
    assert!(!scripts[1].contains("sudo -n sed") && !scripts[1].contains("sudo -n lxc-info"));
}

#[test]
fn a_shell_is_pct_exec_with_the_shell_and_the_folder_of_the_profile() {
    let words = Pct.shell_words("111", "www-data", "", &["bash".into()]);
    assert_eq!(
        words,
        [
            "exec",
            "111",
            "--",
            "env",
            "TERM=xterm-256color",
            "COLORTERM=truecolor",
            "bash"
        ],
        "as root: pct knows no other user"
    );
    assert!(!Pct.takes_user());
    let words = Pct.shell_words("111", "", "/srv/my app", &["sh".into()]);
    assert_eq!(
        words[6..],
        [
            "sh",
            "-c",
            "cd \"$1\" || exit; shift; exec \"$@\"",
            "sh",
            "/srv/my app",
            "sh"
        ]
    );
}

#[test]
fn it_is_asked_again_not_followed_and_offers_its_own_actions() {
    assert!(!Pct.tells_changes());
    assert!(Pct.events_script("pct", None).is_none());
    assert!(
        Pct.bash_script("pct", "ssh:x:pct", &["100".into()])
            .is_none()
    );
    assert_eq!(
        Pct.actions(),
        [
            ContainerAction::Start,
            ContainerAction::Shutdown,
            ContainerAction::Restart,
            ContainerAction::ForceStop
        ]
    );
    let (shutdown, limit) = Pct.action(ContainerAction::Shutdown, "111").unwrap();
    assert_eq!(shutdown, "shutdown 111 --timeout 60");
    assert!(
        limit > Duration::from_secs(60),
        "pct's own timeout comes first"
    );
    assert_eq!(
        Pct.action(ContainerAction::ForceStop, "111").unwrap().0,
        "stop 111"
    );
    assert_eq!(
        Pct.action(ContainerAction::Restart, "111").unwrap().0,
        "reboot 111 --timeout 60"
    );
    assert_eq!(
        Pct.action(ContainerAction::Start, "111").unwrap().0,
        "start 111"
    );
    // A shell hung up, terminated or killed may have gone with its container.
    assert!(Pct.may_have_stopped(None));
    assert!(Pct.may_have_stopped(Some(129)) && Pct.may_have_stopped(Some(137)));
    assert!(!Pct.may_have_stopped(Some(0)) && !Pct.may_have_stopped(Some(130)));
    assert!(
        !Pct.may_have_stopped(Some(1)),
        "a failed last command is the shell's own end"
    );
}
