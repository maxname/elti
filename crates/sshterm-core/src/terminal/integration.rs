//! Shell integration for a terminal on a host: the user's own bash, zsh or
//! fish is started with a few hooks of Elti's, so that it tells the
//! terminal which folder it is in (OSC 7), where prompts and commands begin
//! and end (OSC 133, with the command line) and the Git branch (OSC 1337
//! `SetUserVar=gitBranch`), as iTerm2, WezTerm and VS Code have their
//! shells do. The tab's name is made of these.
//!
//! Nothing on the host is changed. The session runs a short command in
//! place of the bare login shell: it writes the hooks to a private
//! temporary folder (`mktemp -d`), shows the message of the day the way a
//! login would, and replaces itself with the login shell started with them
//! (bash `--rcfile`, zsh `ZDOTDIR`, fish `--init-command`). The shell reads
//! the user's own startup files as a login shell does, then the hooks, and
//! removes the folder once it has read it.
//!
//! First a probe (`echo "elti-shell:$SHELL"`, on a channel of its own) asks
//! which shell the user has. Any other shell, a server that runs something
//! else (Windows' `cmd`, a network device, a forced command), no answer in
//! time, or the setting turned off, and the session opens the login shell
//! as before: the tab then makes do with the window title (OSC 0/2).

use std::time::Duration;

/// A shell Elti brings its hooks to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shell {
    Bash,
    Zsh,
    Fish,
}

/// Asks the server which login shell the user has.
pub const PROBE: &str = "echo \"elti-shell:$SHELL\"";

/// How long the probe may take before the session opens without hooks.
pub const PROBE_WITHIN: Duration = Duration::from_secs(3);

const BASH_RC: &str = include_str!("integration/bash.sh");
const ZSH_HOOKS: &str = include_str!("integration/zsh.zsh");
const FISH_HOOKS: &str = include_str!("integration/fish.fish");

/// The heredocs' end: a line no script here has.
const END: &str = "__ELTI_END_OF_FILE__";

/// The shell a probe's answer names, if Elti has hooks for it.
pub fn shell_of(answer: &str) -> Option<Shell> {
    let path = answer
        .lines()
        .find_map(|line| line.trim().strip_prefix("elti-shell:"))?
        .trim();
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.trim_start_matches('-') {
        "bash" => Some(Shell::Bash),
        "zsh" => Some(Shell::Zsh),
        "fish" => Some(Shell::Fish),
        _ => None,
    }
}

/// The message of the day as a login shows it, which a session that runs
/// a command skips (sh syntax, for bash and zsh).
const MOTD: &str = r#"if [ ! -e "$HOME/.hushlogin" ]; then
  for __elti_motd in /run/motd.dynamic /etc/motd; do
    if [ -r "$__elti_motd" ]; then cat "$__elti_motd"; fi
  done
  unset __elti_motd
fi
"#;

/// A private folder for the hooks (sh syntax), or the plain login shell
/// started by `fallback` where none can be made.
fn temp_folder(fallback: &str) -> String {
    format!(
        "__elti_dir=$(umask 077; mktemp -d \"${{TMPDIR:-/tmp}}/elti.XXXXXX\" 2>/dev/null) || exec {fallback}\n"
    )
}

/// A file in the private folder (sh syntax), or the plain login shell.
fn write_file(name: &str, text: &str, fallback: &str) -> String {
    format!("cat >\"$__elti_dir/{name}\" <<'{END}' || exec {fallback}\n{text}\n{END}\n")
}

