//! What runs in a local terminal now, and in which folder, for the tab's
//! name: the program in the terminal's foreground (`vim`, `htop`), or none
//! while the shell itself waits at its prompt.
//!
//! On Unix the terminal knows its foreground process group (`tcgetpgrp` on
//! the PTY, as iTerm2, WezTerm and VS Code ask); its leader is the program,
//! and its working folder (`/proc/…/cwd`, `proc_pidinfo` on macOS) the
//! folder. Windows has no foreground group: the newest process the shell
//! started under ConPTY is the program, and the folder is left to what the
//! shell says (OSC 7 or OSC 9;9), as PowerShell keeps its own.

use std::path::{Path, PathBuf};

/// What was seen running in a terminal.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Seen {
    /// The program in the foreground, `None` while the shell waits.
    pub program: Option<String>,
    /// The folder the foreground process is in, where it can be known.
    pub cwd: Option<PathBuf>,
}

/// The shell a local terminal started, and how to ask about it.
pub(super) struct Watched {
    /// The process started in the PTY.
    pid: u32,
    /// Whether it is a shell, whose folder is the terminal's: a program in
    /// a container (`docker exec`) or WSL lives in folders of its own.
    #[cfg(unix)]
    shell: bool,
    /// The PTY's controller, kept open for as long as it is watched.
    #[cfg(unix)]
    tty: std::os::fd::OwnedFd,
}

impl Watched {
    /// `tty`: the PTY's controller; it is duplicated, so that it stays valid
    /// however the session closes its own.
    #[cfg(unix)]
    pub(super) fn new(pid: u32, program: &Path, tty: std::os::fd::RawFd) -> Option<Self> {
        use std::os::fd::{BorrowedFd, OwnedFd};
        // SAFETY: the caller's descriptor is open for the length of this call.
        let borrowed = unsafe { BorrowedFd::borrow_raw(tty) };
        let tty: OwnedFd = borrowed.try_clone_to_owned().ok()?;
        Some(Self {
            pid,
            shell: is_shell(program),
            tty,
        })
    }

    #[cfg(windows)]
    pub(super) fn new(pid: u32, _program: &Path) -> Option<Self> {
        Some(Self { pid })
    }

    /// What runs in the terminal now.
    pub(super) fn look(&self) -> Seen {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            // SAFETY: the descriptor is ours and open.
            let group = unsafe { libc::tcgetpgrp(self.tty.as_raw_fd()) };
            let leader = u32::try_from(group).ok().filter(|&pid| pid > 0);
            let foreground = leader.unwrap_or(self.pid);
            let program = leader
                .filter(|&pid| pid != self.pid)
                .and_then(unix::name_of);
            let cwd = if self.shell {
                unix::cwd_of(foreground).or_else(|| unix::cwd_of(self.pid))
            } else {
                None
            };
            Seen { program, cwd }
        }
        #[cfg(windows)]
        {
            Seen {
                program: windows::newest_child(self.pid),
                cwd: None,
            }
        }
    }
}

/// Whether `program` is a shell people type commands into.
#[cfg_attr(windows, allow(dead_code))]
fn is_shell(program: &Path) -> bool {
    let path = program.to_string_lossy().to_ascii_lowercase();
    let name = base_name(&path);
    let name = name.strip_suffix(".exe").unwrap_or(name);
    matches!(
        name.trim_start_matches('-'),
        "sh" | "bash"
            | "zsh"
            | "fish"
            | "dash"
            | "ksh"
            | "mksh"
            | "tcsh"
            | "csh"
            | "nu"
            | "xonsh"
            | "elvish"
            | "pwsh"
            | "powershell"
            | "cmd"
    )
}

