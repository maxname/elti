---
title: "Move from MobaXterm"
description: "Move SSH bookmarks from MobaXterm.ini and MobaXterm session exports into Elti."
---

Select **MobaXterm** under **Hosts → Import Hosts…** and choose `MobaXterm.ini`, an exported `.mxtsessions` bookmarks file or a single `.moba` session. You can export from the [MobaXterm Sessions panel](https://mobaxterm.mobatek.net/documentation.html).

Elti brings over the SSH address, port and user, bookmark folder, SSH gateway chain and key references. An SSH session's login command becomes a snippet. The separate MobaSSHTunnel list, recorded keyboard macros and non-SSH sessions stay behind.

[Reviewing and importing hosts](/docs/hosts/#import-hosts)
