//! Proxmox VM: what `qm` prints, read. The samples in `pve-samples/` are
//! from a Proxmox VE 9.3.1 node with three machines (see its README); what
//! that node could not be asked for (a paused or locked machine, an agent
//! that does not answer) is written here by `qm`'s own format.

use super::*;

const LIST: &str = include_str!("pve-samples/qm-list.txt");
const LINUX: &str = include_str!("pve-samples/qm-config-running-linux-serial0.txt");
const WIN10: &str = include_str!("pve-samples/qm-config-stopped-win10.txt");
const WIN11: &str = include_str!("pve-samples/qm-config-stopped-win11-agent-disabled.txt");
const AGENT: &str = include_str!("pve-samples/qm-guest-network-get-interfaces-running.json");
const AGENT_STOPPED: &str =
    include_str!("pve-samples/qm-guest-network-get-interfaces-stopped-vm.txt");
const VERBOSE_RUNNING: &str =
    include_str!("pve-samples/qm-status-verbose-running-linux-serial0.txt");
const VERBOSE_STOPPED: &str = include_str!("pve-samples/qm-status-verbose-stopped-win10.txt");
const PVEVERSION: &str = include_str!("pve-samples/pveversion.txt");

/// A line as `qm list` prints it.
fn line(id: &str, name: &str, status: &str, mem: &str, disk: &str, pid: &str) -> String {
    format!("{id:>10} {name:<20} {status:<10} {mem:<10} {disk:>12} {pid:<10}\n")
}

fn said(parts: &[(&str, &str)]) -> Said {
    let mut said = Said::default();
    for (name, text) in parts {
        said.begin(name);
        for line in text.lines() {
            said.line(line);
        }
    }
    said
}

/// The node of the samples, as its list script would print it.
fn node() -> Listing {
    Qm.read_list(&said(&[
        ("version", PVEVERSION),
        ("list", LIST),
        ("config 113", WIN11),
        ("config 119", WIN10),
        ("config 200", LINUX),
    ]))
}

fn vm<'a>(listing: &'a Listing, id: &str) -> &'a Container {
    listing.containers.iter().find(|c| c.id == id).unwrap()
}

#[test]
fn the_list_of_a_node_is_read_row_by_row() {
    let rows = parse_list(LIST);
    assert_eq!(rows.len(), 3, "the header is not a machine");
    assert_eq!(
        rows[0],
        Row {
            id: "113".into(),
            name: "win11".into(),
            status: "stopped".into(),
            memory_mb: Some(24576),
            disk_mb: Some(100 * 1024),
        }
    );
    assert_eq!(rows[1].disk_mb, Some(32 * 1024));
    assert_eq!(rows[2].name, "k8s-vm.example.test");
    assert_eq!(rows[2].status, "running");
    assert_eq!(rows[2].memory_mb, Some(65536));
}

#[test]
fn long_names_no_name_paused_machines_and_noise_are_read() {
    let text = [
        "vm 100 - some warning that qm wrote beside its list\n".to_owned(),
        line("VMID", "NAME", "STATUS", "MEM(MiB)", "BOOTDISK(GiB)", "PID"),
        line(
            "100",
            "a-name-that-is-longer-than-its-column.example.test",
            "running",
            "2048",
            "8.50",
            "1234",
        ),
        // As Proxmox names one that has no name.
        line("101", "VM 101", "stopped", "512", "0.00", "0"),
        line("102", "db", "paused", "4096", "20.00", "77"),
        line("1000000", "big", "io-error", "1", "1.25", "9"),
        "\n".to_owned(),
    ]
    .concat();
    let rows = parse_list(&text);
    assert_eq!(rows.len(), 4);
    assert_eq!(
        rows[0].name,
        "a-name-that-is-longer-than-its-column.example.test"
    );
    assert_eq!(rows[0].disk_mb, Some(8 * 1024 + 512));
    assert_eq!(
        (rows[1].name.as_str(), rows[1].status.as_str()),
        ("VM 101", "stopped")
    );
    assert_eq!(rows[2].status, "paused");
    assert_eq!(rows[3].id, "1000000");
    assert_eq!(rows[3].disk_mb, Some(1280));
    assert!(parse_list("").is_empty());
    assert!(parse_list("no machines here\n").is_empty());
}

