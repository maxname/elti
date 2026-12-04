---
title: "Settings"
description: "Appearance, language, what Elti opens with, quitting, terminal font, colours and bell, keep-alive and reconnecting, defaults for new hosts, the SSH agent and new host keys."
---

**Settings…** (<kbd>⌘</kbd> <kbd>,</kbd>) opens a window of its own with four panes. Changes apply at once, also to the terminals already open. Settings are not secret, so they are kept in a plain file, `settings.json`, beside the vault; the `elti` command line reads the same file and connects the same way.

## General

![General settings: appearance, language, what Elti starts with, the menu bar and closing.](../../../assets/screens/en/settings-general.webp)

- **Appearance**: **Match System**, **Dark** or **Light**. Match System follows macOS as it changes.
- **Language**: **System**, English or Русский. System follows the language of macOS; a change there takes effect when Elti is opened again.
- **When Elti starts**: **Reopen the tabs from last time** (the default) or **Show the hosts**. Tabs come back split as they were, with nothing that was in them. A pane on a host that would ask something (a host key not yet known, a password) does not connect by itself: it shows its steps and waits for **Connect**.
- **Open Elti when I log in**: off by default. The login items of macOS keep the truth of it: take Elti out there, and the box is cleared.
- **New local terminal**: your login shell, or another one from `/etc/shells`.
- **Menu bar**: **Show the tunnels in the menu bar**, and **Keep the tunnels running after the window is closed**. With the second on, closing the window only hides it: tunnels and open sessions go on, and the Dock or the menu bar brings it back. Quitting Elti stops them. Both are on by default.
- **Closing**: **Ask before closing a tab with a running session** and **Ask before quitting while sessions are open**, both on by default. The second holds however Elti is told to quit: <kbd>⌘</kbd> <kbd>Q</kbd>, **Quit Elti** in the menu bar item, **Quit** in the Dock, and closing the window when the tunnels do not keep running. It asks only when a session is open, with **Cancel** as the default.

When the Mac logs out, restarts or shuts down, Elti does not hold it up and asks nothing. However it goes, it closes every session first, saying goodbye to each server, and gives them two seconds at most.

## Terminal

![Terminal settings: font, size, colours, cursor and the rest, with a sample of terminal text.](../../../assets/screens/en/settings-terminal.webp)

| Setting | Default |
| --- | --- |
| **Font**: JetBrains Mono (built in) or Menlo | JetBrains Mono |
| **Font size**, 9 to 28 pt | 13 pt |
| **Colours**: Match Appearance, Ember, Slate, Moss or Paper | Match Appearance: Ember when dark, Paper when light |
| **Cursor shape**: Block, Bar or Underline, and **Blink** | Block, not blinking |
| **Lines of scrollback** for each session, up to 100,000 | 10,000 |
| **Use Option as the Meta key**: Option sends Esc and the key, as shells and editors expect, instead of the character your keyboard layout puts there | Off |
| **Ask before pasting several lines**: only where each line would run as it arrives | On |
| **Copy what I select** | Off |
| **Ligatures**: sequences such as `->` and `!=` drawn joined, where the font has them | Off |
| **Bell**: **Flash the tab** or **Do nothing** | Flash the tab |

## Connections

| Setting | Default |
| --- | --- |
| **Keep-alive**: ask the server for a reply every _n_ seconds (5 to 600) | 30 s |
| Call the connection lost after _n_ keep-alives go unanswered (1 to 20) | 3 |
| **When a connection is lost**: reconnect, up to _n_ times (1 to 20) | 5 times |
| **Connecting**: give up after _n_ seconds without an answer (3 to 120) | 15 s |
| **User**, **Port** and **Key** for a new host | empty, 22, none |
| **SSH agent**: offer the keys held by the agent of this Mac | On |
| **Agent forwarding**: off unless a host turns it on in its sheet, or off for every host. Only the host itself gets the agent, never a jump host, and the `elti` command line never forwards it | Off, unless a host turns it on |
| **A host seen for the first time**: show its key and ask, save its key and connect, or do not connect | Show its key and ask |

A host whose key changed always stops the connection; that cannot be turned off.

## Vault

Locking, unlocking, export, import and erasing: see [Vault](/docs/vault/).
