---
title: "Installation and first launch"
description: "Install Elti on macOS, Windows, Linux, iOS or Android, and import existing hosts on desktop."
---

## Download

The [download page](/download/) has the latest public installers, with its checksums and system requirements; every release is also on [GitHub](https://github.com/maxname/elti/releases).

| System | File | Requirements |
| --- | --- | --- |
| macOS | `Elti_<version>_universal.dmg`: open it and drag Elti to Applications | macOS 11 or later, Apple silicon or Intel |
| Windows | `Elti_<version>_x64-setup.exe` (or `_arm64-setup.exe`, or the `.msi`) | Windows 10 or 11 (x64), or Windows 11 on Arm (Arm64), with WebView2 |
| Linux | `.AppImage`, `.deb` or `.rpm`, x64 | glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 36), a Secret Service |
| Android | `Elti_<version>_android.apk`: open it on the phone and allow the install | Android 8.0 or later |
| iOS / iPadOS | [Build from source](/docs/mobile/) | iOS 16 or iPadOS 16 or later, Mac with Xcode |

From 0.2.0 the macOS app is signed with an Apple Developer ID and notarized, so it opens like any other app. Until the Windows builds are signed, Windows may ask before the first start: **More info › Run anyway** in the SmartScreen window. The download page says whether the current release needs this.

Desktop builds can check for updates and install them with your approval. Install newer Android APKs over the current version.

### Homebrew on macOS

Install from the [Elti tap](https://github.com/maxname/homebrew-elti) on Intel or Apple silicon:

```sh
brew install --cask maxname/elti/elti
```

### Linux

- The AppImage works on compatible Linux systems. Run `chmod +x Elti_*.AppImage`, then start it. It updates itself in place. It includes WebKitGTK 4.1 and needs FUSE to mount. See [FUSE setup](https://docs.appimage.org/user-guide/troubleshooting/fuse.html). The `.deb` and `.rpm` depend on the system’s WebKitGTK 4.1.
- The `.deb` (`sudo apt install ./Elti_*_amd64.deb`) and `.rpm` (`sudo dnf install ./Elti-*.x86_64.rpm`) also put the `elti` command in `/usr/bin`.
- Elti keeps the vault's key in the Secret Service, which GNOME (GNOME Keyring) and KDE (KWallet) provide. On a desktop without one, install `gnome-keyring`; without it Elti says that no Secret Service answered and does not open the vault.
- On a desktop with AppIndicator or StatusNotifierItem support, Elti shows a tray menu, and closing the main window can keep the tunnels running (see [Settings](/docs/settings/#general)). Without a tray host, closing the main window quits Elti, and its sessions and tunnels stop.

## Build from source

You need:

- Rust 1.94 or newer.
- Node.js with pnpm.
- On a Mac, the Xcode command line tools (`xcode-select --install`). On Linux, WebKitGTK and the other libraries Tauri builds against; on Debian and Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev libdbus-1-dev`. On Windows, the Visual Studio C++ build tools.

```bash
git clone https://github.com/maxname/elti.git
cd elti
pnpm install
pnpm tauri build    # Elti.app and a disk image
```

Tauri puts `Elti.app` and the disk image (on Linux the AppImage, `.deb` and `.rpm`; on Windows the installers) under `target/release/bundle/`. The build makes the `elti` command first and places it inside the app.

To work on Elti itself, run it with live reload instead:

```bash
pnpm tauri dev
```

:::note
A development build (`pnpm tauri dev`) keeps a separate vault, with its key in a file beside it, and never touches the Keychain or the vault of an installed Elti.
:::

## First launch

On first launch Elti creates its vault, an encrypted file for your hosts, keys and secrets, and keeps the key to it in the macOS Keychain (on Windows in the Credential Manager, on Linux in the Secret Service). See [Vault](/docs/vault/).

The Hosts list starts empty. If Elti finds hosts in `~/.ssh/config`, it says how many and offers to import them; otherwise add a host with **New Host**.

## Desktop import from ~/.ssh/config

**Import from ~/.ssh/config** (on the empty Hosts list, in the Hosts toolbar, or in the command palette) reads the file and lists every entry it found. The ones you tick are copied into the vault; the file itself is not changed.

- Elti understands `Host`, `HostName`, `User`, `Port`, `IdentityFile` and `ProxyJump`, including defaults from wildcard sections such as `Host *`. `Match` blocks and `Include` are skipped.
- Some entries are marked and left unticked: **Looks like a Git remote** (for example `github.com`), **In the vault already**, and **A pattern, not a single host**.
- **Copy the keys these hosts use into the vault** imports the files named by `IdentityFile` along with the hosts.
- **Add to group** puts the imported hosts in a group, a new one called “Imported” by default.
- A `ProxyJump` that names another host in the vault becomes that host's jump host. One that is not a single host there is noted and left unset.

The host keys you already trust can be brought over too, from `~/.ssh/known_hosts`: see [Keys and known hosts](/docs/keys/#import-from-sshknown_hosts).

## Next

- [Hosts and groups](/docs/hosts/): what a host holds and how Elti signs in.
- [Terminal](/docs/terminal/): tabs and panes.
- [The elti command and MCP](/docs/cli/): for scripts and AI agents.
