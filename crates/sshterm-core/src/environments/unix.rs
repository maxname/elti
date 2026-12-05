//! Shells on macOS and Linux: the login shell (`$SHELL`) and those
//! `/etc/shells` lists, each program once. On Android, the system's `sh`.
//! The reading is plain functions over text and a file system, so that it is
//! tested the same on every platform.

// Android lists its one shell without reading `/etc/shells`; iOS has none.
#![cfg_attr(
    any(not(unix), target_os = "android", target_os = "ios"),
    allow(dead_code)
)]

use std::path::{Path, PathBuf};

use super::{Found, Group, probe};

/// Listed in `/etc/shells` on some systems, but no shell to work in.
const NOT_SHELLS: &[&str] = &[
    "nologin",
    "false",
    "true",
    "git-shell",
    "rssh",
    "scponly",
    "sync",
];

/// The shells `/etc/shells` lists, in its order: absolute paths, without
/// comments, blank lines and repeats.
pub(crate) fn shells_in(text: &str) -> Vec<String> {
    let mut shells: Vec<String> = Vec::new();
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or_default().trim();
        if line.starts_with('/') && !shells.iter().any(|known| known == line) {
            shells.push(line.to_owned());
        }
    }
    shells
}

/// What looking needs of the file system, so that tests can stand in for it.
pub(crate) trait Files {
    /// A file there that this user may run.
    fn runnable(&self, path: &str) -> bool;
    /// The file a path comes to, through every link.
    fn real(&self, path: &str) -> PathBuf;
}

pub(crate) struct RealFiles;

impl Files for RealFiles {
    fn runnable(&self, path: &str) -> bool {
        runnable(Path::new(path))
    }

    fn real(&self, path: &str) -> PathBuf {
        std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path))
    }
}

/// A file at `path` that this user may run.
pub(crate) fn runnable(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        metadata.is_file()
    }
}

/// A shell to offer, before its version is known.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub path: String,
    pub found_by: &'static str,
    pub login: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Candidates {
    pub shells: Vec<Candidate>,
    /// `$SHELL` names something that cannot be run.
    pub login_missing: Option<String>,
}

/// The login shell first, then the listed ones in their order: only those
/// that can be run, and one name for each program (`/bin/bash` and
/// `/usr/bin/bash` are often the same file). When `$SHELL` is unset or names
/// nothing that runs, the login shell is the system's usual one.
pub(crate) fn candidates(
    shell_var: Option<&str>,
    listed: Vec<String>,
    files: &dyn Files,
    mac: bool,
) -> Candidates {
    let mut out = Candidates::default();
    let wanted = shell_var.map(str::trim).filter(|shell| !shell.is_empty());
    let login = match wanted {
        Some(shell) if shell.starts_with('/') && files.runnable(shell) => {
            Some((shell.to_owned(), "$SHELL"))
        }
        other => {
            if let Some(shell) = other {
                out.login_missing = Some(shell.to_owned());
            }
            let usual: &[&str] = if mac {
                &["/bin/zsh", "/bin/bash", "/bin/sh"]
            } else {
                &["/bin/bash", "/bin/sh"]
            };
            usual
                .iter()
                .find(|path| files.runnable(path))
                .map(|path| ((*path).to_owned(), "/etc/shells"))
        }
    };
    let mut seen: Vec<PathBuf> = Vec::new();
    if let Some((path, found_by)) = login {
        seen.push(files.real(&path));
        out.shells.push(Candidate {
            path,
            found_by,
            login: true,
        });
    }
    for path in listed {
        let base = path.rsplit('/').next().unwrap_or_default();
        if NOT_SHELLS.contains(&base) || !files.runnable(&path) {
            continue;
        }
        let real = files.real(&path);
        if seen.contains(&real) {
            continue;
        }
        seen.push(real);
        out.shells.push(Candidate {
            path,
            found_by: "/etc/shells",
            login: false,
        });
    }
    out
}

