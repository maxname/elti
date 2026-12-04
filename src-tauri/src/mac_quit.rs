//! Quitting on a Mac the way the system asks for it: the Dock's Quit, a
//! script telling Elti to quit, logging out, restarting and shutting down
//! all come as `-[NSApplication terminate:]`. The windowing library does
//! not answer `applicationShouldTerminate:`, so the app quits at once, with
//! no chance to ask. This adds the answer to its application delegate.
//!
//! The decision is not made here: `install` takes it as a function that is
//! told whether the system itself is ending the session, and says whether
//! Elti may go now.

use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{class, ffi, msg_send, sel};

/// `NSApplicationTerminateReply`.
const TERMINATE_CANCEL: usize = 0;
const TERMINATE_NOW: usize = 1;

/// `kAEQuitReason` ('why?'): the attribute of the quit event that says why.
const QUIT_REASON: u32 = u32::from_be_bytes(*b"why?");

type Decide = Box<dyn Fn(bool) -> bool + Send + Sync>;

static DECIDE: OnceLock<Decide> = OnceLock::new();

/// Why the app is being told to quit, from the Apple event that does so;
/// `None` when the event says nothing (the Dock, a script, the app itself).
fn quit_reason() -> Option<u32> {
    unsafe {
        let manager: Option<Retained<AnyObject>> =
            msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        let event: Option<Retained<AnyObject>> = msg_send![&*manager?, currentAppleEvent];
        let reason: Option<Retained<AnyObject>> =
            msg_send![&*event?, attributeDescriptorForKeyword: QUIT_REASON];
        let code: u32 = msg_send![&*reason?, enumCodeValue];
        Some(code)
    }
}

unsafe extern "C-unwind" fn should_terminate(
    _this: *mut AnyObject,
    _cmd: Sel,
    _sender: *mut AnyObject,
) -> usize {
    let ending = quit_reason().is_some_and(crate::quit::is_system_ending);
    let go = DECIDE.get().is_none_or(|decide| decide(ending));
    if go { TERMINATE_NOW } else { TERMINATE_CANCEL }
}

/// Gives the application delegate an `applicationShouldTerminate:` that asks
/// `decide`. Call once, on the main thread, after the window library set
/// its delegate up. Does nothing when there is no delegate, or it answers
/// already.
pub fn install(decide: impl Fn(bool) -> bool + Send + Sync + 'static) {
    if DECIDE.set(Box::new(decide)).is_err() {
        return;
    }
    unsafe {
        let app: Option<Retained<AnyObject>> = msg_send![class!(NSApplication), sharedApplication];
        let Some(app) = app else { return };
        let delegate: Option<Retained<AnyObject>> = msg_send![&*app, delegate];
        let Some(delegate) = delegate else {
            log::warn!("no application delegate: the Dock's Quit will not ask");
            return;
        };
        let class: &AnyClass = delegate.class();
        let imp: Imp = std::mem::transmute::<
            unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize,
            Imp,
        >(should_terminate);
        // NSApplicationTerminateReply (NSUInteger) from (self, _cmd, NSApplication *).
        let added = ffi::class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            sel!(applicationShouldTerminate:),
            imp,
            c"Q@:@".as_ptr(),
        );
        if !added.as_bool() {
            log::warn!("the application delegate answers applicationShouldTerminate: already");
        }
    }
}
