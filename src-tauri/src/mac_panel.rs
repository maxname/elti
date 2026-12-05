//! The macOS half of the menu bar item's panel (tray_panel.rs): the window
//! made a panel that does not activate Elti, and the screens in points.
//!
//! A click in an ordinary window makes its app the active one, and with it
//! brings the main window up from behind the app being worked in. A menu
//! does not; nor does an `NSPanel` with `NSWindowStyleMaskNonactivatingPanel`,
//! which is what this makes of the window Tauri created. It can still become
//! the key window, so the search field takes the keyboard while the app in
//! front stays in front. It floats at the level of menus, comes up on the
//! Space in front, over an app in full screen too, and stays out of the
//! Window menu and of Cmd+` cycling.
//!
//! The window library's own class is replaced with a subclass of `NSPanel`
//! (`object_setClass`), as tauri-nspanel does. That is sound only when the
//! new class reads nothing the old one's memory does not hold: `NSPanel`
//! adds no instance variables to `NSWindow`, ours adds none to `NSPanel`,
//! and the window library's class only adds its own after `NSWindow`'s, so
//! the swap is made only when the sizes say so, and the window otherwise
//! stays as it was, an ordinary one (logged).

use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{class, ffi, msg_send, sel};
use objc2_foundation::NSRect;
use tauri::WebviewWindow;

use crate::tray_place::{Rect, Screen};

/// `NSWindowStyleMaskNonactivatingPanel`.
const NONACTIVATING_PANEL: usize = 1 << 7;
/// `NSPopUpMenuWindowLevel`: where menus are, over ordinary and floating windows.
const POP_UP_MENU_LEVEL: isize = 101;
/// `NSWindowCollectionBehavior`: on every Space (so on the one in front),
/// gone when the Space changes, beside an app in full screen, and not among
/// the windows Cmd+` goes through.
const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
const TRANSIENT: usize = 1 << 3;
const IGNORES_CYCLE: usize = 1 << 6;
const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
/// The corners of a floating surface (docs/ui-rules.md, section 5).
const RADIUS: f64 = 10.0;

extern "C-unwind" fn yes(_this: &AnyObject, _cmd: Sel) -> Bool {
    Bool::YES
}

extern "C-unwind" fn no(_this: &AnyObject, _cmd: Sel) -> Bool {
    Bool::NO
}

/// A panel that may take the keyboard (a window without a title bar may not,
/// by default) and never becomes the main window.
fn panel_class() -> Option<&'static AnyClass> {
    static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    *CLASS.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"EltiMenuBarPanel", class!(NSPanel))?;
        // SAFETY: both return BOOL and take no arguments, as NSWindow's own do.
        unsafe {
            builder.add_method(
                sel!(canBecomeKeyWindow),
                yes as extern "C-unwind" fn(_, _) -> _,
            );
            builder.add_method(
                sel!(canBecomeMainWindow),
                no as extern "C-unwind" fn(_, _) -> _,
            );
        }
        Some(builder.register())
    })
}

