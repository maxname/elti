---
title: "Security"
description: "What Elti stores and where, how it is encrypted, what the lock does and does not do, and the window's Content Security Policy."
---

## What is stored where

The file locations below are for installed desktop builds. On mobile, Elti uses its private app data directory.

| System | Vault directory | Key storage |
| --- | --- | --- |
| macOS | `~/Library/Application Support/dev.sshterm.app/` | macOS Keychain |
| Windows | `%APPDATA%\dev.sshterm.app` | Windows Credential Manager |
| Linux | `$XDG_DATA_HOME/dev.sshterm.app/` (`~/.local/share/dev.sshterm.app/`) | Secret Service |
| iOS / iPadOS | `sh.elti.app` | iOS Keychain (this device only) |
| Android | `sh.elti.app` | Android Keystore-backed encryption |

| File | What it holds | Protected by |
| --- | --- | --- |
| `vault.bin` | Hosts, groups, passwords, private keys and saved passphrases, snippets, port forwarding rules, known host keys | XChaCha20-Poly1305 with a random 24-byte nonce |
| `settings.json` | Preferences: language, terminal look, keep-alive and the like. Nothing secret | Readable by you alone |
| `agent-log.jsonl` | The journal of what was done through `elti` | Readable by you alone |
| `vault.locked` | Present only while the vault is locked | |
| `sync.json` | Only while sync is on: the storage (without its password, which is in `vault.bin`), this device's name and identifier. Nothing secret | Readable by you alone |
| `sync-cache/` | Only while sync goes through Git: a copy of the sync branch | The same encryption as the storage |
| `sync.bin` | Only while sync is on: the sync keys and what this device knows of the sync | XChaCha20-Poly1305; the key is in the Keychain under the account `sync-key` |

On macOS, the Keychain item belongs to the service `dev.sshterm.app` with the account `vault-master-key`. Because a platform has to protect only that one small key, the vault file can be copied or synced as it is; without the key it cannot be read.

A key imported **In Its File** stays in its file; the vault keeps only its path.

Desktop development builds keep a separate vault in a `dev` folder, with the key in `master.key` beside it, and never touch the Keychain or the vault of an installed app.

## Sync

What goes to the sync storage is encrypted on each device with a key the storage never gets. What the storage can and cannot see, how a device is added and what the recovery phrase is: [Sync › Threat model](/docs/sync/#threat-model).

## Exports

An export is one file encrypted with a password you choose: Argon2id (64 MiB, three passes) makes the key from the password, and XChaCha20-Poly1305 seals the contents, with the versioned header as associated data, so that changing any of it spoils the file. The password is not kept anywhere.

## Locking

Unlocking uses Touch ID or the account password on macOS, biometrics or the device screen lock on mobile, and a separate vault password on Windows and Linux. A desktop lock also blocks the CLI and its MCP server.

The vault lock hides data in the app. At-rest protection depends on the system protecting both the file and its key.

## Connections

- **Host keys.** A server's key is checked against Known Hosts before anything is sent. A new key is shown for you to accept; a changed key stops the connection until you decide. Settings › Connections can instead save a new key without asking, or refuse every host whose key is not in Known Hosts yet. `elti` never accepts a host key on its own.
- **Agent forwarding** is off unless you turn it on for a host. Then only that host gets the agent, never a jump host on the way, and `elti` never forwards it.
- **Passwords** travel to the server inside the encrypted connection and go nowhere else.
- **Passphrases** unlock a key locally and are never sent to the server.
- **Server questions.** The words in a question from the server come from the server, not from Elti, and the sheet says so.

## Agents

The `elti` command and its MCP server can use only the hosts you share, open the vault read-only, never print a password or key, and record everything in the journal. See [The elti command and MCP](/docs/cli/).

## The window

The interface runs under a strict Content Security Policy:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost;
media-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none';
base-uri 'none'; form-action 'none'
```

Nothing is loaded from the network: no scripts, fonts or images from elsewhere, and the window talks only to its own core. Links in the terminal open in your browser only when you click them with <kbd>⌘</kbd> (macOS) or <kbd>Ctrl</kbd> (Windows and Linux) held.

