---
title: "Sync"
description: "Syncing the vault between your devices through a folder of your own cloud drive, end-to-end encrypted: adding a device, the recovery phrase, conflicts, and what the storage can and cannot see."
---

Sync keeps the vault the same on your Macs, PCs and phones. It goes through storage you already have: for now a folder of iCloud Drive, Dropbox, OneDrive, Google Drive or any other drive that syncs a folder. Every device encrypts what it writes there with a key the storage never gets, so the storage holds nothing but ciphertext.

Sync is in **Settings › Sync**.

![Settings › Sync: synced 2 minutes ago through a Dropbox folder, three devices, the recovery phrase and one conflict in the journal.](../../../assets/screens/en/settings-sync.webp)

## What syncs

Hosts, groups, keys (with their passwords and passphrases), snippets, port forwarding rules, environments, known host keys, and the **Terminal** and **Connections** settings with the defaults for new hosts.

What stays on each device: when a host was last connected, when a snippet last ran, on which hosts, with which parameter values and what its recipe steps returned, when a known host was last checked, the terminal's renderer, and the **General** and **Vault** settings (appearance, language, locking). Environments that Elti found on a device rather than ones you made stay there too, and so does the agent socket a host uses. [Temporary agent access](/docs/hosts/#temporary-agent-access) and its history stay on the device where it was granted; the open-ended agent access it replaces is turned off on every device.

A key kept **In Its File** or in the Secure Enclave syncs as its name, public key and certificate; only the device that holds it can sign with it; on the others it cannot be used.

## Turning it on

On the device that has the vault you want to keep:

1. Choose a folder in **Folder**, with **Choose…** or one of the drives Elti found. Elti makes an `Elti Sync` folder inside it.
2. Check **This device**: it is how the other devices list this one.
3. Click **Turn On Sync…**, then **Turn On**.

Elti then shows the **recovery phrase**: 24 words. Write them down, in order, and keep them away from your devices. **Done** waits until you tick **I have written the phrase down**, because the phrase is not kept anywhere and is not shown again.

:::caution
If every device is lost and the recovery phrase too, what was synced cannot be decrypted by anyone, Elti included.
:::

## Adding a device

On the new device, choose the same folder and click **Turn On Sync…**. Elti sees that the folder has a sync in it and offers two ways in:

- **With Another Device.** The new device shows a code of 20 letters and digits, and the same code as a QR code. On a device that syncs already, click **Add Device…** and type the code. That device shows the new one's name and asks **Add Device**; saying yes needs Touch ID, the passcode or your account password, as an export does. The code is good for 10 minutes and works once.
- **With the Recovery Phrase**, when no other device is at hand.

The new device's vault and the one in the sync are merged: nothing is lost on either side.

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

## When it does not sync

| What you see | What it means |
| --- | --- |
| **Waits for the vault to be unlocked** | Sync needs the vault open. It syncs once you unlock it. |
| **Did not sync**, with “there is no folder” | The cloud drive is not running, or the folder was moved. Sync tries again every minute. |
| **Did not sync**, with “the other devices kept writing first” | Several devices wrote at once. It tries again shortly. |
| **This device was removed from the sync** | Another device removed this one. Its vault is untouched; **Turn Off Sync** to join anew. |

Elti syncs within about ten seconds of a change here, every five minutes otherwise, and at once with **Sync Now**.

## Threat model

What sync protects, from whom, and where it stops.

**Whoever can read the storage** (the cloud provider, someone with access to your account, anyone who copies the folder) sees how many devices sync, random identifiers for them and for the sync, when each device last wrote and how much, and how many times the key has changed. They do not see device names, record names, hosts, passwords or keys: everything else is encrypted with XChaCha20-Poly1305 under a random 256-bit key of the sync, with the header of each file (its sync, device, key and revision) bound in as associated data.

**Whoever can write to the storage** can delete files or put back older ones. That can stop sync, or hold back changes, but cannot change what a device decrypts: a forged or altered file fails its check and is ignored. A copy made by the drive itself on a conflict (“conflicted copy”) is ignored too.

**A new device** gets the key only after a device that syncs approves it. The new device's request is sealed with its code; the code carries 80 random bits and goes through Argon2id before use, and it lasts 10 minutes, so guessing it from the storage is out of reach. The key goes back sealed for the new device alone, with an X25519 exchange tied to the code. Approving needs the owner's Touch ID, passcode or account password, and shows the name the new device gave.

**The recovery phrase** is 256 random bits written as 24 BIP-39 words. It works as a private key: the sync key is kept in the storage sealed to it, and no device keeps the phrase. Whoever has the phrase and the storage can read the sync, so keep it offline, and make a new one if anyone else has seen it.

**A removed device** keeps what it already had, but the key changes: from then on it can read nothing new. Its own copy is protected only as well as that device is.

**On each device** the sync key and what the device knows of the sync are sealed with a key kept in the system's key store: the Keychain on a Mac and an iPhone, Credential Manager on Windows, the Secret Service on Linux, the Android Keystore.

**What sync does not protect against**: a device that is unlocked and in someone else's hands, or malware on it; every device in the sync is trusted alike, and any of them can change or delete records everywhere.

The format follows the one planned for Elti's own sync server ([ADR 0001](https://github.com/maxname/elti/blob/main/docs/adr/0001-paid-services.md)), so that the server only adds a way to carry the same encrypted data.