#[test]
fn a_config_says_the_system_the_serial_port_the_agent_and_the_lock() {
    let linux = parse_config(LINUX);
    assert_eq!(linux.name.as_deref(), Some("k8s-vm.example.test"));
    assert_eq!(linux.ostype.as_deref(), Some("l26"));
    assert!(linux.serial && linux.agent && !linux.template);
    assert_eq!(linux.lock, None);
    // As the agent says them: in lower case.
    assert_eq!(linux.macs, ["bc:24:11:00:00:03"]);

    let win10 = parse_config(WIN10);
    assert!(!win10.serial, "no serial0 in its config");
    assert!(win10.agent);
    assert_eq!(win10.macs, ["bc:24:11:00:00:02"]);

    // The line is there, and turns the agent off.
    let win11 = parse_config(WIN11);
    assert!(!win11.agent && !win11.serial);
    assert_eq!(win11.ostype.as_deref(), Some("win11"));
    assert_eq!(win11.macs, ["bc:24:11:00:00:01"]);
}

#[test]
fn the_agent_line_is_read_by_its_value_not_by_being_there() {
    for (value, on) in [
        ("1", true),
        ("0", false),
        ("enabled=1", true),
        ("enabled=0", false),
        ("enabled=0,fstrim_cloned_disks=1", false),
        ("1,fstrim_cloned_disks=1", true),
        ("0,type=virtio", false),
        ("fstrim_cloned_disks=1,enabled=1", true),
        ("fstrim_cloned_disks=1", false),
        ("", false),
    ] {
        assert_eq!(
            parse_config(&format!("agent: {value}\n")).agent,
            on,
            "{value:?}"
        );
    }
    assert!(!parse_config("cores: 2\n").agent, "no line at all");
}

#[test]
fn a_config_file_with_a_description_a_lock_and_other_serial_ports() {
    let text = "#serial0%3A socket in the description\n#agent: 1\nagent: 1\nlock: backup\n\
                name: db\nnet1: e1000=AA:BB:CC:00:00:02,bridge=vmbr1\n\
                net0: virtio=aa:bb:cc:00:00:01,bridge=vmbr0,firewall=1\nnet2: bridge=vmbr2\n\
                serial0: /dev/ttyS0\nserial1: socket\ntemplate: 1\n";
    let config = parse_config(text);
    assert_eq!(config.lock.as_deref(), Some("backup"));
    // A port of the node passed through is no console; the socket is.
    assert!(config.serial);
    assert!(config.template);
    // In the order of the devices, not of the lines.
    assert_eq!(config.macs, ["aa:bb:cc:00:00:01", "aa:bb:cc:00:00:02"]);
    assert!(!parse_config("serial0: /dev/ttyS0\n").serial);
    assert!(!parse_config("serial9: socket\nserialx: socket\n").serial);
}

#[test]
fn the_address_is_the_one_of_the_machines_own_device_among_kubernetes_ones() {
    let devices: serde_json::Value = serde_json::from_str(AGENT).unwrap();
    assert_eq!(devices.as_array().unwrap().len(), 47);
    let macs = parse_config(LINUX).macs;
    // Not the loopback that comes first, nor flannel, cni or a veth; and
    // not its own link-local address.
    assert_eq!(agent_addresses(AGENT, &macs).unwrap(), ["192.0.2.8"]);
    // Whatever case the config has it in.
    assert_eq!(
        agent_addresses(AGENT, &["BC:24:11:00:00:03".to_owned()]).unwrap(),
        ["192.0.2.8"]
    );
    // A device that is not the machine's gives nothing; nor does none.
    assert!(
        agent_addresses(AGENT, &["bc:24:11:00:00:99".to_owned()])
            .unwrap()
            .is_empty()
    );
    assert!(agent_addresses(AGENT, &[]).unwrap().is_empty());
}

