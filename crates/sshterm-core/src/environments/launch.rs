//! What to start for a profile: the program found on the disk, its
//! arguments split as a shell would, its folder, and its variables with the
//! ones they name put in.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::{Group, ProfileView};
use crate::error::{Error, Result};
use crate::model::EnvVar;

/// A program to run in a terminal, ready to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// The profile's name, for what is said about it.
    pub name: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// Added to the environment Elti has, in this order.
    pub env: Vec<(String, String)>,
}

/// Splits arguments as typed into words the way a shell would: spaces
/// between words, `'…'` and `"…"` keep spaces in one, and outside single
/// quotes a backslash takes the next character as it is. On Windows a
/// backslash is a path's and stays, except before a quote.
pub fn split_args(text: &str, windows: bool) -> Result<Vec<String>> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut chars = text.chars().peekable();
    let unclosed = |quote: char| {
        Error::coded(
            "argsUnclosedQuote",
            format!("the arguments open a quote ({quote}) and do not close it"),
            [("quote", quote.to_string())],
        )
    };
    while let Some(c) = chars.next() {
        match c {
            c if c.is_whitespace() => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                    in_word = false;
                }
            }
            '\'' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(c) => word.push(c),
                        None => return Err(unclosed('\'')),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\')
                            if matches!(chars.peek(), Some('"' | '\\'))
                                && !(windows && chars.peek() == Some(&'\\')) =>
                        {
                            word.push(chars.next().unwrap_or('\\'));
                        }
                        Some(c) => word.push(c),
                        None => return Err(unclosed('"')),
                    }
                }
            }
            '\\' if !windows || matches!(chars.peek(), Some('"' | '\'')) => {
                in_word = true;
                if let Some(next) = chars.next() {
                    word.push(next);
                }
            }
            c => {
                in_word = true;
                word.push(c);
            }
        }
    }
    if in_word {
        words.push(word);
    }
    Ok(words)
}

