---
title: "iPhone, iPad and Android"
description: "What Elti does on a phone today, what it does not, how it keeps sessions in the background, and how to build it."
---

Elti for iOS and Android is built from the same code as the desktop app: the same vault, the same SSH, the same hosts, keys and snippets. It is at an early stage. There is no App Store or Google Play release yet, and the screens made for a phone are still being drawn: for now the sections show the desktop's views in a phone's frame.

## What there is

- **Hosts, sessions and snippets.** Add hosts, connect, run snippets. A session takes the whole screen; **Back** returns to the sections and leaves it open, and the button at the top right goes back to it.
- **The sections** are in a bar at the bottom: **Hosts**, **Environments**, **Snippets** and **Settings**.
- **Keys, known hosts and port forwarding**, as on the desktop; for now they are under **Settings**. A local forward listens on the phone itself, for other apps on it.
- **A shell on the phone, on Android only:** the system's `/system/bin/sh`, which runs as Elti, without root, inside Elti's own folder. iOS has no shell an app may run; there, Environments lists the containers on your saved hosts, as Android does after its shell ([Containers on your hosts](/docs/environments/#containers-on-your-hosts)).
- **The vault**, encrypted as everywhere, with its key kept by the phone (below), and locked and unlocked with Face ID, Touch ID, a fingerprint or the phone's passcode.

## What there is not

- **The `elti` command line and its MCP server.** A phone has no terminal of its own to run them in, so they are not built for it.
- **Import from `~/.ssh/config` and `known_hosts`.** A phone has neither file. To bring hosts over, export the vault on the desktop and import it on the phone (**Settings › Vault**).
- **An SSH agent.** Keys come from the vault only.
- **The menu bar item, the system tray, and a separate Settings window.** Settings is a section.
- **Screens made for a phone.** They come next: a host list and a terminal with the keys a shell needs on a touch keyboard.

## Leaving Elti

**On Android** Elti keeps sessions and tunnels open while it is out of sight. As long as any are open, a notification says so (*Elti is keeping connections open*, with how many), and Android lets them be. Elti asks once, when the first one opens, whether it may show notifications; without them the connections are kept all the same. The notification goes when the last session closes and the last tunnel stops.

**On iOS** an app is suspended soon after it leaves the screen, and nothing keeps an SSH connection open for it meanwhile. Elti does not pretend otherwise: a session may be gone when you come back, and tunnels do not answer while Elti is away. When Elti is on the screen again, every session whose connection was dropped reconnects at once, as after any lost connection, and says so in its terminal.

## The vault on a phone

- **iOS:** the vault's key is in the Keychain, readable only while the phone is unlocked and never copied to another device (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
- **Android:** the vault's key is sealed with a key that the Android Keystore makes and never hands out, in the phone's secure hardware where it has one.
- On both, the vault is kept out of iCloud, Google and computer backups: restored on another phone it could not be opened without this phone's key. To move it, export it (**Settings › Vault**) and import the file on the other device.

**Locking.** In **Settings › Vault**, **Lock the vault: When the computer sleeps** means, on a phone, *when Elti leaves the screen*: for the home screen, another app, or the screen turning off. **After … without use** and **Lock Now** work as on the desktop, and **Keep open sessions and tunnels running** decides whether locking closes them. **Unlock it: With Touch ID** offers Face ID, Touch ID or a fingerprint first, with the phone's passcode a tap away in the same prompt. Turned off, or with no face or finger set up, Elti asks for the passcode alone (on Android, the screen lock's PIN, pattern or password).

## Building it

You need what the desktop build needs (Rust, Node.js with pnpm), and:

- **Android:** the Android SDK and NDK, and Java 17. Then `pnpm tauri android build --apk` makes an APK, and `pnpm tauri android dev` runs Elti on a connected phone or an emulator.
- **iOS:** a Mac with Xcode. `pnpm tauri ios dev` runs Elti in the simulator; a phone needs your Apple Developer team, set in Xcode.

Every pull request builds both: a debug APK, which starts on an emulator, and a build for the iOS simulator.
