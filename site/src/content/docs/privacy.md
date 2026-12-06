---
title: "Privacy policy"
description: "Elti collects no data about you. What stays on your device, and what leaves it only when you turn sync or the terminal assistant on."
---

_Last updated: 6 December 2026. This policy covers the Elti apps for iPhone, iPad, Android, macOS, Windows and Linux, and this website._

## In short

Elti does not collect, sell or share data about you. It has no analytics, no crash reporting, no advertising and no tracking, and it contains no third-party SDKs that do any of these. The apps for iPhone and iPad have no account and no sign-in. We, the people who make Elti, receive nothing from the app: not your hosts, passwords, keys or commands, and not how you use it.

Elti is open source (MIT). Everything below can be checked in its code at [github.com/maxname/elti](https://github.com/maxname/elti).

## What stays on your device

Elti keeps what you add on the device you add it on:

- **The vault**: hosts and groups, passwords, private keys and their passphrases, snippets, port forwarding rules and known host keys. It is one file encrypted with XChaCha20-Poly1305. Its key is kept in the system's key store: the iOS Keychain (this device only), the Android Keystore, the macOS Keychain, Windows Credential Manager or the Secret Service on Linux. On iPhone, iPad and Android, the vault is kept out of iCloud, Google and computer backups.
- **Settings**, such as the language and the look of the terminal. Nothing secret.
- **The command journal and recordings** of a session, where you turn them on for a host: kept as files on the device, never sent anywhere.

Deleting the app deletes all of this. An export (**Settings › Vault › Export**) is a file encrypted with a password you choose, saved where you choose.

## What leaves your device, and when

Elti connects only where you tell it to:

- **Your servers.** Elti connects to the SSH, SFTP, Telnet or serial hosts you add, with the user name, password or key you give it. A password goes to that server inside the encrypted connection and nowhere else; a passphrase never leaves the device.
- **Sync, only when you turn it on.** Sync is off until you turn it on in **Settings › Sync**. It writes to storage you choose: a folder in iCloud Drive, Dropbox, OneDrive or Google Drive, a folder on a WebDAV server, an S3 bucket, or a branch of a Git repository on one of your hosts. The address and sign-in for that storage are kept in the vault. Everything written there is encrypted on your device with a key the storage never gets, so the storage provider holds only ciphertext: it can see how many files there are, their sizes and when they change. That provider's own privacy policy applies to your account with it. See [Sync › Threat model](/docs/sync/#threat-model).
- **The terminal assistant, only when you use it.** The assistant is off until you set up a provider in **Settings › Terminal › Assistant Settings**, and nothing is sent until you approve a request. Elti first shows you the exact text of the request, with vault fields and terminal history left out and known secrets redacted, and you can edit it. An approved request goes to the provider you chose, with your own API key: Anthropic (`api.anthropic.com`), OpenAI (`api.openai.com`) or a local model server on your device. That provider's terms decide what it keeps. See [Terminal Assistant](/docs/terminal/#terminal-assistant).
- **Links you open.** A link in the terminal opens in your browser only when you tap or click it.

On a computer, Elti also asks GitHub whether a newer version is out (`github.com/maxname/elti/releases`), and it calls a cloud provider's API with your token only when you import hosts from that provider. The apps for iPhone and iPad do neither: the App Store updates them.

## Children

Elti is a tool for working with servers and is not directed at children. It collects no data from anyone, children included.

## This website

elti.sh is a set of static pages served by Cloudflare Pages. It sets no cookies and has no analytics. Cloudflare processes requests to deliver the pages, as described in [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

## Changes

If this policy changes, the new version is published on this page with a new date, and every change is visible in the site's [history on GitHub](https://github.com/maxname/elti/commits/main/site/src/content/docs/privacy.md).

## Contact

Questions about privacy: open an issue at [github.com/maxname/elti/issues](https://github.com/maxname/elti/issues).
