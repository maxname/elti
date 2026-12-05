//! A shell on this machine, in a pseudo-terminal: on the desktops, and on
//! Android its `/system/bin/sh`. iOS has no shell to run, so this module is
//! not compiled there.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use portable_pty::{CommandBuilder, PtySize, native_pty_system};

use crate::environments::Launch;

use super::{
    Command, EndCheck, TerminalEvent, TerminalId, TerminalManager, TerminalSink, TerminalSize,
    foreground,
};
use crate::error::{Error, Result};

fn pty_size(size: TerminalSize) -> PtySize {
    PtySize {
        rows: size.rows,
        cols: size.cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn pty_error(e: impl std::fmt::Display) -> Error {
    Error::coded(
        "localTerminal",
        format!("local terminal: {e}"),
        [("reason", e.to_string())],
    )
}

/// The user's login shell, for a terminal opened without a profile.
fn login_shell() -> String {
    #[cfg(unix)]
    {
        let fallback = if cfg!(target_os = "macos") {
            "/bin/zsh"
        } else if cfg!(target_os = "android") {
            "/system/bin/sh"
        } else {
            "/bin/sh"
        };
        std::env::var("SHELL")
            .ok()
            .filter(|shell| !shell.trim().is_empty() && Path::new(shell).is_file())
            .unwrap_or_else(|| fallback.to_string())
    }
    #[cfg(windows)]
    {
        "powershell.exe".to_owned()
    }
}

/// The login shell in `cwd` (the home folder when it is not there).
pub(super) fn login_launch(cwd: Option<PathBuf>) -> Launch {
    let program = login_shell();
    Launch {
        name: Path::new(&program)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        args: if cfg!(unix) {
            // A login shell, so that PATH and friends are set up even when
            // the app was started from the Finder with a bare environment.
            vec!["-l".into()]
        } else {
            Vec::new()
        },
        program: PathBuf::from(program),
        cwd: cwd
            .filter(|dir| dir.is_dir())
            .or_else(|| {
                std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                    .map(PathBuf::from)
            })
            .unwrap_or_else(std::env::temp_dir),
        env: Vec::new(),
    }
}

/// A shell that ends this soon, and not well, never got going: its end is
/// said as a failure to start rather than as an exit.
const AT_ONCE: Duration = Duration::from_millis(1500);

fn command_for(launch: &Launch) -> CommandBuilder {
    let mut command = CommandBuilder::new(&launch.program);
    command.args(&launch.args);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "Elti");
    if std::env::var_os("LANG").is_none() {
        command.env("LANG", "en_US.UTF-8");
    }
    for (name, value) in &launch.env {
        command.env(name, value);
    }
    command.cwd(&launch.cwd);
    command
}

pub(super) fn spawn(
    manager: &Arc<TerminalManager>,
    size: TerminalSize,
    launch: Launch,
    sink: TerminalSink,
    check: Option<EndCheck>,
) -> Result<TerminalId> {
    spawn_with_goodbye(manager, size, launch, sink, check, None)
}

/// How long a program told `goodbye` has to end by itself before it is
/// ended.
const GOODBYE_WITHIN: Duration = Duration::from_millis(400);

/// As [`spawn`], with `goodbye` typed into the program when the session is
/// closed from here, before it is ended: `mosh-client` quits on Ctrl-^ `.`
/// and tells its server to go too, which ending it would not.
pub(super) fn spawn_with_goodbye(
    manager: &Arc<TerminalManager>,
    size: TerminalSize,
    launch: Launch,
    sink: TerminalSink,
    check: Option<EndCheck>,
    goodbye: Option<&'static [u8]>,
) -> Result<TerminalId> {
    let pair = native_pty_system()
        .openpty(pty_size(size))
        .map_err(pty_error)?;

    let program = launch.program.display().to_string();
    let mut child = pair
        .slave
        .spawn_command(command_for(&launch))
        .map_err(|e| {
            Error::coded(
                "cannotStart",
                format!("{program} could not be started: {e}"),
                [
                    ("name", launch.name.clone()),
                    ("program", program.clone()),
                    ("reason", e.to_string()),
                ],
            )
        })?;
    let started = Instant::now();
    let name = launch.name.clone();
    drop(pair.slave);
    // What runs in it from now on, for the tab's name.
    let watched = child.process_id().and_then(|pid| {
        #[cfg(unix)]
        {
            foreground::Watched::new(pid, &launch.program, pair.master.as_raw_fd()?)
        }
        #[cfg(windows)]
        {
            foreground::Watched::new(pid, &launch.program)
        }
    });
    let ended = Arc::new(AtomicBool::new(false));
    let mut killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(pty_error)?;
    let mut writer = pair.master.take_writer().map_err(pty_error)?;
    let master = pair.master;

    let (id, mut commands) = manager.register();
    // Something typed (`exit 3`), or a close from here, makes an early end
    // the user's doing, not a failure to start.
    let typed = Arc::new(AtomicBool::new(false));
    let typed_in = typed.clone();
    // Closed from here: nothing to find out about why it ended.
    let closed = Arc::new(AtomicBool::new(false));
    let closed_in = closed.clone();

    // PTY I/O is blocking, so each direction gets a thread. The reader owns
    // the end of the session: when the shell exits it sees EOF, reaps the
    // child and reports. Forgetting the session then closes the command
    // channel, which stops the writer thread and drops the PTY.
    #[cfg(unix)]
    let input_manager = manager.clone();
    let manager = manager.clone();
    if let Some(watched) = watched {
        let (sink, ended) = (sink.clone(), ended.clone());
        std::thread::Builder::new()
            .name("pty-foreground".into())
            .spawn(move || watch(&watched, &sink, &ended))?;
    }
    std::thread::Builder::new()
        .name("pty-reader".into())
        .spawn(move || {
            let mut buffer = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        manager.record(id, |w| w.output(&buffer[..n]));
                        sink(TerminalEvent::Output(buffer[..n].to_vec()));
                    }
                }
            }
            ended.store(true, Ordering::Relaxed);
            let exit_code = child.wait().ok().map(|status| status.exit_code());
            let closed_here = closed.load(Ordering::Relaxed);
            // What it ran in may have ended under it (a container that
            // stopped): that is the news, not the shell's end. Asked before
            // the session is forgotten, so that it still counts as open.
            let underneath = if closed_here {
                None
            } else {
                check.and_then(|check| check(exit_code))
            };
            manager.forget(id);
            let typed = typed.load(Ordering::Relaxed);
            let error = underneath.or_else(|| {
                ended_at_once(exit_code, started.elapsed(), typed).then(|| {
                    let code = exit_code.unwrap_or_default();
                    Error::coded(
                        "exitedAtOnce",
                        format!("{name} ended as soon as it started, with code {code}"),
                        [("name", name.clone()), ("code", code.to_string())],
                    )
                    .describe()
                })
            });
            sink(TerminalEvent::Closed {
                exit_code,
                error,
                without_status: false,
                signal: None,
            });
        })?;

    std::thread::Builder::new()
        .name("pty-writer".into())
        .spawn(move || {
            while let Some(command) = commands.blocking_recv() {
                match command {
                    Command::Input(bytes) => {
                        typed_in.store(true, Ordering::Relaxed);
                        #[cfg(unix)]
                        if input_manager.is_recording(id) {
                            // Check the actual line discipline immediately before the write.
                            // A read failure, no echo, or a paste/control sequence fails closed.
                            let single =
                                std::str::from_utf8(&bytes).is_ok_and(|s| s.chars().count() == 1);
                            if single {
                                input_manager.record(id, |w| {
                                    if !w.wants_input() {
                                        return Ok(());
                                    }
                                    let echo = master.get_termios().map(|t| {
                                        t.local_flags.contains(nix::sys::termios::LocalFlags::ECHO)
                                    });
                                    w.input(echo, &bytes)
                                });
                            }
                        }
                        if writer
                            .write_all(&bytes)
                            .and_then(|_| writer.flush())
                            .is_err()
                        {
                            break;
                        }
                    }
                    Command::Resize(size) => {
                        let _ = master.resize(pty_size(size));
                    }
                    Command::Break => {}
                    Command::Close => {
                        typed_in.store(true, Ordering::Relaxed);
                        closed_in.store(true, Ordering::Relaxed);
                        if let Some(goodbye) = goodbye
                            && writer
                                .write_all(goodbye)
                                .and_then(|_| writer.flush())
                                .is_ok()
                        {
                            std::thread::sleep(GOODBYE_WITHIN);
                        }
                        let _ = killer.kill();
                        break;
                    }
                }
            }
        })?;

    Ok(id)
}