#[test]
fn what_is_no_answer_of_the_agent_is_no_address() {
    let macs = ["aa:bb:cc:00:00:01".to_owned()];
    for answer in [
        "",
        "QEMU guest agent is not running\n",
        "{\"error\":1}",
        AGENT_STOPPED,
        "[1, 2",
    ] {
        assert_eq!(agent_addresses(answer, &macs), None, "{answer:?}");
    }
    // An answer without addresses is an answer.
    assert_eq!(agent_addresses("[]", &macs), Some(vec![]));
    let two = r#"[{"hardware-address":"AA:BB:CC:00:00:01","name":"eth0","ip-addresses":[
        {"ip-address":"fe80::1","ip-address-type":"ipv6","prefix":64},
        {"ip-address":"2001:db8::5","ip-address-type":"ipv6","prefix":64},
        {"ip-address":"169.254.7.7","ip-address-type":"ipv4","prefix":16},
        {"ip-address":"198.51.100.5","ip-address-type":"ipv4","prefix":24},
        {"ip-address":"198.51.100.6","ip-address-type":"ipv4","prefix":24},
        {"ip-address":"198.51.100.7","ip-address-type":"ipv4","prefix":24},
        {"ip-address":"not an address","ip-address-type":"ipv4","prefix":24}]},
      {"name":"no-mac"},
      {"hardware-address":"aa:bb:cc:00:00:01","name":"eth0.5"}]"#;
    assert_eq!(
        agent_addresses(two, &macs).unwrap(),
        ["198.51.100.5", "198.51.100.6", "2001:db8::5"]
    );
}

#[test]
fn the_node_of_the_samples_is_listed_with_what_its_configs_say() {
    let listing = node();
    assert_eq!(listing.version.as_deref(), Some("9.3.1"));
    assert_eq!(listing.containers.len(), 3);
    let win11 = vm(&listing, "113");
    assert_eq!(
        (win11.name.as_str(), win11.image.as_str()),
        ("win11", "Windows 11")
    );
    assert_eq!(win11.state, ContainerState::Exited);
    assert_eq!(win11.target(), "id:113");
    let facts = win11.vm.as_ref().unwrap();
    assert!(facts.config_known && !facts.serial && !facts.agent);
    assert_eq!(
        (facts.memory_mb, facts.disk_mb),
        (Some(24576), Some(102_400))
    );

    let win10 = vm(&listing, "119").vm.as_ref().unwrap();
    assert!(win10.agent && !win10.serial);

    let linux = vm(&listing, "200");
    assert_eq!(linux.image, "Linux");
    assert!(linux.running());
    let facts = linux.vm.as_ref().unwrap();
    assert!(facts.serial && facts.agent);
    assert_eq!(
        facts.agent_answers, None,
        "not asked while the list is made"
    );
    assert!(linux.addresses.is_empty());
    // Proxmox keeps neither an exit code nor a shell to ask about.
    assert_eq!((linux.exit_code, linux.has_bash), (None, None));
}

#[test]
fn a_machine_whose_config_was_not_read_is_listed_as_not_known() {
    let listing = Qm.read_list(&said(&[("list", LIST)]));
    let linux = vm(&listing, "200");
    assert_eq!(linux.image, "");
    let facts = linux.vm.as_ref().unwrap();
    assert!(!facts.config_known && !facts.serial && !facts.agent);
    assert_eq!(facts.memory_mb, Some(65536));
}

#[test]
fn states_are_running_stopped_or_held() {
    for (status, state) in [
        ("running", ContainerState::Running),
        ("stopped", ContainerState::Exited),
        ("paused", ContainerState::Paused),
        ("suspended", ContainerState::Paused),
        ("io-error", ContainerState::Paused),
        ("prelaunch", ContainerState::Paused),
        ("shutdown", ContainerState::Running),
    ] {
        assert_eq!(state_of(status), state, "{status}");
    }
    assert_eq!(os_name("l26"), "Linux");
    assert_eq!(os_name("win10"), "Windows 10");
    assert_eq!(os_name("other"), "other");
}

