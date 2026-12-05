//! "Install Command-Line Tool…": puts the `elti` that ships inside the app
//! within reach of a terminal and of MCP clients.
//!
//! The command is installed as a link in `~/.local/bin`, not as a copy: the
//! link keeps pointing at whatever version of the app is installed, the
//! binary stays inside the app bundle (and under its signature), and a
//! directory in the user's home needs no administrator password.
//!
//! Only macOS offers this (see `menu.rs`); the code below is plain Unix.
//! Phones have no `elti` at all (`capabilities.cli` is false there).

// Elsewhere the command answers that it is unsupported, and the Unix half
// stays unused.
#![cfg_attr(any(not(unix), mobile), allow(dead_code))]

use std::path::PathBuf;

use serde::Serialize;
use sshterm_core::error::Described;

/// The name of the sidecar next to the app's executable, and of the link.
const NAME: &str = "elti";
/// Where the link goes, under the user's home.
const BIN_DIR: &str = ".local/bin";

/// What the menu item did, or what is in its way.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Outcome {
    /// The link is in place.
    #[serde(rename_all = "camelCase")]
    Installed {
        /// The link itself: what to type, and what MCP clients are given.
        path: String,
        /// The binary inside this copy of the app that it points at.
        target: String,
        change: Change,
        /// How to make a terminal find the command, when it would not.
        path_hint: Option<PathHint>,
    },
    /// The name is taken by something Elti did not put there. Nothing was
    /// changed; the user decides whether it may be replaced.
    #[serde(rename_all = "camelCase")]
    Occupied {
        path: String,
        /// Where it points, if it is a link.
        links_to: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    /// There was nothing there.
    Created,
    /// A link into another copy of the app (or where the app used to be).
    Repointed,
    /// Someone else's file or link, which the user agreed to replace.
    Replaced,
    /// The link was already right.
    Unchanged,
}

/// The line that puts the link's directory on the PATH.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathHint {
    /// Whether the shell was asked and said the directory is missing. False
    /// when it did not answer: then the hint is a precaution.
    checked: bool,
    /// The directory the way the user would write it: `~/.local/bin`.
    dir: String,
    line: String,
    /// The start-up file the line belongs in, when the shell is one we know.
    file: Option<String>,
    /// A command to run once instead of a line to keep in a file (fish).
    once: bool,
}

/// The `elti` this copy of the app carries: the bundler puts a sidecar next
/// to the main executable, and so does `tauri dev`.
pub fn bundled() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let path = exe.parent()?.join(NAME);
    path.is_file().then_some(path)
}

/// Whether the menu item has anything to install. Only the macOS menu bar
/// offers the item.
#[cfg(target_os = "macos")]
pub fn available() -> bool {
    bundled().is_some()
}

