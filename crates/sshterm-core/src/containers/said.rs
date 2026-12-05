//! What engines say, in the words of their command line: complaints, the
//! JSON of `inspect`, events, and the answer to whether there is a bash.
//! The same whether the command line runs here or on a host over SSH.

use serde_json::Value;

use super::{Container, Failure, from_inspect};

/// What asks a container's `sh` whether there is a bash: it prints one of
/// two words, as exit codes differ (busybox says 127 where bash says 1).
pub(crate) const BASH_PROBE: &str =
    "if command -v bash >/dev/null 2>&1; then echo elti-bash-yes; else echo elti-bash-no; fi";

/// What [`BASH_PROBE`] printed: `None` when it printed neither word (no
/// `sh` to ask with).
pub(crate) fn bash_answer(printed: &str) -> Option<bool> {
    if printed.contains("elti-bash-yes") {
        Some(true)
    } else if printed.contains("elti-bash-no") {
        Some(false)
    } else {
        None
    }
}

/// Whether an event of an engine changes its list: a container made,
/// started, stopped, renamed or removed; not what `exec` does inside one
/// (asking for bash would otherwise list again, and again).
pub(crate) fn changes_list(action: &str) -> bool {
    let action = action.split(':').next().unwrap_or(action).trim();
    matches!(
        action,
        "create"
            | "start"
            | "restart"
            | "die"
            | "stop"
            | "kill"
            | "oom"
            | "pause"
            | "unpause"
            | "rename"
            | "destroy"
            | "remove"
            | "update"
            | "cleanup"
    )
}

/// What the command line's complaint says about the engine.
pub(crate) fn classify(stderr: &str) -> Failure {
    let lower = stderr.to_lowercase();
    // `sudo -n` on a host, before the engine is asked at all.
    let sudo = [
        "sudo: a password is required",
        "sudo: a terminal is required",
        "is not in the sudoers file",
        "is not allowed to run sudo",
        "may not run sudo",
    ];
    if sudo.iter().any(|said| lower.contains(said)) {
        return Failure::SudoRefused;
    }
    if lower.contains("permission denied") {
        return Failure::NoAccess;
    }
    let not_running = [
        "cannot connect to the docker daemon",
        "is the docker daemon running",
        "cannot connect to podman",
        "podman machine start",
        "connection refused",
        "no such file or directory",
        "the system cannot find the file specified",
        "error during connect",
        "vm does not exist",
    ];
    if not_running.iter().any(|said| lower.contains(said)) {
        return Failure::NotRunning;
    }
    let first = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("it did not say why");
    Failure::Failed(
        first
            .trim_start_matches("Error: ")
            .trim_start_matches("error: ")
            .to_owned(),
    )
}

/// The containers of `inspect`'s JSON array.
pub(crate) fn parse_inspect(json: &[u8]) -> Vec<Container> {
    let Ok(Value::Array(items)) = serde_json::from_slice::<Value>(json) else {
        return Vec::new();
    };
    items.iter().filter_map(from_inspect).collect()
}

/// Whether the command line said the container is not there: Docker's
/// "No such object" / "No such container", Podman's "no such container".
pub(crate) fn no_such_container(said: &str) -> bool {
    let said = said.to_lowercase();
    said.contains("no such container") || said.contains("no such object")
}

/// Whether a line of `events --format '{{json .}}'` changes the list:
/// Docker says `Action` (and `status`), Podman `Status`.
pub(crate) fn event_changes_list(line: &str) -> bool {
    let Ok(event) = serde_json::from_str::<Value>(line) else {
        return false;
    };
    ["Action", "status", "Status"]
        .iter()
        .filter_map(|key| event[*key].as_str())
        .any(changes_list)
}
