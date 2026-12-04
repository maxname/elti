//! Every way Elti can be told to go, decided in one place: the Quit item
//! (⌘Q) and the menu bar item's Quit, the Dock's Quit and a script's,
//! closing the main window, the last window going, and the computer logging
//! out or shutting down.
//!
//! With sessions open and Ask before quitting on (Settings › General), a
//! person is asked first, in the main window, which quits on a yes
//! (`app_quit`). The system ending the session is never held up: Elti lets
//! it go. Whatever the way, before Elti goes every session is closed, each
//! saying goodbye to its server (`end_sessions`, on `RunEvent::Exit`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

/// How long sessions get to close before Elti goes; a server that does not
/// answer must not hold up a computer shutting down.
const CLOSING_TIME: Duration = Duration::from_secs(2);

/// Set once Elti is going for good, so that the system's own quit that may
/// follow is not asked about again.
static GOING: AtomicBool = AtomicBool::new(false);

/// The way Elti was told to go. The menus and the Dock are a Mac's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum Path {
    /// Quit in the menu bar (⌘Q), or in the menu bar item's menu.
    Menu,
    /// The Dock's Quit, or something else asking the app to quit (a script).
    Dock,
    /// The main window's close button, Alt+F4, the window menu.
    MainWindowClosed,
    /// The last window went some other way.
    AllWindowsClosed,
    /// The computer is logging out, restarting or shutting down, or the
    /// process is told to end (SIGTERM): never held up.
    SystemEnding,
    /// The person said yes in the main window.
    Confirmed,
}

/// What is true when the decision is made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Situation {
    /// Ask before quitting while sessions are open (Settings › General).
    pub ask_before_quitting: bool,
    /// Closing the main window hides it (a Mac, Keep the tunnels running…).
    pub keep_running: bool,
    /// Shells open, here or on hosts.
    pub sessions_open: usize,
    /// The main window is there to ask in.
    pub main_window: bool,
}

/// What to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Only hide the main window: tunnels and sessions go on.
    Hide,
    /// Hold the quit back and ask in the main window.
    Ask,
    /// Let Elti go, closing its sessions on the way out.
    Quit,
}

pub fn decide(path: Path, now: Situation) -> Verdict {
    match path {
        Path::Confirmed | Path::SystemEnding => Verdict::Quit,
        Path::MainWindowClosed if now.keep_running => Verdict::Hide,
        Path::Menu | Path::Dock | Path::MainWindowClosed | Path::AllWindowsClosed => {
            if now.ask_before_quitting && now.sessions_open > 0 && now.main_window {
                Verdict::Ask
            } else {
                Verdict::Quit
            }
        }
    }
}

/// Whether a quit reason a Mac gives (`kAEQuitReason`) is the system ending
/// the session: log out, restart or shut down, asked or confirmed.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn is_system_ending(reason: u32) -> bool {
    [*b"logo", *b"rlgo", *b"rrst", *b"rest", *b"rsdn", *b"shut"]
        .iter()
        .any(|code| u32::from_be_bytes(*code) == reason)
}

fn situation(app: &AppHandle) -> Situation {
    let core = app
        .try_state::<AppState>()
        .and_then(|state| state.core.as_ref().ok().cloned());
    let general = core.as_ref().map(|core| core.settings.get().general);
    Situation {
        ask_before_quitting: general.as_ref().is_some_and(|g| g.ask_before_quitting),
        keep_running: cfg!(target_os = "macos") && general.as_ref().is_some_and(|g| g.keep_running),
        sessions_open: core.map_or(0, |core| core.terminals.count()),
        main_window: app.get_webview_window("main").is_some(),
    }
}

/// Decides about `path` and acts on what can be done here: hides the main
/// window, or puts the question to it. Returns the verdict; on `Quit` the
/// caller lets Elti go, its own way (an exit not prevented, or `app.exit`).
pub fn handle(app: &AppHandle, path: Path) -> Verdict {
    if GOING.load(Ordering::SeqCst) {
        return Verdict::Quit;
    }
    let verdict = decide(path, situation(app));
    log::info!("quit by {path:?}: {verdict:?}");
    match verdict {
        Verdict::Hide => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        Verdict::Ask => {
            // The question is asked where it can be seen: the window counts
            // what is open and asks, or quits at once when nothing is.
            crate::show_main(app);
            let _ = app.emit_to("main", "menu", "quit");
        }
        Verdict::Quit => GOING.store(true, Ordering::SeqCst),
    }
    verdict
}