/// The command the session runs in place of the login shell, in the
/// language of `shell` (sshd hands it to the login shell with `-c`).
pub fn bootstrap(shell: Shell) -> String {
    match shell {
        Shell::Bash => {
            let fallback = "\"$BASH\" -l";
            let mut out = String::from("# Elti: shell integration for this session only.\n");
            out += &temp_folder(fallback);
            out += &write_file("bashrc", BASH_RC, fallback);
            out += MOTD;
            out += "ELTI_DIR=$__elti_dir exec \"$BASH\" --rcfile \"$__elti_dir/bashrc\" -i\n";
            out
        }
        Shell::Zsh => {
            let fallback = "\"$SHELL\" -l";
            let mut out = String::from("# Elti: shell integration for this session only.\n");
            out += &temp_folder(fallback);
            for (name, text) in zsh_files() {
                out += &write_file(name, &text, fallback);
            }
            out += MOTD;
            // The user's own ZDOTDIR, if one was set, is put back once the
            // hooks' files have been read.
            out += "if [ -n \"${ZDOTDIR+x}\" ]; then export ELTI_USER_ZDOTDIR=\"$ZDOTDIR\"; fi\n";
            out += "ZDOTDIR=$__elti_dir exec \"$SHELL\" -l\n";
            out
        }
        Shell::Fish => {
            let mut out = String::from("# Elti: shell integration for this session only.\n");
            out += "if not test -e ~/.hushlogin\n";
            out += "    for f in /run/motd.dynamic /etc/motd\n";
            out += "        test -r $f; and cat $f\n";
            out += "    end\n";
            out += "end\n";
            out += "set -l __elti_fish (status fish-path 2>/dev/null; or command -s fish)\n";
            out += &format!(
                "exec $__elti_fish[1] -l --init-command {}\n",
                fish_quoted(FISH_HOOKS)
            );
            out
        }
    }
}

