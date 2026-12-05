---
title: "Port forwarding"
description: "Local, remote and dynamic (SOCKS5) rules, saved with their host, started by hand or when Elti opens, and shown in the menu bar."
---

A port forwarding rule tunnels a port through one of your hosts: reach a database behind a server, show a local site to someone outside, or browse through a SOCKS proxy. Rules are saved in the vault with their host and listed under **Port Forwarding**.

![Port Forwarding with four rules; Postgres runs through bastion from 127.0.0.1:15432 to 10.0.4.12:5432, and its route is drawn on the right.](../../../assets/screens/en/forwards.webp)

## Kinds of rule

| Type | What it does |
| --- | --- |
| **Local** | Connections to an address and port on this Mac go through the host and come out at the destination, as the host sees it. Like `ssh -L`. |
| **Remote** | Connections to an address and port on the host come back through the tunnel to the destination, as this Mac sees it. Like `ssh -R`. The server decides whether anything but `127.0.0.1` may be listened on. |
| **Dynamic (SOCKS5 proxy)** | A SOCKS5 proxy on this Mac. Whatever uses it reaches the network from the host. Like `ssh -D`. |

## A new rule

**New Rule** asks for:

- **Name**: defaults to the ports.
- **Type** and **Through**: the kind of rule and the host it runs through.
- **Listen on**: the address and port that listen.
- **Forward to**: the destination host and port (not for a dynamic rule).
- **Start when Elti opens**: otherwise the rule starts when you start it.

The sheet says in words what the rule will do, with your addresses in it. **Duplicate** in a rule's details makes a copy to change.

## Starting and stopping

The switch at the start of each row starts and stops the rule; the details on the right have **Start** or **Stop**, the route drawn from this Mac through the host to the destination, and since when the rule has been running. A rule that could not start says why, for example when the port is already in use on this Mac. A rule that is still starting, waiting for an answer about the host key or a password, stops too: the question goes away and nothing is saved.

Rules can also be started and stopped from the command palette.

## In the menu bar

Elti puts its icon in the macOS menu bar, with the number of tunnels running beside it. Its menu turns each rule on or off, brings back an open session, connects to a host without going through the window first, and opens **Port Forwarding…** or Elti itself.

In **Settings › General**:

- **Show the tunnels in the menu bar**: turned off, the icon leaves the menu bar.
- **Keep the tunnels running after the window is closed** is on by default: closing the window then only hides it, and tunnels and open sessions go on until you quit Elti.

On Windows the icon sits in the system tray, in white or black to suit the taskbar. A right click opens the same menu, a left click brings Elti back, and the number of tunnels running is in its tooltip. The settings are **Show the tunnels in the system tray** and **Keep the tunnels running after the window is closed**; the second needs the first, since only the icon can bring a hidden window back. Opening Elti again while it runs brings its window back too.

Locking the vault leaves running tunnels alone unless **Keep open sessions and tunnels running** is turned off in Settings › Vault.

## For agents

The `elti` MCP server can list the rules of shared hosts and start and stop them. A rule started that way runs inside the MCP server and stops when it does. See [The elti command and MCP](/docs/cli/).
