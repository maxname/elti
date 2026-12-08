---
title: "Port forwarding"
description: "Local, remote and dynamic (SOCKS5) rules, saved with their host, started by hand or when Elti opens, and shown in the menu bar."
---

A port forwarding rule tunnels a port through one of your hosts: reach a database behind a server, show a local site to someone outside, or browse through a SOCKS proxy. Rules are saved in the vault with their host and listed under **Port Forwarding**.

![Port Forwarding with four rules; Postgres runs through bastion from 127.0.0.1:15432 to 10.0.4.12:5432, and its route is drawn on the right.](../../../assets/screens/en/forwards.webp)

In the desktop table, **Listens on** and **Forwards to** leave the port visible when a long address is shortened. Hover over the cell to see the full endpoint.

For table resizing and visibility, see [Columns](/docs/hosts/#columns). Long addresses in the table are shortened at the beginning so the port stays visible. Hover over an address to see it in full.

## Kinds of rule

| Type | What it does |
| --- | --- |
| **Local** | Connections to an address and port on this Mac go through the host and come out at the destination, as the host sees it. Like `ssh -L`. |
| **Remote** | Connections to an address and port on the host come back through the tunnel to the destination, as this Mac sees it. Like `ssh -R`. The server decides whether anything but `127.0.0.1` may be listened on. |
| **Dynamic (SOCKS5 proxy)** | A SOCKS5 proxy on this Mac. Whatever uses it reaches the network from the host. Like `ssh -D`. |

## Forwarding to a Kubernetes pod

On desktop, choose a pod in [Environments › Kubernetes](/docs/environments/#kubernetes) and select **Forward Port**. Set the pod and local TCP ports. The saved rule appears as **Pod**, with the kubeconfig context in **Through**. Start or stop it here like any other rule. The listener binds to loopback, and the Kubernetes API carries connections to the selected pod. The rule uses the local kubeconfig when you start it.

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

A right click on a rule (or <kbd>⇧</kbd> <kbd>F10</kbd> on the selected one) opens its menu: **Start**, **Stop** or **Try Again**, whichever the rule's state calls for, then **Edit…**, **Duplicate** and **Delete…**.

## In the menu bar

Elti puts its icon in the macOS menu bar, with the number of tunnels running beside it. A click on it opens a panel under it:

![The panel under the menu bar icon: four tunnels with their switches, Grafana failed because port 3000 is in use, two open sessions with how long they have been open, the search field and Open Elti, Port Forwarding…, Settings… and Quit Elti.](../../../assets/screens/en/menubar.webp)

- **Tunnels**: a switch for each rule, with its route and a lamp while it runs. A rule that failed says why in red, with **Try Again**.
- **Open sessions**, with how long each has been open: a click brings its tab back.
- **Connect to a host**: type part of a host's name or address, pick it with <kbd>↑</kbd> and <kbd>↓</kbd>, and press <kbd>↵</kbd> to connect.
- **Open Elti**, **Port Forwarding…**, **Settings…** and **Quit Elti**, which asks first when sessions are open, as <kbd>⌘</kbd> <kbd>Q</kbd> does.

The panel does not bring Elti's window in front of the app you are working in, and it shows on the Space you are on, over an app in full screen too. A click outside it, <kbd>Esc</kbd> or another click on the icon closes it. <kbd>Tab</kbd> and the arrow keys go through it, and <kbd>Space</kbd> turns the tunnel with the keyboard on or off. While the vault is locked, the panel only offers to open Elti.

In **Settings › General**:

- **Show the tunnels in the menu bar**: turned off, the icon leaves the menu bar.
- **Keep the tunnels running after the window is closed** is on by default: closing the window then only hides it, and tunnels and open sessions go on until you quit Elti.

On Windows the icon sits in the system tray, in white or black to suit the taskbar. A left click opens the same panel above the taskbar (beside it when the taskbar is at the side), and it closes when you click elsewhere or press <kbd>Esc</kbd>; a right click opens a short menu with **Open Elti** and **Quit Elti**. The number of tunnels running is in the icon's tooltip. The settings are **Show the tunnels in the system tray** and **Keep the tunnels running after the window is closed**; the second needs the first, since only the icon can bring a hidden window back. Opening Elti again while it runs brings its window back too.

Locking the vault leaves running tunnels alone unless **Keep open sessions and tunnels running** is turned off in Settings › Vault.

## For agents

The `elti` MCP server can list the rules of shared hosts and start and stop them. A rule started that way runs inside the MCP server and stops when it does. See [The elti command and MCP](/docs/cli/).
