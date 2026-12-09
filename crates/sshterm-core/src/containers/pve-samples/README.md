# Proxmox VE samples

What `pct` printed on a Proxmox VE 9.3.1 node (`pve-manager/9.3.1`), read
only, as root over SSH in a session without a terminal. Host names,
addresses, MAC addresses and descriptions are replaced with made-up ones;
the widths of the columns and the format are as they were.

- `pct-list.txt`: `pct list`, 28 containers, one stopped, none locked.
- `pct-config-*.txt`: `pct config <vmid>`. `pct-config-multi-net-SYNTHETIC.txt`
  was not taken from the node: it is `pct-config-running.txt` with two more
  network devices written by the format of pct(1).
- `pct-status-*.txt`: `pct status <vmid>`; `pct-status-missing.txt` is what
  it writes to stderr for a VMID that is not there (it ends with 2; the
  last line, `rc=2`, was added by hand).
- `stderr-warning.txt`: a warning `pct list` and `pct config` write to
  stderr while they end with 0.

`crates/sshterm-core/src/containers/pct_tests.rs` reads them.

The `qm-*` files are what `qm` printed on the same node, taken and made
anonymous the same way:

- `qm-list.txt`: `qm list`.
- `qm-config-*.txt`: `qm config <vmid>`: a running Linux machine with
  `serial0: socket` and the agent on, a stopped Windows 10 one, and a stopped
  Windows 11 one whose agent is written as turned off.
- `qm-status-*.txt`, `qm-status-verbose-*.txt`: `qm status <vmid>` and
  `qm status <vmid> --verbose`.
- `qm-guest-network-get-interfaces-running.json`: what the guest agent of a
  running machine answers to `qm guest cmd <vmid> network-get-interfaces`
  (47 interfaces, most of them a container engine's);
  `qm-guest-network-get-interfaces-stopped-vm.txt` is what is written for a
  machine that does not run.

`crates/sshterm-core/src/containers/qm_tests.rs` reads them.

`ip-addr-docker-inside-SYNTHETIC.txt` is synthetic too: what `ip -o addr show` prints inside a container that runs Docker (the bridges before its own devices), in the format of iproute2. The case is real: `lxc-info -iH` on such a container gave `172.17.0.1 172.18.0.1 172.19.0.1 192.0.2.202`, its own address last.
