---
title: "Vault"
description: "The encrypted vault that holds hosts, passwords and keys; locking it, unlocking with Touch ID, export, import and erasing."
---

Everything Elti knows about your servers lives in one vault file: hosts, groups, passwords, private keys, snippets, port forwarding rules and known host keys. The file is sealed with XChaCha20-Poly1305, and the 32-byte key to it is kept in the macOS Keychain, so the file on its own is of no use to anyone. See [Security](/docs/security/) for the details.

The vault's settings are in **Settings › Vault**.

![Vault settings: unlocked with Touch ID, locks when the Mac sleeps and after 15 minutes without use, with export and import below.](../../../assets/screens/en/settings-vault.webp)

## Locking

The vault locks:

- by hand: **Lock Now** in Settings › Vault, or **Lock Vault** in the Elti menu (<kbd>⌃</kbd> <kbd>⌘</kbd> <kbd>L</kbd>);
- **When the Mac sleeps or its screen locks** (on by default);
- **After** a time **without use**: 1, 5, 15, 30, 60 minutes or 4 hours (15 minutes by default).

A locked vault forgets its contents in memory: hosts, keys and snippets are hidden until it is unlocked. While it is locked, a marker file `vault.locked` lies beside the vault, and the `elti` command and its MCP server refuse to work. A vault locked when Elti quits is still locked when it starts.

**While it is locked**, **Keep open sessions and tunnels running** (on by default) leaves the sessions that are already open connected; turned off, locking closes them and stops the tunnels.

:::note
The lock keeps the vault from the screen and from agents, not from someone who can already read your files and Keychain.
:::

## Unlocking

The locked window has **Unlock with Touch ID**. With **Unlock it › With Touch ID** turned off, or on a Mac without Touch ID ready, the vault asks for the password of your Mac account instead.

## Export and import

**Export…** writes the whole vault, passwords and private keys included, to one file encrypted with a password you choose. The password needs at least 8 characters; without it the file cannot be opened, and Elti does not keep it. Exporting asks for Touch ID or your Mac password first.

**Import…** takes such a file and its password and adds what it holds to the vault, including what was deleted here since; nothing is removed. Where the file has a different host key for a server than the one saved here, the saved one is kept, and Elti says how many.

An export can be imported by any copy of Elti, on this Mac or another one.

## Where the file is

**Vault file** shows the path, with **Show in Finder**. For an installed Elti it is

```text
~/Library/Application Support/dev.sshterm.app/vault.bin
```

`dev.sshterm.app` is the app's identifier from its working name; it is kept so that existing vaults stay where Elti looks for them. A development build keeps a separate vault in a `dev` folder there, with its key in `master.key` beside it.

## Erasing

**Erase Vault…** removes every host, key, snippet, port forwarding rule and known host key from this Mac, after Touch ID or your Mac password. Servers are not touched, and open sessions stay connected. To keep a copy, export the vault first.