#[test]
fn the_agents_are_asked_after_the_list_and_only_those_that_can_answer() {
    let mut listing = node();
    let script = Qm
        .after_script("sudo -n qm", &listing.containers, false)
        .unwrap();
    // The running one with an agent; not the stopped ones, whatever their
    // config says.
    assert!(script.contains("for i in 200; do"), "{script}");
    assert!(
        script.contains(&format!(
            "timeout {AGENT_WITHIN} sudo -n qm guest cmd $i network-get-interfaces 2>/dev/null"
        )),
        "{script}"
    );
    assert!(!script.contains('\''), "it goes in single quotes");

    // It answered: its address, and it is not asked again at once.
    let answer = said(&[("agent 200", AGENT), ("asked 200 0", "")]);
    assert!(Qm.read_after(&answer, &mut listing.containers));
    let linux = vm(&listing, "200");
    assert_eq!(linux.addresses, ["192.0.2.8"]);
    assert_eq!(linux.vm.as_ref().unwrap().agent_answers, Some(true));
    assert!(
        !Qm.read_after(&answer, &mut listing.containers),
        "nothing new"
    );
    assert_eq!(Qm.after_script("qm", &listing.containers, false), None);
    // Unless the user asks, or enough time has passed.
    assert!(Qm.after_script("qm", &listing.containers, true).is_some());
    let asked = |listing: &mut Listing, ago: i64| {
        let facts = listing.containers[2].vm.as_mut().unwrap();
        facts.agent_asked_at = Some(now_ms() - ago);
    };
    asked(&mut listing, ASK_ANSWERING_AFTER + 1);
    assert!(Qm.after_script("qm", &listing.containers, false).is_some());

    // It does not answer (any end but 0, whatever it wrote): no address,
    // no error, and asked again only after a while.
    for silent in [
        said(&[("agent 200", ""), ("asked 200 255", "")]),
        said(&[("agent 200", AGENT), ("asked 200 124", "")]),
        said(&[("agent 200", "not json"), ("asked 200 0", "")]),
    ] {
        Qm.read_after(&silent, &mut listing.containers);
        let linux = vm(&listing, "200");
        assert!(linux.addresses.is_empty());
        assert_eq!(linux.vm.as_ref().unwrap().agent_answers, Some(false));
    }
    assert_eq!(Qm.after_script("qm", &listing.containers, false), None);
    asked(&mut listing, ASK_SILENT_AFTER + 1);
    assert!(Qm.after_script("qm", &listing.containers, false).is_some());

    // Cut off before it ended (the time for all ran out): left as it was.
    let before = listing.containers.clone();
    assert!(!Qm.read_after(&said(&[("agent 200", "[")]), &mut listing.containers));
    assert_eq!(listing.containers, before);
    // An agent turned off, or a machine that is not there, is not asked.
    assert!(!Qm.read_after(&said(&[("asked 999 0", "")]), &mut listing.containers));
    listing.containers[2].vm.as_mut().unwrap().agent = false;
    assert_eq!(Qm.after_script("qm", &listing.containers, true), None);
}

#[test]
fn asked_again_a_machine_keeps_what_its_config_and_its_agent_said() {
    let mut first = node();
    Qm.read_after(
        &said(&[("agent 200", AGENT), ("asked 200 0", "")]),
        &mut first.containers,
    );
    let before = vm(&first, "200").clone();
    let script = Qm.list_script("sudo -n ", &first.containers.iter().collect::<Vec<_>>());
    assert!(script.contains("*\" $i \"*"), "{script}");
    assert!(script.contains("\" 113 119 200 \""), "{script}");
    assert!(script.contains("/etc/pve/qemu-server/$i.conf"));

    // The list alone, this time.
    let again = Qm.read_list(&said(&[("list", LIST)]));
    let mut now = vm(&again, "200").clone();
    Qm.keep(&mut now, &before);
    assert_eq!(now, before);

    // Stopped meanwhile: what its agent said goes, what its config said stays.
    let stopped = LIST.replace("running", "stopped");
    let again = Qm.read_list(&said(&[("list", &stopped)]));
    let mut now = vm(&again, "200").clone();
    Qm.keep(&mut now, &before);
    assert!(now.addresses.is_empty());
    let facts = now.vm.as_ref().unwrap();
    assert_eq!(facts.agent_answers, None);
    assert!(facts.serial && facts.agent && facts.config_known);
    assert_eq!(now.image, "Linux");
}

#[test]
fn one_machine_is_asked_after_by_its_verbose_status() {
    let script = Qm.inspect_script("qm", "200");
    assert!(script.contains("qm status $i --verbose"), "{script}");
    let printed = format!("@elti status 200\n{VERBOSE_RUNNING}@elti config 200\n{LINUX}");
    let now = Qm.read_inspect(true, &printed, "").unwrap().unwrap();
    assert!(now.running());
    assert_eq!(now.name, "k8s-vm.example.test");
    let facts = now.vm.as_ref().unwrap();
    assert!(facts.serial);
    assert_eq!(facts.memory_mb, Some(65536));
    assert_eq!(facts.disk_mb, Some(300 * 1024));

    let printed = format!("@elti status 119\n{VERBOSE_STOPPED}");
    let now = Qm.read_inspect(true, &printed, "").unwrap().unwrap();
    assert_eq!(now.state, ContainerState::Exited);
    assert_eq!(now.name, "win10");
    assert!(!now.vm.as_ref().unwrap().config_known);

    // Paused: `qmpstatus` says so where `status` says it runs. The lines
    // of the blocks under them are not its own.
    let paused = "name: db\nlock: backup\nnics:\n\ttap102i0:\n\t\tstatus: stopped\nqmpstatus: paused\nstatus: running\nvmid: 102\n";
    let now = Qm
        .read_inspect(true, &format!("@elti status 102\n{paused}"), "")
        .unwrap()
        .unwrap();
    assert_eq!(now.state, ContainerState::Paused);
    assert_eq!(now.lock.as_deref(), Some("backup"));

    // Gone, and a node that does not answer.
    let gone =
        "@elti status 999\nConfiguration file 'nodes/pve/qemu-server/999.conf' does not exist\n";
    assert_eq!(Qm.read_inspect(false, gone, ""), Ok(None));
    assert_eq!(
        Qm.read_inspect(false, "", "sudo: a password is required"),
        Err(Failure::SudoRefused)
    );
    let down = "@elti status 200\nipcc_send_rec[1] failed: Connection refused\n";
    assert_eq!(Qm.read_inspect(false, down, ""), Err(Failure::NotRunning));
}

