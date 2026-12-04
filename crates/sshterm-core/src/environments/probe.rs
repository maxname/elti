//! Running a small program for what it prints (`bash --version`,
//! `wsl.exe -l -q`), with a time limit: one that hangs or takes its time is
//! stopped, and what it would have said is not known.

// Versions are asked on macOS and Linux only; Windows reads them from the
// registry, iOS and Android have nothing to ask.
#![cfg_attr(not(unix), allow(dead_code))]
#![cfg_attr(any(target_os = "ios", target_os = "android"), allow(dead_code))]

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long a `--version` may take.
pub(crate) const VERSION_LIMIT: Duration = Duration::from_secs(2);

/// What a program printed and how it ended.
pub(crate) struct Printed {
    /// Read on Windows: `wsl.exe -l -q` fails when there is no distribution.
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// Runs `program` with no input and waits at most `limit` for it to end.
/// `None` when it could not be started or did not end in time (it is
/// stopped then).
pub(crate) fn run(program: &str, args: &[&str], limit: Duration) -> Option<Printed> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window flashing up for a moment.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().ok()?;
    // Read as it comes, so that a program with much to say is not held up
    // by a full pipe.
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut out = Vec::new();
            if let Some(mut pipe) = pipe {
                let mut buffer = [0u8; 4096];
                while let Ok(n) = pipe.read(&mut buffer) {
                    if n == 0 {
                        break;
                    }
                    // Enough for a version or a list of names.
                    if out.len() < 64 * 1024 {
                        out.extend_from_slice(&buffer[..n]);
                    }
                }
            }
            out
        })
    };
    let stdout = drain(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let stderr = drain(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                log::info!("{program} took longer than {limit:?}: stopped");
                return None;
            }
        }
    };
    Some(Printed {
        success: status.success(),
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

/// The version a program says it is: the first number with a dot in what it
/// printed (`zsh 5.9 (arm64-apple-darwin24.0)` → `5.9`; `GNU bash, version
/// 5.2.21(1)-release` → `5.2.21`).
pub(crate) fn version_in(text: &str) -> Option<String> {
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let chars: Vec<char> = line.chars().collect();
        let mut at = 0;
        while at < chars.len() {
            let starts =
                chars[at].is_ascii_digit() && (at == 0 || !chars[at - 1].is_alphanumeric());
            if !starts {
                at += 1;
                continue;
            }
            let end = (at..chars.len())
                .find(|&i| !(chars[i].is_ascii_digit() || chars[i] == '.'))
                .unwrap_or(chars.len());
            let run: String = chars[at..end].iter().collect();
            let run = run.trim_end_matches('.');
            if run.contains('.') {
                return Some(run.to_owned());
            }
            at = end;
        }
    }
    None
}

/// `5.2.21` → `5.2`: enough to tell two of the same shell apart.
pub(crate) fn short_version(version: &str) -> String {
    version.split('.').take(2).collect::<Vec<_>>().join(".")
}

/// The version of a shell, from `--version` (`-V` for tmux), or `None` when
/// it does not say in time.
pub(crate) fn shell_version(program: &str) -> Option<String> {
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let flag = match base {
        "tmux" => "-V",
        // These have no flag for it and would start reading commands.
        "sh" | "dash" | "ash" | "busybox" | "mksh" => return None,
        _ => "--version",
    };
    let printed = run(program, &[flag], VERSION_LIMIT)?;
    let text = String::from_utf8_lossy(&printed.stdout);
    version_in(&text).or_else(|| version_in(&String::from_utf8_lossy(&printed.stderr)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_read_from_what_shells_print() {
        let cases = [
            ("zsh 5.9 (arm64-apple-darwin24.0)", Some("5.9")),
            (
                "GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)\nCopyright (C) 2022",
                Some("5.2.21"),
            ),
            ("fish, version 3.7.1", Some("3.7.1")),
            ("0.99.1", Some("0.99.1")),
            ("tmux 3.4", Some("3.4")),
            ("PowerShell 7.4.6", Some("7.4.6")),
            ("\n\ntcsh 6.24.10 (Astron) 2023-04-14", Some("6.24.10")),
            ("version sh (AT&T Research) 93u+ 2012-08-01", None),
            ("x86_64 build", None),
            ("", None),
        ];
        for (text, version) in cases {
            assert_eq!(version_in(text).as_deref(), version, "{text:?}");
        }
        assert_eq!(short_version("5.2.21"), "5.2");
        assert_eq!(short_version("3"), "3");
    }

    #[cfg(unix)]
    #[test]
    fn a_program_that_takes_too_long_is_stopped() {
        let started = Instant::now();
        assert!(run("/bin/sh", &["-c", "sleep 30"], Duration::from_millis(200)).is_none());
        // Stopped at the limit, not when it would have ended.
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[cfg(unix)]
    #[test]
    fn what_a_program_prints_comes_back_with_how_it_ended() {
        let printed = run(
            "/bin/sh",
            &["-c", "echo out; echo err >&2; exit 3"],
            VERSION_LIMIT * 5,
        )
        .unwrap();
        assert!(!printed.success);
        assert_eq!(printed.stdout, b"out\n");
        assert_eq!(printed.stderr, b"err\n");
        assert!(run("/nonexistent/elti-probe", &[], VERSION_LIMIT).is_none());
        // A shell with nothing to read ends instead of waiting for input.
        assert!(run("/bin/sh", &[], VERSION_LIMIT * 5).is_some());
    }
}
