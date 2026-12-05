---
title: "Vault"
description: "The encrypted vault that holds hosts, passwords and keys; locking and unlocking, export, import and erasing."
---

Open **Settings › Vault** to manage the vault. The location of `vault.bin` and how its key is stored depend on the platform. See [Security](/docs/security/) for the paths and key stores.

On a phone, enable **When Elti leaves the screen** to lock the vault when Elti goes into the background.

![Vault settings: unlocked with Touch ID, locks when the Mac sleeps and after 15 minutes without use, with export and import below.](../../../assets/screens/en/settings-vault.webp)

## Locking

The vault locks:

- by hand: **Lock Now** in Settings › Vault, or **Lock Vault** in the macOS Elti menu (<kbd>⌃</kbd> <kbd>⌘</kbd> <kbd>L</kbd>);
- **When the Mac sleeps or its screen locks** (macOS, on by default);
- **When Elti leaves the screen** on a phone, if enabled.
- **After** a time **without use**: 1, 5, 15, 30, 60 minutes or 4 hours (15 minutes by default).

A locked vault forgets its contents in memory: hosts, keys and snippets are hidden until it is unlocked. While it is locked, a marker file `vault.locked` lies beside the vault, and the `elti` command and its MCP server refuse to work. A vault locked when Elti quits is still locked when it starts.

**While it is locked**, **Keep open sessions and tunnels running** (on by default) leaves the sessions that are already open connected; turned off, locking closes them and stops the tunnels.

:::note
The lock keeps the vault from the screen and from agents, not from someone who can already read your files and Keychain.
:::

## Unlocking

Vault lock methods vary by platform. On macOS use Touch ID or your account password. On Windows and Linux set a vault password. On a phone use biometrics or the device screen lock. See [Mobile](/docs/mobile/) for details.

## Export and import

Export and erase require an unlocked vault. macOS, iOS and Android also ask for local authentication.

**Export…** writes the whole vault, passwords and private keys included, to one file encrypted with a password you choose. The password needs at least 8 characters; without it the file cannot be opened, and Elti does not keep it.

**Import…** takes such a file and its password and adds what it holds to the vault, including what was deleted here since; nothing is removed. Where the file has a different host key for a server than the one saved here, the saved one is kept, and Elti says how many.

An export can be imported by any copy of Elti, on any supported device.

## Where the file is

**Vault file** shows the path, with **Show in Finder**. For an installed Elti it is

```text
~/Library/Application Support/dev.sshterm.app/vault.bin
```

`dev.sshterm.app` is the app's identifier from its working name; it is kept so that existing vaults stay where Elti looks for them. A development build keeps a separate vault in a `dev` folder there, with its key in `master.key` beside it.

## Erasing

**Erase Vault…** removes every host, key, snippet, port forwarding rule and known host key from this device. Servers are not touched, and open sessions stay connected. To keep a copy, export the vault first.
