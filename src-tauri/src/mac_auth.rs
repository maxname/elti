//! The system events that lock the vault on a Mac: the Mac going to sleep
//! and its screen locking. Asking who is at the Mac is in local_auth.rs,
//! which iOS shares; its names are here too.
//!
//! Nothing here knows about Tauri, so that it can be checked on its own.

use std::ptr::NonNull;

use block2::RcBlock;
use objc2_app_kit::{
    NSWorkspace, NSWorkspaceScreensDidSleepNotification,
    NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSString};

pub use crate::local_auth::{Proof, Refusal, authenticate, touch_id_available};

/// Calls `then` when the Mac is about to sleep, its displays sleep (which
/// locks the screen when the Mac asks for a password after sleep), the
/// screen is locked, or another user takes over the screen. Call once, on
/// the main thread: the observers stay for the life of the app.
pub fn on_sleep_or_screen_lock(then: impl Fn() + Clone + 'static) {
    let observe = |center: &objc2_foundation::NSNotificationCenter, name: &NSString| {
        let then = then.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| then());
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block)
        };
        // The app never stops listening; the observer is let go of on exit.
        std::mem::forget(token);
    };

    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    for name in unsafe {
        [
            NSWorkspaceWillSleepNotification,
            NSWorkspaceScreensDidSleepNotification,
            NSWorkspaceSessionDidResignActiveNotification,
        ]
    } {
        observe(&workspace, name);
    }
    // Not public API, but what every Mac app that locks with the screen
    // listens for: Control-Command-Q and the lock screen post it.
    let distributed = NSDistributedNotificationCenter::defaultCenter();
    observe(
        &distributed,
        &NSString::from_str("com.apple.screenIsLocked"),
    );
}
