# Changelog

What changed in each version of Elti. `release.yml` puts the section of the version being released at the top of its GitHub release, and a tag whose version has no section here is not released.

## 0.5.0

Environments

- Proxmox virtual machines on saved hosts: a Proxmox VE host lists its virtual machines in a group of their own, under its LXC containers, with each machine's name, system, console, address and state. The inspector has the VMID, memory, the boot disk and the guest agent. Nothing is installed on the host.
- A machine's address comes from the QEMU guest agent only, asked after the list is shown, so an agent that does not answer never holds the list back. A machine whose agent is off or silent has no address, and the inspector says which. Stopped machines are not asked.
- Open Console opens a machine with a serial port in a tab, with `qm terminal` on the host. The tab's first line says that Ctrl+O leaves the console; everything else typed goes to the guest. Only one console can be open to a machine at a time: where one is open already, in another tab or by someone on the node, Elti says so instead of opening a tab that hangs.
- Connect over SSH…, for a machine with no serial port whose agent told its address: it asks for the user and the address, saves the machine in Hosts with the Proxmox host as its jump host, and connects. A host saved this way before is used as it is.
- A machine with no serial port and no known address opens nothing. Elti says why, with the command that adds the port (`qm set <vmid> -serial0 socket`) and a link to How to Turn On the Serial Console in the documentation.
- Start, Shut Down, Restart, Suspend, Resume and Force Stop… in a machine's context menu, its inspector and the phone's long press. Shut Down waits up to 120 seconds and says so when the machine still runs. Force Stop asks first, and Elti never does it by itself. A template is not started.
- A machine that Proxmox holds locked (a backup, a snapshot, a migration) has the lock in its row and refuses actions with that reason, as a container does. When a machine stops under its console, the tab offers Start and Reopen.
- `qm` answers only to root, as `pct` does: connect to the host as root, or let Elti run it with `sudo -n` in the host's settings, which now names `qm` too.

## 0.4.0

Environments

- Proxmox LXC containers on saved hosts: a Proxmox VE host lists its LXC containers in Environments next to Docker and Podman, with each container's name, system, address and state. The inspector has the VMID and every address. Nothing is installed on the host, and virtual machines are not listed.
- A container opens in a tab, with `pct exec` on the host, so the profile's shell and starting folder apply, and tabs, splits, snippets and session recording work as in any other tab. The profile follows the container's VMID and keeps its name, shell and folder when the container is renamed. When the container stops under the shell, the tab offers Start and Reopen.
- Start, Shut Down, Restart and Force Stop… in a container's context menu, its inspector and the phone's long press. Shut Down waits up to 60 seconds and says so when the container still runs. Force Stop asks first, and Elti never does it by itself.
- A container that Proxmox holds locked (a backup, a snapshot, a migration) has a lock after its state, the inspector says what holds it, and an action on it is refused with that reason.
- The list is asked again every 15 seconds while Environments is on the screen and a connection to the host is open, and after every action. With no connection open nothing is asked until Look Again.
- `pct` answers only to root: connect to the host as root, or let Elti run it with `sudo -n` in the host's settings. Where neither holds, the host's group says so.
- Docker and Podman containers on a host have Start in the same menu.

## 0.3.1

Host Sources

- A Proxmox VE source asks for its token as Proxmox VE shows it, in two fields: Token ID (`user@realm!name`) and Secret, with where to find them. A whole token pasted into either field is taken apart. A token that is not a whole one, such as the secret alone, is refused before anything is sent, with what it lacks. Saved sources work as before, and the list names the saved token's ID, never its secret, so the secret alone can be replaced.
- When Proxmox VE does not accept the token, the message says what to check: how the token ID is written, the whole secret, an expired or deleted token or user, and Privilege Separation.
- The user's field of a source is labelled SSH user. A Proxmox VE user typed there, such as `root@pam`, is pointed to the token ID.
- A guest whose address cannot be read (a guest agent that does not answer, a guest the token may not read, a timeout, no address) is skipped and named, instead of failing the check of the whole source. The check, the preview and the source's last check say how many were skipped and why. A host already imported from a skipped guest stays and is not treated as missing.
- Hetzner Cloud and DigitalOcean say under the token field which token is needed and where to make it, and AWS says that it takes the name of a profile, not an access key.

## 0.3.0

Hosts

