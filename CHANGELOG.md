# Changelog

What changed in each version of Elti. `release.yml` puts the section of the version being released at the top of its GitHub release, and a tag whose version has no section here is not released.

## 0.1.1

- Windows: local shells no longer stay blank. A new tab of PowerShell, Command Prompt or WSL showed nothing and took no typing; it now shows its prompt and runs what you type.
- The + menu in the tab bar works with screen readers: a shell chosen there with Narrator or Voice Access opens, as it does with a click or Enter.
- Import saved connections from Termius, PuTTY, MobaXterm, SecureCRT, Royal TSX and iTerm2, beside the OpenSSH config: Import Hosts… in the Hosts toolbar shows what will come over (hosts, folders, jump hosts, keys, snippets) and leaves out what is already in Elti.
- Tables sort by a click on a column header: the first click sorts up, the second down, the third goes back to the table's own order. Each table remembers its choice.
- The Elti item in the macOS menu bar and the Windows system tray opens a panel instead of a plain menu: tunnels with their switches and status, open sessions with how long each has been open, and a host search.

## 0.1.0

The first release: macOS, Windows, Linux and Android.
