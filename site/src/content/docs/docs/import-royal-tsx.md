---
title: "Move from Royal TSX"
description: "Move Royal TSX SSH connections, folders and tasks into Elti from a Royal JSON document."
---

Select **Hosts → Import Hosts… → Royal TSX** and choose an unencrypted [Royal JSON document](https://docs.royalapps.com/r2021/scripting/rjson/the-data-format.html) (`.rjson` or `.json`) or an `.rtsz` archive containing the JSON document. Plain RoyalDocument XML (`.rtsx`) and ZIP archives carrying that XML also work. Password-protected documents and other archive layouts need to be exported to Royal JSON first.

Elti reads SSH connections, folders, usernames, key paths and references to other SSH connections used as jump hosts. Command and key-sequence tasks carried as text become snippets. Encrypted credentials, non-SSH connections and Royal Secure Gateway settings stay behind.

[Reviewing and importing hosts](/docs/hosts/#import-hosts)
