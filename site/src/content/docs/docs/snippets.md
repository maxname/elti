---
title: "Snippets"
description: "Saved commands typed into a shell line by line, run in the session in front or on several hosts at once."
---

A snippet is a command, or several lines of them, that you keep retyping. Running it types it into a shell line by line, each line followed by Enter.

![Snippets: “Reload nginx” runs on web-01 and web-02 and asks before running.](../../../assets/screens/en/snippets.webp)

## A new snippet

**New Snippet** asks for:

- **Name** and **Command**. The command can have several lines.
- **Runs on**:
  - **Current terminal**: the session in front, from its snippet panel or the palette. From the Snippets list a host is picked each time.
  - **Chosen hosts**: tick one or more hosts. **Run** opens a session on each and types the command into it.
- **Ask before running**: Elti shows exactly what will be typed and runs it only when you say so. Snippets marked this way say **asks first** in the list.

## Running a snippet

- **From the Snippets list**: the button in the snippet's details says where it goes: **Run on web-01**, **Run on 2 Hosts**, or **Run…**, which asks where to run it, on a host or in a local shell.
- **From a terminal**: **Show snippets** in the title bar opens the snippet panel beside the session. Double-click a snippet to run it there, or select it and use **Run** or **Paste**; Paste types it without pressing Enter.
- **From the command palette** (<kbd>⌘</kbd> <kbd>K</kbd>), while a terminal is in front: Return runs the snippet in that session, the second action pastes it.

The details show when the snippet last ran and on which hosts. **Duplicate** makes a copy to change.

:::note
A snippet is typed as it is written. Elti does not fill in placeholders or variables in it.
:::
