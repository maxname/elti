//! Running a single command on a host, without a terminal.
//!
//! A shell in a tab (`terminal::remote`) has a PTY: output and errors come
//! back as one stream, input is echoed and the shell stays open. Here the
//! command gets no PTY and no input, its standard output and standard error
//! arrive apart, and its exit status comes back when it ends. That is what a
//! script or an agent needs.
//!
//! [`run_on_hosts`] runs one command on several hosts at once, the way the
//! app runs a snippet on the hosts it was chosen for: each host gets its own
//! connection, its output is kept to a tail and passed on as it comes, and
//! the whole run can be stopped, questions and all.

use std::collections::HashMap;
use std::pin::pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::{ChannelMsg, Sig};
use serde::Serialize;
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinSet;
use tokio::time::{Instant, MissedTickBehavior, interval, timeout_at};
use uuid::Uuid;

use crate::error::{Described, Error, Result};
use crate::model::Id;
use crate::ssh::{Progress, SshClient, SshContext, StepKind};

/// Which of the command's output streams a chunk came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}

/// How a command ended.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecStatus {
    /// `None` when a signal ended the command, when it was cut off by the
    /// time limit, or when the server reports no status at all (some
    /// embedded SSH servers do not).
    pub exit_code: Option<u32>,
    /// Name of the signal that ended the command, without the `SIG` prefix.
    pub signal: Option<String>,
    /// The time limit ran out. The channel was closed, but the command may
    /// still be running on the host: without a PTY nothing hangs it up.
    pub timed_out: bool,
}

/// Runs `command` through the user's login shell on the host and returns when
/// it ends or `limit` runs out. Output goes to `sink` as it arrives; nothing
/// is buffered here, so the caller decides how much of it to keep.
pub async fn run(
    client: &SshClient,
    command: &str,
    limit: Option<Duration>,
    mut sink: impl FnMut(Stream, &[u8]) + Send,
) -> Result<ExecStatus> {
    run_checked(client, command, limit, |stream, bytes| {
        sink(stream, bytes);
        Ok(())
    })
    .await
}

/// Runs a command and closes its SSH channel if recording or delivery of its
/// output fails.
pub async fn run_checked(
    client: &SshClient,
    command: &str,
    limit: Option<Duration>,
    mut sink: impl FnMut(Stream, &[u8]) -> Result<()> + Send,
) -> Result<ExecStatus> {
    let mut channel = client.handle.channel_open_session().await?;
    channel.exec(true, command).await?;
    // The command gets no input. Closing its stdin right away keeps anything
    // that reads it (`cat`, `sudo` asking for a password) from waiting forever.
    channel.eof().await?;

    let deadline = limit.map(|limit| Instant::now() + limit);
    let mut status = ExecStatus::default();
    loop {
        let message = match deadline {
            Some(deadline) => match timeout_at(deadline, channel.wait()).await {
                Ok(message) => message,
                Err(_) => {
                    status.timed_out = true;
                    let _ = channel.close().await;
                    return Ok(status);
                }
            },
            None => channel.wait().await,
        };
        let output = match message {
            Some(ChannelMsg::Data { data }) => sink(Stream::Stdout, &data),
            Some(ChannelMsg::ExtendedData { data, ext: 1 }) => sink(Stream::Stderr, &data),
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                status.exit_code = Some(exit_status);
                Ok(())
            }
            Some(ChannelMsg::ExitSignal { signal_name, .. }) => {
                status.signal = Some(match signal_name {
                    Sig::Custom(name) => name,
                    known => format!("{known:?}"),
                });
                Ok(())
            }
            // The answer to the exec request itself.
            Some(ChannelMsg::Failure) => {
                return Err(Error::coded(
                    "commandRefused",
                    format!("{} refused to run the command", client.target),
                    [("target", client.target.clone())],
                ));
            }
            Some(ChannelMsg::Close) | None => break,
            Some(_) => Ok(()),
        };
        if let Err(error) = output {
            let _ = channel.close().await;
            return Err(error);
        }
    }

    if status.exit_code.is_none() && status.signal.is_none() && client.is_closed() {
        return Err(Error::coded(
            "commandConnectionLost",
            format!(
                "the connection to {} was lost before the command finished",
                client.target
            ),
            [("target", client.target.clone())],
        ));
    }
    Ok(status)
}

// ---- one command on several hosts -------------------------------------------

/// How much of each host's output a run keeps: the end of it, which is what
/// people read. Earlier output is dropped as more comes.
pub const OUTPUT_KEPT: usize = 256 * 1024;

