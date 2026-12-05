//! Sessions that outlive a dropped connection (Host › Persistent session).
//!
//! - tmux and screen run on the host: the terminal attaches to a named
//!   session there, creating it when it is not there, and attaches to it
//!   again after a drop. What ran in it kept running, and its screen comes
//!   back as it was.
//! - Mosh: `mosh-server` is started on the host over SSH, then this
//!   computer's `mosh-client` talks to it over UDP in a local PTY. There is
//!   no Rust implementation of the Mosh protocol mature enough to build on
//!   (the Rust projects in that vein speak protocols of their own), so the
//!   one from mosh.org is run.
//! - Eternal Terminal: this computer's `et`, in a local PTY. It signs in
//!   with this computer's `ssh`, not with Elti's keys.
//!
//! Mosh and ET reconnect by themselves and roam between networks; neither
//! has a client on iOS or Android that Elti could run.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{Error, Result};
use crate::exec;
use crate::model::{Host, PersistentSession};
use crate::ssh::SshClient;

/// The session a terminal on the host attaches to, when nothing else is
/// asked for: a second pane on the same host gets `elti-2`, and so on.
pub const DEFAULT_NAME: &str = "elti";

/// The longest session name taken.
pub const NAME_MAX: usize = 64;

/// The program that does the work, for what is said when it is missing.
pub fn tool(kind: PersistentSession) -> Option<&'static str> {
    match kind {
        PersistentSession::Off => None,
        PersistentSession::Tmux => Some("tmux"),
        PersistentSession::Screen => Some("screen"),
        PersistentSession::Mosh => Some("mosh-client"),
        PersistentSession::EternalTerminal => Some("et"),
    }
}

/// Whether the session lives on the host (tmux, screen) and Elti attaches
/// to it over its own SSH connection.
pub fn on_host(kind: PersistentSession) -> bool {
    matches!(kind, PersistentSession::Tmux | PersistentSession::Screen)
}

/// A session name is refused when it is empty, longer than [`NAME_MAX`],
/// holds a control character, or, for tmux, `.` or `:`: tmux takes those
/// for its own (window and pane targets) and would rename the session, so
/// that attaching again would start another one. Anything else is quoted.
pub fn check_name(kind: PersistentSession, name: &str) -> Result<()> {
    let tmux = kind == PersistentSession::Tmux;
    let ok = !name.trim().is_empty()
        && name.chars().count() <= NAME_MAX
        && !name
            .chars()
            .any(|c| c.is_control() || (tmux && (c == '.' || c == ':')));
    if ok {
        return Ok(());
    }
    Err(Error::coded(
        "persistentNameInvalid",
        format!("{name:?} cannot be the name of a session"),
        [(
            "name",
            name.chars()
                .filter(|c| !c.is_control())
                .take(NAME_MAX)
                .collect(),
        )],
    ))
}

/// The command that attaches the terminal to the session `name` on the
/// host, starting it when it is not there, and detaching any other client
/// still attached (most often this terminal's own, from a connection that
/// dropped and the server has not noticed yet). `None` for the kinds that
/// do not live on the host.
pub fn attach_command(kind: PersistentSession, name: &str) -> Option<String> {
    let name = shell_quote(name);
    match kind {
        // `-u`: the terminal speaks UTF-8, whatever the host's locale.
        // `-A`: attach when there is one by that name (exactly). `-D` with
        // `-A`: detach the others (tmux 1.8 and later).
        PersistentSession::Tmux => Some(format!(
            "{HOST_PATH}exec tmux -u new-session -A -D -s {name}"
        )),
        // `-D -R`: detach elsewhere and reattach, or start one; `-S` names
        // a new one and picks the one to reattach to.
        PersistentSession::Screen => Some(format!("{HOST_PATH}exec screen -D -R -S {name}")),
        _ => None,
    }
}

