//! A shell on this machine, in a pseudo-terminal. Desktop only: iOS has no
//! shell to run, so this module is not compiled there.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};

use super::{Command, TerminalEvent, TerminalId, TerminalManager, TerminalSink, TerminalSize};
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

fn shell_command() -> CommandBuilder {
    #[cfg(unix)]
    {
        let fallback = if cfg!(target_os = "macos") {
            "/bin/zsh"
        } else {
            "/bin/sh"
        };
        let shell = std::env::var("SHELL").unwrap_or_else(|_| fallback.to_string());
        let mut command = CommandBuilder::new(shell);
        // A login shell, so that PATH and friends are set up even when the
        // app was started from the Finder with a bare environment.
        command.arg("-l");
        command
    }
    #[cfg(windows)]
    {
        CommandBuilder::new("powershell.exe")
    }
}

pub(super) fn spawn(
    manager: &Arc<TerminalManager>,
    size: TerminalSize,
    cwd: Option<PathBuf>,
    sink: TerminalSink,
) -> Result<TerminalId> {
    let pair = native_pty_system()
        .openpty(pty_size(size))
        .map_err(pty_error)?;

    let mut command = shell_command();
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "Elti");
    if std::env::var_os("LANG").is_none() {
        command.env("LANG", "en_US.UTF-8");
    }
    if let Some(cwd) = cwd.filter(|dir| dir.is_dir()) {
        command.cwd(cwd);
    }

    let mut child = pair.slave.spawn_command(command).map_err(pty_error)?;
    drop(pair.slave);
    let mut killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(pty_error)?;
    let mut writer = pair.master.take_writer().map_err(pty_error)?;
    let master = pair.master;

    let (id, mut commands) = manager.register();

    // PTY I/O is blocking, so each direction gets a thread. The reader owns
    // the end of the session: when the shell exits it sees EOF, reaps the
    // child and reports. Forgetting the session then closes the command
    // channel, which stops the writer thread and drops the PTY.
    let manager = manager.clone();
    std::thread::Builder::new()
        .name("pty-reader".into())
        .spawn(move || {
            let mut buffer = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => sink(TerminalEvent::Output(buffer[..n].to_vec())),
                }
            }
            let exit_code = child.wait().ok().map(|status| status.exit_code());
            manager.forget(id);
            sink(TerminalEvent::Closed {
                exit_code,
                error: None,
            });
        })?;

    std::thread::Builder::new()
        .name("pty-writer".into())
        .spawn(move || {
            while let Some(command) = commands.blocking_recv() {
                match command {
                    Command::Input(bytes) => {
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
                    Command::Close => {
                        let _ = killer.kill();
                        break;
                    }
                }
            }
        })?;

    Ok(id)
}
