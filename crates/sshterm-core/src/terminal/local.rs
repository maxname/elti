//! A shell on this machine, in a pseudo-terminal. Desktop only: iOS has no
//! shell to run, so this module is not compiled there.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::Serialize;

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

/// The shells a new local terminal can run: the user's login shell, and
/// the others this computer has.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShells {
    /// What runs when no other shell is chosen.
    pub login: String,
    /// The others, as paths, without the login shell.
    pub others: Vec<String>,
}

/// The user's login shell.
fn login_shell() -> String {
    #[cfg(unix)]
    {
        let fallback = if cfg!(target_os = "macos") {
            "/bin/zsh"
        } else {
            "/bin/sh"
        };
        std::env::var("SHELL")
            .ok()
            .filter(|shell| !shell.trim().is_empty())
            .unwrap_or_else(|| fallback.to_string())
    }
    #[cfg(windows)]
    {
        "powershell.exe".to_owned()
    }
}

pub fn local_shells() -> LocalShells {
    let login = login_shell();
    #[cfg(unix)]
    let listed = std::fs::read_to_string("/etc/shells")
        .map(|text| shells_in(&text))
        .unwrap_or_default();
    #[cfg(windows)]
    let listed: Vec<String> = ["pwsh.exe", "powershell.exe", "cmd.exe"]
        .into_iter()
        .filter(|name| on_path(name))
        .map(str::to_owned)
        .collect();
    LocalShells {
        others: others_than(&login, listed, shell_exists),
        login,
    }
}

/// The shells `/etc/shells` lists, in its order: absolute paths, without
/// comments, blank lines and repeats.
#[cfg_attr(windows, allow(dead_code))]
fn shells_in(text: &str) -> Vec<String> {
    let mut shells: Vec<String> = Vec::new();
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or_default().trim();
        if line.starts_with('/') && !shells.iter().any(|known| known == line) {
            shells.push(line.to_owned());
        }
    }
    shells
}

/// `listed` without the login shell, without what is not there, and with
/// one name for each program (`/bin/bash` and `/usr/bin/bash` are often the
/// same file).
fn others_than(login: &str, listed: Vec<String>, exists: impl Fn(&str) -> bool) -> Vec<String> {
    let canonical =
        |path: &str| std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    let mut seen = vec![canonical(login)];
    let mut others = Vec::new();
    for shell in listed {
        if !exists(&shell) {
            continue;
        }
        let real = canonical(&shell);
        if seen.contains(&real) {
            continue;
        }
        seen.push(real);
        others.push(shell);
    }
    others
}

/// Whether a shell can be run: a file at its path, or on Windows a name
/// found on the PATH.
fn shell_exists(shell: &str) -> bool {
    let path = Path::new(shell);
    if path.is_absolute() {
        return path.is_file();
    }
    on_path(shell)
}

fn on_path(name: &str) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|paths| std::env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
}

/// What to run for the setting `chosen`: the shell chosen while it is there,
/// the login shell otherwise.
fn shell_to_run(chosen: &str) -> String {
    let chosen = chosen.trim();
    if !chosen.is_empty() && shell_exists(chosen) {
        return chosen.to_owned();
    }
    if !chosen.is_empty() {
        log::warn!("the shell {chosen} is not there: starting the login shell");
    }
    login_shell()
}

fn shell_command(chosen: &str) -> CommandBuilder {
    let shell = shell_to_run(chosen);
    #[cfg(unix)]
    {
        let mut command = CommandBuilder::new(shell);
        // A login shell, so that PATH and friends are set up even when the
        // app was started from the Finder with a bare environment.
        command.arg("-l");
        command
    }
    #[cfg(windows)]
    {
        CommandBuilder::new(shell)
    }
}

pub(super) fn spawn(
    manager: &Arc<TerminalManager>,
    size: TerminalSize,
    cwd: Option<PathBuf>,
    shell: &str,
    sink: TerminalSink,
) -> Result<TerminalId> {
    let pair = native_pty_system()
        .openpty(pty_size(size))
        .map_err(pty_error)?;

    let mut command = shell_command(shell);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shells_listed_are_paths_once_each() {
        let listed = shells_in(
            "# /etc/shells: valid login shells\n/bin/sh\n/bin/bash\n\n/usr/bin/bash # merged\n\
             /bin/bash\nnot-a-path\n  /usr/bin/fish  \n",
        );
        assert_eq!(
            listed,
            ["/bin/sh", "/bin/bash", "/usr/bin/bash", "/usr/bin/fish"]
        );
        assert!(shells_in("").is_empty());
    }

    #[test]
    fn the_login_shell_and_missing_shells_are_not_offered_again() {
        let listed = vec![
            "/bin/zsh".to_owned(),
            "/bin/bash".to_owned(),
            "/opt/gone/fish".to_owned(),
            "/bin/bash".to_owned(),
        ];
        let others = others_than("/bin/zsh", listed, |path| !path.contains("gone"));
        assert_eq!(others, ["/bin/bash"]);
    }

    #[test]
    fn a_shell_that_is_gone_starts_the_login_shell() {
        assert_eq!(shell_to_run(""), login_shell());
        assert_eq!(shell_to_run("   "), login_shell());
        assert_eq!(shell_to_run("/nonexistent/elti-shell"), login_shell());
        #[cfg(unix)]
        assert_eq!(shell_to_run("/bin/sh"), "/bin/sh");
    }
}
