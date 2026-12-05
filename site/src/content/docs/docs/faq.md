---
title: "FAQ"
description: "Short answers about downloads, platforms, where data is kept, ~/.ssh/config, agents and more."
---

## Where do I download Elti?

Get the current installers for macOS, Windows, Linux and Android from the [download page](/download/) or [GitHub Releases](https://github.com/maxname/elti/releases). For iPhone or iPad, follow the [mobile build guide](/docs/mobile/).

## Which platforms does Elti support?

Elti runs on macOS, Windows, Linux, iOS and Android. See [Installation](/docs/install/) for system requirements and [Keyboard shortcuts](/docs/shortcuts/) for desktop bindings. The [mobile guide](/docs/mobile/) covers the phone interface and feature differences.

## Does Elti change my ~/.ssh/config or ~/.ssh/known_hosts?

No. Importing reads those files and copies what you tick into the vault; the files are not changed. From then on Elti uses its vault, not the files.

## Does it use my SSH agent?

Yes, after the key and the password saved for a host. It can be turned off in Settings › Connections › SSH agent.

## Can it reach a host through a bastion?

Yes. Set the host's **Jump host** (ProxyJump); jump hosts can be chained. See [Hosts and groups](/docs/hosts/#jump-hosts).

## Where are my hosts and keys kept?

Elti keeps hosts and keys in the encrypted `vault.bin` file. The location and the system that protects its key depend on your device. See [Security](/docs/security/).

## How do I move my hosts to another device?

**Export…** in Settings › Vault writes everything to one file encrypted with a password you choose; **Import…** on the other device adds it to that vault. See [Vault](/docs/vault/#export-and-import).

## Why does it say “sshterm” in places?

`sshterm` was the working name. The crates and the bundle identifier `dev.sshterm.app` keep it so that existing vaults stay where Elti looks for them.

## Can an AI agent see my passwords?

No. The `elti` command and its MCP server use only the hosts you share with agents, never print a password or a key, and record what they do. See [The elti command and MCP](/docs/cli/).

## What happens to my sessions when the vault locks?

By default they stay connected and tunnels keep running; hosts, keys and snippets are hidden until you unlock. Turn off **Keep open sessions and tunnels running** in Settings › Vault to close them on lock.

## A program stopped after the connection came back. Why?

A reconnected session is a new shell, and the server stops programs that ran in the old one. Set **Session** to tmux or screen in the host editor, and Elti attaches to the same session after a drop with everything still running; Mosh and Eternal Terminal keep the session through sleep and a change of network. See [Sessions that outlive the connection](/docs/terminal/#sessions-that-outlive-the-connection).

## Is it open source?

Yes, under the MIT licence: [github.com/maxname/elti](https://github.com/maxname/elti).

## What will a subscription cost?

Pro is $5 per month or $48 per year. Team is $9 per person per month. See [Pricing](/pricing/) for plan details and Checkout availability. When lava.top checkout is available, the provider shows the current Pro price and currency before payment and keeps the receipt in **My purchases**.

![Elti Pricing with yearly Pro selected, lava.top checkout and the sign-in code field](../../../assets/screens/en/lava-checkout.webp)
