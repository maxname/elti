# Windows: the checklist for a real desktop

What CI cannot see on Windows, to go through by hand on a real Windows desktop before a release, and after a change to the window's frame (`src-tauri/src/window_chrome.rs`, the title bar in `src/components/chrome.tsx`), the system tray (`src-tauri/src/tray.rs`, `tray_glyph.rs`) or local shells.

What CI already does, so there is no need to repeat it:

- The **Windows** job of `ci.yml` builds the app and runs the Rust tests on `windows-latest`.
- The **Smoke test (Windows x64)** step of `release.yml` (`scripts/release/windows-smoke.ps1`) installs the x64 NSIS build silently, starts Elti and finds its main window through UI Automation. It sorts the Hosts table by its **Name** header (pressed through UI Automation, clicked, then Enter and Space) and reads the order back from the header's `aria-sort`. It then opens a local PowerShell from the + in the tab bar (pressing the + and the menu item through UI Automation, as Narrator and Voice Access press), types a command into the terminal and checks that it ran, and quits through the close button and **Quit Elti**, checking that the shell went with it. It runs with Keep running off and never looks at pixels, so everything below is still to check.

## Before you start

- **Machines.** Windows 11 (23H2 or later), x64. Repeat the items marked *Win10* on Windows 10 22H2. If you can, do one pass on Windows 11 on Arm with the arm64 installer.
- **Build.** The installer of the build under test: the `Elti_<version>_x64-setup.exe` artifact of the Release workflow, or a release from elti.sh/download.
- **Displays.** One display at 100 % scale and, if possible, a second one at 150 % or more (Settings › System › Display › Scale).
- **For the tunnel items.** An SSH host you can reach.
- **Taskbar colour.** Windows mode changes the taskbar's colour, apart from the apps' (Settings › Personalization › Colors › Choose your mode › Custom).
- **Reporting.** Copy this list into the release pull request or an issue. Tick what passes, and give every failure a screenshot, the Windows build (`winver`) and the scale.

## 1. Install and first start

- [ ] The installer runs. An unsigned build is stopped by SmartScreen: **More info › Run anyway** gets past it.
- [ ] Elti is in the Start menu, with its icon, and starts from there. No console window flashes up.
- [ ] The first start opens on Hosts, with no error about the vault. The vault's key is in Windows Credential Manager (Control Panel › Credential Manager › Windows Credentials: `vault-master-key`, for `dev.sshterm.app`).
- [ ] Settings › Apps › Installed apps lists Elti. Uninstalling removes it from the Start menu. A new install afterwards finds the old vault and settings, unless **Delete the application data** was ticked in the uninstaller.

## 2. The frame

The main window has no system frame: the title bar draws Minimize, Maximize (Restore Down when maximized) and Close itself (docs/ui-rules.md, Windows).

