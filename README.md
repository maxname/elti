<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="Elti icon">
</p>

# Elti

Open-source SSH client for macOS, Windows, Linux, iOS and Android: hosts, tabs and split panes, SFTP, port forwarding, local shells and Docker, with every secret in an encrypted vault. The core is written in Rust and knows nothing about the UI; the window is Tauri 2 with React and xterm.js.

[Русский](README.ru.md) · [简体中文](README.zh-Hans.md)

**Download:** [elti.sh/download](https://elti.sh/download) has the latest public builds (also on [GitHub Releases](https://github.com/maxname/elti/releases)): a universal `.dmg` for Macs with Apple silicon and Intel (macOS 11 or later), installers for Windows 10 and 11 (x64), or Windows 11 on Arm (Arm64), an AppImage, `.deb` and `.rpm` for Linux x64 (glibc 2.35 or later: Ubuntu 22.04, Debian 12, Fedora 36), and a signed APK for Android 8.0 or later. Desktop builds check for updates when enabled and install them with your approval (Settings › General › Updates). The iPhone and iPad app requires iOS or iPadOS 16 or later. See the [mobile guide](https://elti.sh/docs/mobile/) to build it with Xcode.

On Linux the vault's key goes to the Secret Service (GNOME Keyring or KWallet), so one of them has to be running. Linux has no tray icon yet: closing the main window quits Elti, and its sessions and tunnels stop.

## What it does

- **Hosts.** Label, address, user, port, group, tags and a colour. A host can be reached through another host (ProxyJump, chains included). On desktop, existing hosts and keys can be imported from `~/.ssh/config`.
- **Terminal.** SSH sessions and local shells in desktop tabs and split panes. On a phone, several shells on one host switch by tabs, and its files open over SFTP. A lost connection is shown as lost and can be reconnected in place.
- **Environments.** Local shell profiles and Docker or Podman on your computer and saved SSH hosts. Android provides its system shell. On iOS you can open shells in containers on your hosts.
- **Files.** Two desktop panes, this computer and the server, with uploads and downloads over SFTP and a list of transfers.
- **Port forwarding.** Local, remote and dynamic (SOCKS5) rules that are saved per host and started and stopped by hand.
- **Snippets.** Saved commands that are typed into the shell of the open session.
- **Keys.** Ed25519 and RSA 4096 keys can be generated in the app; existing private keys can be imported. The public key is one click away.
- **Known hosts.** A new server's key is shown for you to accept before signing in, and a changed key stops the connection until you decide.

Signing in follows the order OpenSSH users expect: the key saved for the host, the saved password, the SSH agent on desktop, then whatever the server asks for (one-time codes and the like).

![Elti on macOS with an SSH tab split into three panes](site/src/assets/screens/en/split.webp)

## How secrets are kept

Hosts, passwords and private keys live in one vault file sealed with XChaCha20-Poly1305. The key is protected separately by the macOS or iOS Keychain, Windows Credential Manager, Linux Secret Service, or Android Keystore. Desktop development builds use a separate vault with a key file beside it.

In **Settings › Vault** you can lock it by hand or after inactivity. macOS can also lock it on sleep or screen lock, and the mobile app can lock it when you leave Elti. Unlock it with Touch ID or your macOS account password, with biometrics or the device screen lock on mobile, or with a vault password on Windows and Linux. A desktop lock also blocks the CLI and its MCP server. See [Security](https://elti.sh/docs/security/) for the storage details.

**Export…** writes the whole vault, secrets included, to one file encrypted with a password you choose (Argon2id, then XChaCha20-Poly1305 over a versioned header); **Import…** adds what such a file holds and removes nothing.

## For scripts and AI agents

The desktop app ships with a command-line tool, `elti`, for the hosts you choose to share. Sharing is off for every host until you turn on **Share this host with agents** in its editor. `elti` opens the vault read-only, never prints a password or a key, declines anything that would need a person to decide, and keeps a journal of what was run. While the vault is locked in Elti, every command and MCP tool says so and does nothing.

```text
elti hosts [--json]                         list the shared hosts
elti exec <host> [--timeout <s>] <command>  run a command, pass its output and exit code through
elti log [-n <count>]                       show what was done through elti
elti mcp                                    serve the Model Context Protocol on stdin and stdout
```

**Elti → Install Command-Line Tool…** (macOS) links the command into `~/.local/bin`. On Linux the `.deb` and `.rpm` put it in `/usr/bin`.

As an MCP server it offers `list_hosts`, `run_command`, `list_directory`, `read_file`, `write_file`, `list_port_forwards`, `start_port_forward` and `stop_port_forward`. A client is pointed at it like this:

```json
{
  "mcpServers": {
    "elti": { "command": "elti", "args": ["mcp"] }
  }
}
```

Clients that are not started from a shell may need the full path, `~/.local/bin/elti`, spelled out.

## Building

You need Rust 1.94 or newer, Node.js with pnpm, and the system's build tools: the Xcode command line tools on a Mac; on Linux WebKitGTK and the libraries Tauri builds against (Debian and Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev libdbus-1-dev`); on Windows the Visual Studio C++ build tools.

```bash
pnpm install
pnpm tauri dev      # run the app with live reload
pnpm tauri build    # build the desktop packages for this system
```

Both commands build the `elti` command first and place it inside the app.

Elti's account and paid service (**Settings › Account**: sign-in, the license and the customer portal) are left out of a build until the service is live. To work on them, build with `ELTI_ACCOUNT=1`, for example `ELTI_ACCOUNT=1 pnpm tauri dev`. Release builds never set it, and both CI and `release.yml` check that the interface they built has no account in it (`scripts/release/no-account.mjs`).

## Tests

```bash
cargo test -p sshterm-core -p elti-cli
pnpm typecheck
pnpm test           # frontend unit tests (Vitest, jsdom)
```

The Rust tests include end-to-end runs against a real OpenSSH server: each test starts its own `sshd` on a loopback port with throwaway keys and removes it afterwards. They use a vault in a temporary directory, never yours. Where no `sshd` is installed these tests are skipped, and say so in the test output; with `ELTI_REQUIRE_SSHD=1`, as in CI, they fail instead. This applies to both `crates/sshterm-core/tests/live_sshd.rs` and `crates/elti-cli/tests/cli.rs`. The tests that sign in with a password or through PAM (`crates/sshterm-core/tests/live_sshd/password.rs`) need `sshd` to run as root, which they do with `sudo -n`, and an account made for them: set `ELTI_TEST_PASSWORD_USER` and `ELTI_TEST_PASSWORD` to it (CI makes one for each run). Without those they are skipped, or fail with `ELTI_REQUIRE_PASSWORD_SSHD=1`.

Frontend tests sit next to the code they test (`src/**/*.test.ts[x]`) and run in jsdom, not in the app's web view, so anything that calls into Rust has to be mocked.

CI (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`: typecheck, tests and build of the frontend; `cargo fmt`, `cargo clippy -D warnings` and `cargo test --workspace` on Linux; `cargo clippy` on macOS, where the menu bar and tray code compiles; and the tests and build of the site. The Docs check (`.github/workflows/docs.yml`) says on each pull request whether the site should change with it; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Releases

`.github/workflows/release.yml` makes a release from a tag. Prepare the version bump on a branch and open a pull request to `main`.

```bash
git switch -c release/v0.2.0 origin/main
pnpm release:version 0.2.0   # package.json, tauri.conf.json, Cargo.toml and Cargo.lock
# and what changed, under "## 0.2.0" in CHANGELOG.md
git commit -am "Elti 0.2.0"
git push -u origin release/v0.2.0
```

After the pull request merges, replace `MERGED_COMMIT_SHA` with the commit shown on the merged pull request and push the tag.

```bash
git fetch origin main
git tag v0.2.0 MERGED_COMMIT_SHA
git push origin refs/tags/v0.2.0
```

The workflow checks that the tag is the version in all four files and that `CHANGELOG.md` says what changed in it, opens a draft release with that section at the top, builds the universal macOS app, Windows x64 and arm64, Linux x64 (on Ubuntu 22.04, for glibc 2.35) and a signed Android APK, puts `SHA256SUMS` and the updater's `latest.json` beside the files, publishes the release and calls the site's deploy hook, so that elti.sh/download shows it. Run by hand (**Actions › Release › Run workflow**), or on a pull request that changes the release scripts, it builds the same files as workflow artifacts and publishes nothing.

Repository secrets it uses, each optional: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (updates are signed with it; the public key is in `tauri.conf.json`); `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_TEAM_ID`, `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_PRIVATE_KEY` (Developer ID signing and notarization); `WINDOWS_CERTIFICATE` and `WINDOWS_CERTIFICATE_PASSWORD`; `CF_PAGES_DEPLOY_HOOK`. Without the Apple or Windows ones the builds are unsigned, and the release notes and the download page say how to open them. The Android release key is required: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. The iPhone and iPad build is a separate workflow, `testflight.yml`, which uploads to TestFlight on each tag with the same App Store Connect API key and `APPLE_TEAM_ID`; [docs/app-store.md](docs/app-store.md) says what has to be set up first and how a version reaches the App Store.

## Layout

| Path | What is there |
| --- | --- |
| `crates/sshterm-core` | The core: vault, SSH sessions, SFTP, port forwarding, local terminal, `~/.ssh/config` import |
| `crates/elti-cli` | The `elti` command and its MCP server |
| `src-tauri` | The app shell: Tauri commands, menu, prompts, icons |
| `src` | The interface: React, Tailwind, xterm.js |
| `docs/ui-rules.md` | The interface rulebook: surfaces, colour, type, controls, motion (in Russian) |
| `site` | elti.sh: the landing page and the documentation, in English, Russian and Simplified Chinese (see [CONTRIBUTING.md](CONTRIBUTING.md#the-site)) |
| `docs/i18n-glossary.md` | The app's terms in English, Russian and Simplified Chinese |
| `docs/windows-checklist.md` | What to check by hand on a real Windows desktop before a release: the frame, Snap Layouts, the system menu, the tray |

Some internal names still say `sshterm`, the working name: the two crates and the bundle identifier `dev.sshterm.app`. They are kept so that existing vaults stay where the app looks for them.

## Licence

MIT, see [LICENSE](LICENSE).