/// Makes the window a panel that does not activate Elti. Call once, on the
/// main thread, before the window is first shown.
pub fn convert(window: &WebviewWindow) -> tauri::Result<()> {
    let pointer = window.ns_window()?.cast::<AnyObject>();
    // SAFETY: the pointer is the live NSWindow of `window`, used on the main thread.
    let Some(object) = (unsafe { pointer.as_ref() }) else {
        return Ok(());
    };
    let Some(panel) = panel_class() else {
        log::warn!("the menu bar panel's class could not be made: it will activate Elti");
        return Ok(());
    };
    let fits = class!(NSPanel).instance_size() == class!(NSWindow).instance_size()
        && panel.instance_size() <= object.class().instance_size();
    if !fits {
        log::warn!("the menu bar panel cannot be made a panel here: it will activate Elti");
        return Ok(());
    }
    // SAFETY: checked above: the new class is a subclass of NSWindow that
    // uses no memory beyond NSWindow's, which the object holds; then
    // messages NSPanel and NSWindow answer, with their own types.
    unsafe {
        ffi::object_setClass(pointer, panel);
        let mask: usize = msg_send![object, styleMask];
        let _: () = msg_send![object, setStyleMask: mask | NONACTIVATING_PANEL];
        let _: () = msg_send![object, setFloatingPanel: true];
        // The keyboard at once, for the search field, rather than on a click in it.
        let _: () = msg_send![object, setBecomesKeyOnlyIfNeeded: false];
        let _: () = msg_send![object, setHidesOnDeactivate: false];
        let _: () = msg_send![object, setWorksWhenModal: true];
        let _: () = msg_send![object, setLevel: POP_UP_MENU_LEVEL];
        let _: () = msg_send![
            object,
            setCollectionBehavior: CAN_JOIN_ALL_SPACES | TRANSIENT | IGNORES_CYCLE | FULL_SCREEN_AUXILIARY
        ];
        let _: () = msg_send![object, setExcludedFromWindowsMenu: true];
        let _: () = msg_send![object, setMovable: false];
        // Rounded as a menu is: the window is see-through, the page is cut to
        // the corners, and the shadow follows them.
        let _: () = msg_send![object, setOpaque: false];
        let clear: Retained<AnyObject> = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![object, setBackgroundColor: &*clear];
        let _: () = msg_send![object, setHasShadow: true];
        let view: Option<Retained<AnyObject>> = msg_send![object, contentView];
        if let Some(view) = view {
            let _: () = msg_send![&*view, setWantsLayer: true];
            let layer: Option<Retained<AnyObject>> = msg_send![&*view, layer];
            if let Some(layer) = layer {
                let _: () = msg_send![&*layer, setCornerRadius: RADIUS];
                let _: () = msg_send![&*layer, setMasksToBounds: true];
            }
        }
    }
    Ok(())
}

/// Puts the panel up and gives it the keyboard without activating Elti: the
/// app in front stays in front, its windows where they are. Main thread only.
pub fn show(window: &WebviewWindow) {
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    // SAFETY: the live NSWindow of `window`, on the main thread.
    let Some(object) = (unsafe { pointer.cast::<AnyObject>().as_ref() }) else {
        return;
    };
    // SAFETY: NSWindow's own messages, without arguments.
    unsafe {
        let _: () = msg_send![object, orderFrontRegardless];
        let _: () = msg_send![object, makeKeyWindow];
        let _: () = msg_send![object, invalidateShadow];
    }
}

/// The screens, in points, with the top left corner of the main one at
/// nought and `y` growing downwards, as the window library places windows.
/// Main thread only.
pub fn screens() -> Vec<Screen> {
    let mut out = Vec::new();
    // SAFETY: NSScreen's class messages and NSArray's, with their own types.
    unsafe {
        let all: Option<Retained<AnyObject>> = msg_send![class!(NSScreen), screens];
        let Some(all) = all else { return out };
        let count: usize = msg_send![&*all, count];
        let mut main_height = 0.0;
        for index in 0..count {
            let screen: Retained<AnyObject> = msg_send![&*all, objectAtIndex: index];
            let frame: NSRect = msg_send![&*screen, frame];
            let visible: NSRect = msg_send![&*screen, visibleFrame];
            let scale: f64 = msg_send![&*screen, backingScaleFactor];
            // The first is the one with the menu bar, which the others are measured from.
            if index == 0 {
                main_height = frame.size.height;
            }
            out.push(Screen {
                frame: flipped(frame, main_height),
                work: flipped(visible, main_height),
                scale,
            });
        }
    }
    out
}

/// Where the pointer is, in the same points as `screens`. Main thread only.
pub fn pointer() -> (f64, f64) {
    // SAFETY: a class message of NSEvent, with its own type.
    let at: objc2_foundation::NSPoint = unsafe { msg_send![class!(NSEvent), mouseLocation] };
    let main_height = screens().first().map_or(0.0, |screen| screen.frame.h);
    (at.x, main_height - at.y)
}

fn flipped(rect: NSRect, main_height: f64) -> Rect {
    Rect::from_bottom_left(
        rect.origin.x,
        rect.origin.y,
        rect.size.width,
        rect.size.height,
        main_height,
    )
}
