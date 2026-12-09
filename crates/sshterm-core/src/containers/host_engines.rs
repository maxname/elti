//! The engines a saved host is asked for, each described once: how it is
//! found there, what lists its containers and how that is read, what asks
//! after one container, what a shell in one runs, how its changes are
//! learned, and what can be done to a container.
//!
//! [`super::hosts`] knows nothing of any engine in particular: it runs what
//! a description gives over SSH, and hands back what the host printed.
//! Docker and Podman are one description ([`Oci`]), Proxmox LXC another
//! ([`super::pct::Pct`]), the virtual machines of Proxmox a third
//! ([`super::qm::Qm`]). The next one (Incus: `incus list`, `incus exec`)
//! is one more `impl HostEngine`, a line in [`ALL`], an [`EngineKind`] and
//! its name in the UI.
//!
//! Everything a description gives is shell for the host's `sh`, one line,
//! without single quotes or backslashes, so that it can go in single quotes
//! whatever the user's login shell is ([`super::hosts::in_sh`]).

use std::time::Duration;

use super::said::{BASH_PROBE, classify, event_changes_list, no_such_container, parse_inspect};
use super::{
    Container, ContainerAction, EngineKind, EngineSpec, Failure, Inspected,
    KILLED_WITH_ITS_CONTAINER, Listing, Problem, STOP_TOLD_WITHIN,
};
use crate::error::Described;
use crate::model::Host;

/// What a host printed between `@elti` lines: each such line begins a part
/// named by the rest of it, and what follows up to the next is its text.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct Said {
    parts: Vec<(String, String)>,
}

impl Said {
    /// The parts of `printed`; what comes before the first is left out.
    pub(crate) fn read(printed: &str) -> Self {
        let mut said = Self::default();
        for line in printed.lines() {
            match line.strip_prefix("@elti ") {
                Some(name) => said.begin(name),
                None => said.line(line),
            }
        }
        said
    }

    pub(crate) fn begin(&mut self, name: &str) {
        self.parts.push((name.trim().to_owned(), String::new()));
    }

    pub(crate) fn line(&mut self, line: &str) {
        if let Some((_, text)) = self.parts.last_mut() {
            text.push_str(line);
            text.push('\n');
        }
    }

    /// The text of the part named `name`.
    pub(crate) fn part(&self, name: &str) -> Option<&str> {
        self.parts
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, text)| text.as_str())
    }

    /// The parts named `<word> <rest>`: the rest of each name, and its text.
    pub(crate) fn parts<'a>(&'a self, word: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> {
        self.parts.iter().filter_map(move |(name, text)| {
            let rest = name.strip_prefix(word)?;
            let rest = rest.strip_prefix(' ').or(rest.is_empty().then_some(""))?;
            Some((rest, text.as_str()))
        })
    }
}

/// One kind of engine on a host.
pub(crate) trait HostEngine: Send + Sync {
    fn kind(&self) -> EngineKind;

    /// Lists its containers, once its program is known to be there: prints
    /// either `@elti failed` and why, or parts for [`HostEngine::read_list`].
    /// `sudo` is `sudo -n ` or nothing. `known`: its containers as listed
    /// the last time, when the host is only asked again: what costs much
    /// and seldom changes may be left out for them, and is kept from that
    /// listing ([`HostEngine::keep`]).
    fn list_script(&self, sudo: &str, known: &[&Container]) -> String;

    /// What [`HostEngine::list_script`] printed, read.
    fn read_list(&self, said: &Said) -> Listing;

    /// What its complaint (`@elti failed`, or a refused action) means.
    fn classify(&self, said: &str) -> Failure {
        classify(said)
    }

    /// Asks after one container; `run` is the program, with `sudo -n`
    /// where the host has it.
    fn inspect_script(&self, run: &str, container: &str) -> String;

    /// What [`HostEngine::inspect_script`] printed (`ok`: it ended with 0),
    /// and what it complained of.
    fn read_inspect(&self, ok: bool, printed: &str, said: &str) -> Inspected;

    /// What a listing that left things out keeps from the one before, for
    /// a container that is in both.
    fn keep(&self, _now: &mut Container, _before: &Container) {}

    /// The words after the program that run `shell` in a container, in a
    /// terminal. `user` and `cwd` empty leave the container's own.
    fn shell_words(&self, container: &str, user: &str, cwd: &str, shell: &[String]) -> Vec<String>;

    /// What a terminal on the host runs for [`HostEngine::shell_words`]:
    /// the program (`run`) and the words, each quoted for `sh`.
    fn shell_script(
        &self,
        run: &str,
        container: &str,
        user: &str,
        cwd: &str,
        shell: &[String],
    ) -> String {
        let words = self.shell_words(container, user, cwd, shell);
        let args = words.iter().map(|w| quote(w)).collect::<Vec<_>>().join(" ");
        format!("exec {run} {args}")
    }

