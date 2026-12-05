---
title: "Environments"
description: "The shells and containers Elti finds on your computer, profiles of your own, the one new tabs open, and how a local tab starts."
---

**Environments** lists every shell Elti can open on this computer, and the Docker and Podman containers on it, as profiles. It sits in the sidebar under **All Hosts**; <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>E</kbd> shows it (<kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>M</kbd> on Windows and Linux).

## What Elti finds

Elti looks for shells when Environments is first shown, and again when you click **Look for Shells Again** (the round arrow in the title bar). It never runs anything heavy to find them: it reads the usual places and asks each shell for its version, giving up on one that does not answer within two seconds.

- **macOS and Linux:** your login shell (`$SHELL`) and every shell in `/etc/shells` that is there and can run. Links to the same program are listed once. Two of the same name are told apart by their versions, or by their folders.
- **Windows:** PowerShell 7 (every version installed, newest first), Windows PowerShell 5.1, Command Prompt, each WSL distribution, Developer PowerShell and Developer Command Prompt of each Visual Studio installation, Git Bash, MSYS2 and Cygwin. The `docker-desktop` distribution is found but hidden: it belongs to Docker Desktop and has no shell for you.
- **Android:** the system shell, `/system/bin/sh`. iOS has no shell of its own to open.

The sidebar then shows where they came from under **Sources** (This Mac, WSL, Visual Studio, Custom); click one to see only those.

If `$SHELL` names a program that is not there, the status bar says so, and new tabs open the first shell that is.

## Opening a profile

- Double-click a profile or press <kbd>Return</kbd> to open it in a new tab; the square button beside **Open** opens it in a split on the right.
- The **+** at the end of the tab strip lists the profiles. Hold <kbd>⌥</kbd> (<kbd>Alt</kbd>) as you choose one to open it in a split beside the terminal in front.
- In the command palette (<kbd>⌘</kbd> <kbd>K</kbd>), profiles are under **Environments**: <kbd>Return</kbd> opens one in a tab, <kbd>⌘</kbd> <kbd>Return</kbd> splits it to the right.

A local tab shows the profile's name in the title bar, and the status bar shows the shell, its version and where it runs. When the shell reports the folder it is in (zsh on macOS and most shells set up for it do, through the OSC 7 sequence), the folder is shown beside the name and follows `cd`.

## The one new tabs open

<kbd>⌘</kbd> <kbd>T</kbd> (<kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>T</kbd> on Windows and Linux) opens the default profile, marked with those keys in the list. At first it is your login shell; on Windows, PowerShell 7 when it is installed. To change it, select another profile and click **Use for ⌘T**, or tick it in the profile's sheet. **Settings › General › New local terminal** chooses the same thing.

## Profiles of your own

**New Profile** (or **+** under the list) makes a profile that runs a program you choose:

| Field | What it is |
| --- | --- |
| **Command** | The program, by its path or by a name found on `PATH`. Elti runs it as it is, not through another shell. |
| **Arguments** | Split as a shell would: quotes keep spaces in one argument. |
| **Starts in** | The folder it starts in. Empty, or `~`, is your home folder. |
| **Environment** | Variables added to what Elti has. A value can name others: `$HOME` or `${HOME}`, and `%USERPROFILE%` on Windows. A value can hold `=` and any characters. |

A profile that cannot start says why in its tab: no command, a program that is not found, a folder that is not there, or a program that ended at once with its exit code.

## Containers

Elti lists the containers of every Docker and Podman engine on this computer, running and stopped, under **Containers** in the sidebar: **All Containers**, then one entry for each engine. In the whole list they come after the shells, in a group for each engine.

- **Which engines:** each Docker context (Docker Desktop, OrbStack, Rancher Desktop, colima and the others, as `docker context ls` lists them), `DOCKER_HOST` or the usual socket, and Podman: rootless Podman on Linux, the Podman machine on macOS and Windows. The same engine reached two ways is listed once.
- **How:** Elti talks to the engine's API on its socket, as `docker` itself does. Where only the command line reaches the engine (a Podman machine, a context over SSH or TLS), it runs `docker` or `podman` instead.
- **Up to date by itself:** Elti follows the engine's events, so a container that starts, stops, is made or removed shows up in a moment, with nothing to click. An engine that is not running is checked again every few seconds and listed as soon as it starts.

The table of containers shows each one's image, the shell it opens, its published ports and how it is (**Running, 3 h**, **Exited (0) 2 h ago**). **Hide Stopped** under the list leaves only the running ones. The **+** menu and the command palette offer the running containers, each with its engine's name.

### A shell in a container

Opening a container runs `docker exec -it` (`podman exec -it` for Podman) in a local tab, so it is a full terminal: colours, resizing, programs that take the whole screen. A container's profile can say:

| Field | What it is |
| --- | --- |
| **Shell** | **bash, then sh** (the default), **sh**, or **Other…**: a command of your own, split as a shell would. When the container has no bash, Elti opens sh and says so in a yellow first line. |
| **User** | Who the shell runs as. Empty is the image's user; **As root** runs it as root, and the tab says so. |
| **Starts in** | The folder it starts in. Empty is the image's working folder. |

A container's profile follows its compose service (`acme-api › api`), or its name when it is not part of a compose project, never its ID. A rebuilt container, or one made anew with the same name, keeps its profile: the name, user and folder you set stay with it. **New Profile › In a container** makes a second profile for the same container, with another shell or user.

Elti never starts or stops a container by itself. When the container stops under an open shell, the tab says when and why (its exit code: out of memory, killed, asked to stop, done) and offers **Start and Reopen** or **Close Tab**. A stopped container cannot be opened until it is started. When the engine itself stops answering (Docker Desktop quit, say), the tab says that rather than calling the container removed; **Reopen** opens it again once the engine is back.

### When an engine does not answer

An engine that cannot list its containers gets a line in its group saying why, with what helps:

- **Docker Desktop is not running:** **Open Docker Desktop** starts it.
- **An engine that is not running**, such as colima or a Podman machine: the line gives the command that starts it (`colima start`, `podman machine start`). Elti notices by itself when it does.
- **No access to `/var/run/docker.sock`:** on Linux, your user is not in the `docker` group. **Copy Command** copies `sudo usermod -aG docker $USER`; run it, then sign out and back in.
- **An engine that does not answer in time**, or fails: **Try Again** asks it again.

## Hiding and removing

**−** under the list hides a found profile and deletes one of your own (after asking). Hidden profiles are counted under the list; **Show Hidden** shows them again. A found profile you renamed or changed that is not found any more stays in the list, marked **not found**, until you **Forget** it.

Your own profiles are kept in the vault, encrypted, and travel with an exported vault. Found ones, containers among them, are found again on each computer.
