---
title: "Move from PuTTY"
description: "Move PuTTY SSH sessions from the Windows registry or a .reg export and convert protected .ppk keys into OpenSSH."
---

On Windows, open **Hosts → Import Hosts… → PuTTY**, select **Windows registry**, then **Continue**. Elti reads your sessions from `HKCU\Software\SimonTatham\PuTTY\Sessions`. To move between computers, export that branch in Windows Registry Editor, then select the resulting `.reg` file in Elti.

SSH sessions carry addresses, ports, usernames, key paths, SSH TCP proxy hosts, remote commands and local, remote and dynamic forwards. Remote commands become snippets. PuTTY terminal settings and non-SSH proxies stay behind.

Select **Copy private keys into the vault** to convert referenced `.ppk` files to OpenSSH. For a protected key, Elti asks for its passphrase during conversion. The copied key remains encrypted, and Elti asks for the phrase again the first time you sign in. The original `.ppk` stays in place.

[Reviewing and importing hosts](/docs/hosts/#import-hosts)
