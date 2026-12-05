---
title: "Environments"
description: "The shells Elti finds on your computer, profiles of your own, the one new tabs open, and how a local tab starts."
---

**Environments** lists every shell Elti can open on this computer, as profiles. It sits in the sidebar under **All Hosts**; <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>E</kbd> shows it (<kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>M</kbd> on Windows and Linux).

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

## Hiding and removing

**−** under the list hides a found profile and deletes one of your own (after asking). Hidden profiles are counted under the list; **Show Hidden** shows them again. A found profile you renamed or changed that is not found any more stays in the list, marked **not found**, until you **Forget** it.

Your own profiles are kept in the vault, encrypted, and travel with an exported vault. Found ones are found again on each computer.
