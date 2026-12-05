//! Shell integration for a terminal on a host: the user's own bash, zsh or
//! fish is started with a few hooks of Elti's, so that it tells the
//! terminal which folder it is in (OSC 7), where prompts and commands begin
//! and end (OSC 133, with the command line) and the Git branch (OSC 1337
//! `SetUserVar=gitBranch`), as iTerm2, WezTerm and VS Code have their
//! shells do. The tab's name is made of these, and the command journal
//! (`crate::journal`) of the command marks: those carry a token of the
//! session's own (`elti=…`), which a program's output cannot know.
//!
//! Nothing on the host is changed, and nothing runs there but the session
//! itself: in place of the bare login shell the session runs one command,
//! the [`launcher`]. sshd hands it to the login shell, which hands it on to
//! `/bin/sh`; that looks at `$SHELL`, writes the hooks to a private
//! temporary folder (`mktemp -d`), shows the message of the day the way a
//! login would, and replaces itself with the login shell started with them
//! (bash `--rcfile`, zsh `ZDOTDIR`, fish `--init-command`). Any other shell
//! is started as it is. The shell reads the user's own startup files as a
//! login shell does, then the hooks, and removes the folder.
//!
//! A server that runs a command of its own in place of the session's
//! (`ForceCommand`, `command=` on the key) runs it once, as it would have
//! for the plain shell: the launcher never runs there. Servers that may not
//! have a Unix shell behind them (Windows, network devices) get the plain
//! shell: Elti asks only OpenSSH and Dropbear on Unix ([`server_runs_it`]).

/// What the launcher prints first, before anything else: the session runs
/// Elti's command, not one the server put in its place. Invisible: an OSC
/// the terminal does nothing with.
pub const STARTED: &[u8] = b"\x1b]1337;SetUserVar=eltiIntegration=MQ==\x07";

const BASH_RC: &str = include_str!("integration/bash.sh");
const ZSH_HOOKS: &str = include_str!("integration/zsh.zsh");
const FISH_HOOKS: &str = include_str!("integration/fish.fish");

/// The heredocs' end: a line no script here has.
const END: &str = "__ELTI_END_OF_FILE__";

/// Whether the server's identification (`SSH-2.0-OpenSSH_9.6p1 Ubuntu-…`)
/// says it is one with a Unix shell behind it, where the launcher can run:
/// OpenSSH (not its Windows port) and Dropbear. Anything else gets the plain
/// shell, as before.
pub fn server_runs_it(identification: &str) -> bool {
    let software = identification
        .trim()
        .split_once('-')
        .and_then(|(_, rest)| rest.split_once('-'))
        .map_or("", |(_, software)| software);
    let software = software.to_ascii_lowercase();
    (software.starts_with("openssh") && !software.contains("windows"))
        || software.starts_with("dropbear")
}

/// The message of the day as a login shows it, which a session that runs
/// a command skips.
const MOTD: &str = r#"if [ ! -e "$HOME/.hushlogin" ]; then
  for __elti_motd in /run/motd.dynamic /etc/motd; do
    if [ -r "$__elti_motd" ]; then cat "$__elti_motd"; fi
  done
  unset __elti_motd
fi
"#;

/// The login shells known to take `-l`, started that way when Elti has no
/// hooks for them.
const TAKE_L: &str =
    "bash|zsh|fish|ksh|ksh93|mksh|oksh|pdksh|dash|ash|sh|yash|tcsh|csh|nu|xonsh|pwsh";

/// A file in the private folder, or the plain login shell.
fn write_file(name: &str, text: &str) -> String {
    format!("  cat >\"$__elti_dir/{name}\" <<'{END}' || __elti_plain\n{text}\n{END}\n")
}

