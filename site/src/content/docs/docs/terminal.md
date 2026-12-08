---
title: "Terminal"
description: "SSH sessions and local shells in tabs, split panes, typing sent to several panes, find, pasting, and what happens when a connection is lost."
---

Every session opens in a tab of the main window: an SSH session to a host, or a shell on this Mac. A tab can be split into panes, each with a session of its own.

Desktop examples below use macOS. On Windows and Linux, see [Keyboard shortcuts](/docs/shortcuts/). On mobile, use the [session list](/docs/mobile/).

![One tab split into three panes: web-01 and web-02 receive the same typing, db-primary follows a log.](../../../assets/screens/en/split.webp)

## Opening a session

- **Connect** a host from the Hosts list (double-click it or press <kbd>Return</kbd>), or from the command palette, <kbd>⌘</kbd> <kbd>K</kbd>.
- **New Local Terminal** (<kbd>⌘</kbd> <kbd>T</kbd>) opens a shell on this Mac; the **+** at the end of the tab strip lists every shell to choose from. See [Environments](/docs/environments/).

While Elti connects, the tab shows each step: reaching the address, checking the host key, signing in, opening the shell. If a step fails, the tab says which one and why, and offers what can be done about it, such as **Try Again** or **Edit Host…**. The log of the attempt can be copied with **Copy Log**.

Switch tabs with <kbd>⌘</kbd> <kbd>1</kbd>…<kbd>9</kbd> or <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>[</kbd> and <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>]</kbd>; close one with <kbd>⌘</kbd> <kbd>W</kbd>. A tab whose session is still running asks first; Settings › General › Closing can turn that off.

When Elti starts again, the tabs of last time come back, split as they were. A program that rings the terminal bell makes its tab flash once (Settings › Terminal › Bell).

## What a tab is called

A terminal tab is named after what is going on in it: the program running (`vim`, `htop`, `psql`), or else the folder its shell is in, then quieter the Git branch and the host or environment, as in `~/projects/acme-api · main · db-primary`. A program Elti knows has its icon in place of the shell's; a host keeps its colour mark. A long folder is shortened in the middle (`~/p/…/api`) and, where room is short, the branch and the host give way first. Point at the tab for all of it; the title bar and the status bar say the same.

- **On this Mac** Elti asks the terminal itself which program is in front and which folder it is in, and reads the branch from the repository's `.git` (a worktree and a detached commit too), without running `git`.
- **On a host** the shell says it. Elti starts your own bash, zsh or fish there with a few hooks of its own (**Shell integration**), which tell the folder, the command and the branch at each prompt. Nothing on the host is changed: the hooks live in a private temporary folder, read once by the shell as it starts and then removed, after your own startup files, and the message of the day is shown as at a login. With any other shell, or a server that runs something else, the session opens as before and the tab makes do with the window title the shell sets (`deploy@web-01: ~/app` on Debian and Ubuntu).

Settings › Terminal › **Tab name** chooses what a tab shows (folder, program, Git branch, host or environment), and **Shell integration** turns the hooks off for every host; a host's own settings can turn them off for it alone. Elti runs nothing else on the host for this: the session runs one short command in place of the bare login shell, which starts your shell with the hooks, or as it is if Elti has none for it. A server that runs a command of its own for every session (`ForceCommand`, or `command=` on the key in `authorized_keys`) runs it once, as for a plain shell; Elti then opens the plain shell on that host from then on and looks at its containers only when you ask. Servers that may have no Unix shell behind them (Windows, network devices) get the plain shell: the hooks go only to OpenSSH and Dropbear on Unix. A host with a persistent session (tmux, screen, Mosh or Eternal Terminal) starts its shell without the hooks.

## Many tabs

Tabs share the strip evenly until each would be narrower than about 90 points. Past that the strip scrolls: turn the mouse wheel over it, swipe sideways on a trackpad, or use the arrows at its ends. The tab in front always scrolls into view. The **All tabs** button at the end of the strip lists every tab by its whole name; with ten or more it has a search field, and <kbd>Return</kbd> opens the first one found. A tab's tooltip also says its whole name.