/// Names for the shells: the program's name, with the version where two
/// share one (`bash 5.2`, `bash 3.2`), or else the folder.
pub(crate) fn names(shells: &[(String, Option<String>)]) -> Vec<String> {
    let base = |path: &str| path.rsplit('/').next().unwrap_or(path).to_owned();
    shells
        .iter()
        .map(|(path, version)| {
            let name = base(path);
            let twins: Vec<&(String, Option<String>)> = shells
                .iter()
                .filter(|(other, _)| base(other) == name)
                .collect();
            if twins.len() < 2 {
                return name;
            }
            let short = version.as_deref().map(probe::short_version);
            let unique = short.as_ref().is_some_and(|short| {
                twins
                    .iter()
                    .filter(|(_, v)| v.as_deref().map(probe::short_version).as_ref() == Some(short))
                    .count()
                    == 1
            });
            match short {
                Some(short) if unique => format!("{name} {short}"),
                _ => {
                    let folder = Path::new(path)
                        .parent()
                        .map(|p| p.display().to_string())
                        .unwrap_or_default();
                    format!("{name} ({folder})")
                }
            }
        })
        .collect()
}

pub(crate) fn found(
    candidates: Candidates,
    versions: Vec<Option<String>>,
) -> (Vec<Found>, Option<String>) {
    let named: Vec<(String, Option<String>)> = candidates
        .shells
        .iter()
        .zip(versions)
        .map(|(shell, version)| (shell.path.clone(), version))
        .collect();
    let names = names(&named);
    let found = candidates
        .shells
        .into_iter()
        .zip(named)
        .zip(names)
        .map(|((shell, (_, version)), name)| Found {
            key: format!("shell:{}", shell.path),
            group: Group::Local,
            group_label: None,
            name,
            program: shell.path,
            // A login shell, so that PATH and friends are set up even when
            // Elti was started from the Finder with a bare environment.
            args: vec!["-l".into()],
            cwd: None,
            env: Vec::new(),
            version,
            found_by: if shell.login && shell.found_by == "$SHELL" {
                "$SHELL".into()
            } else {
                shell.found_by.into()
            },
            first_choice: shell.login,
            hidden_why: None,
            wsl: None,
        })
        .collect();
    (found, candidates.login_missing)
}

/// The shells of this Mac or Linux computer, with their versions (asked
/// for all at once, each with its time limit).
#[cfg(all(unix, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn discover() -> super::Discovery {
    let shell_var = std::env::var("SHELL").ok();
    let listed = std::fs::read_to_string("/etc/shells")
        .map(|text| shells_in(&text))
        .unwrap_or_default();
    let candidates = candidates(
        shell_var.as_deref(),
        listed,
        &RealFiles,
        cfg!(target_os = "macos"),
    );
    let versions = std::thread::scope(|scope| {
        let asks: Vec<_> = candidates
            .shells
            .iter()
            .map(|shell| scope.spawn(|| probe::shell_version(&shell.path)))
            .collect();
        asks.into_iter()
            .map(|ask| ask.join().unwrap_or(None))
            .collect()
    });
    let (found, login_missing) = found(candidates, versions);
    super::Discovery {
        found,
        checked_at: 0,
        login_missing,
    }
}