/// Quits by `path` from a menu: at once, or after asking.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn request(app: &AppHandle, path: Path) {
    if handle(app, path) == Verdict::Quit {
        app.exit(0);
    }
}

/// Closes every session before Elti goes, for at most `CLOSING_TIME`.
/// Blocks: called on `RunEvent::Exit`, after which nothing else runs.
pub fn end_sessions(app: &AppHandle) {
    let Some(core) = app
        .try_state::<AppState>()
        .and_then(|state| state.core.as_ref().ok().cloned())
    else {
        return;
    };
    let ended = tauri::async_runtime::block_on(core.end_sessions(CLOSING_TIME));
    if !ended {
        log::warn!("not every session closed within {CLOSING_TIME:?}; Elti goes all the same");
    }
}

/// The process is told to end (SIGTERM, SIGHUP, SIGINT): as for a computer
/// shutting down, Elti closes its sessions and goes, asking nothing.
#[cfg(unix)]
pub fn watch_signals(app: &AppHandle) {
    use tokio::signal::unix::{SignalKind, signal};
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let kinds = [
            SignalKind::terminate(),
            SignalKind::hangup(),
            SignalKind::interrupt(),
        ];
        let mut streams = Vec::new();
        for kind in kinds {
            match signal(kind) {
                Ok(stream) => streams.push(stream),
                Err(e) => log::warn!("signal {kind:?} cannot be watched: {e}"),
            }
        }
        if streams.is_empty() {
            return;
        }
        let any = futures_any(&mut streams);
        any.await;
        if handle(&app, Path::SystemEnding) == Verdict::Quit {
            app.exit(0);
        }
    });
}

/// Waits for the first of the signals.
#[cfg(unix)]
async fn futures_any(streams: &mut [tokio::signal::unix::Signal]) {
    std::future::poll_fn(|cx| {
        for stream in streams.iter_mut() {
            if stream.poll_recv(cx).is_ready() {
                return std::task::Poll::Ready(());
            }
        }
        std::task::Poll::Pending
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now(ask: bool, keep_running: bool, sessions_open: usize, main_window: bool) -> Situation {
        Situation {
            ask_before_quitting: ask,
            keep_running,
            sessions_open,
            main_window,
        }
    }

    #[test]
    fn a_person_quitting_with_sessions_open_is_asked_on_every_path() {
        for path in [
            Path::Menu,
            Path::Dock,
            Path::MainWindowClosed,
            Path::AllWindowsClosed,
        ] {
            assert_eq!(
                decide(path, now(true, false, 2, true)),
                Verdict::Ask,
                "{path:?}"
            );
            // Asking is off, nothing is open, or there is nowhere to ask: it goes.
            assert_eq!(
                decide(path, now(false, false, 2, true)),
                Verdict::Quit,
                "{path:?}"
            );
            assert_eq!(
                decide(path, now(true, false, 0, true)),
                Verdict::Quit,
                "{path:?}"
            );
            assert_eq!(
                decide(path, now(true, false, 2, false)),
                Verdict::Quit,
                "{path:?}"
            );
        }
    }

    #[test]
    fn the_system_ending_and_a_yes_are_never_held_up() {
        for situation in [
            now(true, false, 5, true),
            now(true, true, 5, true),
            now(false, false, 0, false),
        ] {
            assert_eq!(decide(Path::SystemEnding, situation), Verdict::Quit);
            assert_eq!(decide(Path::Confirmed, situation), Verdict::Quit);
        }
    }

    #[test]
    fn closing_the_main_window_only_hides_it_while_tunnels_keep_running() {
        assert_eq!(
            decide(Path::MainWindowClosed, now(true, true, 3, true)),
            Verdict::Hide
        );
        assert_eq!(
            decide(Path::MainWindowClosed, now(false, true, 0, true)),
            Verdict::Hide
        );
        // Keep running is about the window's close button, not Quit.
        assert_eq!(decide(Path::Menu, now(true, true, 3, true)), Verdict::Ask);
        assert_eq!(decide(Path::Dock, now(true, true, 0, true)), Verdict::Quit);
    }

    #[test]
    fn logging_out_restarting_and_shutting_down_are_the_system_ending() {
        for code in [b"logo", b"rlgo", b"rrst", b"rest", b"rsdn", b"shut"] {
            assert!(is_system_ending(u32::from_be_bytes(*code)), "{code:?}");
        }
        // Anything else (a script's quit, an unknown reason) is a person.
        assert!(!is_system_ending(u32::from_be_bytes(*b"quit")));
        assert!(!is_system_ending(0));
    }
}