    /// Whether a shell in a container can run as another user than the
    /// container's own.
    fn takes_user(&self) -> bool {
        true
    }

    /// What opens is the console of the thing itself, not a shell run in
    /// it: no shell, user or folder is chosen.
    fn console(&self) -> bool {
        false
    }

    /// Why what [`HostEngine::shell_script`] ran ended with `code`, where
    /// the engine's own script ended it to say something (`name`: what the
    /// container is called). `None`: it ended by itself.
    fn shell_refused(
        &self,
        _code: Option<u32>,
        _name: &str,
        _container: &str,
    ) -> Option<Described> {
        None
    }

    /// How the end of a container under its shell is said for this engine
    /// ([`super::stopped_under`]).
    fn told(&self, ended: Described) -> Described {
        ended
    }

    /// What is asked of the host after its list is on the screen, for what
    /// takes too long to hold the list up (a virtual machine's addresses,
    /// asked of its guest agent): a script whose parts
    /// [`HostEngine::read_after`] reads. `containers`: as just listed.
    /// `asked`: the user asked for this look. `None`: nothing to ask.
    fn after_script(&self, _run: &str, _containers: &[Container], _asked: bool) -> Option<String> {
        None
    }

    /// Puts what [`HostEngine::after_script`] printed into `containers`
    /// (those of this engine, as they are now). True when any changed.
    fn read_after(&self, _said: &Said, _containers: &mut [Container]) -> bool {
        false
    }

    /// How long a shutdown gives the container, in seconds.
    fn shutdown_seconds(&self) -> u64 {
        super::pct::SHUTDOWN_SECONDS
    }

    /// A shutdown that failed after at least this long ran out of its
    /// time; one that failed sooner was refused, and says why itself.
    fn shutdown_waited(&self) -> Duration {
        super::pct::SHUTDOWN_WAITED
    }

    /// The code of the error for one that still runs after that time.
    fn still_running(&self) -> &'static str {
        "containerStillRunning"
    }

    /// What tells of every change to its containers until the session
    /// closes, a line each; `since`: the host's time to tell from. `None`
    /// when it tells of none ([`HostEngine::tells_changes`]).
    fn events_script(&self, run: &str, since: Option<u64>) -> Option<String>;

    /// Whether a line of [`HostEngine::events_script`] changes the list.
    fn event_changes_list(&self, _line: &str) -> bool {
        false
    }

    /// Whether it tells of changes itself. One that does not is asked
    /// again while its list is on the screen ([`super::asked_again`]).
    fn tells_changes(&self) -> bool {
        self.events_script("", None).is_some()
    }

    /// Whether a shell that ended with `code` may have been ended by its
    /// container stopping, though the engine still says it runs.
    fn may_have_stopped(&self, code: Option<u32>) -> bool {
        code.is_none_or(|code| code == KILLED_WITH_ITS_CONTAINER)
    }

    /// How long [`HostEngine::stopped_script`] may take.
    fn stop_told_within(&self) -> Duration {
        STOP_TOLD_WITHIN
    }

    /// Returns once the engine says the container is not running, or after
    /// [`HostEngine::stop_told_within`] by itself: nothing is left running
    /// on the host.
    fn stopped_script(&self, run: &str, container: &str) -> String;

    /// What asks each of `ids` whether it has bash: a line
    /// `@elti bash <engine id> <container id> <answer>` for each. `None`
    /// where asking costs more than it tells: the shell decides for itself
    /// in the container then ([`super::bash_then_sh`]).
    fn bash_script(&self, run: &str, engine: &str, ids: &[String]) -> Option<String>;

    /// What can be done to its containers.
    fn actions(&self) -> &'static [ContainerAction];

    /// The words after the program that do `action` to a container, and
    /// how long that may take; `None` for one it does not offer.
    fn action(&self, action: ContainerAction, container: &str) -> Option<(String, Duration)>;

    /// Words and actions for a failure that this engine has its own help
    /// for; `None` for the common ones.
    fn problem(&self, _spec: &EngineSpec, _failure: &Failure, _host: &Host) -> Option<Problem> {
        None
    }
}

/// Every engine a host is asked for, in the order its groups are listed.
pub(crate) static ALL: &[&dyn HostEngine] = &[
    &Oci(EngineKind::Docker),
    &Oci(EngineKind::Podman),
    &super::pct::Pct,
    &super::qm::Qm,
];

/// The description of `kind`.
pub(crate) fn of(kind: EngineKind) -> &'static dyn HostEngine {
    ALL.iter()
        .copied()
        .find(|engine| engine.kind() == kind)
        .unwrap_or(ALL[0])
}