/// How often new output is passed on while a command runs.
pub const OUTPUT_EVERY: Duration = Duration::from_millis(100);

/// The end of a command's output, both streams as they came, at most `cap`
/// bytes of it, and how much came in all.
#[derive(Debug)]
pub struct OutputTail {
    bytes: Vec<u8>,
    /// Every byte that ever came, kept or not.
    total: u64,
    cap: usize,
}

/// What came since an earlier [`OutputTail::since`], as text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputChunk {
    /// Some of it was dropped before it was passed on: `text` is the whole
    /// tail, to put in place of what was passed on before, not after it.
    pub reset: bool,
    pub text: String,
    /// Where the next call carries on from.
    pub offset: u64,
}

impl OutputTail {
    pub fn new(cap: usize) -> Self {
        Self {
            bytes: Vec::new(),
            total: 0,
            cap: cap.max(4),
        }
    }

    pub fn push(&mut self, bytes: &[u8]) {
        self.total += bytes.len() as u64;
        if bytes.len() >= self.cap {
            self.bytes.clear();
            self.bytes
                .extend_from_slice(&bytes[bytes.len() - self.cap..]);
            return;
        }
        let over = (self.bytes.len() + bytes.len()).saturating_sub(self.cap);
        self.bytes.drain(..over);
        self.bytes.extend_from_slice(bytes);
    }

    /// Every byte that came so far.
    pub fn total(&self) -> u64 {
        self.total
    }

    /// The output after its last line break: a line still being written,
    /// such as a question waiting for its answer. Empty after a line break.
    pub fn open_line(&self) -> String {
        let start = self
            .bytes
            .iter()
            .rposition(|&b| b == b'\n')
            .map_or(0, |at| at + 1);
        String::from_utf8_lossy(&self.bytes[start..]).into_owned()
    }

    /// The whole tail as text.
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }

    /// What came after `offset` (0, or the offset of an earlier chunk), or
    /// `None` when nothing did. A character split between two arrivals waits
    /// for its end, unless the output is `finished`. Bytes that are not
    /// UTF-8 read as U+FFFD.
    pub fn since(&self, offset: u64, finished: bool) -> Option<OutputChunk> {
        let first = self.total - self.bytes.len() as u64;
        let (reset, mut start) = if offset < first {
            (true, 0)
        } else {
            (false, usize::try_from(offset - first).unwrap_or(usize::MAX))
        };
        if reset {
            // The tail may begin inside a character whose start was dropped.
            start = self.bytes[..self.bytes.len().min(3)]
                .iter()
                .take_while(|&&b| is_continuation(b))
                .count();
        }
        let end = if finished {
            self.bytes.len()
        } else {
            self.bytes.len() - unfinished_char(&self.bytes)
        };
        if start >= end && !reset {
            return None;
        }
        let start = start.min(end);
        Some(OutputChunk {
            reset,
            text: String::from_utf8_lossy(&self.bytes[start..end]).into_owned(),
            offset: first + end as u64,
        })
    }
}

fn is_continuation(byte: u8) -> bool {
    byte & 0b1100_0000 == 0b1000_0000
}

/// How many bytes at the end of `bytes` are the start of a character whose
/// remaining bytes have not come yet.
fn unfinished_char(bytes: &[u8]) -> usize {
    for back in 1..=bytes.len().min(4) {
        let byte = bytes[bytes.len() - back];
        if is_continuation(byte) {
            continue;
        }
        let wanted = match byte {
            0xC0..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF7 => 4,
            _ => return 0,
        };
        return if back < wanted { back } else { 0 };
    }
    0
}

/// How a run went on one host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostOutcome {
    /// The command ran and ended: with an exit code, by a signal, or (with
    /// neither) without the server saying how.
    Exited {
        exit_code: Option<u32>,
        signal: Option<String>,
        /// The command failed the way one does that wanted input a run
        /// cannot give: a password, or a terminal to ask its question on.
        wanted_input: Option<WantedInput>,
    },
    /// No connection: the command was not sent.
    NotReached { error: Described },
    /// The command was sent, then something went wrong: the connection was
    /// lost, or the server refused to run it.
    Failed { error: Described },
    /// The run was stopped. `sent`: the command had been sent, and without a
    /// terminal nothing stops it on the host, so it may still be running there.
    Stopped { sent: bool },
}