#[test]
fn the_console_is_qm_terminal_unless_it_is_taken() {
    let script = Qm.shell_script("sudo -n qm", "200", "ignored", "/ignored", &["bash".into()]);
    assert!(script.ends_with("exec sudo -n qm terminal 200"), "{script}");
    // What finds an attached console does not find itself.
    assert!(
        script.contains("pgrep -f \"socat UNIX-CONNECT:/var/run/qemu-server/200[.]serial[0-3]\""),
        "{script}"
    );
    assert!(script.contains("exit 75"));
    assert!(!script.contains('\''));
    assert!(Qm.console() && !Qm.takes_user() && !Qm.tells_changes());

    let busy = Qm.shell_refused(Some(CONSOLE_BUSY), "db", "200").unwrap();
    assert_eq!(busy.code, "vmConsoleBusy");
    assert_eq!(busy.args["name"], "db");
    // Left with Ctrl+O (0), or ended by qm itself: not a refusal.
    assert_eq!(Qm.shell_refused(Some(0), "db", "200"), None);
    assert_eq!(Qm.shell_refused(Some(255), "db", "200"), None);
    assert_eq!(Qm.shell_refused(None, "db", "200"), None);
    assert!(!Qm.may_have_stopped(Some(0)));
}

#[test]
fn actions_are_qm_s_own_with_the_time_a_shutdown_is_given() {
    let words = |action| Qm.action(action, "113").unwrap().0;
    assert_eq!(words(ContainerAction::Start), "start 113");
    assert_eq!(
        words(ContainerAction::Shutdown),
        "shutdown 113 --timeout 120"
    );
    assert_eq!(words(ContainerAction::Restart), "reboot 113 --timeout 120");
    assert_eq!(words(ContainerAction::ForceStop), "stop 113");
    assert_eq!(words(ContainerAction::Suspend), "suspend 113");
    assert_eq!(words(ContainerAction::Resume), "resume 113");
    assert_eq!(Qm.actions().len(), 6);
    // The command is given longer than the machine.
    let (_, limit) = Qm.action(ContainerAction::Shutdown, "113").unwrap();
    assert!(limit > Duration::from_secs(SHUTDOWN_SECONDS));
    assert_eq!(Qm.still_running(), "vmStillRunning");

    // What each fits: nothing to start in one that runs, to resume in one
    // that is not suspended.
    use ContainerAction::*;
    use ContainerState::{Exited, Paused, Running};
    for (action, running, stopped, paused) in [
        (Start, false, true, false),
        (Shutdown, true, false, false),
        (Restart, true, false, false),
        (Suspend, true, false, false),
        (Resume, false, false, true),
        (ForceStop, true, false, true),
    ] {
        assert_eq!(
            (
                action.fits(Running),
                action.fits(Exited),
                action.fits(Paused)
            ),
            (running, stopped, paused),
            "{action:?}"
        );
    }
}

#[test]
fn a_locked_machine_and_a_user_who_is_not_root_are_told_apart() {
    assert_eq!(
        Qm.classify("VM is locked (backup)\n"),
        Failure::Locked("backup".into())
    );
    assert_eq!(
        Qm.classify("ipcc_send_rec[1] failed: Permission denied\nUnable to load access control list: Permission denied\n"),
        Failure::NoAccess
    );
    assert_eq!(
        Qm.classify("VM 113 already running\n"),
        Failure::Failed("VM 113 already running".into())
    );
}
