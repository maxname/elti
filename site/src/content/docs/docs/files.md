---
title: "Files"
description: "Files over SFTP in two panes, names that are taken, and transfers that carry on from where they stopped."
---

**Files** opens a tab with two panes: this Mac on the left, the server on the right. Open it from a host's details, from the title bar of its terminal (**Browse files**), or from the command palette with <kbd>⌘</kbd> <kbd>Return</kbd> on a host.

![The Files tab of web-01: this Mac on the left, the server on the right, and the transfers below, one stopped with what arrived kept as .part.](../../../assets/screens/en/files.webp)

For table resizing and visibility, see [Columns](/docs/hosts/#columns).

## Moving around

- Double-click a folder to open it. The path above each pane goes back up; **Type a path** goes straight to one. The house button goes to the home folder.
- Select several items with <kbd>⌘</kbd> or <kbd>⇧</kbd>, as in Finder.
- The server pane's footer shows how much space is free there.
- The **Modified** column gives the date short (in Russian and Chinese, in numbers); point at it for the full date.
- Click a column's header to sort a pane by it (again for the other way round, a third time back to by name). Folders stay on top, sizes and dates are compared as such, and each pane keeps its own order. The **Transfers** list sorts the same way; it starts with the latest on top.

## Copying

- **Upload** copies what is selected on this Mac into the folder the server pane shows; **Download** copies what is selected on the server into the folder the left pane shows. Folders are copied with everything inside.
- Drag files and folders from one pane onto the other to copy them: it is the same transfer as **Upload** and **Download**, into the folder the other pane shows, with the same question when a name is taken. Dropping onto a folder in the other pane does not put them inside it: open that folder first. Dragging one of several selected items takes them all. <kbd>Esc</kbd>, or letting go outside the other pane, starts nothing.
- Files dragged in from Finder are uploaded to the folder the server pane shows. Dragging out of Elti into Finder is not there yet.
- The **Transfers** list shows each copy with its progress, size and speed. Several transfers wait their turn; **Clear Finished** tidies the list.

Only the stopped count is red in the transfer summary.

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

### The menu of a file

A right click on a file or folder opens a menu with what the toolbar and the buttons under the panes do. On the server: **Open** (a folder), **Open in Editor** and **Compare…** (a file), **Download**, **Rename…**, **Permissions…**, **Copy Path**, **New Folder…**, **Refresh** and **Delete…**. On this computer: **Open**, **Upload**, **Copy Path** and **Refresh**. A right click on an item outside the selection selects it alone; on one of several selected items the menu is of them all (**Download 3 Items**, **Copy 3 Paths**, one path to a line). On the empty part of a list the menu is of the folder itself. <kbd>⇧</kbd> <kbd>F10</kbd> opens the menu from the keyboard.

## Editing a remote file

On desktop, select a regular file in the server pane and choose **Open in Editor** in the title bar. Elti downloads a private working copy and uploads it after each save. **File Tools** lets you choose the system’s default app for text files, VS Code, Zed, Sublime Text or a custom command. The watcher follows the working copy even if you browse to another folder.

The status bar names the files Elti is watching. Click it to see which uploads are paused, choose **Try Again** to reconnect and retry, or **Stop Watching**. Stopping a watch or closing the Files tab removes its temporary files. Elti asks before closing a tab with pending edits. On Windows, close the file in the editor first so Windows can remove the working copy.

If the remote file changes between saves, Elti pauses the upload and shows both copies. **Replace** sends your edit to the original path. **Keep Both** saves it under a numbered name and sends future saves to that name. **Use Host Copy** loads the server version into the working copy and discards the local changes. **Cancel** leaves the upload paused. Click the watched files in the status bar to reopen the question.

Elti replaces the original with a complete file in one rename. This requires write access to the parent folder and a server that supports atomic replacement. Elti keeps the owner, group and standard permissions where the server reports them. Replacing the file can break hard links and drop ACLs or extended attributes.

![Edit conflict with the working copy and the copy on the host.](../../../assets/screens/en/fileEditConflict.webp)

## Comparing files

Select a file in the server pane and choose **Compare**. Pick a local file, or choose **Another host** and enter the absolute path on that host. If a local file is already selected in Files, Elti fills it in for you.

**File Tools** lets you choose the built-in side-by-side view, VS Code or a custom diff command. The built-in view shows line numbers, additions and removals. It reads UTF-8 files up to 512 KiB. Editing and external comparison work with regular files up to 8 MiB each. External tools get temporary copies, which Elti removes when the Files tab closes.

![Side-by-side comparison of two Nginx configuration files.](../../../assets/screens/en/fileCompare.webp)

For a custom tool, enter the executable and its arguments. Use double quotes around a path with spaces. Put `{file}` in its own argument for the editor, or `{left}` and `{right}` for the diff tool. If you leave them out, Elti appends the corresponding paths. The executable runs directly with those arguments.