/// A token for one session's command marks: 32 hex digits, which every
/// shell takes as one word without quotes.
pub fn new_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// What `/bin/sh` runs: the login shell (`$SHELL`) with Elti's hooks where
/// it is bash, zsh or fish, else as it is. bash's and zsh's hooks get
/// `token` in `ELTI_MARK` and take it out of the environment before the
/// user's startup files run; fish's have it written into their text, as fish
/// reads them after its own. A shell started without hooks never sees it.
fn script(token: &str) -> String {
    debug_assert!(token.chars().all(|c| c.is_ascii_alphanumeric()));
    let token: String = token.chars().filter(char::is_ascii_alphanumeric).collect();
    let mut out = String::from("# Elti: shell integration for this session only.\n");
    out += "printf '\\033]1337;SetUserVar=eltiIntegration=MQ==\\007'\n";
    out += "__elti_shell=${SHELL:-/bin/sh}\n";
    out += "__elti_name=${__elti_shell##*/}\n";
    out += MOTD;
    out += &format!(
        "__elti_plain() {{\n  case $__elti_name in\n    {TAKE_L}) exec \"$__elti_shell\" -l ;;\n  esac\n  exec \"$__elti_shell\"\n}}\n"
    );
    let folder = "  __elti_dir=$(umask 077; mktemp -d \"${TMPDIR:-/tmp}/elti.XXXXXX\" 2>/dev/null) || __elti_plain\n";
    out += "case $__elti_name in\nbash)\n";
    out += folder;
    out += &write_file("bashrc", BASH_RC);
    out += &format!(
        "  ELTI_DIR=$__elti_dir ELTI_MARK={token} exec \"$__elti_shell\" --rcfile \"$__elti_dir/bashrc\" -i\n  ;;\n"
    );
    out += "zsh)\n";
    out += folder;
    for (name, text) in zsh_files() {
        out += &write_file(name, &text);
    }
    // The user's own ZDOTDIR, if one was set, is put back once the hooks'
    // files have been read.
    out += "  if [ -n \"${ZDOTDIR+x}\" ]; then export ELTI_USER_ZDOTDIR=\"$ZDOTDIR\"; fi\n";
    out += &format!("  ZDOTDIR=$__elti_dir ELTI_MARK={token} exec \"$__elti_shell\" -l\n  ;;\n");
    out += "fish)\n";
    // fish reads the hooks after its config.fish: the token goes into their
    // text, so that nothing config.fish starts inherits it.
    let fish = FISH_HOOKS.replace("ELTI_MARK_TOKEN", &token);
    out += &format!("  __elti_hooks=$(cat <<'{END}'\n{fish}\n{END}\n)\n");
    out += "  exec \"$__elti_shell\" -l --init-command \"$__elti_hooks\"\n  ;;\nesac\n";
    out += "__elti_plain\n";
    out
}