/// Asks the host whether `program` is there; the check before attaching,
/// so that a missing tmux is said as such rather than as a shell that
/// exited with code 127.
pub async fn check_on_host(client: &SshClient, program: &str) -> Result<()> {
    let command = format!(
        "{HOST_PATH}command -v {} >/dev/null 2>&1",
        shell_quote(program)
    );
    let status = exec::run(client, &command, Some(CHECK_WITHIN), |_, _| {}).await?;
    if status.exit_code == Some(0) {
        return Ok(());
    }
    Err(missing_on_host(program, &client.target))
}

fn missing_on_host(program: &str, target: &str) -> Error {
    Error::coded(
        "persistentMissingOnHost",
        format!("{program} is not installed on {target}"),
        [("tool", program.to_owned()), ("target", target.to_owned())],
    )
}

const CHECK_WITHIN: std::time::Duration = std::time::Duration::from_secs(15);

/// Put before every command run on the host: a command over SSH runs in a
/// shell that is not a login shell, whose `PATH` lacks where Homebrew,
/// MacPorts, Linuxbrew and snap put programs (on a Mac most of all: sshd
/// gives `/usr/bin:/bin:/usr/sbin:/sbin`), so tmux or mosh-server installed
/// there would be said to be missing.
pub const HOST_PATH: &str = "PATH=\"$PATH:/opt/homebrew/bin:/usr/local/bin:/opt/local/bin:/home/linuxbrew/.linuxbrew/bin:/snap/bin\"; export PATH; ";

/// `value` in single quotes for a POSIX shell.
pub fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

// ---- sessions on the host, for the inspector ---------------------------------

/// A tmux or screen session on a host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSession {
    pub name: String,
    /// How many windows it has (tmux only).
    pub windows: Option<u32>,
    /// Whether a client is attached to it now.
    pub attached: bool,
    /// When it was started, in milliseconds since the epoch (tmux only).
    pub created_at: Option<i64>,
}

/// The command that lists the sessions of `kind`, with its errors on
/// standard output (`-u`: names as they are, not with `_` for what is not
/// ASCII, on a host without a UTF-8 locale).
pub fn list_command(kind: PersistentSession) -> Option<String> {
    match kind {
        PersistentSession::Tmux => Some(format!(
            "{HOST_PATH}tmux -u list-sessions -F '#{{session_windows}}:#{{session_attached}}:#{{session_created}}:#{{session_name}}' 2>&1"
        )),
        PersistentSession::Screen => Some(format!("{HOST_PATH}screen -ls 2>&1")),
        _ => None,
    }
}

/// The sessions of `kind` on the host behind `client`, by name.
pub async fn list_sessions(
    client: &SshClient,
    kind: PersistentSession,
) -> Result<Vec<RemoteSession>> {
    let Some(command) = list_command(kind) else {
        return Ok(Vec::new());
    };
    let mut output = Vec::new();
    let status = exec::run(client, &command, Some(CHECK_WITHIN), |_, bytes| {
        if output.len() < LIST_KEPT {
            output.extend_from_slice(bytes);
        }
    })
    .await?;
    if status.timed_out {
        return Err(Error::coded(
            "persistentListTimedOut",
            format!("{} did not list its sessions in time", client.target),
            [("target", client.target.clone())],
        ));
    }
    let text = String::from_utf8_lossy(&output);
    if status.exit_code == Some(127) {
        return Err(missing_on_host(
            tool(kind).unwrap_or_default(),
            &client.target,
        ));
    }
    let mut sessions = match kind {
        PersistentSession::Tmux => parse_tmux(&text),
        _ => parse_screen(&text),
    };
    sessions.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(sessions)
}

/// The most of a listing read: a host with thousands of sessions is cut.
const LIST_KEPT: usize = 256 * 1024;

