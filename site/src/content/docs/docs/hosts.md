---
title: "Hosts and groups"
description: "What a host holds in Elti, how it signs in, jump hosts, groups, tags and colours."
---

A host is a server you connect to: an address with the user, port and way of signing in. Hosts live in the vault and are listed under **All Hosts**.

![The Hosts list in the groups Production, Staging and Home; web-01 is selected and its details are on the right.](../../../assets/screens/en/hosts.webp)

## A new host

**New Host** opens the host editor. Paste or type an SSH destination into **Address**. Elti separates the user, address and port when you leave the field or save. It also separates them immediately when you paste a complete destination. Elti accepts shorthand such as `deploy@example.com`, `example.com:2222`, `deploy@example.com:2222` and `[2001:db8::1]:2222`. To pass a port in an `ssh` command, use `ssh deploy@example.com -p 2222` or `ssh -p 2222 deploy@example.com`.

Press **Save and Connect** (or <kbd>Enter</kbd>) to save the host and open a terminal. Select **Save** to add it to the list for later. The form explains which fields need attention before you can save.

![New Host with a pasted SSH destination split into its address, port and user.](../../../assets/screens/en/newHostAddress.webp)

New Host and Edit Host show the protocol, address and port, sign-in details, label and group first. Open **Advanced** for jump hosts, tags, colours, agents, recording, monitoring and session settings. Elti remembers whether you left it open. The heading counts settings that differ from their defaults, and an error in the section opens it so you can fix the field.

| Field | What it is |
| --- | --- |
| Label | The name in the list. Defaults to the address. |
| Address, Port | Where the SSH server is. The port is a number from 1 to 65535; a new host starts with the port set in Settings › Connections (22 by default). |
| User | The account to sign in as. |
| Key | A key from the vault to sign in with. See [Keys](/docs/keys/). |
| Password | Saved in the vault. Leave it empty to be asked when the server wants one. |
| Group | One group, or none. **New Group…** makes one on the spot. |

### Advanced