- Host Sources: the clouds and inventories that hosts come from have a list of their own, with each source's provider, where it reads, the hosts imported from it and how its last check ended. A saved source can be edited, checked, previewed and forgotten, keeping its hosts or with them. Check Connection saves nothing and says what is wrong: a refused token, a token without access, an address that does not answer, a TLS certificate that is not trusted, a timeout, a missing command line tool or inventory file. A new source is saved only by Save or with the import of its hosts.
- A source's saved token is not sent to a changed address, and not kept for it, until you allow it next to the token field.
- Quick connect: an address such as `user@host:2222` typed into the palette offers Connect to… first. The host is not saved, the tab says so, and Save Host… adds it without restarting the terminal.
- The Address field of a host reads `user@host:port`, an `ssh` command with `-p` and IPv6 in brackets, and fills in the user, the port and the name. Enter in a new host is Save and Connect; Save keeps the host in the list without connecting.
- New Host and Edit Host show what a connection needs first. The rest is under Advanced, which counts the settings changed from their defaults and opens by itself when one of its fields is wrong.
- Several hosts selected at once, with Shift, ⌘ or Ctrl, ⌘A and the keyboard: Connect to All, Move to Group…, Tags… and Delete… for all of them, with one question. Hosts are dragged onto a group in the sidebar or in the list, and + beside Groups makes a group.
- Duplicate makes a copy of a host with its address, user, key, jump host, group, tags and settings. The password is not copied, and agent access is off for the copy.

Tabs and terminal

- The tab strip scrolls when its tabs no longer fit, keeps the tab in front in view and ends with an All tabs list, searchable from ten tabs. A tab is dragged to another place or moved with Ctrl+Shift+Page Up and Page Down. Ctrl+Tab and Ctrl+Shift+Tab go between tabs on every system.
- On Windows and Linux Ctrl+Shift+C copies the selection, and paste reads the system clipboard, also where the web view would not hand it over.
- ⌘ or Ctrl with +, − and 0 change the terminal's font size.
- Context menus on hosts, environments, snippets, forwarding rules, files, tabs and the terminal, with the actions of their inspectors: a right click, the menu key or Shift+F10. On a phone a long press on a host or a snippet opens the same actions as a sheet.
- Search in a terminal with a light theme no longer covers the match with a black rectangle.
- Icon buttons show their keyboard shortcuts in their tooltips.

Tables and files

- Columns in the desktop tables are resized by dragging a heading's edge or from the keyboard, fitted to their contents with a double click, and shown or hidden from the heading's menu, with Reset Columns. Each table remembers its own, and the two file panes separately.
- Files are dragged from one pane to the other, with the same questions about overwriting and the same queue as Upload and Download.
- Port Forwarding keeps the port in view when an address does not fit, and the full address is in the tooltip.

Window and messages

- View and Help in the menu bar, with the same commands in the palette on every system.
- Keyboard Shortcuts: a window with the shortcuts in groups and a search, opened from Help, the palette and Settings.
- Interface size from 90 to 125% in Settings › General, and with Shift and the keys of the terminal's font size. In a terminal on Windows and Linux Ctrl+Shift+− stays the shell's undo.
- Message History: the status bar keeps the last 20 messages with their time and full text, to read again and copy, and marks errors not yet read. Passwords and tokens in addresses and headers are left out of what is shown and kept.
- An error stays until it is closed, instead of going away after a few seconds.
- Settings fits a short screen.

Phone

- Messages: a strip over the bottom bar says how the last action went. An error stays until it is closed, long text opens in full and can be copied, and All Messages opens the history, which is also under Settings › Message History.
- Port Forwarding is a section of the bottom bar, beside Hosts, Environments, Snippets and Settings.
- A swipe to the left on a host, an environment, a snippet or a forwarding rule shows its most used actions.
- Buttons, fields, switches, checkboxes and colours are at least 44 pt to touch, and Delete Host… has a section of its own at the end of the form.
- The row of keys over the keyboard has pages: keys, the symbols `| / ~ - _ :` and Paste from the system clipboard, with the question before a paste of several lines. Ctrl and Alt hold for the next key or lock with two taps, and arrows repeat while held. Settings › Terminal chooses the keys and their order.
- The host's readings have a line of their own under its name.

Tablet

- An iPad or an Android tablet has two columns: the sections on the left, the sessions under their tabs on the right. A narrow window keeps the phone's layout, and turning the tablet or resizing the window closes no session.
- A split terminal shows its panes side by side, with dividers a finger can drag. The row of keys hides while a hardware keyboard is in use, and an iPad's keyboard has the desktop's shortcuts with Command.

Environments

- The list of containers no longer misses a change made while it was being read, and a container that stops under an open shell is reported also when the engine is late to say so, on this computer and on a host.

Installing