/// What `tmux list-sessions -F …` printed: windows, clients attached,
/// when it started and the name, apart by `:` (tmux turns control
/// characters into `_` without a UTF-8 locale, and takes no `:` in a name,
/// which comes last anyway). No server running (`no server running on …`,
/// `error connecting to …`) is no sessions.
pub fn parse_tmux(text: &str) -> Vec<RemoteSession> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.splitn(4, ':');
            let windows = fields.next()?.trim().parse().ok()?;
            let attached = fields.next()?.trim().parse::<u32>().ok()? > 0;
            let created_at = fields.next()?.trim().parse::<i64>().ok().map(|s| s * 1000);
            let name = fields.next()?;
            (!name.is_empty()).then(|| RemoteSession {
                name: name.to_owned(),
                windows: Some(windows),
                attached,
                created_at,
            })
        })
        .collect()
}

/// What `screen -ls` printed: a line `\t<pid>.<name>\t(<date>)\t(Attached)`
/// for each session. `No Sockets found` is no sessions.
pub fn parse_screen(text: &str) -> Vec<RemoteSession> {
    text.lines()
        .filter(|line| line.starts_with('\t') || line.starts_with(' '))
        .filter_map(|line| {
            let mut fields = line.split('\t').map(str::trim).filter(|f| !f.is_empty());
            let id = fields.next()?;
            let (pid, name) = id.split_once('.')?;
            if pid.is_empty() || !pid.chars().all(|c| c.is_ascii_digit()) || name.is_empty() {
                return None;
            }
            let state = fields.next_back().unwrap_or_default().to_ascii_lowercase();
            Some(RemoteSession {
                name: name.to_owned(),
                windows: None,
                attached: state.contains("attached") && !state.contains("detached"),
                created_at: None,
            })
        })
        .collect()
}

// ---- Mosh and ET, run on this computer ----------------------------------------

/// What `mosh-server new` answers with: the UDP port and the session key.
pub fn parse_mosh_connect(output: &str) -> Option<(u16, String)> {
    output.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("MOSH CONNECT ")?;
        let mut words = rest.split_whitespace();
        let port = words.next()?.parse().ok()?;
        let key = words.next()?;
        // 128 bits in base64 without padding.
        (key.len() == 22
            && key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/'))
        .then(|| (port, key.to_owned()))
    })
}

/// The locales `mosh-server` is started with, best first: it needs one
/// that speaks UTF-8 and is installed on the host, and which one is varies
/// (Debian has `C.UTF-8`, macOS and older systems `en_US.UTF-8`).
pub fn mosh_locales(local: Option<&str>) -> Vec<String> {
    let mut locales = Vec::new();
    if let Some(lang) = local.filter(|l| {
        let l = l.to_ascii_lowercase();
        l.contains("utf-8") || l.contains("utf8")
    }) {
        locales.push(lang.to_owned());
    }
    for fallback in ["C.UTF-8", "en_US.UTF-8"] {
        if !locales.iter().any(|l| l == fallback) {
            locales.push(fallback.to_owned());
        }
    }
    locales
}

/// The command that starts `mosh-server` on the host with `locale`.
pub fn mosh_server_command(locale: &str) -> String {
    format!(
        "{HOST_PATH}mosh-server new -s -c 256 -l LANG={}",
        shell_quote(locale)
    )
}

/// Starts `mosh-server` on the host and returns its port and key. The SSH
/// connection is needed only for this.
pub async fn start_mosh_server(client: &SshClient) -> Result<(u16, String)> {
    let local = std::env::var("LANG").ok();
    let mut last = String::new();
    for locale in mosh_locales(local.as_deref()) {
        let mut output = Vec::new();
        let status = exec::run(
            client,
            &mosh_server_command(&locale),
            Some(CHECK_WITHIN),
            |_, bytes| {
                if output.len() < 64 * 1024 {
                    output.extend_from_slice(bytes);
                }
            },
        )
        .await?;
        let text = String::from_utf8_lossy(&output);
        if let Some(found) = parse_mosh_connect(&text) {
            return Ok(found);
        }
        if status.exit_code == Some(127) || text.contains("command not found") {
            return Err(missing_on_host("mosh-server", &client.target));
        }
        last = text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .find(|line| !line.starts_with("mosh-server (mosh") && !line.starts_with("Copyright"))
            .unwrap_or_default()
            .to_owned();
        // Only a missing locale is worth another try.
        if !text.to_ascii_lowercase().contains("locale") {
            break;
        }
    }
    Err(Error::coded(
        "moshServerFailed",
        format!("mosh-server did not start on {}: {last}", client.target),
        [("target", client.target.clone()), ("reason", last)],
    ))
}