| Field | What it does |
| --- | --- |
| Jump host | Another host to reach this one through (ProxyJump). |
| Tags | Any number of words to narrow the list by. |
| Colour | A mark beside the host in lists and tabs. **Automatic** picks one. |
| AI agents | **Share this host with agents** lets the `elti` command and its MCP server use this host. Off by default. See [The elti command and MCP](/docs/cli/). |
| SSH agent | **Agent socket** selects a local SSH agent for this host. **Forward my SSH agent to this host**: programs on the host can then sign in to other servers with your keys while you are connected, and so can anyone with root access there. Off by default; Settings › Connections can turn it off for every host. |
| Session | **Plain shell**, or a session that outlives a lost connection: **tmux** or **screen** on the host, **Mosh** or **Eternal Terminal**. See [Sessions that outlive the connection](/docs/terminal/#sessions-that-outlive-the-connection). |
| Containers | **Run docker, podman, pct and qm with sudo -n**: for a user on the host who is not in the `docker` group (or, on a Proxmox host, is not root) but may use sudo without a password. Elti never types a password for sudo. Off by default. See [Containers on your hosts](/docs/environments/#containers-on-your-hosts). |
| Shell | **Shell integration**: bash, zsh and fish on the host tell Elti the folder, the command and the Git branch for the tab. Nothing on the host is changed. On by default; Settings › Terminal can turn it off for every host. See [What a tab is called](/docs/terminal/#what-a-tab-is-called). |
| Journal | **Keep a command journal**: each command run on the host is kept with its start and end time, exit code and folder, from the shell's hooks, never from what you type. Off by default; needs shell integration. See [Command journal](/docs/terminal/#command-journal). |

![Host editor with AI agents on its own row and the socket and forwarding controls grouped under SSH agent.](../../../assets/screens/en/hostEditorAgents.webp)

When you add a host on a phone, the keyboard opens in **Address**. When you edit a saved host, tap a field to start typing. To delete it, scroll to the end of the form and tap **Delete Host…**, then confirm.

![Advanced collapsed on a phone, with the number of non-default settings.](../../../assets/screens/en/phone-hostEditor.webp)

## Quick Connect

On desktop, open the command palette with <kbd>⌘</kbd> <kbd>K</kbd> on macOS or <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>P</kbd> on Windows or Linux. Enter `deploy@example.com:2222` or `ssh deploy@example.com -p 2222`, then choose **Connect to…** at the top. Omit the port to use 22.

![Quick Connect at the top of the command palette.](../../../assets/screens/en/quickConnect.webp)

Elti opens a direct SSH session. It tries the default key for new hosts, if configured, then the SSH agent and any login prompts the server offers. The usual host-key checks apply. The session tab and journal show that the host is unsaved. Choose **Save Host…** in the terminal to add it to the vault without interrupting the session. Per-host settings, including the command journal if enabled, apply the next time you connect.

![An unsaved SSH tab with the Save Host action and the journal open.](../../../assets/screens/en/quickSession.webp)

## How Elti signs in

Elti tries the ways of signing in in the order OpenSSH users expect:

1. the key saved for the host;
2. the saved password;
3. the SSH agent (unless turned off in Settings › Connections);
4. whatever else the server asks for, such as a one-time code.

A password or a question from the server that Elti has no answer for is asked in a sheet. A password typed there can be saved in the vault with **Save the password in the vault**. A key locked with a passphrase asks for it; see [Keys](/docs/keys/#keys-with-a-passphrase).

A password or an answer the server turns down is asked again in the same sheet, which says how many tries are left: three in all, as in OpenSSH, or fewer if the server stops accepting tries sooner.

## Jump hosts

A host with a **Jump host** is reached through that host: Elti connects to the jump host, asks it to open a channel to the next address, and signs in over that. A jump host can have a jump host of its own, so chains work; a host cannot be its own jump host, and a loop is refused.

In the list, the **Jump host** column shows the way, and connecting shows each hop as its own step.

## Groups, tags and colours

- The sidebar lists **Groups** and **Tags**; clicking one narrows the list. Groups keep the order you made them in.
- Hosts are listed in the order you made them. Click a column's header to sort by it: once for A to Z (or oldest first), again for the other way round, a third time for the order you made them in. Hosts are sorted within their group, numbers in names count as numbers (web-2 before web-10), and the list keeps its order the next time. The same goes for every list in Elti, which are by name until you click.
- A group's row in the list folds away, and has **Rename…** and **Delete…**. Deleting a group keeps its hosts; they become ungrouped.
- The **+** by **Groups** in the sidebar makes a new group. It is there as soon as you have a host.
- Drag a host onto a group, in the sidebar or onto the group's row in the list, to move it there; onto **Ungrouped** to take it out of its group. Dragging one of several selected hosts moves them all. The group is outlined while the pointer is over it; <kbd>Esc</kbd>, or letting go anywhere else, changes nothing.
- <kbd>⌘</kbd> <kbd>F</kbd> puts the keyboard in the search field, which narrows whatever list is in front.

## Columns

On desktop, drag a divider in the table header to change the width of the column on its left. Double-click the divider to fit the heading and the rows currently in the list. With the keyboard, press <kbd>Tab</kbd> to focus a divider, then use <kbd>←</kbd> or <kbd>→</kbd> to resize, <kbd>Shift</kbd> with an arrow for a larger step, or <kbd>Enter</kbd> to fit. Press <kbd>Esc</kbd> during a drag to cancel it.

Right-click the header, or press <kbd>Shift</kbd> <kbd>F10</kbd> or the menu key while a heading or divider has focus, to choose which columns to show. Elti remembers widths and visibility for each table. **Reset Columns** restores the defaults. Hover over a cell to see the full value. In a narrow window, scroll the table sideways to reach the remaining columns.

## The details on the right

Selecting a host shows its connection, how it signs in (key, password, the fingerprint of its trusted host key), its group, tags and whether agents may use it, its port forwarding rules, its tmux or screen sessions when it has them, and when it was last connected. **Connect**, **Files** and **Edit…** are at the top.

### The menu of a host

A right click on a host opens a menu with what the details offer: **Connect**, **Open Files**, **Edit…**, **Duplicate**, **Copy Address** (the `user@address` you would give to `ssh`) and **Delete…**. The click selects the host first, so the details and the menu are always of the same one. From the keyboard, <kbd>⇧</kbd> <kbd>F10</kbd> opens the menu at the selected host, and so does the menu key on Windows and Linux; the arrows move in it, <kbd>Return</kbd> chooses, <kbd>Esc</kbd> closes it. Every list in Elti has such a menu: snippets, keys, port forwarding rules, environments and files.

**Duplicate** adds a host like this one, named “web-01 copy”: the same address, user, key, jump host, group, tags and settings. The saved password is not copied, and the copy is not shared with agents until you say so.

### Several hosts at once

![Three hosts of Production selected in the Hosts list; the details on the right offer Connect to All, Move to Group…, Tags… and Delete….](../../../assets/screens/en/hostsSelection.webp)

Click with <kbd>⇧</kbd> to select a range, with <kbd>⌘</kbd> (<kbd>Ctrl</kbd> on Windows and Linux) to add a host or take it out; <kbd>⌘</kbd> <kbd>A</kbd> selects all that are shown. From the keyboard, <kbd>⇧</kbd> with the arrows grows and shrinks the selection, and <kbd>Esc</kbd> leaves one host selected. The details then list what can be done with them all, and so does a right click on any of them:

- **Connect to All** opens a tab for each. Elti asks first when there are more than 5, and does not open more than 20 at once. <kbd>Return</kbd> does the same.
- **Move to Group…** puts them into a group you choose, a new one, or none.
- **Tags…** adds the tags you type, apart by commas, and removes the ones you tick.
- **Delete…** asks once, with the number of hosts.

If the vault refuses a host part of the way through, Elti stops there and says how many were changed.

## Deleting a host

**Delete Host…** in the editor removes the host, its saved password and its port forwarding rules from the vault. Keys stay.

## Import hosts

In Elti on desktop, click **Import Hosts…** in the Hosts toolbar and choose a source. Elti finds `~/.ssh/config` automatically. For other clients, select an export, a sessions folder or the Windows registry where supported.

![MobaXterm import preview with new entries selected and the existing entry unavailable.](../../../assets/screens/en/clientImport.webp)

Clear the checkboxes for entries you wish to leave behind. A host with the same address, port and username is already in the vault. Nested folders become groups named by their full path. Elti asks for host passwords when you connect. Copying private keys is optional. Imported snippets ask before running, and imported forwarding rules stay off until started manually. Your source files stay intact.

- [Move from Termius](/docs/import-termius/)
- [Move from PuTTY](/docs/import-putty/)
- [Move from MobaXterm](/docs/import-mobaxterm/)
- [Move from SecureCRT](/docs/import-securecrt/)
- [Move from Royal TSX](/docs/import-royal-tsx/)
- [Move from iTerm2](/docs/import-iterm2/)

## Monitoring an open session

While Hosts is visible, Elti reads the one-minute load average, memory usage, fullest local disk and uptime of each listed Linux or macOS host with an open SSH shell. Readings appear below the host name. On a phone they are a line under the host's name and state, without the uptime. When disk usage exceeds 90%, the disk reading is highlighted. Select the row to see the mount point. Elti uses one command over the open connection every 30 seconds. Hiding Hosts pauses the checks; closing the shell stops them. To turn them off for one host, clear **Show readings during open sessions** in **Edit Host → Advanced**.

## Serial and Telnet

In **Edit Host → Protocol**, choose SSH, Telnet or (on macOS, Windows and Linux) **Serial**. For serial, select a detected device or type its port name. Match the baud rate to the device. Open **Advanced** to set data bits, parity, stop bits and flow control. **Send break** in the terminal toolbar holds the line break for 250 ms. If the port is busy, close the other terminal. On Linux systems where the port belongs to `dialout`, run `sudo usermod -aG dialout "$USER"`, then log out and back in.

**Telnet is unencrypted.** Passwords and output travel as plain text. Set the address and TCP port (default 23); type any login credentials in the terminal. Both protocols support terminal splits, snippets and output recording. Files, jump hosts and SSH authentication require an SSH host.

![Serial device and line settings](../../../assets/screens/en/serialEditor.webp)

## Discover hosts

Open **Host Sources**: choose **Import → Cloud and inventory sources…**, or run **Host Sources…** from the command palette. The list shows every saved source with its provider, where it reads (the address, the AWS profile and regions, or the path of an Ansible inventory), how many hosts were imported from it, and when and how its last check ended. A host imported from a source names it in the inspector; the name opens that source in the list.

![Host Sources: the saved sources and how their last check ended](../../../assets/screens/en/hostSources.webp)

**Add Source** asks for the provider, a name, what the provider needs, and the **SSH user**: the user Elti signs in to the imported hosts as, not the account of the source.

- **Check Connection** asks the source for its hosts and answers "12 hosts visible", or says what is wrong: the token was not accepted, a Proxmox VE token is not a whole one (only its secret was entered, or it lacks its name), the token may not list hosts, the address does not answer, the TLS certificate is not trusted, or the source took too long. It saves nothing, neither the source nor a host, and **Stop** ends a check that takes too long.
- **Save** checks the connection first. If the check fails, the source is not saved; correct the fields, or choose **Save Anyway** to keep it as it is.
- **Preview changes** shows what the source would bring without saving it. The source is saved when you import its hosts; **Back** leaves it unsaved.

**Edit** changes a saved source: its name, address, SSH user and the other fields. The token field is empty because a saved token is never shown again: leave it empty to keep the token, or type a new one to replace it. Changing the address keeps the hosts already imported with the source. A saved token is not sent to a new address by itself: if you change the address and leave the token field empty, Elti asks you to enter the token again or to tick **Send the saved token to** the new address before it checks or saves. The provider of a saved source cannot be changed.

From a row, **Check** tests a saved source and notes the result in the list, **Preview changes** compares it with the hosts already imported, and **Forget…** removes it, either keeping its hosts in the vault or deleting them with it.

In a preview, Elti matches saved SSH endpoints by address and port. A refresh can update a tracked host's name, address, login, group and tags; deselect any change you do not want. Missing hosts are kept unless you explicitly select them for removal.

| Source | Read-only access and setup |
| --- | --- |
| AWS EC2 | Install the AWS CLI and configure a profile in `~/.aws`. Allow only `ec2:DescribeInstances`. Enter regions separated by commas and choose public or private addresses. `Name` labels the host; `Group` or the region names its group. SSM is not used. |
| Hetzner Cloud | A **Read** project API token. Server labels become tags. |
| DigitalOcean | A token with `droplet:read` for the desired droplets. |
| Proxmox VE | Use a trusted HTTPS origin and an API token from **Datacenter → Permissions → API Tokens**. Enter it as Proxmox VE shows it: the **Token ID** (`user@realm!name`, for example `root@pam!elti`) and the **Secret**, which is shown once, when the token is created. The whole token, `user@realm!name=secret`, can also be pasted into either field. Give the user and privilege-separated token audit access (`VM.Audit`) on the desired guests and read-only guest-agent access (`VM.GuestAgent.Audit` on versions supporting it). LXC addresses come from the container interfaces endpoint; QEMU guests need the guest agent running. Do not grant guest command execution. |
| Ansible | Select a static INI or YAML inventory. Group membership and `ansible_host`, `ansible_user`, `ansible_port` are read. Dynamic inventory scripts and templates are not executed. |
| Tailscale | Sign in with the local `tailscale` CLI. Elti reads `tailscale status --json` and uses MagicDNS names. |

Only running Proxmox VE guests are shown. A guest that cannot say its address is skipped, and the rest are still checked and imported: a virtual machine whose guest agent does not answer, a guest the token may not read, one whose node is slow, or one without an address. The check, the preview and the source's row in the list say how many guests were skipped and why, with their names, for example "The guest agent of 1 virtual machine does not answer: windows." Hosts already imported from a skipped guest stay and are not offered for removal. If Proxmox VE refuses the token, check that the token ID is written as `user@realm!name`, that the secret is complete, that neither the token nor its user has expired, and, for a token with Privilege Separation, that permissions were given to the token itself.

API tokens stay in the encrypted vault. The optional 15-minute check runs while Elti is visible and unlocked, notes its result in the list and offers changes for review. A failed fetch never removes hosts. On a phone, Host Sources is in **Settings** and offers the providers read over HTTPS: Hetzner Cloud, DigitalOcean and Proxmox VE.

![Review a discovery source before adding or removing hosts](../../../assets/screens/en/discovery.webp)

## Temporary agent access

![The saved host shows the end of temporary agent access, its recording requirement and the last grant in the audit trail.](../../../assets/screens/en/timed-access.webp)

Open **Edit Host → Advanced → AI agents → Temporary Agent Access…** on a saved SSH host. Enter a duration from one minute to 24 hours and select **Grant Temporary Access**. This replaces any open-ended agent access for this host. The permission applies to the local `elti` CLI and MCP server and uses the device clock. It ends automatically, including while the editor is closed. **Revoke Access** ends it early. The panel shows recent grants, revocations and expirations for this host.

To require an asciinema recording of command output, select **Require recording** and choose a folder on this device before granting access. File operations and port forwarding are unavailable with a recording requirement. See [CLI and MCP](/docs/cli/) for the scope of local access. Temporary access for colleagues needs Teams and is currently unavailable.

## Team hosts

In builds with `ELTI_ACCOUNT=1`, choose **Team** in the sidebar and select a workspace. Each shared host shows the editor reported by the device that published its record. Use **Connect** for SSH or **Files** for SFTP. Elti checks for changes while the Team source is open and rechecks access when you refresh. Manage shared records and approve devices under [**Settings › Team**](/docs/settings/#team).

![Team source selected in Hosts, with the workspace selector, shared hosts and the names of their editors.](../../../assets/screens/en/team-hosts.webp)