- Each release carries `release-info.json`, from which elti.sh/download takes the version, the files and their sizes.

## 0.2.0

Hosts and keys

- Persistent sessions per host (Edit Host › Session): tmux or screen, attached to again after a dropped connection or a restart, with the host's sessions listed in the inspector; Mosh and Eternal Terminal through their clients on this computer.
- Security keys, certificates and other agents: FIDO2 keys (sk-ed25519, sk-ecdsa) set up with OpenSSH on macOS and Linux; Secure Enclave keys on a Mac or iPhone, approved with Touch ID or Face ID; OpenSSH user certificates with their dates and principals, renewed from a terminal; and a host's own agent socket, such as 1Password, Bitwarden or Secretive.
- Serial and Telnet hosts open in terminal tabs, with splits, snippets and recording. Serial is on macOS, Windows and Linux, with the line settings and Send break.
- Hosts from clouds and inventories: AWS EC2, Hetzner Cloud, DigitalOcean, Proxmox VE, Ansible inventories and Tailscale, previewed before anything is added, refreshed on request or every 15 minutes, and never removed without asking.
- Host readings while a session is open: load, memory, the fullest disk and uptime under the host's name, with a warning above 90%.

Terminal

- A tab says where it is: the program, the folder, the Git branch and the host, in local tabs and over SSH (bash, zsh and fish, with nothing changed on the server). Settings › Terminal › Tab name chooses what is shown.
- Snippets with parameters, asked for before a run, and recipes: steps run one after another on the hosts you choose, with each host's result and output kept.
- Session recording to asciinema v2 files in a folder you choose, with a player in the app, and a command journal per host: every command the shell ran, with when, where and how it ended, searchable, copyable, run again after asking, tied to the recording and exported as CSV or JSON.
- Terminal themes: a gallery, import and export, and a palette of its own for a host.
- Terminal Assistant, off until you set it up: explains output or writes a command from a description, with your own Anthropic or OpenAI key, or a local model in Ollama or LM Studio. Nothing is sent before you approve it, and it can be turned off per host.

Files, Kubernetes, agents

- Open a remote file in your editor from Files, saved back to the server when you save it, and compare two files side by side.
- Kubernetes under Environments: the contexts in your kubeconfig, the pods of a namespace, and a shell, logs or a port forward to a container.
- Temporary access for agents: a saved host shared with the `elti` command line and MCP for a set time, optionally with its output recorded, closed when it runs out or is revoked.

Sync

- Sync with end-to-end encryption between your devices, through a folder of your own cloud drive, WebDAV, S3 or a compatible storage, or a Git repository (on this device or on a saved host). Records are encrypted before they leave the device; a new device joins with a code approved on one that already syncs, or with the recovery phrase when none is left.

Phone

- More than one shell per host session, switched by its tabs or a swipe.
- Files over SFTP: upload from the phone, download to it, with transfers that pick up where they stopped.
- The command journal on a page of its own.
- Back: Android's back button and an iPhone's edge swipe close the page or sheet on top, and never quit Elti.

Desktop and installing

- The macOS app and its .dmg are signed with an Apple Developer ID and notarized: macOS opens them without asking to allow them in Privacy & Security.
- A tray menu on Linux (on desktops with AppIndicator or StatusNotifierItem): tunnels started and stopped, open sessions, and the tunnels kept running after the window is closed.
- Packages for Homebrew (`brew install --cask maxname/elti/elti`), WinGet, Flathub and AUR are made from each release.
- elti.sh: a sourced comparison of Elti with Termius, Tabby and Royal TSX, and the import guides in Simplified Chinese.

## 0.1.1

- Windows: local shells no longer stay blank. A new tab of PowerShell, Command Prompt or WSL showed nothing and took no typing; it now shows its prompt and runs what you type.
- The + menu in the tab bar works with screen readers: a shell chosen there with Narrator or Voice Access opens, as it does with a click or Enter.
- Import saved connections from Termius, PuTTY, MobaXterm, SecureCRT, Royal TSX and iTerm2, beside the OpenSSH config: Import Hosts… in the Hosts toolbar shows what will come over (hosts, folders, jump hosts, keys, snippets) and leaves out what is already in Elti.
- Tables sort by a click on a column header: the first click sorts up, the second down, the third goes back to the table's own order. Each table remembers its choice.
- The Elti item in the macOS menu bar and the Windows system tray opens a panel instead of a plain menu: tunnels with their switches and status, open sessions with how long each has been open, and a host search.

## 0.1.0

The first release: macOS, Windows, Linux and Android.
