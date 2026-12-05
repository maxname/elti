---
title: "Move from iTerm2"
description: "Turn iTerm2 profiles that run SSH into saved Elti hosts with keys, jumps and forwarding rules."
---

Export your [iTerm2 profiles](https://iterm2.com/documentation-dynamic-profiles.html) as JSON, or use your iTerm2 Preferences plist. Select **Hosts → Import Hosts… → iTerm2** and open the file.

Elti reads literal `ssh` commands in the profile command or initial text. It recognises the host and user, `-p`, `-l`, `-i`, `-J`, `-L`, `-R` and `-D`. Elti also reads the corresponding `-o` options and an explicit `HostName`. The first profile tag becomes the group, and any remote command becomes a snippet. Shell wrappers, variables, scripts and custom SSH options stay behind. Host aliases that rely on OpenSSH configuration can be brought in through the separate **~/.ssh/config** source.

[Reviewing and importing hosts](/docs/hosts/#import-hosts)
