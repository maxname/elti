---
title: "Settings"
description: "Appearance, language, the menu bar, terminal font and colours, keep-alive and reconnecting, defaults for new hosts, and the SSH agent."
---

**Settings…** (<kbd>⌘</kbd> <kbd>,</kbd>) opens a window of its own with four panes. Changes apply at once, also to the terminals already open. Settings are not secret, so they are kept in a plain file, `settings.json`, beside the vault; the `elti` command line reads the same file and connects the same way.

## General

![General settings: language and the menu bar.](../../../assets/screens/en/settings-general.webp)

- **Appearance**: **Match System**, **Dark** or **Light**. Match System follows macOS as it changes.
- **Language**: **System**, English or Русский. System follows the language of macOS; a change there takes effect when Elti is opened again.
- **Menu bar**: **Show the tunnels in the menu bar**, and **Keep the tunnels running after the window is closed**. With the second on, closing the window only hides it: tunnels and open sessions go on, and the Dock or the menu bar brings it back. Quitting Elti stops them. Both are on by default.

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

## Connections

| Setting | Default |
| --- | --- |
| **Keep-alive**: ask the server for a reply every _n_ seconds (5 to 600) | 30 s |
| Call the connection lost after _n_ keep-alives go unanswered (1 to 20) | 3 |
| **When a connection is lost**: reconnect, up to _n_ times (1 to 20) | 5 times |
| **Connecting**: give up after _n_ seconds without an answer (3 to 120) | 15 s |
| **User**, **Port** and **Key** for a new host | empty, 22, none |
| **SSH agent**: offer the keys held by the agent of this Mac | On |

## Vault

Locking, unlocking, export, import and erasing: see [Vault](/docs/vault/).
