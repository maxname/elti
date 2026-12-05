---
title: "Move from Termius"
description: "Import Termius SSH hosts, folder paths, tags and key references into Elti from a local CSV or JSON export."
---

Open **Hosts → Import Hosts… → Termius** and select a CSV with the Termius host template columns, or a normalised `export.json` from [termius-export](https://github.com/y01and3/termius-export). If you already have the export, Elti reads it locally without an account or a network connection.

The desktop application keeps its data in an encrypted IndexedDB. A copy of that folder alone is insufficient. Offline export depends on whether you already have access to the encryption key for that installation. Elti uses the resulting file rather than opening the database or retrieving credentials from Termius.

CSV can carry hosts, usernames, ports, groups and tags. Normalised JSON can also carry key references and per-host forwarding rules. Keep referenced private key files next to the export or in the paths named in it. Saved passwords, HTTP/SOCKS proxies and keys omitted from the export stay behind.

[Reviewing and importing hosts](/docs/hosts/#import-hosts)
