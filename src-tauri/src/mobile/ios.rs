//! iOS's half: hearing when Elti leaves the screen and comes back, keeping
//! the vault out of iCloud and computer backups, and asking for the passcode
//! alone.
//!
//! iOS suspends an app soon after it leaves the screen and may end it
//! later; nothing keeps an SSH connection open meanwhile. Elti does not
//! pretend otherwise: a session the system dropped closes as after any lost
//! connection, and the page reconnects it when Elti is back
//! (`app-foreground`).

use std::path::Path;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNumber, NSString, NSURL, NSURLIsExcludedFromBackupKey,
};
use sshterm_core::Error;
use tauri::AppHandle;

use crate::local_auth::{self, Refusal};

/// UIKit's names for the two moments (`UIApplicationDidEnterBackgroundNotification`,
/// `UIApplicationWillEnterForegroundNotification`); a notification's name is
/// its own text.
const DID_ENTER_BACKGROUND: &str = "UIApplicationDidEnterBackgroundNotification";
const WILL_ENTER_FOREGROUND: &str = "UIApplicationWillEnterForegroundNotification";

pub fn setup(app: &AppHandle) {
    let center = NSNotificationCenter::defaultCenter();
    let observe = |name: &str, then: fn(&AppHandle)| {
        let app = app.clone();
        // Posted on the main thread; locking may wait for it, so it is done
        // on a thread of its own.
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            let app = app.clone();
            std::thread::spawn(move || then(&app));
        });
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(&NSString::from_str(name)),
                None,
                None,
                &block,
            )
        };
        // Elti listens for as long as it runs.
        std::mem::forget(token);
    };
    observe(DID_ENTER_BACKGROUND, super::on_background);
    observe(WILL_ENTER_FOREGROUND, super::on_foreground);
}

/// The vault and its settings stay on this phone: its master key does
/// (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`), so a vault restored to
/// another phone would only fail to open. An export (Settings › Vault) is
/// the way to move it.
pub fn keep_out_of_backups(dir: &Path) {
    if let Err(e) = std::fs::create_dir_all(dir) {
        log::warn!("{} could not be made: {e}", dir.display());
        return;
    }
    let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&dir.to_string_lossy()), true);
    let yes = NSNumber::new_bool(true);
    let yes: &objc2::runtime::AnyObject = &yes;
    if let Err(e) =
        unsafe { url.setResourceValue_forKey_error(Some(yes), NSURLIsExcludedFromBackupKey) }
    {
        log::warn!(
            "{} could not be kept out of backups: {}",
            dir.display(),
            e.localizedDescription()
        );
    }
}

/// The iPhone's passcode alone, without Face ID or Touch ID: for when the
/// person turned unlocking with them off. Blocks until it is answered: call
/// it off the main thread.
pub fn passcode(words: &str) -> Result<(), Error> {
    local_auth::passcode(words).map_err(|refused| match refused {
        Refusal::Cancelled => Error::Cancelled,
        Refusal::NoPassword => super::refusal(Some("passcodeNotSet"), None),
        Refusal::Failed(code, words) => super::failed(words, Some(&code.to_string())),
    })
}