/// Where a program that runs here is: on `PATH`, or where the package
/// managers put it. An app started from the Finder has a bare `PATH`
/// without Homebrew's folders.
pub fn find_local(program: &str, path: Option<OsString>) -> Option<PathBuf> {
    let windows = cfg!(windows);
    if let Some(found) = crate::environments::find_program(program, path, windows) {
        return Some(found);
    }
    if windows {
        return None;
    }
    let extra = [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/opt/local/bin",
        "/home/linuxbrew/.linuxbrew/bin",
        "/snap/bin",
        "/usr/bin",
    ];
    let joined = std::env::join_paths(extra.iter().map(Path::new)).ok()?;
    crate::environments::find_program(program, Some(joined), false)
}

/// The program that runs here was not found, said with how to get it on
/// this kind of computer.
pub fn missing_here(program: &str) -> Error {
    let mosh = program == "mosh-client";
    let tool = [("tool", program.to_owned())];
    if cfg!(target_os = "macos") {
        if mosh {
            return Error::coded("moshMissingMac", "mosh-client is not installed", tool);
        }
        return Error::coded("etMissingMac", "et is not installed", tool);
    }
    if cfg!(windows) {
        if mosh {
            return Error::coded("moshMissingWindows", "Mosh has no client here", tool);
        }
        return Error::coded("etMissingWindows", "ET has no client here", tool);
    }
    if mosh {
        return Error::coded("moshMissing", "mosh-client is not installed", tool);
    }
    Error::coded("etMissing", "et is not installed", tool)
}

/// Mosh and ET go straight to the host: through a jump host they cannot.
pub fn refuse_jump(host: &Host, kind: PersistentSession) -> Result<()> {
    if host.jump_host_id.is_none() {
        return Ok(());
    }
    let tool = match kind {
        PersistentSession::Mosh => "Mosh",
        _ => "Eternal Terminal",
    };
    Err(Error::coded(
        "persistentThroughJump",
        format!("{tool} cannot reach {} through a jump host", host.label),
        [("tool", tool.to_owned()), ("host", host.label.clone())],
    ))
}

/// The arguments of `et` for the host: `user@address`. The port is the SSH
/// one only when it is 22; ET reads any other from `~/.ssh/config`.
pub fn et_args(host: &Host) -> Result<Vec<String>> {
    let target = if host.username.trim().is_empty() {
        host.address.trim().to_owned()
    } else {
        format!("{}@{}", host.username.trim(), host.address.trim())
    };
    // `et` would read it as an option.
    if target.starts_with('-') {
        return Err(Error::coded(
            "persistentResolve",
            format!("{target} cannot be given to et"),
            [("host", target.clone())],
        ));
    }
    Ok(vec![target])
}

/// The numeric address `mosh-client` is given: it does not look names up.
pub async fn resolve(host: &Host) -> Result<std::net::IpAddr> {
    let address = host
        .address
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']');
    if let Ok(ip) = address.parse() {
        return Ok(ip);
    }
    let mut found = tokio::net::lookup_host((address, host.port))
        .await
        .map_err(|e| {
            Error::coded(
                "persistentResolve",
                format!("{address} could not be looked up: {e}"),
                [("host", address.to_owned())],
            )
        })?;
    found.next().map(|addr| addr.ip()).ok_or_else(|| {
        Error::coded(
            "persistentResolve",
            format!("{address} has no address"),
            [("host", address.to_owned())],
        )
    })
}

/// A local client (mosh-client, et) that ended this soon with an error
/// never got going: its end is said as such, not as a lost connection.
pub const ENDED_AT_ONCE: std::time::Duration = std::time::Duration::from_secs(3);