/// What a run says as it goes, per host, by the host's id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunEvent {
    /// Connected: the command is on its way to the host.
    Running { host: Id },
    /// More output, or with `reset` the whole tail in place of what came before.
    Output { host: Id, text: String, reset: bool },
    /// The output has stopped on what reads like a question (`Password: `,
    /// `Continue? [y/N] `) for [`WAITING_AFTER`]: the command may be waiting
    /// for an answer it will not get. Said once until more output comes.
    Waiting { host: Id },
    /// The host is done, `ms` after the run started.
    Finished {
        host: Id,
        ms: u64,
        outcome: HostOutcome,
    },
    /// Every host is done, `ms` after the run started. Always the last event.
    Done { ms: u64 },
}

pub type RunSink = Arc<dyn Fn(RunEvent) + Send + Sync>;

/// Stops a run: connections still being made are given up on (and their
/// questions withdrawn), commands under way are cut off.
#[derive(Default)]
pub struct RunStop {
    state: Mutex<StopState>,
    notify: Notify,
}

#[derive(Default)]
struct StopState {
    stopped: bool,
    connecting: Vec<Arc<Progress>>,
}

impl RunStop {
    pub fn stop(&self) {
        let connecting = {
            let mut state = self.lock();
            state.stopped = true;
            std::mem::take(&mut state.connecting)
        };
        for progress in connecting {
            progress.cancel();
        }
        self.notify.notify_waiters();
    }

    pub fn is_stopped(&self) -> bool {
        self.lock().stopped
    }

    /// Resolves once the run is stopped.
    pub async fn stopped(&self) {
        loop {
            let mut notified = pin!(self.notify.notified());
            notified.as_mut().enable();
            if self.is_stopped() {
                return;
            }
            notified.await;
        }
    }

