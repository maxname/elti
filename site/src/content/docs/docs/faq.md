---
title: "FAQ"
description: "Short answers about downloads, platforms, where data is kept, ~/.ssh/config, agents and more."
---

## Where do I download Elti?

On the [download page](/download/), which has the latest release for macOS, Windows and Linux with checksums and system requirements; every release is also on the [Releases page](https://github.com/maxname/elti/releases). Until the first release is out, Elti is built from source: see [Installation](/docs/install/).

## Does it run on Windows, Linux or iOS?

Elti is built for macOS, Windows (x64 and Arm), Linux (x64) and Android 8.0 or later from the same code, and is used and tested most on the Mac. These pages describe the Mac; on Windows the window draws its own title bar with Minimize, Maximize and Close, keys are written in words (<kbd>Ctrl</kbd>+<kbd>T</kbd> where a Mac has <kbd>⌘</kbd> <kbd>T</kbd>), and Elti says "this PC" where these pages say "this Mac". On Linux there is no tray icon yet, so closing the main window quits Elti, and the vault's key is kept in the Secret Service. On Android the APK from the [download page](/download/) is installed by hand and does not update itself yet. iOS is planned and the core is written with it in mind, but it is not released today.

## Does Elti change my ~/.ssh/config or ~/.ssh/known_hosts?

No. Importing reads those files and copies what you tick into the vault; the files are not changed. From then on Elti uses its vault, not the files.

## Does it use my SSH agent?

Yes, after the key and the password saved for a host. It can be turned off in Settings › Connections › SSH agent.

## Can it reach a host through a bastion?

Yes. Set the host's **Jump host** (ProxyJump); jump hosts can be chained. See [Hosts and groups](/docs/hosts/#jump-hosts).

## Where are my hosts and keys kept?

In one encrypted file, `~/Library/Application Support/dev.sshterm.app/vault.bin`, whose key is in the macOS Keychain. See [Security](/docs/security/).

## How do I move my hosts to another Mac?

**Export…** in Settings › Vault writes everything to one file encrypted with a password you choose; **Import…** on the other Mac adds it to that vault. See [Vault](/docs/vault/#export-and-import).

## Why does it say “sshterm” in places?

`sshterm` was the working name. The crates and the bundle identifier `dev.sshterm.app` keep it so that existing vaults stay where Elti looks for them.

## Can an AI agent see my passwords?

No. The `elti` command and its MCP server use only the hosts you share with agents, never print a password or a key, and record what they do. See [The elti command and MCP](/docs/cli/).

## What happens to my sessions when the vault locks?

By default they stay connected and tunnels keep running; hosts, keys and snippets are hidden until you unlock. Turn off **Keep open sessions and tunnels running** in Settings › Vault to close them on lock.

## A program stopped after the connection came back. Why?

A reconnected session is a new shell, and the server stops programs that ran in the old one. Run long jobs inside `tmux` or `screen` to keep them.

## Is it open source?

Yes, under the MIT licence: [github.com/maxname/elti](https://github.com/maxname/elti).