/// What `mosh-client` quits on (Ctrl-^ then `.`), telling its server to
/// end the session too. Killed instead, it would leave `mosh-server`
/// waiting on the host for a client that never comes back.
pub const MOSH_QUIT: &[u8] = b"\x1e.";

/// The error told when a local client ended at once with `code`.
pub fn client_failed(tool: &str, code: u32) -> crate::error::Described {
    Error::coded(
        "persistentClientFailed",
        format!("{tool} ended as soon as it started, with code {code}"),
        [("tool", tool.to_owned()), ("code", code.to_string())],
    )
    .describe()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_refused_unless_tmux_and_screen_take_them_as_they_are() {
        use PersistentSession::{Screen, Tmux};
        for good in ["elti", "elti-2", "ops room", "работа", "a'b", "$(reboot)"] {
            assert!(check_name(Tmux, good).is_ok(), "{good}");
            assert!(check_name(Screen, good).is_ok(), "{good}");
        }
        // screen keeps a dot in a name; tmux would make it `_`.
        assert!(check_name(Screen, "pts-0.box").is_ok());
        let long = "x".repeat(NAME_MAX + 1);
        for bad in ["", "  ", "a.b", "a:b", "a\nb", "a\u{1b}b", long.as_str()] {
            let error = check_name(Tmux, bad).unwrap_err();
            assert_eq!(error.describe().code, "persistentNameInvalid", "{bad:?}");
        }
        assert!(check_name(Screen, "a\nb").is_err());
        // What is said of a very long name is cut, and carries no control characters.
        let said = check_name(Tmux, &format!("\u{1b}{}", "y".repeat(1000)))
            .unwrap_err()
            .describe();
        assert_eq!(said.args["name"], "y".repeat(NAME_MAX));
    }

    #[test]
    fn attach_commands_quote_the_name_and_detach_stale_clients() {
        assert_eq!(
            attach_command(PersistentSession::Tmux, "ops room").as_deref(),
            Some(format!("{HOST_PATH}exec tmux -u new-session -A -D -s 'ops room'").as_str())
        );
        assert_eq!(
            attach_command(PersistentSession::Screen, "a'b").as_deref(),
            Some(format!("{HOST_PATH}exec screen -D -R -S 'a'\\''b'").as_str())
        );
        assert_eq!(attach_command(PersistentSession::Off, "x"), None);
        assert_eq!(attach_command(PersistentSession::Mosh, "x"), None);
        assert_eq!(
            attach_command(PersistentSession::EternalTerminal, "x"),
            None
        );
    }

    #[test]
    fn commands_on_the_host_find_programs_homebrew_put_there() {
        for command in [
            attach_command(PersistentSession::Tmux, "elti").unwrap(),
            attach_command(PersistentSession::Screen, "elti").unwrap(),
            list_command(PersistentSession::Tmux).unwrap(),
            list_command(PersistentSession::Screen).unwrap(),
            mosh_server_command("C.UTF-8"),
        ] {
            assert!(command.starts_with(HOST_PATH), "{command}");
        }
        assert!(HOST_PATH.contains("/opt/homebrew/bin"));
        assert!(
            list_command(PersistentSession::Tmux)
                .unwrap()
                .contains("'#{session_windows}:")
        );
        assert_eq!(list_command(PersistentSession::Mosh), None);
    }

    #[test]
    fn et_is_given_user_at_address_and_never_an_option() {
        let mut host: Host = serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::nil(), "label": "db", "address": " db.example.net ",
            "port": 22, "username": "deploy", "updatedAt": 0
        }))
        .unwrap();
        assert_eq!(et_args(&host).unwrap(), ["deploy@db.example.net"]);
        host.username = String::new();
        assert_eq!(et_args(&host).unwrap(), ["db.example.net"]);
        host.address = "-oProxyCommand=x".into();
        assert!(et_args(&host).is_err());
    }

    #[test]
    fn tmux_listings_are_read_and_no_server_is_no_sessions() {
        let text = "2:1:1796480756:elti\n1:0:1796480000:work room\n";
        assert_eq!(
            parse_tmux(text),
            vec![
                RemoteSession {
                    name: "elti".into(),
                    windows: Some(2),
                    attached: true,
                    created_at: Some(1_796_480_756_000),
                },
                RemoteSession {
                    name: "work room".into(),
                    windows: Some(1),
                    attached: false,
                    created_at: Some(1_796_480_000_000),
                },
            ]
        );
        assert!(parse_tmux("no server running on /tmp/tmux-1000/default\n").is_empty());
        assert!(
            parse_tmux("error connecting to /tmp/tmux-1000/default (No such file or directory)")
                .is_empty()
        );
        assert!(parse_tmux("").is_empty());
        // Two clients count as attached; a garbled line is skipped.
        assert!(parse_tmux("1:2:0:x\nbroken line\n")[0].attached);
        assert_eq!(parse_tmux("1:2:0:x\nbroken line\n").len(), 1);
    }

    #[test]
    fn screen_listings_are_read_and_no_sockets_is_no_sessions() {
        let text = "There are screens on:\n\
            \t2841655.elti\t(12/05/2026 04:55:46 PM)\t(Detached)\n\
            \t1234.pts-0.box\t(Attached)\n\
            \t99.ops\t(12/05/2026 01:00:00 AM)\t(Multi, attached)\n\
            3 Sockets in /run/screen/S-orca.\n";
        let sessions = parse_screen(text);
        let names: Vec<_> = sessions.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["elti", "pts-0.box", "ops"]);
        assert_eq!(
            sessions.iter().map(|s| s.attached).collect::<Vec<_>>(),
            [false, true, true]
        );
        assert!(parse_screen("No Sockets found in /run/screen/S-orca.\n").is_empty());
    }

    #[test]
    fn mosh_servers_answer_is_read_and_anything_else_is_not() {
        let text = "\r\nMOSH CONNECT 60001 vLmL8i/ZjUMF+f/J3fZ17w\r\n\r\nmosh-server (mosh 1.4.0)";
        assert_eq!(
            parse_mosh_connect(text),
            Some((60001, "vLmL8i/ZjUMF+f/J3fZ17w".to_owned()))
        );
        assert_eq!(parse_mosh_connect("MOSH CONNECT 60001"), None);
        assert_eq!(
            parse_mosh_connect("MOSH CONNECT x vLmL8i/ZjUMF+f/J3fZ17w"),
            None
        );
        assert_eq!(parse_mosh_connect("MOSH CONNECT 60001 short"), None);
        assert_eq!(
            parse_mosh_connect("bash: mosh-server: command not found"),
            None
        );
    }

    #[test]
    fn mosh_is_started_with_this_computers_locale_first_when_it_speaks_utf8() {
        assert_eq!(
            mosh_locales(Some("ru_RU.UTF-8")),
            ["ru_RU.UTF-8", "C.UTF-8", "en_US.UTF-8"]
        );
        assert_eq!(mosh_locales(Some("C")), ["C.UTF-8", "en_US.UTF-8"]);
        assert_eq!(mosh_locales(None), ["C.UTF-8", "en_US.UTF-8"]);
        assert_eq!(
            mosh_locales(Some("en_US.UTF-8")),
            ["en_US.UTF-8", "C.UTF-8"]
        );
        assert_eq!(
            mosh_server_command("C.UTF-8"),
            format!("{HOST_PATH}mosh-server new -s -c 256 -l LANG='C.UTF-8'")
        );
    }

    #[test]
    fn programs_here_are_found_on_the_path_or_not_at_all() {
        assert!(find_local("elti-no-such-program", Some(OsString::from("/nowhere"))).is_none());
        #[cfg(unix)]
        assert!(find_local("sh", Some(OsString::from("/nowhere"))).is_some());
    }
}