    /// A connection being made for the run: a stop cancels it.
    pub(crate) fn connecting(&self, progress: &Arc<Progress>) {
        let mut state = self.lock();
        if state.stopped {
            drop(state);
            progress.cancel();
        } else {
            state.connecting.push(progress.clone());
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, StopState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The runs under way, by the id the app gave each, so that one can be
/// stopped while its command is still running. A stop may overtake the run
/// it names (both are sent at once): it is kept until the run begins, and
/// stops it then.
#[derive(Default)]
pub struct Runs {
    state: Mutex<RunsState>,
}

#[derive(Default)]
struct RunsState {
    running: HashMap<Uuid, Arc<RunStop>>,
    /// Stops that came first, newest last; only a few are kept.
    early: Vec<Uuid>,
}

/// How many early stops are remembered: one for a run that already ended is
/// never claimed.
const EARLY_STOPS: usize = 32;

impl Runs {
    /// Registers a run until the returned guard is dropped.
    pub fn begin(self: &Arc<Self>, id: Uuid) -> RunGuard {
        let stop = Arc::new(RunStop::default());
        let mut state = self.lock();
        if let Some(at) = state.early.iter().position(|early| *early == id) {
            state.early.remove(at);
            stop.stop();
        }
        state.running.insert(id, stop.clone());
        RunGuard {
            runs: self.clone(),
            id,
            stop,
        }
    }

    /// Stops the run with this id, now or as soon as it begins.
    pub fn stop(&self, id: Uuid) {
        let mut state = self.lock();
        match state.running.get(&id) {
            Some(stop) => stop.stop(),
            None => {
                state.early.push(id);
                if state.early.len() > EARLY_STOPS {
                    state.early.remove(0);
                }
            }
        }
    }

    /// How many runs are under way.
    pub fn running(&self) -> usize {
        self.lock().running.len()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, RunsState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Keeps a run in [`Runs`] while it runs.
pub struct RunGuard {
    runs: Arc<Runs>,
    id: Uuid,
    pub stop: Arc<RunStop>,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        self.runs.lock().running.remove(&self.id);
    }
}

/// How many connections of a run are made at the same time. Many at once
/// through one jump host, or to one server, run into sshd's `MaxStartups`
/// (10 by default), which drops some of them at random: those hosts would
/// read as out of reach when they are not. Commands, once sent, all run at
/// the same time.
pub const CONNECTING_AT_ONCE: usize = 8;

/// How long output has to stand still on a question before the run says the
/// command may be waiting for an answer.
pub const WAITING_AFTER: Duration = Duration::from_secs(3);

/// What a command wanted that a run cannot give it. A run has no terminal and
/// closes the command's input at once (so that nothing waits for it forever):
/// a command that needs either fails, and says so in its own words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WantedInput {
    /// A password, for `sudo` most of all.
    Password,
    /// A terminal to ask its question on (`no tty present`, `not a tty`).
    Terminal,
}

/// What `output` says the command wanted, judging by the words commands use
/// when they find no terminal or no password. Looks at the end of the output only.
pub fn wanted_input(output: &str) -> Option<WantedInput> {
    let end: String = {
        let lines: Vec<&str> = output.lines().collect();
        lines[lines.len().saturating_sub(20)..]
            .join("\n")
            .to_lowercase()
    };
    const PASSWORD: &[&str] = &[
        // sudo 1.9
        "a terminal is required to read the password",
        "sudo: a password is required",
        "incorrect password attempt",
        "sudo: no password was provided",
        // sudo 1.8 and earlier
        "no tty present and no askpass program specified",
        // su, passwd and the like
        "authentication token manipulation error",
        "su: must be run from a terminal",
    ];
    const TERMINAL: &[&str] = &[
        "no tty present",
        "not a tty",
        "not a terminal",
        "must be run from a terminal",
        "requires a terminal",
        "needs a terminal",
        "the input device is not a tty",
        "stdin is not a tty",
        "standard input is not a terminal",
        "unable to allocate a tty",
    ];
    // What a login profile or gpg says on its own (`stty`, `mesg n`) when there
    // is no terminal; it counts only as the very last words, not as a warning
    // somewhere above the real error.
    let last_words = {
        let lines: Vec<&str> = output.lines().filter(|l| !l.trim().is_empty()).collect();
        lines[lines.len().saturating_sub(2)..]
            .join("\n")
            .to_lowercase()
    };
    if PASSWORD.iter().any(|words| end.contains(words)) {
        Some(WantedInput::Password)
    } else if TERMINAL.iter().any(|words| end.contains(words))
        || last_words.contains("inappropriate ioctl for device")
    {
        Some(WantedInput::Terminal)
    } else {
        None
    }
}

/// Whether the last, unfinished line of output reads like a question waiting
/// for an answer: `Password: `, `Continue? [y/N] `, `Overwrite (yes/no)? `.
/// A progress bar (`[=====>`, `Processing (1/3)`) is not one.
pub fn looks_like_a_question(line: &str) -> bool {
    let line = line.trim_end();
    if line.is_empty() || line.chars().count() > 200 {
        return false;
    }
    let lower = line.to_lowercase();
    line.ends_with([':', '?'])
        || lower.contains("password")
        || lower.contains("passphrase")
        || lower.contains("[y/n]")
        || lower.contains("(yes/no")
}

/// Refuses a command that is only blanks before anything is sent.
pub fn check_command(command: &str) -> Result<()> {
    if command.trim().is_empty() {
        return Err(Error::coded("snippetEmpty", "the snippet is empty", []));
    }
    Ok(())
}

/// Runs `command` on every host at once (connecting to at most
/// [`CONNECTING_AT_ONCE`] of them at a time), each over a connection of its own
/// that is closed when it is done, and reports to `sink` as it goes: when a
/// host is reached, its output, how it ended. The last event is
/// [`RunEvent::Done`]. A host that appears twice runs once. The questions of
/// connecting (a new host key, a password) go to the context's interaction
/// as they come; it asks them one at a time.
pub async fn run_on_hosts(
    ctx: &SshContext,
    hosts: &[Id],
    command: &str,
    stop: &Arc<RunStop>,
    sink: RunSink,
) {
    let started = Instant::now();
    let command: Arc<str> = Arc::from(command);
    let mut seen = std::collections::HashSet::new();
    let connecting = Arc::new(Semaphore::new(CONNECTING_AT_ONCE));
    let mut tasks = JoinSet::new();
    for &host in hosts.iter().filter(|host| seen.insert(**host)) {
        tasks.spawn(run_on_host(
            ctx.clone(),
            host,
            command.clone(),
            stop.clone(),
            sink.clone(),
            connecting.clone(),
            started,
        ));
    }
    while tasks.join_next().await.is_some() {}
    sink(RunEvent::Done {
        ms: millis(started),
    });
}

async fn run_on_host(
    ctx: SshContext,
    host: Id,
    command: Arc<str>,
    stop: Arc<RunStop>,
    sink: RunSink,
    connecting: Arc<Semaphore>,
    started: Instant,
) {
    let finish = |outcome| {
        sink(RunEvent::Finished {
            host,
            ms: millis(started),
            outcome,
        })
    };

    // A turn to connect; a stop while waiting for one ends the wait.
    let turn = tokio::select! {
        turn = connecting.acquire_owned() => turn.ok(),
        () = stop.stopped() => None,
    };
    let Some(turn) = turn else {
        return finish(HostOutcome::Stopped { sent: false });
    };

    // Nobody watches the steps; the progress is there so that a stop can
    // cancel the attempt and withdraw its questions.
    let progress = Progress::new(StepKind::Command, Arc::new(|_| {}));
    stop.connecting(&progress);
    let ctx = ctx.with_progress(progress.clone());
    let connected = progress.watch(SshClient::connect(&ctx, host)).await;
    // Connected or not, the next host may connect now.
    drop(turn);
    let client = match connected {
        Ok(client) => client,
        Err(Error::Cancelled) if stop.is_stopped() => {
            return finish(HostOutcome::Stopped { sent: false });
        }
        Err(error) => {
            return finish(HostOutcome::NotReached {
                error: error.describe(),
            });
        }
    };
    if stop.is_stopped() {
        client.disconnect().await;
        return finish(HostOutcome::Stopped { sent: false });
    }
    sink(RunEvent::Running { host });

    let tail = Mutex::new(OutputTail::new(OUTPUT_KEPT));
    let mut offset = 0;
    let pass_on = |finished: bool, offset: &mut u64| {
        let chunk = tail
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .since(*offset, finished);
        if let Some(chunk) = chunk {
            *offset = chunk.offset;
            sink(RunEvent::Output {
                host,
                text: chunk.text,
                reset: chunk.reset,
            });
        }
    };
    let ended = {
        let mut exec = pin!(run(&client, &command, None, |_, bytes| {
            tail.lock().unwrap_or_else(|e| e.into_inner()).push(bytes);
        }));
        let mut every = interval(OUTPUT_EVERY);
        every.set_missed_tick_behavior(MissedTickBehavior::Delay);
        // When output last came, and whether the run has said it may be waiting since.
        let (mut heard, mut quiet_since, mut said) = (0, Instant::now(), false);
        loop {
            tokio::select! {
                ended = &mut exec => break Some(ended),
                () = stop.stopped() => break None,
                _ = every.tick() => {
                    pass_on(false, &mut offset);
                    let (total, open) = {
                        let tail = tail.lock().unwrap_or_else(|e| e.into_inner());
                        (tail.total(), tail.open_line())
                    };
                    if total != heard {
                        (heard, quiet_since, said) = (total, Instant::now(), false);
                    } else if !said
                        && quiet_since.elapsed() >= WAITING_AFTER
                        && looks_like_a_question(&open)
                    {
                        said = true;
                        sink(RunEvent::Waiting { host });
                    }
                }
            }
        }
    };
    pass_on(true, &mut offset);
    client.disconnect().await;
    finish(match ended {
        None => HostOutcome::Stopped { sent: true },
        Some(Ok(status)) => HostOutcome::Exited {
            // A command that did what it was asked needs no word about input.
            wanted_input: (status.exit_code != Some(0))
                .then(|| wanted_input(&tail.lock().unwrap_or_else(|e| e.into_inner()).text()))
                .flatten(),
            exit_code: status.exit_code,
            signal: status.signal,
        },
        Some(Err(error)) => HostOutcome::Failed {
            error: error.describe(),
        },
    });
}

fn millis(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
#[path = "exec_server_tests.rs"]
mod server_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn text(tail: &OutputTail, offset: u64) -> Option<(bool, String, u64)> {
        tail.since(offset, false)
            .map(|chunk| (chunk.reset, chunk.text, chunk.offset))
    }

    #[test]
    fn passes_on_what_came_since_the_last_time() {
        let mut tail = OutputTail::new(64);
        assert_eq!(text(&tail, 0), None);
        tail.push(b"one\n");
        assert_eq!(text(&tail, 0), Some((false, "one\n".into(), 4)));
        assert_eq!(text(&tail, 4), None);
        tail.push(b"two\n");
        assert_eq!(text(&tail, 4), Some((false, "two\n".into(), 8)));
        assert_eq!(tail.total(), 8);
    }

    #[test]
    fn keeps_only_the_end_and_says_so() {
        let mut tail = OutputTail::new(8);
        tail.push(b"0123");
        assert_eq!(text(&tail, 0), Some((false, "0123".into(), 4)));
        tail.push(b"456789");
        // Only bytes passed on before were dropped: the new ones follow them.
        assert_eq!(text(&tail, 4), Some((false, "456789".into(), 10)));
        tail.push(b"abcdef");
        // "45" was never passed on and is gone: the whole tail comes again.
        assert_eq!(text(&tail, 4), Some((true, "89abcdef".into(), 16)));
        // A single arrival larger than the tail keeps its own end.
        tail.push(&[b'x'; 14]);
        assert_eq!(text(&tail, 10), Some((true, "xxxxxxxx".into(), 30)));
        assert_eq!(tail.total(), 30);
        // Nothing new after a reset is nothing.
        assert_eq!(text(&tail, 30), None);
    }

    #[test]
    fn a_character_split_between_arrivals_waits_for_its_end() {
        let mut tail = OutputTail::new(64);
        let word = "диск".as_bytes();
        tail.push(&word[..3]);
        // "д" and the first byte of "и".
        assert_eq!(text(&tail, 0), Some((false, "д".into(), 2)));
        assert_eq!(text(&tail, 2), None);
        tail.push(&word[3..]);
        assert_eq!(text(&tail, 2), Some((false, "иск".into(), 8)));

        // Once the command is over, a broken end is said as it is.
        let mut tail = OutputTail::new(64);
        tail.push(&[b'a', 0xE2, 0x82]);
        assert_eq!(text(&tail, 0), Some((false, "a".into(), 1)));
        let last = tail.since(1, true).unwrap();
        assert_eq!(last.text, "\u{FFFD}");
        assert_eq!(last.offset, 3);
    }

    #[test]
    fn a_tail_that_starts_inside_a_character_skips_its_rest() {
        let mut tail = OutputTail::new(5);
        tail.push("ab".as_bytes());
        tail.push("эюя".as_bytes());
        // Kept: the second byte of "э", then "юя".
        let chunk = tail.since(2, false).unwrap();
        assert!(chunk.reset);
        assert_eq!(chunk.text, "юя");
    }

    #[test]
    fn tells_a_command_that_wanted_a_password_or_a_terminal() {
        // What sudo 1.9 says with no terminal, and with -S and no input.
        let no_tty = "sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\nsudo: a password is required\n";
        assert_eq!(wanted_input(no_tty), Some(WantedInput::Password));
        let no_input = "[sudo] password for deploy: \nsudo: no password was provided\nsudo: 1 incorrect password attempt\n";
        assert_eq!(wanted_input(no_input), Some(WantedInput::Password));
        // sudo 1.8.
        assert_eq!(
            wanted_input("sudo: no tty present and no askpass program specified\n"),
            Some(WantedInput::Password)
        );
        // Others that want a terminal.
        for said in [
            "the input device is not a TTY\n",
            "Error: stdin is not a tty\n",
            "top: failed tty get\nInappropriate ioctl for device\n",
            "stty: 'standard input': Inappropriate ioctl for device\n",
            "vim: Warning: Output is not to a terminal\nVim: Error reading input, exiting...\nNot a terminal\n",
        ] {
            assert_eq!(wanted_input(said), Some(WantedInput::Terminal), "{said}");
        }
        assert_eq!(wanted_input("df: /nope: No such file or directory\n"), None);
        // A profile's `stty` warning above the real error is not the reason.
        assert_eq!(
            wanted_input(
                "stty: 'standard input': Inappropriate ioctl for device\nmake: *** No rule to make target 'all'.\nmake: stopped\nexit\n"
            ),
            None
        );
        assert_eq!(wanted_input(""), None);
        // Only the end counts: old words far up the output do not.
        let long = format!("not a tty\n{}", "fine\n".repeat(40));
        assert_eq!(wanted_input(&long), None);
    }

    #[test]
    fn tells_a_question_from_a_line_still_being_written() {
        for question in [
            "Password: ",
            "[sudo] password for deploy: ",
            "Continue? [y/N] ",
            "Overwrite (yes/no)? ",
            "Enter passphrase for key '/root/.ssh/id_ed25519': ",
            "Do you want to continue? [Y/n]",
            "Proceed [y/N]",
        ] {
            assert!(looks_like_a_question(question), "{question}");
        }
        for not in [
            "",
            "   ",
            "Downloading 45%",
            "building",
            "[=====>",
            "Processing (1/3)",
            "[####------]",
        ] {
            assert!(!looks_like_a_question(not), "{not}");
        }
        let mut tail = OutputTail::new(64);
        tail.push(b"line one\nContinue? [y/N] ");
        assert_eq!(tail.open_line(), "Continue? [y/N] ");
        tail.push(b"\n");
        assert_eq!(tail.open_line(), "");
    }

    #[test]
    fn a_blank_command_is_refused() {
        assert_eq!(
            check_command(" \n\t").unwrap_err().describe().code,
            "snippetEmpty"
        );
        assert!(check_command("df -h /").is_ok());
    }

    #[test]
    fn outcomes_and_events_reach_the_app_in_its_shape() {
        let host = Uuid::nil();
        let json = |event: RunEvent| serde_json::to_value(event).unwrap();
        assert_eq!(
            json(RunEvent::Finished {
                host,
                ms: 410,
                outcome: HostOutcome::Exited {
                    exit_code: Some(1),
                    signal: None,
                    wanted_input: Some(WantedInput::Password),
                },
            }),
            serde_json::json!({
                "type": "finished",
                "host": host,
                "ms": 410,
                "outcome": { "kind": "exited", "exitCode": 1, "signal": null, "wantedInput": "password" },
            })
        );
        assert_eq!(
            json(RunEvent::Waiting { host }),
            serde_json::json!({ "type": "waiting", "host": host })
        );
        assert_eq!(
            json(RunEvent::Output {
                host,
                text: "x".into(),
                reset: false
            }),
            serde_json::json!({ "type": "output", "host": host, "text": "x", "reset": false })
        );
        assert_eq!(
            serde_json::to_value(HostOutcome::Stopped { sent: true }).unwrap(),
            serde_json::json!({ "kind": "stopped", "sent": true })
        );
        assert_eq!(
            serde_json::to_value(HostOutcome::NotReached {
                error: Error::Cancelled.describe()
            })
            .unwrap()["kind"],
            "notReached"
        );
    }

    #[tokio::test]
    async fn a_stop_wakes_whoever_waits_and_cancels_connections() {
        let stop = Arc::new(RunStop::default());
        let waiting = tokio::spawn({
            let stop = stop.clone();
            async move { stop.stopped().await }
        });
        let progress = Progress::new(StepKind::Command, Arc::new(|_| {}));
        stop.connecting(&progress);
        assert!(!progress.is_cancelled());
        stop.stop();
        tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .expect("a stop did not wake the waiter")
            .unwrap();
        assert!(progress.is_cancelled());
        // A connection that begins after the stop is cancelled at once.
        let late = Progress::new(StepKind::Command, Arc::new(|_| {}));
        stop.connecting(&late);
        assert!(late.is_cancelled());
        stop.stopped().await;
    }

    #[test]
    fn a_stop_may_come_before_its_run() {
        let runs = Arc::new(Runs::default());
        let early = Uuid::new_v4();
        runs.stop(early);
        let guard = runs.begin(early);
        assert!(guard.stop.is_stopped());
        assert_eq!(runs.running(), 1);
        drop(guard);
        assert_eq!(runs.running(), 0);

        let id = Uuid::new_v4();
        let guard = runs.begin(id);
        assert!(!guard.stop.is_stopped());
        runs.stop(id);
        assert!(guard.stop.is_stopped());
    }

    struct Nobody;

    #[async_trait::async_trait]
    impl crate::interaction::Interaction for Nobody {
        async fn confirm_host_key(
            &self,
            _: crate::interaction::HostKeyRequest,
        ) -> crate::interaction::HostKeyDecision {
            crate::interaction::HostKeyDecision::Reject
        }
        async fn prompt(
            &self,
            _: crate::interaction::AuthPrompt,
        ) -> Option<crate::interaction::PromptReply> {
            None
        }
    }

    /// A vault in a folder of its own, and a context to connect with.
    fn context() -> (SshContext, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("elti-exec-{}", Uuid::new_v4()));
        let vault =
            crate::vault::Vault::open(&dir, &crate::vault::keystore::MemoryKeyStore::default())
                .unwrap();
        let ctx = SshContext {
            vault: Arc::new(vault),
            interaction: Arc::new(Nobody),
            settings: crate::settings::ConnectionSettings::default(),
            progress: None,
        };
        (ctx, dir)
    }

    /// A port on this machine where nothing listens: tcpmux, which no
    /// service uses. Not one from `bind(…:0)`, let go of: the kernel may hand
    /// that one to another test's listener before the connection is tried.
    fn closed_port() -> u16 {
        1
    }

    fn recorder() -> (RunSink, Arc<Mutex<Vec<RunEvent>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink: RunSink = {
            let events = events.clone();
            Arc::new(move |event| events.lock().unwrap().push(event))
        };
        (sink, events)
    }

    fn outcomes(events: &[RunEvent]) -> Vec<(Id, String)> {
        let mut found: Vec<_> = events
            .iter()
            .filter_map(|event| match event {
                RunEvent::Finished { host, outcome, .. } => Some((
                    *host,
                    match outcome {
                        HostOutcome::NotReached { error } => format!("notReached {}", error.code),
                        other => format!("{other:?}"),
                    },
                )),
                _ => None,
            })
            .collect();
        found.sort();
        found
    }

    #[tokio::test]
    async fn hosts_out_of_reach_are_said_so_each_once_and_done_comes_last() {
        let (ctx, dir) = context();
        let refusing = ctx
            .vault
            .save_host(crate::model::HostInput {
                id: None,
                label: "refusing".into(),
                address: "127.0.0.1".into(),
                port: closed_port(),
                username: "deploy".into(),
                password: crate::model::SecretChange::Keep,
                key_id: None,
                group_id: None,
                jump_host_id: None,
                tags: vec![],
                color: None,
                agent_access: false,
                forward_agent: None,
                agent_socket: None,
                containers_sudo: None,
                shell_integration: None,
                journal: None,
                monitor_off: None,
                transport: None,
                persistent_session: None,
            })
            .unwrap()
            .id;
        let gone = Uuid::new_v4();
        let (sink, events) = recorder();
        let stop = Arc::new(RunStop::default());
        run_on_hosts(&ctx, &[refusing, gone, refusing], "uptime", &stop, sink).await;

        let events = events.lock().unwrap().clone();
        let mut expected = vec![
            (refusing, "notReached io.connectionRefused".to_owned()),
            (gone, "notReached notFound.host".to_owned()),
        ];
        expected.sort();
        assert_eq!(outcomes(&events), expected);
        assert!(matches!(events.last(), Some(RunEvent::Done { .. })));
        assert!(!events.iter().any(|e| matches!(e, RunEvent::Running { .. })));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_run_stopped_before_it_begins_sends_nothing() {
        let (ctx, dir) = context();
        let host = Uuid::new_v4();
        let (sink, events) = recorder();
        let stop = Arc::new(RunStop::default());
        stop.stop();
        run_on_hosts(&ctx, &[host], "uptime", &stop, sink).await;
        let events = events.lock().unwrap().clone();
        assert_eq!(
            outcomes(&events),
            vec![(host, "Stopped { sent: false }".to_owned())]
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn connects_to_a_few_hosts_at_a_time_and_a_stop_ends_the_wait() {
        let (ctx, dir) = context();
        // Hosts that take the connection and never answer: each holds its turn.
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = silent.local_addr().unwrap().port();
        let hosts: Vec<Id> = (0..CONNECTING_AT_ONCE + 3)
            .map(|n| {
                ctx.vault
                    .save_host(crate::model::HostInput {
                        id: None,
                        label: format!("silent-{n}"),
                        address: "127.0.0.1".into(),
                        port,
                        username: "deploy".into(),
                        password: crate::model::SecretChange::Keep,
                        key_id: None,
                        group_id: None,
                        jump_host_id: None,
                        tags: vec![],
                        color: None,
                        agent_access: false,
                        forward_agent: None,
                        agent_socket: None,
                        containers_sudo: None,
                        shell_integration: None,
                        journal: None,
                        monitor_off: None,
                        transport: None,
                        persistent_session: None,
                    })
                    .unwrap()
                    .id
            })
            .collect();
        let (sink, events) = recorder();
        let stop = Arc::new(RunStop::default());
        let run = tokio::spawn({
            let (ctx, stop, hosts) = (ctx.clone(), stop.clone(), hosts.clone());
            async move { run_on_hosts(&ctx, &hosts, "uptime", &stop, sink).await }
        });
        let mut accepted = Vec::new();
        for _ in 0..CONNECTING_AT_ONCE {
            let (socket, _) = tokio::time::timeout(Duration::from_secs(5), silent.accept())
                .await
                .expect("fewer connections than the limit were made")
                .unwrap();
            accepted.push(socket);
        }
        // The rest wait their turn.
        assert!(
            tokio::time::timeout(Duration::from_millis(300), silent.accept())
                .await
                .is_err(),
            "more than {CONNECTING_AT_ONCE} connections were made at once"
        );
        stop.stop();
        tokio::time::timeout(Duration::from_secs(2), run)
            .await
            .expect("the run did not end after Stop")
            .unwrap();
        let events = events.lock().unwrap().clone();
        let found = outcomes(&events);
        assert_eq!(found.len(), hosts.len());
        assert!(
            found
                .iter()
                .all(|(_, outcome)| outcome == "Stopped { sent: false }"),
            "{found:?}"
        );
        assert!(matches!(events.last(), Some(RunEvent::Done { .. })));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn an_empty_run_is_done_at_once() {
        let (ctx, dir) = context();
        let (sink, events) = recorder();
        run_on_hosts(&ctx, &[], "uptime", &Arc::new(RunStop::default()), sink).await;
        assert!(matches!(
            events.lock().unwrap().as_slice(),
            [RunEvent::Done { .. }]
        ));
        let _ = std::fs::remove_dir_all(dir);
    }
}
