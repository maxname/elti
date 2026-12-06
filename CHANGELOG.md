# Changelog

What changed in each version of Elti. `release.yml` puts the section of the version being released at the top of its GitHub release, and a tag whose version has no section here is not released.

## 0.2.0

Hosts and keys

- Persistent sessions per host (Edit Host › Session): tmux or screen, attached to again after a dropped connection or a restart, with the host's sessions listed in the inspector; Mosh and Eternal Terminal through their clients on this computer.
- Security keys, certificates and other agents: FIDO2 keys (sk-ed25519, sk-ecdsa) set up with OpenSSH on macOS and Linux; Secure Enclave keys on a Mac or iPhone, approved with Touch ID or Face ID; OpenSSH user certificates with their dates and principals, renewed from a terminal; and a host's own agent socket, such as 1Password, Bitwarden or Secretive.
- Serial and Telnet hosts open in terminal tabs, with splits, snippets and recording. Serial is on macOS, Windows and Linux, with the line settings and Send break.
- Hosts from clouds and inventories: AWS EC2, Hetzner Cloud, DigitalOcean, Proxmox VE, Ansible inventories and Tailscale, previewed before anything is added, refreshed on request or every 15 minutes, and never removed without asking.
- Host readings while a session is open: load, memory, the fullest disk and uptime under the host's name, with a warning above 90%.

Terminal

- A tab says where it is: the program, the folder, the Git branch and the host, in local tabs and over SSH (with shell integration for bash, zsh and fish, which changes nothing on the server). Settings › Terminal › Tab name chooses what is shown.
- Snippets with parameters, asked for before a run, and recipes: steps run one after another on the hosts you choose, with each host's result and output kept.
- Session recording to asciinema v2 files in a folder you choose, with a player in the app, and a command journal per host: every command the shell ran, with when, where and how it ended, searchable, copyable, run again after asking, tied to the recording and exported as CSV or JSON.
- Terminal themes: a gallery, import and export, and a palette of its own for a host.
- Terminal Assistant, off until you set it up: explains output or writes a command from a description, with your own Anthropic or OpenAI key, or a local model in Ollama or LM Studio. Nothing is sent before you approve it, and it can be turned off per host.

Files, Kubernetes, agents

- Open a remote file in your editor from Files, saved back to the server when you save it, and compare two files side by side.
- Kubernetes under Environments: the contexts in your kubeconfig, the pods of a namespace, and a shell, logs or a port forward to a container.
- Temporary access for agents: a saved host shared with the `elti` command line and MCP for a set time, optionally with its output recorded, closed when it runs out or is revoked.

Sync

- Sync with end-to-end encryption between your devices, through a folder of your own cloud drive, WebDAV, S3 or a compatible storage, or a Git repository (on this device or on a saved host). Records are encrypted before they leave the device. A new device joins with a code approved on one that already syncs, a recovery phrase stands in when no device is left, and deletions every device has seen are forgotten.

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