- [ ] The title bar is 40 px high, with the title on the left and the three buttons on the right, each 46 × 40 as the system draws them. Hovering a button shades it; Close turns red. In a window that is not in front, the buttons and the title are dimmer.
- [ ] Dragging the title bar moves the window; double-clicking it maximizes and restores it. Dragging a maximized window down restores it under the pointer.
- [ ] Every edge and corner resizes, the top edge included. The window gets no smaller than 760 × 480.
- [ ] Windows 11: the corners are rounded (8 px) and the window has the system's shadow. *Win10:* square corners, with a shadow.
- [ ] Maximized, the window fills the screen down to the taskbar: nothing hangs off the edges and no strip of desktop shows. With the taskbar set to hide itself, it still comes up at the bottom edge.
- [ ] Moving the window to a display with another scale makes it redraw sharp at the new scale. The title bar and the buttons keep their size in points.
- [ ] Switching Windows between dark and light (apps' mode) while Elti runs turns Elti with it when Appearance is Match System.
- [ ] `Win+↑` maximizes, `Win+↓` restores and minimizes, `Alt+F4` closes the window as the close button does.

## 3. Snap Layouts (Windows 11)

- [ ] Rest the pointer on Maximize: after about half a second the Snap Layouts flyout opens under it. Picking a zone puts the window there.
- [ ] With "Show snap layouts when I hover over a window's maximize button" off (Settings › System › Multitasking › Snap windows), no flyout opens.
- [ ] No flyout opens for Elti while another window is in front of it.
- [ ] Dragging the window to a side or a corner of the screen snaps it, and Snap Assist offers the other windows. Snapped windows can share the screen: drag the divider between Elti and the other window.
- [ ] `Win+←` and `Win+→` snap Elti to half the screen.
- [ ] *Win10:* no flyout, and nothing breaks on hover. Snapping by dragging and `Win+←/→` works.

## 4. The system menu

- [ ] A right click on an empty part of the title bar opens the menu at the pointer: Restore, Move, Size, Minimize, Maximize, Close, in the language of Windows, with Close in bold.
- [ ] A right click on a window button, a tab or the search field does not open it.
- [ ] `Alt+Space` opens it under the left edge of the title bar, once. `Esc` closes it, and the next `Alt+Space` opens it again.
- [ ] With a terminal focused, `Alt+Space` opens the menu and nothing is typed into the shell.
- [ ] In a normal window, Restore is grey and the rest work. In a maximized one, Move, Size and Maximize are grey and Restore works.
- [ ] Move: the arrow keys move the window, `Enter` leaves it there. Size: the arrow keys resize it.
- [ ] Close in the menu does what the close button does (with sessions open: the question, or hiding in the tray when Keep running is on).
- [ ] A click anywhere else closes the menu.

## 5. The Settings window

- [ ] `Ctrl+,` opens Settings, with the same title bar as the main window: the section's name on the left and only Close on the right.
- [ ] The title follows the section chosen (General, Terminal, Connections, Vault).
- [ ] The window cannot be resized, maximized or snapped. Double-clicking the title bar does nothing.
- [ ] Its system menu (right click on the title bar, `Alt+Space`) has only Move and Close working.
- [ ] `Ctrl+W` and Close close it.

## 6. The system tray

- [ ] The Elti icon is in the system tray, or in its overflow (the ^ beside it). Its tooltip says Elti, and how many tunnels run when some do.
- [ ] On a dark taskbar the glyph is white; on a light taskbar it is black. It is sharp at 100 %, 125 %, 150 % and 200 %.
- [ ] Switching the taskbar between dark and light while Elti runs redraws the glyph within a couple of seconds. Changing only the accent colour or the apps' mode leaves it as it is.
- [ ] A left click brings the main window back from hidden or minimized, and to the front.
- [ ] A right click opens the menu, the same as the Mac's menu bar item: the number of tunnels running, each rule with a check mark (a click starts or stops it), the open sessions, **Connect To** with the hosts, **Open Elti**, **Port Forwarding…** and **Quit Elti**. It is in Elti's language, and changes when the language does.
- [ ] Settings › General › System tray off removes the icon; on brings it back. Turning it off while the window is hidden brings the window back.
- [ ] With **Keep the tunnels running after the window is closed** on: start a tunnel, close the window. Elti only hides, the tunnel keeps working, and the icon brings the window back.
- [ ] With the tray icon off, Keep running is unavailable, with the note that it needs the icon. Closing the window quits Elti.
- [ ] **Quit Elti** in the tray menu, with a session open, asks in the main window first.
- [ ] Restarting Explorer (Task Manager › Windows Explorer › Restart) brings the icon back.

## 7. One Elti at a time

- [ ] With Elti running and its window hidden in the tray, starting Elti again from the Start menu brings the window back. Task Manager shows one Elti, not two.
- [ ] The same with the window minimized.

## 8. Local shells

- [ ] The + in the tab bar lists the shells on this PC: PowerShell 7 (if installed), Windows PowerShell, Command Prompt, each WSL distribution, Git Bash (if installed). Each one opens in a tab and takes typing.
- [ ] `Ctrl+Shift+T` opens the default shell (the newest PowerShell 7, else Windows PowerShell).
- [ ] Copy and paste work, colours and the cursor look right, and resizing the window reflows the text (`Get-ChildItem` and a long line).
- [ ] `exit` closes the shell's tab.
- [ ] Typing Russian and Chinese (Microsoft Pinyin) works, the candidate window included.
- [ ] With Narrator on (`Win+Ctrl+Enter`), the + in the tab bar and the shells in its menu are read out, and activating a shell (`Caps Lock+Enter`) opens it. With Voice Access, saying a shell's name opens it.

## 9. Words

- [ ] English says "this PC" where a Mac says "this Mac": in a tab of a local shell, Files, Port Forwarding, Settings › Vault, the lock screen. Russian says "этот компьютер" and Chinese "此电脑" or "这台电脑".
- [ ] A local forward on a port that is taken says it is in use "on this PC", with what to do about it.

## 10. Leaving

- [ ] Signing out or restarting Windows with Elti running and sessions open is not held up by Elti.
- [ ] Installing a newer build over an installed one (Settings › General › Updates, or the installer) keeps the vault and settings, and Elti starts again.
