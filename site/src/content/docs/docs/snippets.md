---
title: "Snippets"
description: "Saved commands: typed into the session in front, or run on several hosts at once with a result for each."
---

A snippet is a command, or several lines of them, that you keep retyping. It runs in one of two ways: typed into a terminal line by line, each line followed by Enter, or sent to several hosts at once, with a result for each.

![Snippets: “Reload nginx” runs on web-01 and web-02 and asks before running.](../../../assets/screens/en/snippets.webp)

For table resizing and visibility, see [Columns](/docs/hosts/#columns).

## A new snippet

**New Snippet** asks for:

- **Name** and **Command**. The command can have several lines.
- **Runs on**:
  - **Current terminal**: the session in front, from its snippet panel or the palette. From the Snippets list a host is picked each time.
  - **Chosen hosts**: tick one or more hosts. **Run** sends the command to all of them at once, without a terminal, and shows how each went in a tab of its own. A terminal's snippet panel still runs it in that session.
- **Ask before running**: Elti shows exactly what will be typed and runs it only when you say so. Snippets marked this way say **asks first** in the list.

## Running a snippet

- **From the Snippets list**: the button in the snippet's details says where it goes: **Run on web-01**, **Run on 2 Hosts**, or **Run…**, which asks where to run it, on a host or in a local shell, and types it into a new session there.
- **From a terminal**: **Show snippets** in the title bar opens the snippet panel beside the session. Double-click a snippet to run it there, or select it and use **Run** or **Paste**; Paste types it without pressing Enter.
- **From the command palette** (<kbd>⌘</kbd> <kbd>K</kbd>), while a terminal is in front: Return runs the snippet in that session, the second action pastes it.

The details show when the snippet last ran and on which hosts. **Duplicate** makes a copy to change.

A right click on a snippet in the list (or <kbd>⇧</kbd> <kbd>F10</kbd> on the selected one) opens its menu: the run button as the details name it (**Run on db-primary**, **Run on 6 Hosts**, **Run…**), **Edit…**, **Duplicate** and **Delete…**.

## A run on several hosts

A snippet for chosen hosts runs on all of them at once and opens a run tab:

![A run of “Check disk space” on six hosts: four done, one failed with exit code 1, one not reached; the output of web-01 is shown below.](../../../assets/screens/en/snippetRun.webp)

- Each host has a row with its **Result** (Done, Failed, Not reached, Stopped), **Exit** code, **Time** and the **Last line of output**. Select a row to see that host's whole output below, with **Open Terminal** to open a session there.
- The command runs with no terminal and no input. Elti connects to at most 8 hosts at a time, so that many connections through one jump host do not run into the server's limits; the commands themselves all run at once.
- A host that could not be reached says why, and that the command was not sent.
- A command that wants a password or a terminal (as `sudo` does), or that seems to wait for an answer, is marked **Needs input** and says so in plain words; run it in a terminal instead, with **Open Terminal**.
- **Stop**, or closing the tab, gives up on connections still being made and cuts off commands under way; a command cut off may still be running on its host.
- **Run Again** runs the snippet again in the same tab. Untick a host's **Run** box to leave it out of the next run.
- **Copy the results** puts a summary of every host's result on the clipboard. The status bar counts what succeeded, failed or was not reached.

A snippet marked **Ask before running** asks once for the whole run.

:::note
A snippet is typed as it is written. Elti does not fill in placeholders or variables in it.
:::

## Parameters

Turn on **Use parameters** in the editor and write a name like `{{service}}` in the command. Names start with an English letter or underscore and can also contain digits. Set a default value or a hint in the editor if helpful. Elti asks for all parameters in one sheet, even when the command goes to several hosts, and remembers the accepted values in the vault for this snippet.

The preview shows the replaced text. Elti inserts values as written, so add the shell quoting your command needs. Cancelling leaves the last values intact. For existing snippets, enable the option when you want Elti to interpret these placeholders.

![The parameter sheet for running an nginx check on two hosts.](../../../assets/screens/en/snippetParameters.webp)

## Recipes

Turn on **Recipe**, enter the first command and add the remaining steps. Choose the hosts in the editor. Starting the recipe from the snippets list, a terminal or the command palette confirms the same steps and chosen hosts.

Elti runs a step on its eligible hosts in parallel before starting the next step. For each host, **Run only where the previous step succeeded** requires a zero exit code on that host. An unconditional step tries all chosen hosts again. A connection failure or a skipped step cannot satisfy a dependent step. Stop cancels pending connections and the current step, and prevents further steps from starting.

![Recipe results showing one host succeeding and one skipped in the second step.](../../../assets/screens/en/snippetRecipe.webp)

Choose a step in the run tab to see each host's result and output. The snippet inspector retains the last five recipe runs in the vault, including host results, exit codes and a short tail of output for each step. Live output and saved history have different limits. Use **Copy Results** in the run tab for a portable summary.

Remembered parameters and retained output are included in encrypted vault backups. Leaving a field blank uses its default when one is set.