/// A failure with the code the frontend words it by, and the English.
fn refusal<const N: usize>(
    code: &'static str,
    text: String,
    args: [(&'static str, String); N],
) -> Described {
    sshterm_core::Error::coded(code, text, args).describe()
}

#[cfg(any(not(unix), mobile))]
pub fn install(_home: &std::path::Path, _replace: bool) -> Result<Outcome, Described> {
    Err(refusal(
        "cli.unavailable",
        "Installing the command-line tool is not available on this system.".into(),
        [],
    ))
}

#[cfg(all(unix, desktop))]
pub use unix::install;

#[cfg(all(unix, desktop))]
mod unix {
    use std::ffi::OsStr;
    use std::io::{self, Read};
    use std::path::{Component, Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use std::{fs, thread};

    use sshterm_core::error::Described;

    use super::{BIN_DIR, Change, NAME, Outcome, PathHint, bundled, refusal};

    /// How long the user's shell gets to report its PATH. A shell with a
    /// heavy start-up file takes a few hundred milliseconds.
    const SHELL_LIMIT: Duration = Duration::from_secs(2);
    const MARK: &str = "__elti_path__";

    pub fn install(home: &Path, replace: bool) -> Result<Outcome, Described> {
        let source = bundled().ok_or_else(|| {
            refusal(
                "cli.notBundled",
                "This copy of Elti does not contain the elti command. Install a complete build \
                 of Elti, then try again."
                    .into(),
                [],
            )
        })?;
        // An app opened straight from a download runs from a random,
        // read-only place that is gone after a restart.
        if source
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation")
        {
            return Err(refusal(
                "cli.translocated",
                "macOS is running Elti from a temporary copy, because it was opened straight \
                 from the download. Move Elti to the Applications folder, open it from there, \
                 then install the command again."
                    .into(),
                [],
            ));
        }
        if home.as_os_str().is_empty() {
            return Err(refusal(
                "cli.noHome",
                "Elti could not find your home folder.".into(),
                [],
            ));
        }

        let dir = home.join(BIN_DIR);
        // Ask the shell while the link is being made: it is the slow part.
        let shell = std::env::var_os("SHELL").map(PathBuf::from);
        let asking = shell
            .clone()
            .map(|shell| thread::spawn(move || shell_path(&shell)));

        let linked = link(&source, &dir, replace)?;
        let dest = dir.join(NAME);
        let change = match linked {
            Linked::Done(change) => change,
            Linked::Occupied { links_to } => {
                return Ok(Outcome::Occupied {
                    path: shown(&dest),
                    links_to: links_to.as_deref().map(shown),
                });
            }
        };

        let path = asking.and_then(|asking| asking.join().ok().flatten());
        let on_path = path.as_deref().map(|path| lists(path, &dir));
        Ok(Outcome::Installed {
            path: shown(&dest),
            target: shown(&source),
            change,
            path_hint: (on_path != Some(true)).then(|| hint(shell.as_deref(), on_path.is_some())),
        })
    }

    fn shown(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    // ---- the link ---------------------------------------------------------

    #[derive(Debug, PartialEq)]
    pub(super) enum Linked {
        Done(Change),
        /// Not ours and not allowed to be replaced. Nothing was touched.
        Occupied {
            links_to: Option<PathBuf>,
        },
    }

    /// Makes `dir/elti` a link to `source`.
    ///
    /// Running it again changes nothing. A link that Elti made earlier, for
    /// another copy of the app or for where the app used to be, is pointed at
    /// this one. Anything else with the name is left alone unless `replace`,
    /// and a folder is never replaced.
    pub(super) fn link(source: &Path, dir: &Path, replace: bool) -> Result<Linked, Described> {
        fs::create_dir_all(dir)
            .map_err(|e| io_refusal("cli.cannotCreateDir", "Cannot create", dir, e))?;
        let dest = dir.join(NAME);
        let failed =
            |e: io::Error| io_refusal("cli.cannotLink", "Cannot create the link", &dest, e);

        let found = match fs::symlink_metadata(&dest) {
            Ok(found) => found,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                // No temporary name here: if something appears in between,
                // this fails instead of replacing it.
                std::os::unix::fs::symlink(source, &dest).map_err(failed)?;
                return Ok(Linked::Done(Change::Created));
            }
            Err(e) => return Err(io_refusal("cli.cannotInspect", "Cannot look at", &dest, e)),
        };

        let change = if found.file_type().is_symlink() {
            let target = fs::read_link(&dest).map_err(failed)?;
            let target = if target.is_absolute() {
                target
            } else {
                dir.join(target)
            };
            if same_file(&target, source) {
                return Ok(Linked::Done(Change::Unchanged));
            }
            if is_ours(&target) {
                Change::Repointed
            } else if replace {
                Change::Replaced
            } else {
                return Ok(Linked::Occupied {
                    links_to: Some(target),
                });
            }
        } else if found.is_dir() {
            return Err(refusal(
                "cli.folderInTheWay",
                format!(
                    "{} is a folder. Move it out of the way, then try again.",
                    dest.display()
                ),
                [("path", dest.display().to_string())],
            ));
        } else if replace {
            Change::Replaced
        } else {
            return Ok(Linked::Occupied { links_to: None });
        };

        // The new link takes the old one's place in one step, so the command
        // is never missing, and a failure leaves the old one where it was.
        let fresh = dir.join(format!(".{NAME}.{}.new", std::process::id()));
        let _ = fs::remove_file(&fresh);
        std::os::unix::fs::symlink(source, &fresh).map_err(failed)?;
        if let Err(e) = fs::rename(&fresh, &dest) {
            let _ = fs::remove_file(&fresh);
            return Err(failed(e));
        }
        Ok(Linked::Done(change))
    }

    /// "Cannot create /path: reason.", the reason in its own words.
    fn io_refusal(code: &'static str, what: &str, path: &Path, error: io::Error) -> Described {
        let path = path.display().to_string();
        let reason = error.to_string();
        sshterm_core::Error::coded(
            code,
            format!("{what} {path}: {reason}."),
            [("path", path), ("reason", reason)],
        )
        .because(&sshterm_core::Error::Io(error))
        .describe()
    }

    fn same_file(a: &Path, b: &Path) -> bool {
        a == b
            || match (fs::canonicalize(a), fs::canonicalize(b)) {
                (Ok(a), Ok(b)) => a == b,
                _ => false,
            }
    }

    /// Whether a link target is the `elti` inside some copy of an app bundle:
    /// `…/Something.app/Contents/MacOS/elti`. It may no longer exist, which
    /// is what a moved app leaves behind, so only the path can be judged.
    fn is_ours(target: &Path) -> bool {
        let mut up = target.components().rev().map(Component::as_os_str);
        up.next() == Some(OsStr::new(NAME))
            && up.next() == Some(OsStr::new("MacOS"))
            && up.next() == Some(OsStr::new("Contents"))
            && up
                .next()
                .is_some_and(|bundle| Path::new(bundle).extension() == Some(OsStr::new("app")))
    }

    // ---- the PATH ---------------------------------------------------------

    /// The PATH a new terminal window would have, from the user's own shell
    /// started the way a terminal starts it. The app's own PATH says nothing:
    /// opened from the Finder it has the bare system one.
    fn shell_path(shell: &Path) -> Option<String> {
        let mut child = Command::new(shell)
            .args(["-l", "-i", "-c"])
            .arg(format!("printf '%s%s%s' {MARK} \"$PATH\" {MARK}"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let mut output = child.stdout.take()?;

        // Read piece by piece and stop at the second mark: a start-up file
        // may leave a background program holding the pipe open for good.
        let (pieces, arriving) = mpsc::channel();
        thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while let Ok(n) = output.read(&mut buffer) {
                if n == 0 || pieces.send(buffer[..n].to_vec()).is_err() {
                    break;
                }
            }
        });

        let deadline = Instant::now() + SHELL_LIMIT;
        let mut seen = Vec::new();
        let path = loop {
            if let Some(path) = between_marks(&seen) {
                break Some(path);
            }
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                break None;
            };
            match arriving.recv_timeout(left) {
                Ok(piece) => seen.extend(piece),
                Err(_) => break None,
            }
        };
        let _ = child.kill();
        let _ = child.wait();
        path
    }

    /// What the shell printed between the two marks; start-up files may have
    /// printed anything before and after.
    pub(super) fn between_marks(output: &[u8]) -> Option<String> {
        let text = String::from_utf8_lossy(output);
        let start = text.find(MARK)? + MARK.len();
        let end = start + text[start..].find(MARK)?;
        Some(text[start..end].to_string())
    }

    /// Whether `path` (a PATH value) lists `dir`.
    pub(super) fn lists(path: &str, dir: &Path) -> bool {
        path.split(':')
            .filter(|entry| !entry.is_empty())
            .any(|entry| same_file(Path::new(entry.trim_end_matches('/')), dir))
    }

    pub(super) fn hint(shell: Option<&Path>, checked: bool) -> PathHint {
        let dir = format!("~/{BIN_DIR}");
        let export = format!("export PATH=\"$HOME/{BIN_DIR}:$PATH\"");
        let (line, file, once) = match shell.and_then(Path::file_name).and_then(OsStr::to_str) {
            Some("zsh") => (export, Some("~/.zshrc"), false),
            // Terminal windows on macOS start bash as a login shell.
            Some("bash") => (export, Some("~/.bash_profile"), false),
            Some("fish") => (format!("fish_add_path {dir}"), None, true),
            _ => (export, None, false),
        };
        PathHint {
            checked,
            dir,
            line,
            file: file.map(str::to_string),
            once,
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::unix::{Linked, between_marks, hint, link, lists};
    use super::*;

    /// A scratch directory that removes itself, holding a stand-in for the
    /// app bundle and the directory the link goes into.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "elti-cli-install-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        /// A stand-in for `Name.app/Contents/MacOS/elti`.
        fn app(&self, name: &str) -> PathBuf {
            let macos = self.0.join(name).join("Contents/MacOS");
            fs::create_dir_all(&macos).unwrap();
            let binary = macos.join(NAME);
            fs::write(&binary, name).unwrap();
            binary
        }

        fn bin(&self) -> PathBuf {
            self.0.join("home/.local/bin")
        }

        fn dest(&self) -> PathBuf {
            self.bin().join(NAME)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn done(change: Change) -> Result<Linked, Described> {
        Ok(Linked::Done(change))
    }

    #[test]
    fn creates_the_directory_and_the_link() {
        let scratch = Scratch::new();
        let source = scratch.app("Elti.app");

        assert_eq!(link(&source, &scratch.bin(), false), done(Change::Created));
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), source);
        assert_eq!(fs::read_to_string(scratch.dest()).unwrap(), "Elti.app");
    }

    #[test]
    fn a_second_run_changes_nothing() {
        let scratch = Scratch::new();
        let source = scratch.app("Elti.app");
        link(&source, &scratch.bin(), false).unwrap();

        assert_eq!(
            link(&source, &scratch.bin(), false),
            done(Change::Unchanged)
        );
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), source);
        // Nothing is left behind next to the link.
        assert_eq!(fs::read_dir(scratch.bin()).unwrap().count(), 1);
    }

    #[test]
    fn a_link_into_another_copy_of_the_app_is_repointed() {
        let scratch = Scratch::new();
        let old = scratch.app("Old/Elti.app");
        let new = scratch.app("New/Elti.app");
        link(&old, &scratch.bin(), false).unwrap();

        assert_eq!(link(&new, &scratch.bin(), false), done(Change::Repointed));
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), new);
    }

    #[test]
    fn a_link_to_where_the_app_used_to_be_is_repointed() {
        let scratch = Scratch::new();
        let source = scratch.app("Elti.app");
        fs::create_dir_all(scratch.bin()).unwrap();
        symlink("/nowhere/Elti.app/Contents/MacOS/elti", scratch.dest()).unwrap();

        assert_eq!(
            link(&source, &scratch.bin(), false),
            done(Change::Repointed)
        );
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), source);
    }

    #[test]
    fn someone_elses_file_is_kept_until_the_user_agrees() {
        let scratch = Scratch::new();
        let source = scratch.app("Elti.app");
        fs::create_dir_all(scratch.bin()).unwrap();
        fs::write(scratch.dest(), "mine").unwrap();

        assert_eq!(
            link(&source, &scratch.bin(), false),
            Ok(Linked::Occupied { links_to: None })
        );
        assert_eq!(fs::read_to_string(scratch.dest()).unwrap(), "mine");

        assert_eq!(link(&source, &scratch.bin(), true), done(Change::Replaced));
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), source);
    }

    #[test]
    fn someone_elses_link_is_kept_until_the_user_agrees() {
        let scratch = Scratch::new();
        let source = scratch.app("Elti.app");
        // What someone who builds from source would have made by hand.
        let built = scratch.0.join("target/release/elti");
        fs::create_dir_all(built.parent().unwrap()).unwrap();
        fs::write(&built, "built").unwrap();
        fs::create_dir_all(scratch.bin()).unwrap();
        symlink(&built, scratch.dest()).unwrap();

        assert_eq!(
            link(&source, &scratch.bin(), false),
            Ok(Linked::Occupied {
                links_to: Some(built.clone())
            })
        );
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), built);

        assert_eq!(link(&source, &scratch.bin(), true), done(Change::Replaced));
        assert_eq!(fs::read_link(scratch.dest()).unwrap(), source);
        // The file the old link pointed at is not touched.
        assert_eq!(fs::read_to_string(&built).unwrap(), "built");
    }

    #[test]
    fn a_folder_is_never_replaced() {
        let scratch = Scratch::new();
        let source = scratch.app("Elti.app");
        fs::create_dir_all(scratch.dest().join("inside")).unwrap();

        assert!(link(&source, &scratch.bin(), true).is_err());
        assert!(scratch.dest().join("inside").is_dir());
    }

    #[test]
    fn finds_the_path_among_what_a_start_up_file_prints() {
        let output = b"Welcome back!\n__elti_path__/usr/bin:/bin__elti_path__\n";
        assert_eq!(between_marks(output).as_deref(), Some("/usr/bin:/bin"));
        assert_eq!(between_marks(b"__elti_path__/usr/bin"), None);
        assert_eq!(between_marks(b""), None);
    }

    #[test]
    fn knows_whether_the_path_lists_the_directory() {
        let scratch = Scratch::new();
        let bin = scratch.bin();
        fs::create_dir_all(&bin).unwrap();
        let listed = format!("/usr/bin:{}/:/bin", bin.display());

        assert!(lists(&listed, &bin));
        assert!(!lists("/usr/bin:/bin", &bin));
        assert!(!lists("", &bin));
    }

    #[test]
    fn the_hint_fits_the_shell() {
        let zsh = hint(Some(Path::new("/bin/zsh")), true);
        assert_eq!(zsh.line, "export PATH=\"$HOME/.local/bin:$PATH\"");
        assert_eq!(zsh.file.as_deref(), Some("~/.zshrc"));

        let fish = hint(Some(Path::new("/opt/homebrew/bin/fish")), true);
        assert_eq!(fish.line, "fish_add_path ~/.local/bin");
        assert!(fish.once && fish.file.is_none());

        let unknown = hint(None, false);
        assert!(!unknown.checked && unknown.file.is_none() && !unknown.once);
    }
}