/// Arguments as one line that [`split_args`] reads back the same.
pub(crate) fn join_args(args: &[String]) -> String {
    args.iter()
        .map(|arg| {
            if !arg.is_empty()
                && !arg
                    .chars()
                    .any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '\\'))
            {
                arg.clone()
            } else if !arg.contains('\'') {
                format!("'{arg}'")
            } else {
                format!("\"{}\"", arg.replace('\\', "\\\\").replace('"', "\\\""))
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// A value with the variables it names put in: `$NAME` and `${NAME}`, and
/// on Windows `%NAME%` as well. One that is not set comes to nothing, as in
/// a shell; a `$` before anything that is no name stays.
pub fn expand_value(value: &str, lookup: &dyn Fn(&str) -> Option<String>, windows: bool) -> String {
    let mut out = String::new();
    let chars: Vec<char> = value.chars().collect();
    let name_char = |c: char| c == '_' || c.is_ascii_alphanumeric();
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        if c == '$' && at + 1 < chars.len() {
            if chars[at + 1] == '{'
                && let Some(end) = chars[at + 2..].iter().position(|&c| c == '}')
            {
                let name: String = chars[at + 2..at + 2 + end].iter().collect();
                if !name.is_empty() && name.chars().all(name_char) {
                    out.push_str(&lookup(&name).unwrap_or_default());
                    at += end + 3;
                    continue;
                }
            }
            if chars[at + 1] == '_' || chars[at + 1].is_ascii_alphabetic() {
                let end = (at + 1..chars.len())
                    .find(|&i| !name_char(chars[i]))
                    .unwrap_or(chars.len());
                let name: String = chars[at + 1..end].iter().collect();
                out.push_str(&lookup(&name).unwrap_or_default());
                at = end;
                continue;
            }
        }
        if windows
            && c == '%'
            && let Some(end) = chars[at + 1..].iter().position(|&c| c == '%')
        {
            let name: String = chars[at + 1..at + 1 + end].iter().collect();
            if !name.is_empty() && name.chars().all(|c| name_char(c) || "()".contains(c)) {
                // Unset, it stays as typed, as cmd leaves it.
                match lookup(&name) {
                    Some(found) => out.push_str(&found),
                    None => out.push_str(&format!("%{name}%")),
                }
                at += end + 2;
                continue;
            }
        }
        out.push(c);
        at += 1;
    }
    out
}

/// Refuses a variable that cannot be set: no name, or a name with `=` or a
/// NUL in it. A value may have anything but a NUL.
pub fn validate_env(vars: &[EnvVar]) -> Result<()> {
    for var in vars {
        let name = var.name.trim();
        if name.is_empty() {
            return Err(Error::coded("envNameEmpty", "a variable has no name", []));
        }
        if name.contains(['=', '\0']) || var.value.contains('\0') {
            return Err(Error::coded(
                "envNameInvalid",
                format!("{name} cannot be the name of a variable"),
                [("name", name.to_owned())],
            ));
        }
    }
    Ok(())
}

/// Where a program is: `program` itself when it is a path, or the first of
/// that name in `path` (on Windows also with the endings of `PATHEXT`).
pub fn find_program(program: &str, path: Option<OsString>, windows: bool) -> Option<PathBuf> {
    let given = Path::new(program);
    let is_file = |p: &Path| super::unix::runnable(p);
    let separated = program.contains('/') || (windows && program.contains('\\'));
    if given.is_absolute() || separated {
        return is_file(given).then(|| given.to_path_buf());
    }
    let endings: Vec<String> = if windows {
        let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
        let mut endings = vec![String::new()];
        endings.extend(
            pathext
                .split(';')
                .filter(|e| !e.is_empty())
                .map(str::to_lowercase),
        );
        endings
    } else {
        vec![String::new()]
    };
    let path = path?;
    for dir in std::env::split_paths(&path) {
        for ending in &endings {
            let candidate = dir.join(format!("{program}{ending}"));
            if is_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

/// Where a profile starts: the home folder when none is set, `~` for it.
/// A folder that is not there is refused, not swapped for another.
pub fn resolve_cwd(cwd: &str, home: &Path) -> Result<PathBuf> {
    let cwd = cwd.trim();
    let dir = if cwd.is_empty() || cwd == "~" {
        home.to_path_buf()
    } else if let Some(rest) = cwd.strip_prefix("~/").or_else(|| cwd.strip_prefix("~\\")) {
        home.join(rest)
    } else if Path::new(cwd).is_absolute() {
        PathBuf::from(cwd)
    } else {
        home.join(cwd)
    };
    if dir.is_dir() {
        return Ok(dir);
    }
    let path = dir.display().to_string();
    Err(Error::coded(
        "folderMissing",
        format!("the folder {path} is not there"),
        [("path", path)],
    ))
}

/// What to start for `profile`, with `home` for the home folder and
/// `lookup` for the variables Elti has. Refused, with a code the UI words,
/// when it cannot start: a profile without a command, a program that is not
/// there (removed since it was found), a folder that is not there.
pub fn launch_for(
    profile: &ProfileView,
    home: &Path,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Result<Launch> {
    let windows = cfg!(windows);
    let name = profile.name.clone();
    if profile.program.trim().is_empty() {
        return Err(Error::coded(
            "profileNoCommand",
            format!("{name} has no command to run"),
            [("name", name)],
        ));
    }
    let program = find_program(
        profile.program.trim(),
        lookup("PATH").map(OsString::from),
        windows,
    );
    let program = match program {
        Some(program) => program,
        None if profile.group == Group::Custom => {
            let program = profile.program.trim().to_owned();
            return Err(Error::coded(
                "commandNotFound",
                format!("{program} is not there: {name} cannot start"),
                [("name", name), ("program", program)],
            ));
        }
        None => {
            let program = profile.program.clone();
            return Err(Error::coded(
                "environmentGone",
                format!("{program} is not there any more: look for shells again"),
                [("name", name), ("program", program)],
            ));
        }
    };
    let args = split_args(&profile.args, windows)?;
    validate_env(&profile.env)?;
    let cwd = resolve_cwd(&profile.cwd, home)?;
    // Each value may name what Elti has and what the profile set before it.
    let mut env: Vec<(String, String)> = Vec::new();
    for var in &profile.env {
        let value = {
            let lookup_here = |key: &str| {
                env.iter()
                    .rev()
                    .find(|(name, _)| {
                        if windows {
                            name.eq_ignore_ascii_case(key)
                        } else {
                            name == key
                        }
                    })
                    .map(|(_, value)| value.clone())
                    .or_else(|| lookup(key))
            };
            expand_value(&var.value, &lookup_here, windows)
        };
        env.push((var.name.trim().to_owned(), value));
    }
    Ok(Launch {
        name: profile.name.clone(),
        program,
        args,
        cwd,
        env,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(text: &str) -> Vec<String> {
        split_args(text, false).unwrap()
    }

    #[test]
    fn arguments_split_as_a_shell_would() {
        assert_eq!(split("--login"), ["--login"]);
        assert_eq!(split("  -c   'echo hi there'  "), ["-c", "echo hi there"]);
        assert_eq!(
            split(r#"--name "a \"b\" c" x\ y"#),
            ["--name", r#"a "b" c"#, "x y"]
        );
        assert_eq!(split("''"), [""]);
        assert_eq!(split("a''b"), ["ab"]);
        assert!(split("").is_empty());
        assert_eq!(split("ünï cødé"), ["ünï", "cødé"]);
        let refused = split_args("-c 'echo", false).unwrap_err();
        assert_eq!(refused.describe().code, "argsUnclosedQuote");
        assert!(split_args("\"open", false).is_err());
        // Windows paths keep their backslashes.
        assert_eq!(
            split_args(r#"/k "C:\Program Files\x.bat" C:\tmp"#, true).unwrap(),
            ["/k", r"C:\Program Files\x.bat", r"C:\tmp"]
        );
    }

    #[test]
    fn arguments_joined_split_back_the_same() {
        let args: Vec<String> = [
            "-NoExit",
            "-Command",
            "&{Import-Module 'x y'; Enter}",
            "",
            r#"a"b"#,
            "plain",
        ]
        .map(String::from)
        .into();
        assert_eq!(split(&join_args(&args)), args);
        assert_eq!(join_args(&["-l".into()]), "-l");
    }

    #[test]
    fn values_name_other_variables() {
        let lookup = |name: &str| match name {
            "HOME" => Some("/home/dev".to_owned()),
            "PATH" => Some("/usr/bin".to_owned()),
            "Path" => Some(r"C:\Windows".to_owned()),
            _ => None,
        };
        assert_eq!(
            expand_value("$HOME/.cargo/bin:$PATH", &lookup, false),
            "/home/dev/.cargo/bin:/usr/bin"
        );
        assert_eq!(expand_value("${HOME}x", &lookup, false), "/home/devx");
        assert_eq!(expand_value("$UNSET-x", &lookup, false), "-x");
        assert_eq!(
            expand_value("cost: $5 and $ and $", &lookup, false),
            "cost: $5 and $ and $"
        );
        assert_eq!(expand_value("a=b=c", &lookup, false), "a=b=c");
        assert_eq!(
            expand_value("привет $HOME 🙂", &lookup, false),
            "привет /home/dev 🙂"
        );
        assert_eq!(
            expand_value("%Path%;C:\\x", &lookup, true),
            r"C:\Windows;C:\x"
        );
        assert_eq!(expand_value("100% %NOPE%", &lookup, true), "100% %NOPE%");
        // Without Windows, % is only a character.
        assert_eq!(expand_value("%Path%", &lookup, false), "%Path%");
    }

    #[test]
    fn variables_need_a_name_without_an_equals_sign() {
        let var = |name: &str, value: &str| EnvVar {
            name: name.into(),
            value: value.into(),
        };
        assert!(
            validate_env(&[
                var("DATABASE_URL", "postgres://a@b:5432/x?opt=1"),
                var("ИМЯ", "значение 🙂")
            ])
            .is_ok()
        );
        assert_eq!(
            validate_env(&[var(" ", "x")]).unwrap_err().describe().code,
            "envNameEmpty"
        );
        assert_eq!(
            validate_env(&[var("A=B", "x")])
                .unwrap_err()
                .describe()
                .code,
            "envNameInvalid"
        );
        assert_eq!(
            validate_env(&[var("A", "x\0y")])
                .unwrap_err()
                .describe()
                .code,
            "envNameInvalid"
        );
    }

    #[test]
    fn a_folder_that_is_not_there_is_refused() {
        let home = std::env::temp_dir();
        assert_eq!(resolve_cwd("", &home).unwrap(), home);
        assert_eq!(resolve_cwd("~", &home).unwrap(), home);
        let missing = resolve_cwd("~/elti-no-such-folder-here", &home).unwrap_err();
        assert_eq!(missing.describe().code, "folderMissing");
        assert!(resolve_cwd("/elti/no/such/folder", &home).is_err());
    }

    #[cfg(unix)]
    fn profile(program: &str, group: Group) -> ProfileView {
        ProfileView {
            id: crate::environments::found_id("x"),
            name: "acme-api".into(),
            found_name: None,
            found_key: None,
            group,
            group_label: None,
            program: program.into(),
            args: "-c 'echo hi'".into(),
            cwd: String::new(),
            env: vec![
                EnvVar {
                    name: "PATH".into(),
                    value: "$HOME/bin:$PATH".into(),
                },
                EnvVar {
                    name: "TWICE".into(),
                    value: "$PATH".into(),
                },
            ],
            version: None,
            found_by: None,
            hidden: false,
            hidden_why: None,
            in_menu: true,
            missing: false,
            first_choice: false,
            wsl: None,
            last_opened_at: None,
            engine: None,
            container: None,
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_profile_launches_with_its_arguments_folder_and_variables() {
        let home = std::env::temp_dir();
        let lookup = |name: &str| match name {
            "HOME" => Some("/home/dev".to_owned()),
            "PATH" => Some("/usr/bin:/bin".to_owned()),
            _ => None,
        };
        let launch = launch_for(&profile("sh", Group::Custom), &home, &lookup).unwrap();
        assert!(launch.program.ends_with("sh"));
        assert_eq!(launch.args, ["-c", "echo hi"]);
        assert_eq!(launch.cwd, home);
        assert_eq!(
            launch.env,
            [
                ("PATH".to_owned(), "/home/dev/bin:/usr/bin:/bin".to_owned()),
                ("TWICE".to_owned(), "/home/dev/bin:/usr/bin:/bin".to_owned()),
            ]
        );

        let code = |p: ProfileView| launch_for(&p, &home, &lookup).unwrap_err().describe().code;
        assert_eq!(code(profile("  ", Group::Custom)), "profileNoCommand");
        assert_eq!(
            code(profile("elti-no-such-program", Group::Custom)),
            "commandNotFound"
        );
        assert_eq!(
            code(profile("/opt/gone/fish", Group::Local)),
            "environmentGone"
        );
        let mut elsewhere = profile("/bin/sh", Group::Custom);
        elsewhere.cwd = "/elti/no/such/folder".into();
        assert_eq!(code(elsewhere), "folderMissing");
        let mut unclosed = profile("/bin/sh", Group::Custom);
        unclosed.args = "-c 'echo".into();
        assert_eq!(code(unclosed), "argsUnclosedQuote");
    }
}
