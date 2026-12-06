---
title: Elti vs Termius, Tabby and Royal TSX
description: Choose an SSH client for local work, shared infrastructure or remote desktops.
---

Checked **5 December 2026** against the vendors’ published documentation. For Elti, this comparison uses the public [v0.2.0 release](https://github.com/maxname/elti/tree/v0.2.0), rather than features on the development branch.

| If you need… | What to look at |
| --- | --- |
| SSH and file transfer without an account | **Elti** keeps hosts and credentials in an encrypted vault on your device and can sync it, end-to-end encrypted, through a cloud folder, WebDAV, S3 or Git of your own. Its desktop app combines split terminals, SFTP and saved port forwards. **Termius Starter** also includes a local vault, SSH, SFTP and port forwarding. |
| A team to share connections across devices | **Termius Pro** adds a personal cloud vault and mobile/desktop sync. **Team** adds a shared vault and real-time collaboration. Those are separate plans: personal sync alone does not give a team a shared vault. |
| A terminal you can extend or run in a browser | **Tabby** has desktop SSH, Telnet and serial sessions on Windows, macOS and Linux. You can install plugins and themes in Settings. Its separate web app supports SSH, SFTP and Telnet and can be self-hosted. |
| SSH alongside graphical remote desktops on a Mac | **Royal TSX** puts SSH terminals, RDP, VNC and file transfers in one connection manager. It can share a connection document while keeping personal credentials separate. The Lite edition is limited to 10 connections, 10 credentials and one document. |

### Where Elti stops

Elti has no built-in RDP or VNC viewer, no browser SSH client and no runtime for third-party plugins. On a phone, shells switch by tabs; desktop split panes are not available there. If your workflow depends on one of these features, check the corresponding alternative above before migrating. For supported devices and installers, see [Installation](/docs/install/).

### Sources

- [Elti v0.2.0: features and licence](https://github.com/maxname/elti/tree/v0.2.0#what-it-does)
- [Termius: features by plan](https://termius.com/pricing)
- [Tabby: desktop, web app and plugins](https://github.com/Eugeny/tabby#readme)
- [Royal TSX for macOS: connections, document sharing and Lite limits](https://www.royalapps.com/ts/mac/features)
