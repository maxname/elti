# Elti in the App Store (iPhone and iPad)

How Elti for iPhone and iPad gets from this repository to TestFlight and the App Store: what the workflows do, and what the owner clicks in App Store Connect. `docs/mobile-release.md` covers the Android APK. The macOS app is not in the Mac App Store ([below](#macos-is-not-in-the-mac-app-store)).

| What | Where | When |
| --- | --- | --- |
| The signed App Store build, uploaded to TestFlight with "What to Test" | `.github/workflows/testflight.yml` | every release tag `v*`, and by hand from `main` |
| The listing: texts, categories, age rating, screenshots | `.github/workflows/app-store-metadata.yml` (fastlane deliver) | by hand only |
| The listing's texts | `fastlane/metadata/<locale>/*.txt` (en-US, ru, zh-Hans) | edited in pull requests |
| The screenshots | `fastlane/screenshots/<locale>/`, made by `pnpm --dir site appstore-screens` | shot again when the phone screens change |
| The icon | `src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset`, made by `node src-tauri/icon-src/ios-appicon.mjs` | when `src-tauri/icon-src/ios.png` changes |
| Export compliance, permission sentences | `src-tauri/Info.ios.plist`, `src-tauri/gen/apple/sshterm-app_iOS/InfoPlist.xcstrings` | |
| The privacy manifest | `src-tauri/gen/apple/sshterm-app_iOS/PrivacyInfo.xcprivacy`, a resource in `project.pbxproj` | when the binary starts calling another required-reason API |
| The privacy policy | `site/src/content/docs/privacy.md` (and `ru/`, `zh/`): https://elti.sh/privacy/ | |
| Checks of all of the above | `scripts/release/ios-check.mjs`, its tests in `scripts/release/ios-check.test.mjs` | CI (Frontend, iOS), TestFlight, App Store listing |

Submitting a version for review stays a click in App Store Connect: nothing here submits on its own.

## One-time setup

### 1. Agreements

Elti is free and sells nothing in the app, so the **Free Apps Agreement** is all it needs. It comes with the Apple Developer Program License Agreement: the Account Holder accepts the latest version in App Store Connect › **Business** (formerly *Agreements, Tax, and Banking*) when a banner asks. The **Paid Apps Agreement**, tax forms and bank account are only for paid apps and in-app purchases; leave them alone.

### 2. The App Store Connect API key

One team key signs the build in the cloud, uploads it, sets "What to Test" and sends the listing. It is the same key `release.yml` notarizes the macOS build with.

1. App Store Connect › **Users and Access** › **Integrations** › **App Store Connect API** › **Team Keys** › **+** (the Account Holder may have to request access first).
2. Name it, for example "Elti CI", and give it the **Admin** role. Admin is what lets Xcode create and use the cloud-managed *Apple Distribution* certificate (`-allowProvisioningUpdates` with the key); App Manager can upload but cannot sign this way.
3. **Download** the `.p8` file. Apple lets you download it once.
4. In GitHub, repository **Settings › Secrets and variables › Actions**, add:

   | Secret | Value |
   | --- | --- |
   | `APPLE_API_KEY` | the key's **Key ID** |
   | `APPLE_API_ISSUER` | the **Issuer ID** at the top of the Team Keys page |
   | `APPLE_API_PRIVATE_KEY` | the whole text of the `.p8` file, `-----BEGIN PRIVATE KEY-----` lines included |
   | `APPLE_TEAM_ID` | the Team ID (developer.apple.com › Account › **Membership details**) |

   `APPLE_CERTIFICATE` and `APPLE_CERTIFICATE_PASSWORD` are the macOS Developer ID certificate (`release.yml`); the iOS build does not use them.

No certificate, provisioning profile or device has to be made by hand, and nothing in the secrets expires except the key itself if it is revoked. The secrets `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION` and the variable `IOS_RELEASE` of the old iOS job in `release.yml` are no longer read and can be deleted.

Without the four secrets, the TestFlight and App Store listing workflows stop at their first step with a notice naming the missing ones, and the run is green.

### 3. The app record

The app exists in App Store Connect (bundle ID `sh.elti.app`, name Elti). On its pages, set what the workflows do not:

- **Pricing and Availability**: price **Free (0)**. Availability: every country or region **except France** for now (see [Export compliance](#export-compliance)).
- **App Privacy**: the answers in [App Privacy](#app-privacy), and the privacy policy URL `https://elti.sh/privacy/` (the listing workflow also sets it per language).
- **App Information › Content Rights**: *Does your app contain, show, or access third-party content?* **No**: Elti shows what the user's own servers send.
- **App Information › Age Rating**: the listing workflow sends the answers (`fastlane/app_rating_config.json`: nothing in any category, no web browser, no user-generated content, no messaging, no ads), which come out at **4+**. Check it after the first run.
- **Business › Digital Services Act** (for the EU storefronts): declare whether the account is a trader. A non-trader individual distributing a free app can say so; a trader's address, phone and email are shown on the EU product page.
- **App Review Information** (on the version page): see [App Review](#app-review).

## Export compliance

`src-tauri/Info.ios.plist` sets `ITSAppUsesNonExemptEncryption` to **false**, so that a build does not wait in TestFlight with *Missing Compliance* until someone answers by hand. Why that is the right answer, and its one condition:

- **What Elti encrypts with.** SSH (the IETF's algorithms: AES-GCM, ChaCha20-Poly1305, Curve25519, ECDH, Ed25519, ECDSA, RSA), the vault and sync (XChaCha20-Poly1305, Argon2id for export passwords). All of them are standard, published algorithms, implemented by open-source libraries (russh, RustCrypto) compiled into the app rather than Apple's own frameworks. Nothing proprietary.
- **United States (EAR).** Elti's whole source, the cryptography included, is publicly available on GitHub under the MIT licence. Publicly available encryption source code with standard cryptography, and the object code compiled from it, is not subject to the EAR (15 CFR 734.3(b)(3), 742.15(b)); since 2021 no notification is needed for standard cryptography. It would otherwise be mass-market (5D992.c). No CCATS, no annual self-classification report.
- **Apple's table** ([Export compliance documentation for encryption](https://developer.apple.com/help/app-store-connect/reference/export-compliance-documentation-for-encryption)) asks nothing for standard algorithms outside Apple's OS **except a French encryption declaration when the app is distributed in France**. Hence France stays out of the availability until a declaration is filed.

What to answer if App Store Connect asks anyway (App Information › App Encryption Documentation, or a build's *Manage* link):

1. *What type of encryption algorithms does your app implement?* **Standard encryption algorithms instead of, or in addition to, using or accessing the encryption within Apple's operating system.**
2. *Is your app going to be available on the App Store in France?* **No.**

To offer Elti in France later: file the declaration of a cryptology means with the ANSSI (it is free), upload the receipt in App Store Connect › App Information › App Encryption Documentation, then put `ITSAppUsesNonExemptEncryption` **true** and the `ITSEncryptionExportComplianceCode` Apple gives back into `Info.ios.plist`, change `checkInfoSources` in `scripts/release/ios-check.mjs` to expect them, and add France to the availability. This is a reading of the rules for this app, not legal advice.

## App Privacy

Answer **Data Not Collected**, and **No** to tracking.

Apple counts data as collected when it leaves the device so that the developer or the developer's partners can keep it beyond answering the request at hand. The iOS build sends nothing to us or to anyone working with us. From the code (`src-tauri/src`, `crates/sshterm-core`, the phone shell in `src/views/phone`), the only connections are:

| Connection | When | Why it is not collection |
| --- | --- | --- |
| The SSH, SFTP and Telnet servers the user adds | when the user connects | the user's own servers, credentials sent only inside the encrypted connection |
| The sync storage the user picks (a cloud drive folder, a WebDAV server, an S3 bucket, a Git repository on one of their hosts) | only after the user turns sync on | end-to-end encrypted on the device with a key the storage never has; the user's own account |
| Anthropic, OpenAI, or a local model server (terminal assistant) | only after the user sets a provider and approves each request | the user's own API key and account; the request is shown in full before it is sent |

There is no account in the iOS build (`ELTI_ACCOUNT`, [below](#no-account-and-no-purchases)), no analytics, crash reporting, advertising or third-party SDK, and no updater (`tauri-plugin-updater` is a desktop dependency only). The vault is excluded from iCloud backups. https://elti.sh/privacy/ says the same to users.

The app carries the same answers in its privacy manifest, `PrivacyInfo.xcprivacy`: no tracking, no tracking domains, no collected data. The manifest also gives Apple a reason for each "required reason" API the binary calls, without which App Store Connect refuses the upload (ITMS-91053):

| API category | Called by | Reason |
| --- | --- | --- |
| File timestamp | `stat`, `fstat`, `lstat`, `fstatat`, `NSFileModificationDate` (Rust's file system calls, the file picker) | `C617.1` files in the app's own container; `3B52.1` files the user picked |
| System boot time | `mach_absolute_time` (Rust's `Instant`: timeouts, keep-alives) | `35F9.1` time between events inside the app |

When a dependency starts calling another one (user defaults, disk space, active keyboards), App Store Connect sends an ITMS-91053 email naming it after the upload: add the category and its reason to the manifest and to `REQUIRED_REASONS` in `ios-check.mjs`. `ios-check.mjs` checks the manifest in the sources and in every built app.

If a later version adds anything that sends data to a service of ours (the hosted sync, the Elti hosted assistant, an account), these answers have to be revisited before that version is submitted.

## No account and no purchases

The App Store's rules for digital subscriptions (guideline 3.1.1, 3.1.3) do not allow an iOS app to link to buying them elsewhere, and the owner keeps Pro off the iPhone and iPad entirely. So:

- The iOS build is made without `ELTI_ACCOUNT=1`: no Settings › Account, no Team, no sign-in, no customer portal, no lava.top or Paddle links (`src/lib/features.ts`, `src-tauri/build.rs`). No workflow sets it (`scripts/release/release.test.mjs` checks `testflight.yml` too).
- `scripts/release/no-account.mjs` scans the interface each iOS build put in `dist/` for the account's commands and the payment providers' hosts, as the step right after the build in `testflight.yml` and in CI's iOS job, and fails the build if it finds any.
- The listing must not mention Pro, prices or purchases: `ios-check.mjs` refuses such words in `fastlane/metadata` in all three languages.

## TestFlight

`testflight.yml` (Actions › **TestFlight**):

- **On a tag `v1.2.3`** it builds that version and uploads it, beside `release.yml`'s GitHub release.
- **By hand** (Run workflow, branch `main`): a build of `main` as it is, for testers between releases. Untick **upload** to build and check without sending. Runs from other branches build and check only.
- **On a pull request** that changes the workflow or its scripts: built and checked, never uploaded.

Each run: checks the listing and plist keys; builds with `pnpm tauri ios build --export-method app-store-connect`, signed in the cloud; checks that the built interface has no account (`no-account.mjs`); checks the built app (`ios-check.mjs --app`: export compliance, the permission sentences in three languages, the compiled iPhone and iPad icons, the version and build number, the signature); uploads with `xcrun altool --upload-package` and the API key; and sets **What to Test** (en-US) through the App Store Connect API. The IPA is also kept as a workflow artifact for 14 days.

- **Version**: `CFBundleShortVersionString` is `package.json`'s version (`node scripts/release/version.mjs` raises it with the others).
- **Build number**: `CFBundleVersion` is the TestFlight workflow's run number, so every upload has a new one, from tags and from `main` alike.
- **What to Test**: the version's section of `CHANGELOG.md` as plain text. A build from `main` uses a `## Unreleased` section when the changelog has one, else says which commit it is.

After an upload, App Store Connect processes the build for a few minutes, then **internal testers** (up to 100 members of the team, TestFlight › Internal Testing) get it at once. **External testers** (a group with a public link, up to 10 000) need the build to pass Beta App Review once per version: add the build to the group, fill in *Test Information* (feedback email, the same demo host as below).

## The App Store listing

`fastlane/metadata` holds the listing in en-US, ru and zh-Hans; `fastlane/screenshots` the pictures. Edit them in a pull request; CI checks the lengths (name and subtitle 30, keywords 100, promotional text 170, description 4000 characters), the URLs, and that no Pro, price or purchase is mentioned.

To send them: Actions › **App Store listing** › Run workflow. It runs `fastlane deliver` without a binary and without submitting, and fills in the version of App Store Connect that is being prepared, renamed to `package.json`'s version if it differs (the record was created as "1.0"). **What's New** stays off for the first version, which has none; for later versions tick *release_notes* to fill it from `CHANGELOG.md`.

| Field | Value |
| --- | --- |
| Name | Elti |
| Subtitle | SSH client and terminal · SSH-клиент и терминал · SSH 客户端与终端 |
| Primary / secondary category | Developer Tools / Utilities |
| Support URL | https://elti.sh/docs/ (and `/ru/docs/`, `/zh/docs/`) |
| Marketing URL | https://elti.sh/ |
| Privacy policy URL | https://elti.sh/privacy/ (and `/ru/privacy/`, `/zh/privacy/`) |
| Age rating | 4+ |
| Copyright | 2026 maxname |

**Screenshots.** `pnpm --dir site appstore-screens` shoots the phone shell of the real interface (the site's harness, `site/screens/main.tsx`: Tauri stubbed, demo hosts) at each size App Store Connect wants, in the three languages: Hosts, a terminal session, Files, Environments and Keys. iPhone 6.9" (1320 × 2868), 6.5" (1284 × 2778) and 6.3" (1206 × 2622), and iPad 13" (2064 × 2752), because Elti runs on iPad too (`TARGETED_DEVICE_FAMILY` 1,2). JPEG, as App Store Connect refuses an alpha channel. Run it again when the phone screens change, and commit the pictures.

## App Review

Apple's reviewers have to try SSH somewhere. **demo.elti.sh** is a demo server run for them: port 22, user `reviewer`, a home folder with `README.md`, `projects/hello-web` (a Git repository with the branches `main` and `feature/dark-mode`), `documents/notes`, `logs/app.log` and `downloads/sample.bin`, tmux and git installed, no Docker, outbound network closed, reset every night. The password is never in this repository.

On the version page, **App Review Information**:

- **Sign-in required**: on. **User name** `reviewer`, **Password**: the demo server's password (the owner has it).
- **Contact information**: the owner's name, phone and email, for Apple to reach during review.
- **Notes**: the text below.

```text
Elti is an SSH client: it connects to servers the user adds. We run a demo
server for this review:

  Address: demo.elti.sh   Port: 22   User: reviewer
  Password: the one in Sign-in Information above

1. Hosts > + (New Host). Enter the address, port and user above, choose
   password authentication, enter the password, and save.
2. Tap the host. Elti shows the server's key the first time: tap
   "Trust and Connect". The terminal opens.
3. Try a few commands: ls, cat README.md, tail logs/app.log. The row above
   the keyboard has esc, tab, ctrl, alt and the arrows (ctrl, then c, is
   Ctrl+C).
4. tmux: run "tmux new -s review", type something, press ctrl then b, then
   d to detach, and "tmux attach -t review" to come back.
5. Git: "cd projects/hello-web", then "git branch", "git switch
   feature/dark-mode" and "git log --oneline -3".
6. Files: tap the folder icon at the top of the session to browse the home
   folder over SFTP. Open documents/notes; download downloads/sample.bin
   to the device (On Phone).
7. + in the session opens a second shell on the same host; swipe across the
   header to switch.
8. Settings > Vault: lock the vault and unlock it with Face ID or the
   passcode.

The demo server has no Docker, so Environments finds no containers there.
Its outbound network is closed and it is reset every night.

Elti has no account, no sign-in and no purchases, and it collects no data.
Hosts, passwords and keys stay in an encrypted vault on the device.
```

## Submitting a version

1. Make sure the release's TestFlight upload has finished processing (TestFlight shows the build without a warning) and, ideally, that testers tried it.
2. If the listing changed, run **App Store listing** (with *screenshots* if they changed).
3. App Store Connect › the app › the version being prepared:
   - **Build**: **+** and pick the build (version and run number).
   - Check the texts and screenshots in each language, the App Review Information and the version's **release** option (manually or automatically after approval).
4. **Add for Review**, then **Submit to App Review**. Review usually takes a day or two; Apple writes through App Store Connect if it needs anything, and the contact above gets the email.
5. After approval, **Release This Version** if release was set to manual.

For the next version: raise the version (`node scripts/release/version.mjs <version>`), add its `CHANGELOG.md` section, tag it; TestFlight gets the build; App Store Connect › **+ Version** (or the listing workflow, which creates it), with *release_notes* ticked to fill What's New.

## macOS is not in the Mac App Store

The macOS app is distributed as a dmg signed with a Developer ID certificate and notarized (`release.yml`; https://elti.sh/download/), not through the Mac App Store. The Mac App Store requires the App Sandbox, and Elti on a Mac does what the sandbox forbids: local shells and the user's own programs in Environments, the `elti` command line and its MCP server installed outside the app, `~/.ssh/config`, `known_hosts` and keys read in place, the system's SSH agent, Docker's socket. A sandboxed build would lose those, so only iPhone and iPad go through the App Store.