Drag a tab to move it to another place, or press <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Page Up</kbd> and <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Page Down</kbd> to move the tab in front; <kbd>Esc</kbd> while dragging puts it back. Hosts stays first. <kbd>Ctrl</kbd> <kbd>Tab</kbd> and <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Tab</kbd> go to the next and the previous tab on every system, round the ends; on a Mac <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>]</kbd> and <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>[</kbd> do the same.

A right click on a tab opens its menu: **Close Tab**, **Close Other Tabs**, **Close Tabs to the Right**, **Duplicate Tab**, and for a terminal **Split Right** and **Split Down**. The same menu opens with <kbd>⇧</kbd> <kbd>F10</kbd> while the tab has the keyboard. **Duplicate Tab** opens another session on the same host (or the same local shell) right after the tab; in a split tab, on the host of the pane with the keyboard. A files tab cannot be duplicated: a host has one. Closing several tabs asks about each one that has a running session, by its name; **Cancel** leaves that tab and the ones after it open.

## Split panes

**Split Right** (<kbd>⌘</kbd> <kbd>D</kbd>) and **Split Down** (<kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>D</kbd>) open a new session beside the pane that has the keyboard. With the keys, the new pane connects to the same host; the buttons in the title bar first ask where it should connect: the same host, another one, or this Mac. The tooltip on each split button shows its keyboard shortcut for your system.

- Move between panes with <kbd>⌥</kbd> <kbd>⌘</kbd> and the arrow keys, or <kbd>⌘</kbd> <kbd>[</kbd> and <kbd>⌘</kbd> <kbd>]</kbd>.
- Drag the line between two panes to resize them; double-click it to share the room equally.
- Each pane has its own header with the host, and its own trouble: a pane that lost its connection says so without stopping the others.
- Closing a pane whose session is still running asks first, as a tab does. Closing the last pane closes the tab.

### Typing into several panes

**Send typing to several panes** (the waves icon in the title bar) lets you choose which panes receive what you type. A pane that receives it says **Receives your typing** in its header, and the status bar shows where typing goes, with **Stop** beside it. A paste goes to each of those panes too.

## Find in the output

![A terminal on staging-api with the find bar searching for “orders” (1 of 5 matches) and the snippet panel open beside it.](../../../assets/screens/en/terminal.webp)

<kbd>⌘</kbd> <kbd>F</kbd> opens the find bar over the terminal. It can match case and take a regular expression; <kbd>⌘</kbd> <kbd>G</kbd> steps to the next match and <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>G</kbd> to the previous one. Up to 1,000 matches are highlighted. An accent outline marks the current match in both light and dark themes.

<kbd>⌥</kbd> <kbd>⌘</kbd> <kbd>K</kbd> clears the terminal.

## Pasting several lines

A paste of two or more lines into a shell that would run each line as it arrives asks first, and shows the lines that are on the clipboard. A shell that takes a paste as text (bracketed paste) is never asked about. The question can be turned off in **Settings › Terminal › Ask before pasting several lines**.

On phones and tablets, swipe across the keys above the keyboard and tap **Paste** (the clipboard icon). The same rules for asking before pasting apply. To choose which keys are shown and in what order, open **Settings › Terminal › Terminal key row**.

Paste with <kbd>⌘</kbd> <kbd>V</kbd>, on Windows and Linux with <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>V</kbd>. Either way the paste is asked about in the same cases.

## Selecting, copying and links

Select text with the mouse and copy it with <kbd>⌘</kbd> <kbd>C</kbd> (on Windows and Linux <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>C</kbd>, since <kbd>Ctrl</kbd> <kbd>C</kbd> interrupts the program in the shell), or turn on **Copy what I select** in Settings › Terminal. Links in the output open in the browser with <kbd>⌘</kbd> held while you click, so that selecting text never opens anything.

A right click in the terminal opens a menu with **Copy**, **Paste**, **Select All**, **Find…** and **Clear**, each beside the keys that do the same. **Copy** is grey while nothing is selected. **Paste** goes the way of any paste, so several lines still [ask first](#pasting-several-lines). A program that asked for the mouse (vim, htop, tmux with the mouse on) gets the right click itself; hold <kbd>⇧</kbd> while you click to open the menu there.

## Text size

<kbd>⌘</kbd> <kbd>+</kbd> and <kbd>⌘</kbd> <kbd>−</kbd> make the terminal's text a point bigger or smaller, and <kbd>⌘</kbd> <kbd>0</kbd> puts it back to 13 points; on Windows and Linux hold <kbd>Ctrl</kbd> instead. The keys change **Font size** in Settings › Terminal, from 9 to 28 points, so the size is the same in every terminal, is kept, and syncs with the other settings. They work while a terminal tab is in front and change nothing else in the window.

## When the connection is lost

A session whose server stops answering is marked as lost, with the time it was lost. Elti then reconnects in the same tab, up to the number of times set in **Settings › Connections** (five by default), and shows the next attempt as it waits; **Reconnect Now** does not wait.

:::note
A reconnected session is a new shell. Programs that ran outside `tmux` or `screen` have been stopped by the server. To keep them, give the host a persistent session (below).
:::

The output that was there stays above the new prompt, with a line saying when the connection was lost and when it came back.

A session the server closes without an exit code, for example a shell killed by a signal, while the connection itself is still up, is not marked as lost and is not reconnected: the tab says that the session ended without an exit code and that the connection was not lost, with the signal that ended the shell when the server names it, and **Reopen** opens a new shell in it. Elti first checks that the server still answers: a server that closes the session as it goes down and does not answer within a few seconds is a lost connection, and Elti reconnects.

## Sessions that outlive the connection

**Session** in the host editor decides what happens to the shell when the connection goes:

| Session | What it does |
| --- | --- |
| Plain shell | The default. A lost connection ends what ran in the shell; Elti reconnects with a new one. |
| tmux, screen | Each terminal on the host attaches to a session of its own there, `elti` for the first and `elti-2`, `elti-3` for panes open beside it, and starts it when it is not there. After a lost connection Elti attaches to the same session again: what ran in it went on, and the screen comes back as it was. The program has to be installed on the host; when it is not, the tab says so. |
| Mosh | Elti starts `mosh-server` on the host over SSH, then runs `mosh-client` on your computer, which talks to it over UDP (ports 60000–61000 have to be open). The session stays through sleep and a change of network, and Mosh reconnects by itself. Closing the tab ends the session on the server too. |
| Eternal Terminal | Elti runs `et` on your computer. It signs in with your own `ssh` and `~/.ssh/config`, not with Elti’s keys, and reaches `etserver` on the host at port 2022. Like Mosh, it reconnects and roams by itself. |

The banner of a lost connection on a host with tmux or screen names the session it will attach to again. A pane keeps its session when Elti quits and opens again with the same tabs. The same host opened in Elti on another computer attaches to the same names and takes a session over: the terminal attached to it before is detached, and its tab closes. To keep both, open the other one’s session from the list below, or a new tab, which gets the next name.

The host’s details on the right list its tmux or screen sessions, with how many windows each has and whether something is attached to it: at once while a terminal on the host is open, or with **List Sessions**, which connects to the host. Clicking a session opens a new tab attached to it.

Mosh and Eternal Terminal need their client on your computer: Elti uses the ones from mosh.org and eternalterminal.dev, because there is no implementation of their protocols in Rust mature enough to build on. When the client is missing, the host editor and the tab say so and how to install it (`brew install mosh` on a Mac, `sudo apt install mosh` on Debian and Ubuntu). Neither goes through a jump host, and neither has a client for Windows or a phone that Elti can run: choose tmux or screen there.

## Snippets in the terminal

The **Show snippets** button opens a panel of your snippets beside the terminal; double-click one to run it in this session. See [Snippets](/docs/snippets/).

## Session recording

Recording starts off. Open **Session recording** with the circle icon in a terminal tab and choose **Record to folder…** for the focused pane. To record future connections to one host, enable **Record new SSH sessions on this device** in Edit Host and choose its folder. A red dot in the tab and status bar indicates recording.

Elti writes asciinema v2 `.cast` files **outside the vault**, in the selected folder. Terminal output (including anything the remote program prints) and size changes are recorded. Input is off by default. Only local Unix terminals offer input capture, and only individual keystrokes with echo confirmed on are saved. SSH input, hidden input and input with unknown echo state are skipped. Printed secrets are still output: inspect a recording before sharing it.

Each session keeps its four newest segments, up to 8 MiB each. **Open recording…** loads a segment; play, pause, seek or change speed without sending anything to a shell. **Export copy…** copies the original segment to a new `.cast` file, including any input events it contains.

## Command journal

![The journal beside a terminal on staging-api: each command with its time, duration, folder and exit code, a failed curl selected.](../../../assets/screens/en/journal.webp)

Turn on **Keep a command journal** in a host's settings (off by default) and Elti notes every command run in its terminals: the command line, when it started and ended, its exit code, the folder it ran in and the host. The **Show journal** button opens it beside the terminal. Search it by command, folder or exit code; **Copy** a command; **Run again** types it into the session after asking, in the folder the shell is in now; **Recording** opens the session's recording at the moment the command started, when the session was being recorded. The button in the journal's header exports what it shows to a `.csv` or `.json` file, with times in UTC (ISO 8601); in a CSV, a cell that a spreadsheet would take for a formula starts with `'`.

On a phone, the clock-with-an-arrow button in the session's strip (**Journal**), after the folder (**Files**), opens the journal as a page of its own over the session, which stays connected underneath; **Session** at the top left returns to it. Tap a command for a sheet with all of it, when it started, how long it took, how it ended and where, and **Copy**, **Recording** and **Run again**. The button at the top right exports the commands found as CSV or JSON, and the phone's own dialog asks where to save the file.

The journal needs [shell integration](#what-a-tab-is-called): the commands come from the shell's own hooks as each starts, never from your keystrokes, so nothing you type is kept, and nothing typed while echo is off (a password at a `sudo` or `read -s` prompt) can be. Each session marks its commands with a token of its own, so output that carries the same escape sequences (a file you `cat`, a log, a page fetched with `curl`) cannot add commands to the journal. The token is not a defence against code running as you on the host, which could as well run the commands themselves. The folder comes from the shell's ordinary folder report, which has no token. A command line longer than 16 KiB is kept only in part and cannot be run again from the journal. A command still running when the session ends (`exit` itself, or a lost connection) is kept without an exit code. With bash, a line that history leaves out (`HISTCONTROL=ignorespace`, history off) is noted only as its first command.

Each session's journal is a `.journal.jsonl` file readable only by you: beside the recording, named after it, when the session is being recorded as its first command runs, and otherwise in the `journals` folder of Elti's data folder. There is no journal for local shells, Telnet and serial lines, or hosts with a persistent session (tmux, screen, Mosh, Eternal Terminal), where Elti's hooks do not run.

## Terminal Assistant

![Request preview showing the local model, destination and the exact text to be sent.](../../../assets/screens/en/terminal-ai.webp)

Open **Terminal Assistant** (the sparkles button) from the session toolbar. **Explain output** starts from the selection or the last reported error. Shells with OSC 133 integration can report a failed command and its output. You can also paste a specific excerpt. **Generate command** takes a description of what you want to do.

**Review Request** shows the destination, model and the complete text, including the instructions Elti adds. The preview is prepared on the device. Elti excludes vault fields and terminal history from the request and redacts known credentials and common secret formats from the excerpt. Review the text for any remaining sensitive information, and use **Edit Request** to change it. Only **Approve and Send** starts a request. The answer arrives as a stream. Use **Stop** to interrupt it. After a connection failure, review and approve the request again.

A suggested command remains text until you act. **Insert Command** pastes it as a single line into the current pane if its shell supports bracketed paste. Review it there and press Enter yourself to run it. **Copy Command** works in any shell. Elti asks for a separate acknowledgment before copying or inserting commands that match destructive patterns such as `rm -rf`, `dd`, `mkfs`, recursive `chmod` on `/`, and `curl | sh`. Review all generated commands.

Turn off **Allow assistant on this host** in the assistant to block requests for that saved host. Configure providers in **Settings → Terminal → Assistant Settings**. See [Settings](/docs/settings/#terminal) for where each provider receives your request.