/// How often a local terminal is asked what runs in it: soon enough that a
/// program shows in the tab as it starts, and next to nothing to ask.
const WATCH_EVERY: Duration = Duration::from_millis(400);

/// Tells what runs in a terminal whenever it changes, until it ends.
fn watch(watched: &foreground::Watched, sink: &TerminalSink, ended: &AtomicBool) {
    let mut last = None;
    while !ended.load(Ordering::Relaxed) {
        let seen = watched.look();
        if last.as_ref() != Some(&seen) {
            sink(TerminalEvent::Process {
                program: seen.program.clone(),
                cwd: seen.cwd.clone(),
            });
            last = Some(seen);
        }
        std::thread::sleep(WATCH_EVERY);
    }
}

/// Whether a shell that ended with `exit_code` after `ran`, with nothing
/// typed into it, never got going.
fn ended_at_once(exit_code: Option<u32>, ran: Duration, typed: bool) -> bool {
    !typed && ran < AT_ONCE && exit_code.is_some_and(|code| code != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shell_that_fails_at_once_is_told_from_one_that_exits() {
        assert!(ended_at_once(Some(127), Duration::from_millis(30), false));
        assert!(!ended_at_once(Some(0), Duration::from_millis(30), false));
        assert!(!ended_at_once(Some(1), Duration::from_secs(5), false));
        assert!(!ended_at_once(None, Duration::from_millis(30), false));
        // `exit 3` typed quickly is the user's doing.
        assert!(!ended_at_once(Some(3), Duration::from_millis(300), true));
    }

    #[test]
    fn the_login_shell_starts_somewhere_that_is_there() {
        let launch = login_launch(Some(PathBuf::from("/elti/no/such/folder")));
        assert!(launch.cwd.is_dir());
        assert!(!launch.name.is_empty());
    }
}