/// `text` as one fish word in single quotes.
fn fish_quoted(text: &str) -> String {
    format!("'{}'", text.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// The startup files zsh reads from the hooks' folder (`ZDOTDIR`). Each
/// reads the user's own file of that name, from where the user keeps them,
/// as zsh would have. `.zshrc` puts the user's ZDOTDIR back and removes the
/// folder before it reads the user's `.zshrc` (which may end in `exec`),
/// then adds the hooks; zsh then reads the user's `.zlogin` from its place.
fn zsh_files() -> [(&'static str, String); 3] {
    // The user's file of this name, read with the user's ZDOTDIR in place.
    let user = |name: &str| {
        format!(
            r#"if [[ -n ${{__elti_user_set-}} ]]; then ZDOTDIR=$__elti_user; else builtin unset ZDOTDIR; fi
if [[ -r ${{ZDOTDIR:-$HOME}}/{name} ]]; then builtin source ${{ZDOTDIR:-$HOME}}/{name}; fi
__elti_user=${{ZDOTDIR-}}; __elti_user_set=${{ZDOTDIR+x}}
ZDOTDIR=$__elti_tmp
"#
        )
    };
    let zshenv = format!(
        r#"# Elti: shell integration for this session only.
__elti_tmp=$ZDOTDIR
if [[ -n ${{ELTI_USER_ZDOTDIR+x}} ]]; then __elti_user=$ELTI_USER_ZDOTDIR; __elti_user_set=1; else __elti_user=; __elti_user_set=; fi
builtin unset ELTI_USER_ZDOTDIR
{}"#,
        user(".zshenv")
    );
    let zprofile = user(".zprofile");
    let zshrc = format!(
        r#"# The last file read from here: the user's ZDOTDIR goes back and the folder goes.
if [[ -n $__elti_user_set ]]; then ZDOTDIR=$__elti_user; else builtin unset ZDOTDIR; fi
builtin command rm -rf -- "$__elti_tmp"
builtin unset __elti_tmp __elti_user __elti_user_set
if [[ -r ${{ZDOTDIR:-$HOME}}/.zshrc ]]; then builtin source ${{ZDOTDIR:-$HOME}}/.zshrc; fi
{ZSH_HOOKS}"#
    );
    [
        (".zshenv", zshenv),
        (".zprofile", zprofile),
        (".zshrc", zshrc),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_probe_names_the_shell() {
        assert_eq!(shell_of("elti-shell:/bin/bash\n"), Some(Shell::Bash));
        assert_eq!(
            shell_of("Welcome!\nelti-shell:/usr/bin/zsh\n"),
            Some(Shell::Zsh)
        );
        assert_eq!(
            shell_of("elti-shell:/opt/homebrew/bin/fish"),
            Some(Shell::Fish)
        );
        assert_eq!(shell_of("elti-shell:/bin/tcsh"), None);
        // PowerShell: no $SHELL; cmd: the line as it was written.
        assert_eq!(shell_of("elti-shell:\r\n"), None);
        assert_eq!(shell_of("\"elti-shell:$SHELL\"\r\n"), None);
        assert_eq!(shell_of(""), None);
    }

    #[test]
    fn no_script_ends_its_heredoc_early() {
        for text in [BASH_RC, ZSH_HOOKS, FISH_HOOKS] {
            assert!(!text.lines().any(|line| line.trim() == END));
        }
    }

    #[test]
    fn fish_gets_its_hooks_as_one_word() {
        assert_eq!(fish_quoted(r"a'b\c"), r"'a\'b\\c'");
        let fish = bootstrap(Shell::Fish);
        assert!(fish.contains("--init-command '"));
        assert!(fish.contains("fish_preexec"));
    }

    /// The bash bootstrap, run by a real bash as sshd would run it: the
    /// shell it starts says where it is and which branch, and leaves no
    /// file behind.
    #[cfg(unix)]
    #[test]
    fn bash_starts_with_the_hooks_and_cleans_up() {
        use std::process::{Command, Stdio};
        if !std::path::Path::new("/bin/bash").exists() {
            return;
        }
        let home = std::env::temp_dir().join(format!("elti-int-{}", uuid::Uuid::new_v4()));
        let tmp = home.join("tmp");
        let repo = home.join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/feature/tabs\n").unwrap();
        std::fs::write(home.join(".bash_profile"), "export FROM_PROFILE=yes\n").unwrap();
        std::fs::write(home.join(".bash_logout"), "echo logged-out\n").unwrap();
        // bash -i without a terminal: the prompt hooks run all the same.
        let mut child = Command::new("/bin/bash")
            .arg("-c")
            .arg(bootstrap(Shell::Bash))
            .env_clear()
            .env("HOME", &home)
            .env("TMPDIR", &tmp)
            .env("PATH", "/usr/bin:/bin")
            .env("HOSTNAME", "box")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        {
            use std::io::Write;
            let stdin = child.stdin.as_mut().unwrap();
            writeln!(stdin, "cd {}", repo.display()).unwrap();
            writeln!(stdin, "echo \"profile=$FROM_PROFILE\"").unwrap();
            writeln!(stdin, "true && echo both").unwrap();
            writeln!(stdin, "logout").unwrap();
        }
        let out = child.wait_with_output().unwrap();
        let all = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(all.contains("profile=yes"), "{all}");
        assert!(
            all.contains(&format!("\x1b]7;file://box{}\x07", repo.display())),
            "{all}"
        );
        // "feature/tabs" in base64.
        assert!(
            all.contains("\x1b]1337;SetUserVar=gitBranch=ZmVhdHVyZS90YWJz\x07"),
            "{all}"
        );
        assert!(all.contains("\x1b]133;A\x07"), "{all}");
        assert!(all.contains("\x1b]133;C;cmdline_url=cd "), "{all}");
        assert!(all.contains("\x1b]133;D;0\x07"), "{all}");
        // The whole line, from history, not only its first command.
        assert!(
            all.contains("\x1b]133;C;cmdline_url=true && echo both\x07"),
            "{all}"
        );
        // logout, and ~/.bash_logout read, as a login shell would.
        assert!(all.contains("logged-out"), "{all}");
        assert_eq!(
            std::fs::read_dir(&tmp).unwrap().count(),
            0,
            "the hooks' folder is gone"
        );
        std::fs::remove_dir_all(home).unwrap();
    }
}