/// A program's name from its command line: the file name of the first
/// word, without a login shell's `-`. A script run by an interpreter from a
/// folder of commands (`node /usr/bin/npm`) is named after the script.
pub fn program_name(args: &[String]) -> Option<String> {
    let first = args.first()?;
    let name = base_name(first).trim_start_matches('-').to_owned();
    if name.is_empty() {
        return None;
    }
    let interpreter = matches!(name.as_str(), "node" | "ruby" | "perl")
        || name.starts_with("python")
        || name == "bun";
    if interpreter
        && let Some(script) = args.get(1).filter(|arg| {
            !arg.starts_with('-') && (arg.contains("/bin/") || arg.contains("/.bin/"))
        })
    {
        let script = base_name(script);
        if !script.is_empty() {
            return Some(script.to_owned());
        }
    }
    Some(name)
}

fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

#[cfg(unix)]
mod unix {
    use std::path::PathBuf;

    #[cfg(any(target_os = "linux", target_os = "android"))]
    pub fn name_of(pid: u32) -> Option<String> {
        let line = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let args: Vec<String> = line
            .split(|&b| b == 0)
            .filter(|arg| !arg.is_empty())
            .map(|arg| String::from_utf8_lossy(arg).into_owned())
            .collect();
        super::program_name(&args).or_else(|| {
            let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
            Some(comm.trim().to_owned()).filter(|name| !name.is_empty())
        })
    }

    #[cfg(any(target_os = "linux", target_os = "android"))]
    pub fn cwd_of(pid: u32) -> Option<PathBuf> {
        std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
    }

    #[cfg(target_os = "macos")]
    pub fn name_of(pid: u32) -> Option<String> {
        let pid = i32::try_from(pid).ok()?;
        let mut buffer = [0u8; 4 * libc::MAXPATHLEN as usize];
        // SAFETY: the buffer is as long as said.
        let len =
            unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        let path = if len > 0 {
            String::from_utf8_lossy(&buffer[..len as usize]).into_owned()
        } else {
            // SAFETY: as above; proc_name writes a name of at most 2 * MAXCOMLEN.
            let len =
                unsafe { libc::proc_name(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
            if len <= 0 {
                return None;
            }
            String::from_utf8_lossy(&buffer[..len as usize]).into_owned()
        };
        super::program_name(&[path])
    }

    #[cfg(target_os = "macos")]
    pub fn cwd_of(pid: u32) -> Option<PathBuf> {
        use std::ffi::CStr;
        use std::os::unix::ffi::OsStrExt;
        let pid = i32::try_from(pid).ok()?;
        let mut info = std::mem::MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
        let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as i32;
        // SAFETY: the buffer is a `proc_vnodepathinfo`, as long as said.
        let written = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDVNODEPATHINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if written != size {
            return None;
        }
        // SAFETY: the kernel filled it in whole.
        let info = unsafe { info.assume_init() };
        // SAFETY: `vip_path` is MAXPATHLEN bytes, NUL-terminated by the kernel.
        let bytes: &[u8; libc::MAXPATHLEN as usize] =
            unsafe { &*std::ptr::from_ref(&info.pvi_cdir.vip_path).cast() };
        let path = CStr::from_bytes_until_nul(bytes).ok()?;
        let path = std::ffi::OsStr::from_bytes(path.to_bytes());
        (!path.is_empty()).then(|| PathBuf::from(path))
    }

    #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
    pub fn name_of(_pid: u32) -> Option<String> {
        None
    }

    #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
    pub fn cwd_of(_pid: u32) -> Option<PathBuf> {
        None
    }
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };

    /// Processes the console host starts beside a program, never one itself.
    const HELPERS: [&str; 4] = [
        "conhost.exe",
        "openconsole.exe",
        "wslhost.exe",
        "wslrelay.exe",
    ];

    /// The name of the newest program `shell` started, if one runs.
    pub fn newest_child(shell: u32) -> Option<String> {
        // SAFETY: a snapshot of the processes, closed below.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
            return None;
        }
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut newest: Option<(u32, String)> = None;
        // SAFETY: the entry is as long as it says.
        let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
        while more {
            if entry.th32ParentProcessID == shell {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let exe = String::from_utf16_lossy(&entry.szExeFile[..len]);
                let lower = exe.to_ascii_lowercase();
                // Process ids grow until they wrap: the larger is most likely the newer.
                if !HELPERS.contains(&lower.as_str())
                    && newest
                        .as_ref()
                        .is_none_or(|(pid, _)| entry.th32ProcessID > *pid)
                {
                    newest = Some((entry.th32ProcessID, exe));
                }
            }
            // SAFETY: as above.
            more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
        }
        // SAFETY: the snapshot is ours.
        unsafe { CloseHandle(snapshot) };
        let (_, exe) = newest?;
        let stem = exe
            .strip_suffix(".exe")
            .or_else(|| exe.strip_suffix(".EXE"))
            .unwrap_or(&exe);
        Some(stem.to_owned()).filter(|name| !name.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| (*w).to_owned()).collect()
    }

