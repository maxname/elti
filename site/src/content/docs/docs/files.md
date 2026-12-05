---
title: "Files"
description: "Files over SFTP in two panes, names that are taken, and transfers that carry on from where they stopped."
---

**Files** opens a tab with two panes: this Mac on the left, the server on the right. Open it from a host's details, from the title bar of its terminal (**Browse files**), or from the command palette with <kbd>⌘</kbd> <kbd>Return</kbd> on a host.

![The Files tab of web-01: this Mac on the left, the server on the right, and the transfers below, one stopped with what arrived kept as .part.](../../../assets/screens/en/files.webp)

## Moving around

- Double-click a folder to open it. The path above each pane goes back up; **Type a path** goes straight to one. The house button goes to the home folder.
- Select several items with <kbd>⌘</kbd> or <kbd>⇧</kbd>, as in Finder.
- The server pane's footer shows how much space is free there.
- The **Modified** column gives the date short (in Russian and Chinese, in numbers); point at it for the full date.
- Click a column's header to sort a pane by it (again for the other way round, a third time back to by name). Folders stay on top, sizes and dates are compared as such, and each pane keeps its own order. The **Transfers** list sorts the same way; it starts with the latest on top.

## Copying

- **Upload** copies what is selected on this Mac into the folder the server pane shows; **Download** copies what is selected on the server into the folder the left pane shows. Folders are copied with everything inside.
- Files dragged in from Finder are uploaded to the folder the server pane shows.
- The **Transfers** list shows each copy with its progress, size and speed. Several transfers wait their turn; **Clear Finished** tidies the list.

### Copies that pick up where they stopped

A file is copied into `name.part` next to where it goes and renamed only when it is whole, so a half-copied file never takes the place of a whole one.

When a transfer stops (the connection was lost, or you cancelled it), the `.part` stays and the row says what happened:

- **Try Again** carries on from where the `.part` ends, unless the source has changed since; then it starts over.
- **Remove** forgets the transfer and deletes its `.part`.

### A name that is taken

When something with the same name is already there, Elti asks before it writes, one name at a time:

- **Replace** writes over the copy there. For a folder, what it holds goes into the folder there, replacing files with the same names.
- **Keep Both** keeps the one there and gives the new one the first free name of “name 2”, “name 3”, ….
- **Skip** leaves this one out. **Stop Upload** or **Stop Download** stops the rest.

The question shows both files' sizes and dates and which is newer. When several names are taken, **Do the same for the other files** answers them all at once.

Elti also asks when this Mac's disk would take two different names as one: names that differ only in upper and lower case, or the same name written in different Unicode characters (an accented letter as one character or as two). That includes two files of the same download that would land on one name, where the second would replace the first.

## Changing files on the server

The title bar of the Files tab has **New folder**, **Rename**, **Permissions**, **Delete** and **Refresh**, and a button that opens a terminal on the same host.

**Permissions** shows who can read, write and run a file (for a folder, open it) as checkboxes for the owner, the group and others, or **As a number** such as `644`. **Delete** asks first, and deletes folders with everything inside.