/// Android: the system's `sh`, which runs as the app, without root.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(super) fn android() -> Vec<Found> {
    const SH: &str = "/system/bin/sh";
    vec![Found {
        key: format!("shell:{SH}"),
        group: Group::Local,
        group_label: None,
        name: "sh".into(),
        program: SH.into(),
        args: Vec::new(),
        cwd: None,
        env: Vec::new(),
        version: None,
        found_by: SH.into(),
        first_choice: true,
        hidden_why: None,
        wsl: None,
    }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// Paths that can be run, and where links go.
    struct Fake {
        runnable: Vec<&'static str>,
        links: HashMap<&'static str, &'static str>,
    }

    impl Files for Fake {
        fn runnable(&self, path: &str) -> bool {
            self.runnable.contains(&path)
        }
        fn real(&self, path: &str) -> PathBuf {
            PathBuf::from(self.links.get(path).copied().unwrap_or(path))
        }
    }

    fn fake() -> Fake {
        Fake {
            runnable: vec![
                "/bin/sh",
                "/bin/bash",
                "/usr/bin/bash",
                "/bin/zsh",
                "/usr/bin/zsh",
                "/opt/homebrew/bin/fish",
                "/usr/sbin/nologin",
                "/bin/dash",
            ],
            links: HashMap::from([
                ("/usr/bin/bash", "/bin/bash"),
                ("/usr/bin/zsh", "/bin/zsh"),
                ("/bin/sh", "/bin/dash"),
            ]),
        }
    }

    fn paths(c: &Candidates) -> Vec<&str> {
        c.shells.iter().map(|s| s.path.as_str()).collect()
    }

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
        assert!(shells_in("# nothing\n\n   \n").is_empty());
        // Windows line ends.
        assert_eq!(
            shells_in("/bin/sh\r\n/bin/zsh\r\n"),
            ["/bin/sh", "/bin/zsh"]
        );
    }

    #[test]
    fn the_login_shell_comes_first_and_links_count_once() {
        let listed = shells_in(
            "/bin/sh\n/bin/bash\n/usr/bin/bash\n/bin/zsh\n/usr/bin/zsh\n/usr/sbin/nologin\n\
             /opt/homebrew/bin/fish\n/opt/gone/nu\n/bin/dash\n",
        );
        let found = candidates(Some("/usr/bin/zsh"), listed, &fake(), false);
        // zsh by $SHELL's spelling; /bin/zsh is the same file. /bin/dash is
        // what /bin/sh is. nologin is no shell; nu is not there.
        assert_eq!(
            paths(&found),
            [
                "/usr/bin/zsh",
                "/bin/sh",
                "/bin/bash",
                "/opt/homebrew/bin/fish"
            ]
        );
        assert!(found.shells[0].login);
        assert_eq!(found.shells[0].found_by, "$SHELL");
        assert_eq!(found.login_missing, None);
    }

    #[test]
    fn a_shell_variable_that_names_nothing_falls_back_to_the_usual_shell() {
        let listed = vec!["/bin/zsh".to_owned(), "/bin/bash".to_owned()];
        let found = candidates(Some("/opt/gone/zsh"), listed.clone(), &fake(), true);
        assert_eq!(found.login_missing.as_deref(), Some("/opt/gone/zsh"));
        assert_eq!(paths(&found), ["/bin/zsh", "/bin/bash"]);
        assert!(found.shells[0].login);
        // On Linux, bash first.
        let found = candidates(Some("/opt/gone/zsh"), listed.clone(), &fake(), false);
        assert_eq!(paths(&found), ["/bin/bash", "/bin/zsh"]);
        // Unset or blank is not "missing", only unset.
        let found = candidates(None, listed.clone(), &fake(), true);
        assert_eq!(found.login_missing, None);
        let found = candidates(Some("  "), listed.clone(), &fake(), true);
        assert_eq!(found.login_missing, None);
        // A name without a path is not run from wherever.
        let found = candidates(Some("zsh"), listed, &fake(), true);
        assert_eq!(found.login_missing.as_deref(), Some("zsh"));
    }

    #[test]
    fn two_of_one_shell_are_told_apart_by_version_or_folder() {
        let names = names(&[
            ("/bin/zsh".into(), Some("5.9".into())),
            ("/opt/homebrew/bin/bash".into(), Some("5.2.37".into())),
            ("/bin/bash".into(), Some("3.2.57".into())),
            ("/bin/sh".into(), None),
            ("/usr/local/bin/fish".into(), Some("3.7.1".into())),
            ("/opt/homebrew/bin/fish".into(), Some("3.7.0".into())),
        ]);
        assert_eq!(
            names,
            [
                "zsh",
                "bash 5.2",
                "bash 3.2",
                "sh",
                "fish (/usr/local/bin)",
                "fish (/opt/homebrew/bin)"
            ]
        );
    }

    #[test]
    fn found_shells_run_as_login_shells_in_the_home_folder() {
        let candidates = Candidates {
            shells: vec![
                Candidate {
                    path: "/bin/zsh".into(),
                    found_by: "$SHELL",
                    login: true,
                },
                Candidate {
                    path: "/bin/bash".into(),
                    found_by: "/etc/shells",
                    login: false,
                },
            ],
            login_missing: None,
        };
        let (found, missing) = found(candidates, vec![Some("5.9".into()), None]);
        assert_eq!(missing, None);
        assert_eq!(found[0].key, "shell:/bin/zsh");
        assert_eq!(found[0].args, ["-l"]);
        assert_eq!(found[0].cwd, None);
        assert_eq!(found[0].version.as_deref(), Some("5.9"));
        assert!(found[0].first_choice);
        assert!(!found[1].first_choice);
        assert_eq!(found[1].found_by, "/etc/shells");
        assert_eq!(android()[0].program, "/system/bin/sh");
    }

    #[cfg(all(unix, not(any(target_os = "android", target_os = "ios"))))]
    #[test]
    fn this_computer_has_a_shell() {
        let found = discover();
        assert!(!found.found.is_empty(), "no shell found here");
        assert!(found.found.iter().any(|f| f.first_choice));
        for shell in &found.found {
            assert!(runnable(Path::new(&shell.program)), "{}", shell.program);
        }
    }
}