/// A word for a POSIX shell, quoted where it needs to be. A single quote
/// inside is written `'"'"'`, which fish and csh read the same way.
pub(crate) fn quote(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./:=@%+,-".contains(&b));
    if plain {
        word.to_owned()
    } else {
        format!("'{}'", word.replace('\'', "'\"'\"'"))
    }
}

/// Docker and Podman: the same command line, the same JSON.
pub(crate) struct Oci(pub EngineKind);

impl Oci {
    fn program(&self) -> &'static str {
        self.0.program()
    }
}

impl HostEngine for Oci {
    fn kind(&self) -> EngineKind {
        self.0
    }

    /// Either `@elti failed` and what `ps` said, or the version and the
    /// JSON of `inspect`.
    fn list_script(&self, sudo: &str, _known: &[&Container]) -> String {
        let p = self.program();
        // Without a remote, Podman's version has no server part.
        let version = match self.0 {
            EngineKind::Docker => "{{.Server.Version}}",
            _ => "{{.Client.Version}}",
        };
        [
            format!("ids=$({sudo}{p} ps --all --quiet --no-trunc 2>&1)"),
            "if [ $? -ne 0 ]; then echo \"@elti failed\"; echo \"$ids\"; else keep=".to_owned(),
            // On success only the IDs: stderr was kept for saying why it failed,
            // and warnings (rootless Podman's about cgroups) are not containers.
            "for i in $ids; do case $i in *[!0-9a-f]*) ;; *) keep=\"$keep $i\" ;; esac; done; ids=$keep".to_owned(),
            "echo \"@elti version\"".to_owned(),
            format!("{sudo}{p} version --format \"{version}\" 2>/dev/null"),
            "echo \"@elti inspect\"".to_owned(),
            format!("if [ -n \"$ids\" ]; then {sudo}{p} inspect $ids 2>/dev/null; fi; fi"),
        ]
        .join("; ")
    }

    fn read_list(&self, said: &Said) -> Listing {
        Listing {
            version: said
                .part("version")
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty()),
            containers: parse_inspect(said.part("inspect").unwrap_or_default().as_bytes()),
        }
    }

    fn inspect_script(&self, run: &str, container: &str) -> String {
        format!("{run} inspect {}", quote(container))
    }

    fn read_inspect(&self, ok: bool, printed: &str, said: &str) -> Inspected {
        if ok {
            return Ok(parse_inspect(printed.as_bytes()).into_iter().next());
        }
        match classify(said) {
            Failure::Failed(said) if no_such_container(&said) => Ok(None),
            failure => Err(failure),
        }
    }

    fn shell_words(&self, container: &str, user: &str, cwd: &str, shell: &[String]) -> Vec<String> {
        let mut words: Vec<String> = [
            "exec",
            "-it",
            "-e",
            "TERM=xterm-256color",
            "-e",
            "COLORTERM=truecolor",
        ]
        .map(String::from)
        .to_vec();
        if !user.trim().is_empty() {
            words.extend(["-u".to_owned(), user.trim().to_owned()]);
        }
        if !cwd.trim().is_empty() {
            words.extend(["-w".to_owned(), cwd.trim().to_owned()]);
        }
        words.push(container.to_owned());
        words.extend(shell.iter().cloned());
        words
    }

    fn events_script(&self, run: &str, since: Option<u64>) -> Option<String> {
        let since = since.map(|s| format!("--since {s} ")).unwrap_or_default();
        Some(format!(
            "{run} events {since}--filter type=container --format \"{{{{json .}}}}\""
        ))
    }

    fn event_changes_list(&self, line: &str) -> bool {
        event_changes_list(line)
    }

    /// The engine's own `wait`, ended by the host itself after the bound,
    /// so that nothing is left running there when the shell alone was
    /// killed and the container runs on.
    fn stopped_script(&self, run: &str, container: &str) -> String {
        let within = self.stop_told_within().as_secs();
        format!(
            "{run} wait {} >/dev/null 2>&1 & w=$!; (sleep {within}; kill $w) >/dev/null 2>&1 & k=$!; wait $w; kill $k 2>/dev/null",
            quote(container)
        )
    }

    fn bash_script(&self, run: &str, engine: &str, ids: &[String]) -> Option<String> {
        Some(format!(
            "for i in {}; do a=$({run} exec $i sh -c \"{BASH_PROBE}\" 2>/dev/null); echo \"@elti bash {engine} $i $a\"; done",
            ids.iter().map(|id| quote(id)).collect::<Vec<_>>().join(" "),
        ))
    }

    fn actions(&self) -> &'static [ContainerAction] {
        &[ContainerAction::Start]
    }

    fn action(&self, action: ContainerAction, container: &str) -> Option<(String, Duration)> {
        match action {
            ContainerAction::Start => Some((
                format!("start {}", quote(container)),
                Duration::from_secs(30),
            )),
            _ => None,
        }
    }
}