    #[test]
    fn programs_are_named_after_what_was_run() {
        assert_eq!(
            program_name(&args(&["/usr/bin/vim", "notes.md"])).as_deref(),
            Some("vim")
        );
        assert_eq!(program_name(&args(&["-bash"])).as_deref(), Some("bash"));
        assert_eq!(program_name(&args(&["htop"])).as_deref(), Some("htop"));
        // A command written in a script language is named after the command.
        assert_eq!(
            program_name(&args(&["node", "/usr/local/bin/npm", "test"])).as_deref(),
            Some("npm")
        );
        assert_eq!(
            program_name(&args(&["python3.12", "/home/dev/.local/bin/http"])).as_deref(),
            Some("http")
        );
        // A script of one's own is the interpreter's.
        assert_eq!(
            program_name(&args(&["python3", "manage.py"])).as_deref(),
            Some("python3")
        );
        assert_eq!(
            program_name(&args(&["C:\\Tools\\vim.exe"])).as_deref(),
            Some("vim.exe")
        );
        assert_eq!(program_name(&[]), None);
    }

    #[test]
    fn shells_are_told_from_other_programs() {
        assert!(is_shell(Path::new("/bin/zsh")));
        assert!(is_shell(Path::new(
            "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
        )));
        assert!(!is_shell(Path::new("/usr/local/bin/docker")));
        assert!(!is_shell(Path::new("C:\\Windows\\System32\\wsl.exe")));
    }

    /// A shell in a real PTY runs `sleep`: the terminal names it, and names
    /// nothing again once it is over.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn the_program_in_the_foreground_is_seen() {
        use std::io::Write;
        use std::time::{Duration, Instant};

        use portable_pty::{CommandBuilder, PtySize, native_pty_system};

        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let folder = std::env::temp_dir().canonicalize().unwrap();
        let mut command = CommandBuilder::new("/bin/sh");
        command.cwd(&folder);
        command.env("PS1", "$ ");
        let mut child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while matches!(std::io::Read::read(&mut reader, &mut buffer), Ok(n) if n > 0) {}
        });
        let mut writer = pair.master.take_writer().unwrap();
        let watched = Watched::new(
            child.process_id().unwrap(),
            Path::new("/bin/sh"),
            pair.master.as_raw_fd().unwrap(),
        )
        .unwrap();

        let wait_for = |want: Option<&str>| {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let seen = watched.look();
                if seen.program.as_deref() == want {
                    return seen;
                }
                assert!(Instant::now() < deadline, "wanted {want:?}, saw {seen:?}");
                std::thread::sleep(Duration::from_millis(50));
            }
        };
        let idle = wait_for(None);
        assert_eq!(
            idle.cwd.as_deref(),
            Some(folder.as_path()),
            "the shell's folder"
        );

        writer.write_all(b"sleep 30\n").unwrap();
        writer.flush().unwrap();
        let running = wait_for(Some("sleep"));
        assert_eq!(running.cwd.as_deref(), Some(folder.as_path()));

        // Ctrl+C ends it; the shell is back at its prompt.
        writer.write_all(b"\x03").unwrap();
        writer.flush().unwrap();
        wait_for(None);

        writer.write_all(b"exit\n").unwrap();
        writer.flush().unwrap();
        let _ = child.wait();
    }
}
