---
title: "Sync"
description: "Syncing the vault between your devices through storage of your own (a cloud drive folder, a WebDAV server, an S3 bucket or a Git repository), end-to-end encrypted: adding a device, the recovery phrase, conflicts, and what the storage can and cannot see."
---

Sync keeps the vault the same on your Macs, PCs and phones. It goes through storage you already have: a folder of iCloud Drive, Dropbox, OneDrive, Google Drive or any other drive that syncs a folder; a folder on a WebDAV server such as Nextcloud or a NAS; a bucket of Amazon S3 or a storage that speaks its API; or a branch of a Git repository on this device or on one of your hosts. Every device encrypts what it writes there with a key the storage never gets, so the storage holds nothing but ciphertext.

Sync is in **Settings › Sync**.

![Settings › Sync: synced 2 minutes ago through a Dropbox folder, three devices, the recovery phrase and one conflict in the journal.](../../../assets/screens/en/settings-sync.webp)

## What syncs

Hosts, groups, keys (with their passwords and passphrases), snippets, port forwarding rules, environments, known host keys, and the **Terminal** and **Connections** settings with the defaults for new hosts.

What stays on each device: when a host was last connected, when a snippet last ran, on which hosts, with which parameter values and what its recipe steps returned, when a known host was last checked, the terminal's renderer, and the **General** and **Vault** settings (appearance, language, locking). Environments that Elti found on a device rather than ones you made stay there too, and so does the agent socket a host uses. [Temporary agent access](/docs/hosts/#temporary-agent-access) and its history stay on the device where it was granted; the open-ended agent access it replaces is turned off on every device.

A key kept **In Its File** or in the Secure Enclave syncs as its name, public key and certificate; only the device that holds it can sign with it; on the others it cannot be used.

## Turning it on

On the device that has the vault you want to keep:

1. Choose where it goes in **Storage**, and fill in what that storage needs ([see below](#where-it-syncs)). For a **Cloud Folder**, choose a folder in **Folder**, with **Choose…** or one of the drives Elti found; Elti makes an `Elti Sync` folder inside it.
2. Check **This device**: it is how the other devices list this one.
3. Click **Turn On Sync…**, then **Turn On**.

Elti then shows the **recovery phrase**: 24 words. Write them down, in order, and keep them away from your devices. **Done** waits until you tick **I have written the phrase down**, because the phrase is not kept anywhere and is not shown again.

:::caution
If every device is lost and the recovery phrase too, what was synced cannot be decrypted by anyone, Elti included.
:::

## Adding a device

On the new device, choose the same storage and click **Turn On Sync…**. Elti sees that the storage has a sync in it and offers two ways in:

- **With Another Device.** The new device shows a code of 20 letters and digits, and the same code as a QR code. On a device that syncs already, click **Add Device…** and type the code. That device shows the new one's name and asks **Add Device**; saying yes needs Touch ID, the passcode or your account password, as an export does. The code is good for 10 minutes and works once.
- **With the Recovery Phrase**, when no other device is at hand.

The new device's vault and the one in the sync are merged: nothing is lost on either side.

## Where it syncs

Every device of a sync uses the same storage. Elti keeps only encrypted files there, in a few small files per device, and each device writes only its own; the list of devices and keys is the one file they share.

### Cloud Folder

A folder that iCloud Drive, Dropbox, OneDrive, Google Drive or another drive keeps in sync on this device. The drive's own app carries the files; Elti only reads and writes the folder.

### WebDAV

A folder on a WebDAV server: Nextcloud, ownCloud, a NAS, `rclone serve webdav`, Apache's `mod_dav`.

![Settings › Sync with WebDAV chosen: the address of a Nextcloud folder, the user name and the password.](../../../assets/screens/en/settings-sync-webdav.webp)

- **Address**: the address of a folder on the server, starting with `https://` (or `http://` on your own network). For Nextcloud it is `https://<server>/remote.php/dav/files/<user>/`, shown under Files › Settings. Elti puts an `Elti Sync` folder inside.
- **User name** and **Password**: for Nextcloud and ownCloud, make an app password for Elti rather than using the account's own.

### S3

A bucket of Amazon S3 or of a storage that speaks its API: MinIO, Cloudflare R2, Backblaze B2, Wasabi, Garage.

![Settings › Sync with S3 chosen: the endpoint of a Backblaze B2 region, the region, the bucket, the folder, the access key ID and the secret access key.](../../../assets/screens/en/settings-sync-s3.webp)

- **Endpoint**: empty for Amazon S3; otherwise the storage's address, such as `https://<account>.r2.cloudflarestorage.com` or `http://nas.local:9000`.
- **Region**: the bucket's region. Empty means `us-east-1`; R2 takes `auto`.
- **Bucket**: a bucket that is there already. Elti does not make buckets.
- **Folder**: the prefix Elti keeps its files under, `elti-sync` unless you give another.
- **Access key ID** and **Secret access key**: a key that may list, read, write and delete under that prefix, and nothing more, is enough.

### Git

A branch of a bare Git repository, on this device or on one of your saved hosts. Every change is a commit of its own, so the repository keeps the history of the encrypted files.

![Settings › Sync with Git chosen: the repository on the host bastion, at /srv/git/elti.git, on the default branch.](../../../assets/screens/en/settings-sync-git.webp)

- **Repository on**: **This device**, or a saved host. On a host, Elti signs in the way a session to it does (the same keys, agent, jump hosts and host key checks) and runs `git-upload-pack` and `git-receive-pack` there, so the host needs Git and nothing else; Elti does not use the `git` or `ssh` of this device.
- **Repository**: the path of the repository, made with `git init --bare`. On this device, the path of a folder every device can reach (a shared drive, for one); on a host, a path on the host, such as `/srv/git/elti.git` or `~/elti.git`.
- **Branch**: `elti-sync` unless you give another. Elti makes it when it is not there. Keep the branch for Elti alone.

The repository grows with every change, on the host and in the copy each device keeps, because encrypted snapshots hardly compress against each other. To make it small again, turn sync off on every device, set it up anew on a new branch or in a new repository from one of them, and join from the others; the old branch can then be deleted. Turning sync off also deletes the device's copy.

### Writing over a change

Two devices may write the shared file at the same moment, for instance when both add a device. Elti then writes it only over the version it read: a Git push that is not a fast-forward is refused, and S3 and most WebDAV servers refuse a write whose `If-Match` no longer matches. The device that lost reads again and tries once more.

Elti does not take a server's word for this. When you turn sync on it tries, in a folder of its own on the storage, whether the server refuses a write over a file that changed. A server that does not (`rclone serve webdav` is one, and some NAS) still syncs, because each device writes only its own files, but Elti says so before you start, and Settings › Sync shows **The server does not check versions on writes**. With such a server, add and remove devices from one device at a time. Elti reads every change of the shared file back after writing it and stops with “another device changed the sync in the storage at the same moment” when it catches one.

![Turn On Sync on a WebDAV server that does not check versions: the warning in the sheet.](../../../assets/screens/en/settings-sync-start.webp)

![Settings › Sync on a WebDAV server that does not check versions: the note under Storage.](../../../assets/screens/en/settings-sync-unchecked.webp)

A WebDAV or S3 server that is busy or briefly out of reach (a timeout, a dropped connection, `429`, `503`) is tried again up to five times, a little later each time; a Git push that lost the race to another device's is fetched again and retried the same way. After that, the next sync tries again. A password the server does not take is not tried again.

### The storage's password

The WebDAV password and the S3 secret access key are kept in the vault of each device, encrypted with it, and are never synced, exported or shown again. Each device types them once, when it turns sync on. **Turn Off Sync…** forgets them. Git needs no password of its own: on a host, it signs in with what the host uses.

## The recovery phrase

The phrase brings the sync back on a new device when no other is left. Elti accepts the words in any letter case and the first four letters of each.

If the phrase is lost, or someone else has seen it, click **New Recovery Phrase…**. The old phrase stops working the moment the new one is made, and the new one is shown once.

## Removing a device

**Remove…** beside a device takes it out of the sync, after Touch ID, the passcode or your account password. The sync moves to a new key that the removed device does not get, so nothing new reaches it; the other devices change over on their next sync. What it synced before stays on it: if it was lost or stolen, change the passwords and keys it held as well.

**Turn Off Sync…** stops sync on this device and forgets the sync key. Its vault stays as it is, and the other devices go on syncing. To sync again, the device joins anew.

**Erase Vault…** in Settings › Vault turns sync off on this device first, without telling the others, so that erasing here deletes nothing on them.

## Conflicts

Each field of each record is synced on its own, so a port changed on the Mac and a password changed on the phone both survive. When two devices change the same field before they sync, the later change is kept on every device and the other is noted under **Conflicts**, with both values and the devices they came from. Passwords and keys are never shown there, only that they changed. A record deleted on one device while it was edited on another stays deleted, and the journal says so.

**Clear** empties the journal on every device.

## Deleted records

When a record is deleted, each device keeps a small note that it is gone, so that a device that has not synced yet does not bring it back. Once every device in the sync has synced since the deletion, the note is dropped everywhere. A device that has not synced for a long time keeps those notes; removing it from the sync lets them go.

## When it does not sync

| What you see | What it means |
| --- | --- |
| **Waits for the vault to be unlocked** | Sync needs the vault open. It syncs once you unlock it. |
| **Did not sync**, with “there is no folder” | The cloud drive is not running, or the folder was moved. Sync tries again every minute. |
| **Did not sync**, with “the other devices kept writing first” | Several devices wrote at once. It tries again shortly. |
| **Did not sync**, with “another device changed the sync in the storage at the same moment” | Two devices changed the list of devices together. Try again; on a server that does not check versions, do it from one device at a time. |
| **Did not sync**, with “did not accept the user name and password” or “did not accept the access key” | The password or key was changed or revoked on the server. Turn sync off, and on again with the new one. |
| **Did not sync**, with “the storage’s password is not in the vault” | The vault file was put back from a copy made before sync was turned on. Turn sync off, and on again. |
| **Did not sync**, with the server's own words | The server answered with an error that is not Elti's, such as a full disk or a missing bucket. Sync tries again every minute. |
| **This device was removed from the sync** | Another device removed this one. Its vault is untouched; **Turn Off Sync** to join anew. |

Elti syncs within about ten seconds of a change here, every five minutes otherwise, and at once with **Sync Now**.

## Threat model

What sync protects, from whom, and where it stops.

**Whoever can read the storage** (the cloud provider, the administrator of the WebDAV server, the S3 bucket or the Git host, someone with access to your account, anyone who copies the folder) sees how many devices sync, random identifiers for them and for the sync, when each device last wrote and how much, and how many times the key has changed. They do not see device names, record names, hosts, passwords or keys: everything else is encrypted with XChaCha20-Poly1305 under a random 256-bit key of the sync, with the header of each file (its sync, device, key and revision) bound in as associated data.

**Whoever can write to the storage** can delete files or put back older ones. That can stop sync, or hold back changes, but cannot change what a device decrypts: a forged or altered file fails its check and is ignored. A copy made by the drive itself on a conflict (“conflicted copy”) is ignored too. A Git repository keeps every earlier version of the encrypted files in its history; they are as unreadable as the current ones, and a device removed from the sync never gets the key of anything written after.

**The storage's password or key** lets whoever has it read and change the encrypted files, not the vault. It stays in each device's vault and never goes into the sync.

**A new device** gets the key only after a device that syncs approves it. The new device's request is sealed with its code; the code carries 80 random bits and goes through Argon2id before use, and it lasts 10 minutes, so guessing it from the storage is out of reach. The key goes back sealed for the new device alone, with an X25519 exchange tied to the code. Approving needs the owner's Touch ID, passcode or account password, and shows the name the new device gave.

**The recovery phrase** is 256 random bits written as 24 BIP-39 words. It works as a private key: the sync key is kept in the storage sealed to it, and no device keeps the phrase. Whoever has the phrase and the storage can read the sync, so keep it offline, and make a new one if anyone else has seen it.

**A removed device** keeps what it already had, but the key changes: from then on it can read nothing new. Its own copy is protected only as well as that device is.

**On each device** the sync key and what the device knows of the sync are sealed with a key kept in the system's key store: the Keychain on a Mac and an iPhone, Credential Manager on Windows, the Secret Service on Linux, the Android Keystore.

**What sync does not protect against**: a device that is unlocked and in someone else's hands, or malware on it; every device in the sync is trusted alike, and any of them can change or delete records everywhere.

The format follows the one planned for Elti's own sync server ([ADR 0001](https://github.com/maxname/elti/blob/main/docs/adr/0001-paid-services.md)), so that the server only adds a way to carry the same encrypted data.