/// The command the session runs in place of the login shell: one line that
/// every login shell sshd may hand it to (sh, bash, zsh, fish, ksh, csh)
/// reads alike, giving [`script`] (with the session's `token`) to `/bin/sh`. The script goes through
/// `printf %b` with what any of them would read otherwise written as octal:
/// the line has two single quotes, no line break, no `!` and no backslash
/// that fish's or csh's single quotes would take.
pub fn launcher(token: &str) -> String {
    let mut text = String::new();
    for c in script(token).chars() {
        match c {
            '\\' => text += "\\0134",
            '$' => text += "\\0044",
            '`' => text += "\\0140",
            '"' => text += "\\0042",
            '\'' => text += "\\0047",
            '!' => text += "\\0041",
            '\n' => text += "\\n",
            c => text.push(c),
        }
    }
    format!("exec /bin/sh -c 'eval \"$(printf %b \"{text}\")\"'")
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
# This session's token, which the command marks carry so that Elti can tell
# them from the same sequences in a program's output. Not passed on.
__elti_mark=${{ELTI_MARK-}}
builtin unset ELTI_MARK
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
    fn only_unix_servers_are_asked() {
        assert!(server_runs_it("SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5"));
        assert!(server_runs_it("SSH-2.0-OpenSSH_9.8\r\n"));
        assert!(server_runs_it("SSH-2.0-dropbear_2022.83"));
        assert!(!server_runs_it("SSH-2.0-OpenSSH_for_Windows_9.5"));
        assert!(!server_runs_it("SSH-2.0-Cisco-1.25"));
        assert!(!server_runs_it("SSH-2.0-ROSSSH"));
        assert!(!server_runs_it("SSH-2.0-russh_0.65.4"));
        assert!(!server_runs_it(""));
    }

    #[test]
    fn no_script_ends_its_heredoc_early() {
        for text in [BASH_RC, ZSH_HOOKS, FISH_HOOKS] {
            assert!(!text.lines().any(|line| line.trim() == END));
            // Sent to a Unix shell as they are, from a build on Windows too
            // (.gitattributes): a carriage return would end up in its commands.
            assert!(!text.contains('\r'));
        }
    }

    /// fish reads its hooks after config.fish, so the token is in their
    /// text and never in fish's environment; bash and zsh drop it from
    /// theirs before the user's files run.
    #[test]
    fn the_token_reaches_the_hooks_and_nothing_the_user_runs() {
        let token = "0123456789abcdef0123456789abcdef";
        let text = script(token);
        let fish = &text[text.find("fish)\n").unwrap()..];
        assert!(
            fish.contains(&format!("set -g __elti_mark {token}\n")),
            "{fish}"
        );
        assert!(!fish.contains("ELTI_MARK"), "{fish}");
        assert!(!text.contains("ELTI_MARK_TOKEN"));
        assert_eq!(text.matches(&format!("ELTI_MARK={token} exec")).count(), 2);
        let zshenv = zsh_files()
            .into_iter()
            .find(|(name, _)| *name == ".zshenv")
            .unwrap()
            .1;
        let take = zshenv.find("builtin unset ELTI_MARK").unwrap();
        assert!(take < zshenv.find("builtin source").unwrap(), "{zshenv}");
        let take = BASH_RC.find("builtin unset ELTI_MARK").unwrap();
        assert!(take < BASH_RC.find("/etc/profile").unwrap());
    }

    /// What sh, bash, zsh, fish, ksh and csh would each read differently
    /// is not in the line: it is one single-quoted word for all of them.
    #[test]
    fn the_launcher_is_one_line_every_shell_reads_alike() {
        let line = launcher(&new_token());
        assert!(line.starts_with("exec /bin/sh -c '"), "{line}");
        assert!(line.ends_with('\''));
        assert_eq!(line.matches('\'').count(), 2);
        for wrong in ["\n", "!", "\\\\", "\\'"] {
            assert!(!line.contains(wrong), "{wrong:?} in the launcher");
        }
        // Each backslash starts an octal escape or \n, which fish's and
        // csh's single quotes keep as they are.
        for (at, _) in line.match_indices('\\') {
            let next = line[at + 1..].chars().next().unwrap();
            assert!(next == '0' || next == 'n', "\\{next} at {at}");
        }
        // Well within what a server takes for one command (Linux: 128 KiB).
        assert!(line.len() < 64 * 1024, "{}", line.len());
    }

    /// The launcher, run by a real bash as sshd would run it for a user
    /// whose login shell is bash: the shell it starts says where it is and
    /// which branch, and leaves no file behind.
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
            .arg(launcher("0123456789abcdef0123456789abcdef"))
            .env_clear()
            .env("SHELL", "/bin/bash")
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
            writeln!(stdin, "sh -c 'echo \"mark=[$ELTI_MARK]\"'").unwrap();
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
        let mark = "elti=0123456789abcdef0123456789abcdef";
        assert!(
            all.contains(&format!("\x1b]133;C;{mark};cmdline_url=cd ")),
            "{all}"
        );
        assert!(all.contains(&format!("\x1b]133;D;0;{mark}\x07")), "{all}");
        // The token is the hooks' alone: not in the environment of what runs.
        assert!(all.contains("mark=[]"), "{all}");
        // The whole line, from history, not only its first command.
        assert!(
            all.contains(&format!(
                "\x1b]133;C;{mark};cmdline_url=true && echo both\x07"
            )),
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

    /// A login shell Elti has no hooks for is started as it is, after the
    /// mark that the launcher ran.
    #[cfg(unix)]
    #[test]
    fn another_shell_starts_as_it_is() {
        use std::process::{Command, Stdio};
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg(launcher("0123456789abcdef0123456789abcdef"))
            .env_clear()
            .env("SHELL", "/bin/sh")
            .env("HOME", std::env::temp_dir())
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        {
            use std::io::Write;
            let stdin = child.stdin.as_mut().unwrap();
            writeln!(stdin, "echo plain-$((40+2))").unwrap();
            writeln!(stdin, "exit").unwrap();
        }
        let out = child.wait_with_output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.starts_with(std::str::from_utf8(STARTED).unwrap()),
            "{stdout:?}"
        );
        assert!(stdout.contains("plain-42"), "{stdout:?}");
        assert!(!stdout.contains("133;"), "{stdout:?}");
    }
}
