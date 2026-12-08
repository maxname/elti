---
title: "Keys and known hosts"
description: "Make, import, install and export SSH keys; check a server's host key the first time and refuse it when it changes."
---

For table resizing and visibility, see [Columns](/docs/hosts/#columns).

## Keys

**Keys** lists the private keys in the vault, with their type, fingerprint, where each is kept and which hosts sign in with it.

![The Keys list with three keys; work-2026 is selected and its public key is shown on the right.](../../../assets/screens/en/keys.webp)

### A new key

**New Key** makes a key pair in the app:

- **Type**: **Ed25519** is the one to use unless a server is too old to accept it. **RSA 4096** is for such servers and takes a few seconds to make.
- **Passphrase**: optional. With **Save the passphrase in the vault** you are not asked for it again; otherwise Elti asks when it signs in with the key.
- **Install on**: tick hosts to add the new public key to `~/.ssh/authorized_keys` on each. Elti signs in to each host the way it does today; the keys already there stay.

### Importing a key

**Import a Key…** takes a private key **From** a file or from pasted text, and asks where to **Keep** it:

- **In the Vault**: the key is copied into the vault; the file is left alone.
- **In Its File**: the vault keeps only where the key is, and Elti reads the file each time it signs in, so leave it where it is. A backup of the vault then carries only the path, not the key.

A key with a passphrase asks for it, and can save it in the vault with the key.

### What a key's details offer

- **Copy Public Key**, to add it to `~/.ssh/authorized_keys` on a server by hand.
- **Install on Host…**: Elti signs in to the host the way it always does and adds the public key to `~/.ssh/authorized_keys` there, once. A new `.ssh` folder and file are made readable by that user alone. **Then sign in to … with this key** also makes it the host's key.
- **Export…** saves the private key to a file, with the public key beside it.
- **Rename…** and **Delete…**. Deleting removes the private key from the vault; the hosts that used it sign in another way.

The same actions are in the key's menu: right-click the key, or press <kbd>⇧</kbd> <kbd>F10</kbd> on the selected one, for **Install on Host…**, **Copy Public Key**, **Rename…**, **SSH certificate…**, **Export…** and **Delete…**.

### Keys with a passphrase

When Elti signs in with a key whose passphrase is not saved, it asks for it. The passphrase unlocks the key on this Mac and is never sent to the server. **Keep the key unlocked** chooses between **Until Elti quits** and **For this sign-in only**, and **Save the passphrase in the vault** stops the question for good. Several sign-ins at once with the same locked key ask only once.

## Known hosts

The first time you connect to a server, Elti shows its host key and asks whether to trust it. Trusted keys are listed under **Known Hosts**, and a server that later shows a different key is refused.

Settings › Connections › **A host seen for the first time** can change the question: **Save its key and connect** without asking, or **Do not connect** to a server whose key is not in Known Hosts yet. A changed key always stops the connection.

![Known Hosts with the saved key of each server; the key of staging.northwind.dev was replaced 30 days ago.](../../../assets/screens/en/knownHosts.webp)

### A new server

The question shows the host, the key type and its fingerprint, and the command that prints the fingerprint on the server itself (for example `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`), so you can compare them.

- **Trust and Connect** saves the key and connects.
- **Connect Once** connects without saving it; the next connection asks again.

If you already trust a key of another type for the host, Elti says so: trust the new one only if you know the server got an additional key.

### A key that changed

When a server answers with a different key than the one saved, Elti stops before signing in, and nothing has been sent to the server. Its keys may have been replaced when it was reinstalled, or the connection is being intercepted on the way. The sheet shows the saved and the presented fingerprint, and offers:

- **Replace Saved Key…**: trust the key presented now, forget the old one, and connect. Do this only if you know why the key changed.
- **Show in Known Hosts**, or **Disconnect**.

### The Known Hosts list

Each saved key shows when it was trusted, when it was last checked and how many connections matched it, and when it was replaced. In the list the date is short (in Russian and Chinese, in numbers: 14.09.2026, 2026/9/14); point at it, or select the key, for the full date. **Forget…** removes it, so the next connection shows the key and asks again.

### Import from ~/.ssh/known_hosts

**Import from ~/.ssh/known_hosts** reads the file and lists its keys; the ones you tick are copied into Known Hosts, and the file is not changed. Entries that cannot be imported say why: known already, another key in the vault, two keys in the file, revoked, a pattern rather than a host, a certificate authority, or hashed with no host in the vault to match.

## Security keys, certificates and SSH agents

- **FIDO2 / YubiKey:** choose **New Key → Set up a security key…** on macOS or Linux. Choose sk-ed25519 or sk-ecdsa, optionally store the credential on the authenticator or require user verification. Elti opens a local terminal running OpenSSH `ssh-keygen`, which needs FIDO support. Follow the prompts, then run `ssh-add` with the new key handle’s path in that terminal. Install its `.pub` file on the server. When Elti asks you to touch your key, insert and touch it, or cancel the connection.
- **Secure Enclave:** choose this type on a Mac or iPhone with enrolled biometrics. The ECDSA P-256 private key stays on that device. A vault backup does not move it. Use Touch ID or Face ID to approve a signature.
- **OpenSSH CA:** select a key, open **SSH certificate…** and paste the matching user certificate. Its validity dates and principals appear in Details, with a warning during its final week. To renew, enter the command your administrator supplied for `step ssh`, `tsh login` or `vault write` and choose **Run in terminal**. Paste or choose the new certificate and save. Certificates loaded by an external tool into your SSH agent are used directly on the next connection.
- **1Password, Bitwarden, Secretive:** enable SSH-agent support in the provider and in Settings → Connections. In Edit Host, choose an existing **Agent socket** suggestion or enter its absolute path. Leave the field empty for the session agent. This choice also selects which agent is forwarded if you separately enable forwarding.
