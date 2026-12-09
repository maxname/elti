---
title: "Environments"
description: "The shells and containers Elti finds on your computer and your hosts, profiles of your own, the one new tabs open, and how a local tab starts."
---

**Environments** lists every shell Elti can open on this computer, the Docker and Podman containers on it and on your saved hosts, and the Proxmox LXC containers and virtual machines on those hosts, as profiles. It sits in the sidebar under **All Hosts**; <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>E</kbd> shows it (<kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>M</kbd> on Windows and Linux).

For table resizing and visibility, see [Columns](/docs/hosts/#columns).

## What Elti finds

Elti looks for shells when Environments is first shown, and again when you click **Look for Shells Again** (the round arrow in the title bar). It never runs anything heavy to find them: it reads the usual places and asks each shell for its version, giving up on one that does not answer within two seconds.

- **macOS and Linux:** your login shell (`$SHELL`) and every shell in `/etc/shells` that is there and can run. Links to the same program are listed once. Two of the same name are told apart by their versions, or by their folders.
- **Windows:** PowerShell 7 (every version installed, newest first), Windows PowerShell 5.1, Command Prompt, each WSL distribution, Developer PowerShell and Developer Command Prompt of each Visual Studio installation, Git Bash, MSYS2 and Cygwin. The `docker-desktop` distribution is found but hidden: it belongs to Docker Desktop and has no shell for you.
- **Android:** the system shell, `/system/bin/sh`. iOS has no shell of its own to open.

The sidebar then shows where they came from under **Sources** (This Mac, WSL, Visual Studio, Custom); click one to see only those.

If `$SHELL` names a program that is not there, the status bar says so, and new tabs open the first shell that is.

## Opening a profile

- Double-click a profile or press <kbd>Return</kbd> to open it in a new tab; the square button beside **Open** opens it in a split on the right.
- The **+** at the end of the tab strip lists the profiles. Hold <kbd>⌥</kbd> (<kbd>Alt</kbd>) as you choose one to open it in a split beside the terminal in front.
- In the command palette (<kbd>⌘</kbd> <kbd>K</kbd>), profiles are under **Environments**: <kbd>Return</kbd> opens one in a tab, <kbd>⌘</kbd> <kbd>Return</kbd> splits it to the right.

A local tab shows the profile's name in the title bar, and the status bar shows the shell, its version and where it runs. When the shell reports the folder it is in (zsh on macOS and most shells set up for it do, through the OSC 7 sequence), the folder is shown beside the name and follows `cd`.

A right click on a profile or a container (or <kbd>⇧</kbd> <kbd>F10</kbd> on the selected one) opens its menu: **Open**, **Open in a Split on the Right**, **Edit…**, **Use for ⌘T** where it is not the one already, and **Hide** for a shell Elti found, **Delete…** for a profile of your own, or **Forget** for one that is no longer found.

## The one new tabs open

<kbd>⌘</kbd> <kbd>T</kbd> (<kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>T</kbd> on Windows and Linux) opens the default profile, marked with those keys in the list. At first it is your login shell; on Windows, PowerShell 7 when it is installed. To change it, select another profile and click **Use for ⌘T**, or tick it in the profile's sheet. **Settings › General › New local terminal** chooses the same thing.

## Profiles of your own

**New Profile** (or **+** under the list) makes a profile that runs a program you choose:

| Field | What it is |
| --- | --- |
| **Command** | The program, by its path or by a name found on `PATH`. Elti runs it as it is, not through another shell. |
| **Arguments** | Split as a shell would: quotes keep spaces in one argument. |
| **Starts in** | The folder it starts in. Empty, or `~`, is your home folder. |
| **Environment** | Variables added to what Elti has. A value can name others: `$HOME` or `${HOME}`, and `%USERPROFILE%` on Windows. A value can hold `=` and any characters. |

A profile that cannot start says why in its tab: no command, a program that is not found, a folder that is not there, or a program that ended at once with its exit code.

## Containers

Elti lists the containers of every Docker and Podman engine on this computer, running and stopped, under **Containers** in the sidebar: **All Containers**, then one entry for each engine. In the whole list they come after the shells, in a group for each engine.

- **Which engines:** each Docker context (Docker Desktop, OrbStack, Rancher Desktop, colima and the others, as `docker context ls` lists them), `DOCKER_HOST` or the usual socket, and Podman: rootless Podman on Linux, the Podman machine on macOS and Windows. The same engine reached two ways is listed once.
- **How:** Elti talks to the engine's API on its socket, as `docker` itself does. Where only the command line reaches the engine (a Podman machine, a context over SSH or TLS), it runs `docker` or `podman` instead.
- **Up to date by itself:** Elti follows the engine's events, so a container that starts, stops, is made or removed shows up in a moment, with nothing to click. An engine that is not running is checked again every few seconds and listed as soon as it starts.

The table of containers shows each one's image, the shell it opens, its published ports and how it is (**Running, 3 h**, **Exited (0) 2 h ago**). **Hide Stopped** under the list leaves only the running ones. The **+** menu and the command palette offer the running containers, each with its engine's name.

### A shell in a container

Opening a container runs `docker exec -it` (`podman exec -it` for Podman) in a local tab, so it is a full terminal: colours, resizing, programs that take the whole screen. A container's profile can say:

| Field | What it is |
| --- | --- |
| **Shell** | **bash, then sh** (the default), **sh**, or **Other…**: a command of your own, split as a shell would. When the container has no bash, Elti opens sh and says so in a yellow first line. |
| **User** | Who the shell runs as. Empty is the image's user; **As root** runs it as root, and the tab says so. |
| **Starts in** | The folder it starts in. Empty is the image's working folder. |

A container's profile follows its compose service (`acme-api › api`), or its name when it is not part of a compose project, never its ID. A rebuilt container, or one made anew with the same name, keeps its profile: the name, user and folder you set stay with it. **New Profile › In a container** makes a second profile for the same container, with another shell or user.

Elti never starts or stops a container by itself. When the container stops under an open shell, the tab says when and why (its exit code: out of memory, killed, asked to stop, done) and offers **Start and Reopen** or **Close Tab**. A stopped container cannot be opened until it is started. When the engine itself stops answering (Docker Desktop quit, say), the tab says that rather than calling the container removed; **Reopen** opens it again once the engine is back.

### When an engine does not answer

An engine that cannot list its containers gets a line in its group saying why, with what helps:

- **Docker Desktop is not running:** **Open Docker Desktop** starts it.
- **An engine that is not running**, such as colima or a Podman machine: the line gives the command that starts it (`colima start`, `podman machine start`). Elti notices by itself when it does.
- **No access to `/var/run/docker.sock`:** on Linux, your user is not in the `docker` group. **Copy Command** copies `sudo usermod -aG docker $USER`; run it, then sign out and back in.
- **An engine that does not answer in time**, or fails: **Try Again** asks it again.

## Containers on your hosts

Elti lists the Docker and Podman containers on your saved hosts too: in the whole list after those of this computer, in a group for each host and engine (`staging-api`, with **Docker 27.3, over SSH** beside it), and under **Containers** in the sidebar, an entry for each host.

- **When:** a host is looked at while a session to it is open. Its containers show up when you connect, and while the session stays open Elti follows its engine's events, as on this computer. **Look on Hosts…** under the list looks at every saved host, four at a time, and says how far it got; **Cancel** stops it. A host not looked at yet has **Look on** *host* in its group.
- **How:** Elti runs `docker` (or `podman`) on the host over SSH, as a command: what it lists, then `docker inspect` for the details. Nothing is installed there, and the engine's socket is not forwarded.
- **A host with none** of Docker, Podman and Proxmox says so in its group, and is not looked at again until you click **Look Again**.

Opening a container on a host opens a new SSH connection to it, with a terminal, and runs `docker exec -it` there. Its profile says the same as one on this computer: shell, user and folder; sh with the yellow line when there is no bash; and when the container stops under the shell, the banner with **Start and Reopen**, which runs `docker start` on the host.

### sudo

Where your user on a host is not in the `docker` group but may run sudo without a password, tick **Run docker and podman with sudo -n** under **Containers** in the host's settings. Elti then runs `sudo -n docker …` there. It never types a password for sudo: where sudo asks for one, the host's group says so.

### When a host does not answer

- **No access to Docker:** the line names your user on the host and gives the command for it, such as `sudo usermod -aG docker deploy`. **Copy Command** copies it; run it on the host, then open a new session to it. Or turn sudo on, above.
- **Docker is not running there:** **Copy Command** copies `sudo systemctl start docker`; run it there, then **Try Again**.
- **sudo -n asks for a password:** allow docker for that user without a password in sudoers, or turn sudo off for the host.
- **The host cannot be reached** or does not answer in time: why, and **Try Again**.

### Proxmox LXC

On a Proxmox VE host Elti lists its LXC containers too, in a group of the host with **Proxmox LXC 9.3, over SSH** beside it. Its virtual machines are listed [below](#proxmox-virtual-machines).

- **What is shown:** each container's name, its system (`debian`, `ubuntu`, `alpine`), the address its configuration gives it, and whether it runs. A container that takes its address from DHCP shows the one it has while it runs, when the host tells it; a stopped one shows none. A container with more than one address shows the first and how many more; the inspector has the **VMID** and every address.
- **How:** one command over SSH reads `pct list` and each container's configuration in a single pass, so a host with dozens of containers is listed as quickly as one with two. Nothing is installed on the host.
- **Kept up to date by asking:** Proxmox reports no changes by itself. While Environments is on the screen, Elti asks the host again every 15 seconds, over a connection that is open to it anyway (a session or a container's tab), and after every action. With no connection open it asks nothing, until **Look Again**.
- **Root:** `pct` answers only to root. Connect to the host as root, or tick **Run docker, podman, pct and qm with sudo -n** in the host's settings. Where neither holds, the host's group says so.

![Proxmox LXC containers on a host, with their system, address and state, and the inspector of one with Start, Shut Down, Restart and Force Stop.](../../../assets/screens/en/proxmox.webp)

Opening a container runs `pct exec <vmid> -- <shell>` on the host, in a new SSH connection with a terminal. Elti uses `pct exec` and not `pct enter`, so the profile's **Shell** and **Starts in** apply: bash, then sh, or a command of your own. The shell runs as root, the only user Proxmox opens one as, so the profile has no **User**. The profile follows the container's VMID, and keeps its name, shell and folder when the container is renamed. Tabs, splits, snippets and session recording work as in any other tab. When the container stops under the shell, the tab says so and offers **Start and Reopen**.

A right click on a container, or its inspector, offers what Proxmox can do to it:

| Action | What it does |
| --- | --- |
| **Start** | `pct start`. |
| **Shut Down** | `pct shutdown`, which asks the container to stop by itself and waits up to 60 seconds. When it still runs after that, Elti says so and leaves it running. |
| **Restart** | `pct reboot`. |
| **Force Stop…** | `pct stop`, after asking: the container's processes end at once, as if the power were cut. Elti never does this by itself, not even after a shutdown that ran out of time. |

While Proxmox holds a container locked (a backup, a snapshot, a migration), its row has a lock after its state, the inspector says what holds it, and an action on it is refused with that reason. Try again when the lock is gone.

Docker and Podman containers on a host have **Start** in the same menu.

### Proxmox virtual machines

The virtual machines of the same host are listed in a group of their own, under its containers, with **Proxmox VM 9.3, over SSH** beside it. They are found in the same look as the containers, and kept up to date the same way.

- **What is shown:** each machine's name, its system as its configuration names it (Linux, Windows 11, Other), whether it runs, is paused or stopped, and in the inspector its **VMID**, memory and boot disk. The **Shell** column says **serial console** or **no console**.
- **Addresses come from the guest agent only.** Proxmox does not know a machine's address by itself. Where the QEMU guest agent is turned on and the machine runs, Elti asks it after the list is shown, with a few seconds for each machine, so a silent agent never holds the list back. A machine whose agent is off, is not installed or does not answer has no address; that is not an error. The inspector says which: **Off**, **On, answers** or **On, does not answer**. Stopped machines are not asked.
- **Root:** `qm` answers only to root, as `pct` does: connect as root, or tick **Run docker, podman, pct and qm with sudo -n**.

![Proxmox virtual machines on a host under its LXC containers, with their system, console, address and state, and the inspector of one with its serial console and actions.](../../../assets/screens/en/proxmoxVm.webp)

#### Getting into a machine

A virtual machine has no `exec`: nothing runs a shell inside it from outside. Elti offers what there is, in this order:

1. **The serial console.** A machine with a serial port opens with **Open Console**, which runs `qm terminal <vmid>` on the host. What answers is the guest's own sign-in on that port, so press <kbd>Return</kbd> if the tab stays empty. <kbd>Ctrl</kbd> <kbd>O</kbd> leaves the console, and the tab says so in its first line; everything else you type goes to the guest. Only one console can be open to a machine at a time: where one is open already, in another tab or by someone on the node, Elti says so and opens nothing. The profile has no shell, user or folder to set, because the guest asks who signs in.
2. **SSH through the node.** Where the agent told an address, **Connect over SSH…** asks for the user and the address to use, saves the machine in **Hosts** with the Proxmox host as its [jump host](/docs/hosts/#jump-hosts), and connects. It signs in as any new host does; the next time, the saved host is used as it is. A machine with no serial port opens this way when you open it.
3. **Neither.** A machine with no serial port and no known address cannot be entered. Elti says so with the command that adds the port, and nothing fails in a tab.

![The SSH sheet of a virtual machine: the address its agent told, the user, and the Proxmox host it is reached through.](../../../assets/screens/en/proxmoxVmSsh.webp)

Elti does not use `qm guest exec` for a shell: it runs single commands as the agent's user, with no terminal.

<a id="serial-console"></a>

#### How to turn on the serial console in a VM

1. **Add the port on the Proxmox host**, as root (the inspector shows the command with the machine's VMID, to copy):

   ```sh
   qm set <vmid> -serial0 socket
   ```

2. **Shut the machine down and start it again.** New hardware appears only on a fresh start of the machine; a reboot from inside the guest is not enough.
3. **Turn on a sign-in on the port inside the guest.** On Linux with systemd (Debian, Ubuntu, Fedora, Arch):

   ```sh
   systemctl enable --now serial-getty@ttyS0.service
   ```

   Many cloud images have it on already. To see the kernel's boot messages on the console too, add `console=ttyS0` to the kernel's command line. Windows has no sign-in on a serial port; use SSH through the node there.

After that **Look Again** shows **serial console** for the machine.

![A virtual machine with no serial port and no known address: the inspector says why nothing opens, with the command that adds the port.](../../../assets/screens/en/proxmoxVmNoConsole.webp)

#### What can be done to a machine

| Action | What it does |
| --- | --- |
| **Start** | `qm start`. A template is not started. |
| **Shut Down** | `qm shutdown`, which asks the guest to stop by itself and waits up to 120 seconds. A guest with no agent and no ACPI support may not react: Elti then says that it still runs, and does nothing more. |
| **Restart** | `qm reboot`. |
| **Suspend**, **Resume** | `qm suspend` and `qm resume`: the machine is paused in memory, and goes on from where it was. |
| **Force Stop…** | `qm stop`, after asking: the machine stops at once, as if the power were cut, and what the guest had not written to disk is lost. Elti never does this by itself. |

A machine that Proxmox holds locked (a backup, a snapshot, a migration) has the lock in its row, as a container does, and refuses actions with that reason. When the machine stops under its console, the tab says so and offers **Start and Reopen**.

### On iPhone, iPad and Android

On iOS the containers on your saved hosts are all Environments lists: iOS lets no app start a shell on the device itself. On Android they come after the system shell. Everything above works the same on both: a long press on a container or a virtual machine opens its menu, with what its engine can do to it.

![Proxmox containers and virtual machines of a host on an iPhone.](../../../assets/screens/en/phone-proxmoxVm.webp)

## Hiding and removing

**−** under the list hides a found profile and deletes one of your own (after asking). Hidden profiles are counted under the list; **Show Hidden** shows them again. A found profile you renamed or changed that is not found any more stays in the list, marked **not found**, until you **Forget** it.

Your own profiles are kept in the vault, encrypted, and travel with an exported vault. Found ones, containers among them, are found again on each computer.

## Kubernetes

In the desktop app, choose **Kubernetes** under **Environments**. Elti reads the contexts in `KUBECONFIG` or `~/.kube/config`, with the current context selected when available. Choose a namespace, or enter its exact name and select **Show Pods**. Entering it directly works even if your role cannot list namespaces. Elti watches the selected namespace for pod changes. Use **Refresh** to reread kubeconfig or retry after changing credentials.

![Pods and their containers in the selected Kubernetes context and namespace.](../../../assets/screens/en/kubernetes.webp)

Open **Pod Actions** by double-clicking a pod. Choose a container, then **Open Shell** to start a terminal with a PTY. Elti tries Bash first and uses `sh` when Bash is unavailable. **View Logs** opens a read-only tab with the latest 200 lines and follows new output. Use **Previous run** to read the last terminated container’s logs after a restart. **Restart log stream** opens a fresh stream. Closing the tab ends it.

![A live log tab for a Kubernetes container.](../../../assets/screens/en/kubeLogs.webp)

**Forward Port** adds a Pod rule in [Port Forwarding](/docs/port-forwarding/). Enter the TCP port inside the pod and the port to open locally, then start the rule there.

Elti uses kubeconfig credentials, including exec credential plugins. A plugin runs as your account when Elti connects, so only use kubeconfig files you trust. On macOS, Elti searches the usual Homebrew and Google Cloud SDK directories for credential plugins in addition to its inherited PATH. A sign-in attempt can wait up to two minutes, and the provider may stay open afterwards. If the API is unreachable, check the selected context's API address and network. A credentials error means you may need to sign in again with your provider. For an RBAC denial, check that your role can list and watch pods in the namespace and access the appropriate `pods/exec`, `pods/log`, or `pods/portforward` subresource. Pod terminals and log tabs are opened explicitly after an app restart.
