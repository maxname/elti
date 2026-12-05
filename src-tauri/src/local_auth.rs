//! Asking the person at the Mac or the iPhone who they are, with
//! LocalAuthentication: Touch ID (or Face ID) first when it is wanted and
//! there, otherwise the password of their Mac account, or the iPhone's
//! passcode. The system draws the dialogs.
//!
//! Nothing here knows about Tauri, so that it can be checked on its own.

// An iPhone asks for Face ID through the biometric plugin, and only for the
// passcode alone here.
#![cfg_attr(target_os = "ios", allow(dead_code))]

use std::sync::mpsc;

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSError, NSString};
use objc2_local_authentication::{LAAccessControlOperation, LAContext, LAError, LAPolicy};
use objc2_security::{
    SecAccessControl, SecAccessControlCreateFlags, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
};

/// How the person proved it was them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Proof {
    TouchId,
    Password,
}

/// Why they could not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// They closed the dialog, or the system did.
    Cancelled,
    /// The Mac account has no password, or the iPhone no passcode, so there
    /// is nothing to ask for.
    NoPassword,
    /// Anything else, with LocalAuthentication's code and words.
    Failed(isize, String),
}

/// Whether this Mac can use Touch ID now: it has a sensor (or a keyboard
/// with one), and a finger is enrolled.
pub fn touch_id_available() -> bool {
    let context = unsafe { LAContext::new() };
    unsafe { context.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthenticationWithBiometrics) }
        .is_ok()
}

/// Asks for Touch ID (when `touch_id` and the Mac has it) and then, if that
/// is declined with "Use Password…", fails, or is not there, for the account
/// password. (Phones ask for Face ID through the biometric plugin.) Blocks until the person answers: call it off the main thread.
pub fn authenticate(reason: &str, use_password: &str, touch_id: bool) -> Result<Proof, Refusal> {
    if touch_id && touch_id_available() {
        let context = unsafe { LAContext::new() };
        unsafe { context.setLocalizedFallbackTitle(Some(&NSString::from_str(use_password))) };
        let (reply, answer) = waiter();
        unsafe {
            context.evaluatePolicy_localizedReason_reply(
                LAPolicy::DeviceOwnerAuthenticationWithBiometrics,
                &NSString::from_str(reason),
                &reply,
            )
        };
        match answer() {
            Ok(()) => return Ok(Proof::TouchId),
            Err(Refusal::Cancelled) => return Err(Refusal::Cancelled),
            // "Use Password…", too many tries, the sensor gone: the password.
            Err(_) => {}
        }
    }

    passcode(reason).map(|()| Proof::Password)
}

/// Asks for the password of the Mac account, or the iPhone's passcode, alone,
/// whatever sensor there is: an access control that asks for the "device
/// passcode". Blocks until the person answers: call it off the main thread.
pub fn passcode(reason: &str) -> Result<(), Refusal> {
    let reason = NSString::from_str(reason);
    let context = unsafe { LAContext::new() };
    let access = unsafe {
        SecAccessControl::with_flags(
            None,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            SecAccessControlCreateFlags::DevicePasscode,
            std::ptr::null_mut(),
        )
    };
    let (reply, answer) = waiter();
    match access {
        Some(access) => unsafe {
            context.evaluateAccessControl_operation_localizedReason_reply(
                &access,
                LAAccessControlOperation::UseItem,
                &reason,
                &reply,
            )
        },
        // Not expected; the system's own choice of Touch ID or password then.
        None => unsafe {
            context.evaluatePolicy_localizedReason_reply(
                LAPolicy::DeviceOwnerAuthentication,
                &reason,
                &reply,
            )
        },
    }
    answer()
}

/// A reply block for LocalAuthentication, and a way to wait for its answer.
/// The block is called once, on a queue of the framework's.
#[allow(clippy::type_complexity)]
fn waiter() -> (
    RcBlock<dyn Fn(Bool, *mut NSError)>,
    impl FnOnce() -> Result<(), Refusal>,
) {
    let (sender, receiver) = mpsc::channel::<Result<(), Refusal>>();
    let reply = RcBlock::new(move |done: Bool, error: *mut NSError| {
        let outcome = if done.as_bool() {
            Ok(())
        } else {
            // SAFETY: the framework passes a valid error or none.
            Err(match unsafe { error.as_ref() } {
                Some(error) => refusal(error.code(), error.localizedDescription().to_string()),
                None => Refusal::Failed(0, String::new()),
            })
        };
        let _ = sender.send(outcome);
    });
    let answer = move || {
        receiver
            .recv()
            .unwrap_or(Err(Refusal::Failed(0, String::new())))
    };
    (reply, answer)
}

fn refusal(code: isize, words: String) -> Refusal {
    let cancelled = [
        LAError::UserCancel,
        LAError::SystemCancel,
        LAError::AppCancel,
        LAError::NotInteractive,
    ];
    if cancelled.iter().any(|e| e.0 == code) {
        Refusal::Cancelled
    } else if code == LAError::PasscodeNotSet.0 {
        Refusal::NoPassword
    } else {
        Refusal::Failed(code, words)
    }
}
