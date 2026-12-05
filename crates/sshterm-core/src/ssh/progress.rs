//! What a connection is doing while it is being made, step by step, and how
//! the server answers once it is up.
//!
//! [`SshClient::connect`](super::SshClient::connect) reports to a
//! [`Progress`] when the context carries one: every hop gets "reach", "host
//! key" and "sign in" steps, a question from the server adds a step of its
//! own, and the thing the connection is for (a shell, SFTP) is the last step,
//! which whoever asked for the connection finishes. Each change goes to the
//! sink as the whole list of steps, beside a log of what happened, with the
//! time, for people to copy.
//!
//! The steps carry codes and values, never sentences: the app words them in
//! its own language.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::{Pin, pin};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::Notify;
use uuid::Uuid;

use super::auth::SignedIn;
use crate::error::{Described, Error};
use crate::interaction::{
    AuthPrompt, AuthPromptKind, HostKeyChangedDecision, HostKeyChangedRequest, HostKeyDecision,
    HostKeyRequest, Interaction, PromptReply,
};
use crate::model::{Host, Id, KnownHost};

/// Receives every change, in order.
pub type ProgressSink = Arc<dyn Fn(ProgressEvent) + Send + Sync>;

/// A keep-alive unanswered for this long is reported, then every second.
pub const NO_REPLY_AFTER: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ProgressEvent {
    /// Every step as it stands now.
    Steps { steps: Vec<Step> },
    /// One more line of the log.
    Log { line: LogLine },
    /// The server answered a keep-alive after this many milliseconds.
    Latency { ms: u64 },
    /// A keep-alive has gone unanswered for this many seconds so far.
    NoReply { seconds: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    /// A connection to the host's address, or a channel to it through the hop before.
    Reach,
    /// Checking the key the host shows against Known Hosts.
    HostKey,
    /// Signing in.
    SignIn,
    /// Answering what the server asked (keyboard-interactive).
    Question,
    /// Starting the login shell: the last step of a terminal.
    Shell,
    /// Starting SFTP: the last step of a files tab.
    Files,
    /// Sending a command to run without a terminal: the last step of a
    /// snippet run on several hosts.
    Command,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    Pending,
    Running,
    Done,
    Failed,
}

/// How a step that is done went, where there is more to say than "done".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    /// The host key is the one in Known Hosts.
    Matched,
    /// The host key was new; the user trusted it and it was saved.
    Trusted,
    /// The host key was new; the user trusted it for this connection only.
    TrustedOnce,
    /// The host key had changed; the user put it in place of the saved one.
    Replaced,
    /// Signed in with the vault key of this name.
    Key { name: String },
    /// Signed in with a password, typed or saved.
    Password,
    /// Signed in with a key from the SSH agent.
    Agent,
    /// The server accepted a vault key and asked a question as well.
    KeyThenQuestion { name: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub kind: StepKind,
    /// The vault's name for the host the step is about.
    pub host: String,
    pub address: String,
    pub port: u16,
    pub user: String,
    /// The host this one is reached through, if it sits behind a jump host.
    pub via: Option<String>,
    /// Whether the step is about the host the connection is for, rather
    /// than one of its jump hosts.
    pub target: bool,
    pub state: StepState,
    /// How long the step took, once it is over.
    pub ms: Option<u64>,
    pub outcome: Option<Outcome>,
    /// Why the step failed.
    pub error: Option<Described>,
    /// Which hop of the chain the step belongs to, outermost first.
    #[serde(skip)]
    pub hop: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    /// Milliseconds since the Unix epoch.
    pub at: u64,
    /// What happened; the app words it in `connect.log`.
    pub code: String,
    pub args: BTreeMap<String, String>,
    /// For a line saying what went wrong.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Described>,
}

/// The steps of one attempt to connect, reported as they change.
pub struct Progress {
    last: StepKind,
    sink: ProgressSink,
    state: Mutex<State>,
    /// Woken when the attempt is cancelled.
    cancel: Notify,
}

#[derive(Default)]
struct State {
    steps: Vec<Step>,
    /// When the running step began.
    since: Option<Instant>,
    /// Per hop: what the host key question was and how it was answered.
    asked_key: BTreeMap<usize, (HostKeyRequest, HostKeyDecision)>,
    /// Per hop: the changed host key the user put in place of the saved one.
    replaced_key: BTreeMap<usize, HostKeyChangedRequest>,
    /// The person gave up on the attempt.
    cancelled: bool,
    /// The connection is up: cancelling no longer applies.
    finished: bool,
}

impl Progress {
    /// `last` is what the connection is for: [`StepKind::Shell`] or [`StepKind::Files`].
    pub fn new(last: StepKind, sink: ProgressSink) -> Arc<Self> {
        Arc::new(Self {
            last,
            sink,
            state: Mutex::new(State::default()),
            cancel: Notify::new(),
        })
    }

    /// Gives up on the attempt: [`Progress::watch`] returns
    /// [`Error::Cancelled`] at once, dropping the attempt, the questions it
    /// is waiting on are withdrawn, and the socket or jump channel it runs
    /// over fails, so nothing of it is left behind. Once the connection is
    /// up, this does nothing.
    pub fn cancel(&self) {
        {
            let mut state = self.lock();
            if state.finished {
                return;
            }
            state.cancelled = true;
        }
        self.cancel.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.lock().cancelled
    }

    /// Resolves once the attempt is cancelled; never, if it is not.
    pub async fn cancelled(&self) {
        if !self.settled().await {
            // The connection is up: it can no longer be cancelled.
            std::future::pending::<()>().await;
        }
    }

    /// Resolves once the attempt is cancelled (true) or the connection is
    /// up (false), whichever comes first.
    async fn settled(&self) -> bool {
        loop {
            let notified = self.cancel.notified();
            let mut notified = pin!(notified);
            notified.as_mut().enable();
            {
                let state = self.lock();
                if state.cancelled {
                    return true;
                }
                if state.finished {
                    return false;
                }
            }
            notified.await;
        }
    }

    /// Decides the race between the connection coming up and a cancel: true
    /// when the connection won, and from then on a cancel does nothing.
    fn settle(&self) -> bool {
        {
            let mut state = self.lock();
            if state.cancelled {
                return false;
            }
            if state.finished {
                return true;
            }
            state.finished = true;
        }
        self.cancel.notify_waiters();
        true
    }

    /// The steps as they stand.
    pub fn steps(&self) -> Vec<Step> {
        self.lock().steps.clone()
    }

    /// Lays out the steps for a chain of hosts, outermost jump host first.
    pub(crate) fn plan(&self, chain: &[Host]) {
        let mut steps = Vec::new();
        let target = chain.len().saturating_sub(1);
        for (hop, host) in chain.iter().enumerate() {
            let via = hop
                .checked_sub(1)
                .and_then(|before| chain.get(before))
                .map(|h| h.label.clone());
            for kind in [StepKind::Reach, StepKind::HostKey, StepKind::SignIn] {
                steps.push(step(kind, hop, host, via.clone(), hop == target));
            }
        }
        if let Some(host) = chain.last() {
            steps.push(step(self.last, target, host, None, true));
        }
        let mut state = self.lock();
        state.steps = steps;
        state.since = None;
        self.send_steps(&state);
    }

    /// The step of this kind for this hop is under way.
    pub(crate) fn begin(&self, hop: usize, kind: StepKind) {
        let mut state = self.lock();
        if let Some(step) = find(&mut state.steps, hop, kind) {
            step.state = StepState::Running;
        }
        state.since = Some(Instant::now());
        self.send_steps(&state);
    }

    /// The step of this kind for this hop is done.
    pub(crate) fn done(&self, hop: usize, kind: StepKind, outcome: Option<Outcome>) {
        let mut state = self.lock();
        let ms = state.since.take().map(elapsed_ms);
        if let Some(step) = find(&mut state.steps, hop, kind) {
            step.state = StepState::Done;
            step.ms = ms;
            step.outcome = outcome;
        }
        self.send_steps(&state);
    }

    /// Runs an attempt to connect that reports here (its context carries
    /// this progress), then finishes the last step or marks the step it
    /// stopped at.
    pub async fn watch<T>(
        &self,
        attempt: impl Future<Output = crate::Result<T>>,
    ) -> crate::Result<T> {
        self.watch_or(attempt, drop).await
    }

    /// [`Progress::watch`], for an attempt whose result has to be closed
    /// when a cancel overtakes it at the last moment: `discard` gets it.
    pub async fn watch_or<T>(
        &self,
        attempt: impl Future<Output = crate::Result<T>>,
        discard: impl FnOnce(T),
    ) -> crate::Result<T> {
        let result = tokio::select! {
            // A cancel that comes with the result still cancels.
            biased;
            () = self.cancelled() => Err(Error::Cancelled),
            result = attempt => result,
        };
        let result = match result {
            // Cancelled after the connection came up but before it counted
            // as up: the cancel wins, and what came up is closed again.
            Ok(value) if !self.settle() => {
                discard(value);
                Err(Error::Cancelled)
            }
            other => other,
        };
        match &result {
            Ok(_) => self.finish(),
            Err(error) => self.fail(error),
        }
        result
    }

    /// The last step (the shell, SFTP) is done: the connection is ready.
    pub fn finish(&self) {
        if !self.settle() {
            return;
        }
        let hop = self.lock().steps.last().map(|s| s.hop).unwrap_or_default();
        self.done(hop, self.last, None);
        self.log("ready", []);
    }

    /// Marks the step under way as failed, or the first one still to come
    /// when none is. Once a step has failed, later calls change nothing, so
    /// both the connection and whoever asked for it may report the same error.
    pub fn fail(&self, error: &Error) {
        let described = error.describe();
        {
            let mut state = self.lock();
            if state.steps.iter().any(|s| s.state == StepState::Failed) {
                return;
            }
            let ms = state.since.take().map(elapsed_ms);
            let at = state
                .steps
                .iter()
                .position(|s| s.state == StepState::Running)
                .or_else(|| {
                    state
                        .steps
                        .iter()
                        .position(|s| s.state == StepState::Pending)
                });
            if let Some(at) = at {
                let step = &mut state.steps[at];
                step.state = StepState::Failed;
                step.ms = ms;
                step.error = Some(described.clone());
            }
            self.send_steps(&state);
        }
        self.send(ProgressEvent::Log {
            line: LogLine {
                at: now_ms(),
                // A log code, not an error code: its words are in `connect.log`.
                code: "failed".to_owned(),
                args: BTreeMap::new(),
                error: Some(described),
            },
        });
    }

    /// Adds a line to the log.
    pub(crate) fn log<const N: usize>(&self, code: &str, args: [(&str, String); N]) {
        self.send(ProgressEvent::Log {
            line: LogLine {
                at: now_ms(),
                code: code.into(),
                args: args
                    .into_iter()
                    .map(|(name, value)| (name.to_owned(), value))
                    .collect(),
                error: None,
            },
        });
    }

    /// The handshake with this hop is over: its host key passed. `known` is
    /// what Known Hosts held for the host before the handshake.
    pub(crate) fn host_key_passed(&self, hop: usize, known: &[KnownHost]) {
        let (asked, replaced) = {
            let state = self.lock();
            (
                state.asked_key.get(&hop).cloned(),
                state.replaced_key.get(&hop).cloned(),
            )
        };
        if let Some(request) = replaced {
            self.log(
                "hostKeyReplaced",
                [
                    ("algorithm", request.algorithm),
                    ("fingerprint", request.offered_fingerprint),
                ],
            );
            self.done(hop, StepKind::HostKey, Some(Outcome::Replaced));
            return;
        }
        let outcome = match asked {
            Some((request, decision)) => {
                let (code, outcome) = if decision == HostKeyDecision::Once {
                    ("hostKeyOnce", Outcome::TrustedOnce)
                } else {
                    ("hostKeyTrusted", Outcome::Trusted)
                };
                self.log(
                    code,
                    [
                        ("algorithm", request.algorithm),
                        ("fingerprint", request.fingerprint),
                    ],
                );
                outcome
            }
            None => {
                // The handler does not say which of the saved keys matched;
                // with a single one there is no doubt.
                match known {
                    [only] => self.log(
                        "hostKeyMatches",
                        [
                            ("algorithm", only.algorithm.clone()),
                            ("fingerprint", only.fingerprint.clone()),
                        ],
                    ),
                    _ => self.log("hostKeyMatchesKnown", []),
                }
                Outcome::Matched
            }
        };
        self.done(hop, StepKind::HostKey, Some(outcome));
    }

    /// Signing in to this hop worked, the way authentication says.
    pub(crate) fn signed_in(&self, hop: usize, host: &Host, how: &SignedIn) {
        let question_step = self
            .lock()
            .steps
            .iter()
            .any(|s| s.hop == hop && s.kind == StepKind::Question);
        let user = host.username.clone();
        if question_step {
            self.log("answered", [("host", host.label.clone())]);
            self.done(hop, StepKind::Question, None);
            return;
        }
        let outcome = match how {
            SignedIn::Key { name } => {
                self.log("signedInKey", [("user", user), ("key", name.clone())]);
                Some(Outcome::Key { name: name.clone() })
            }
            SignedIn::Password | SignedIn::SavedPassword => {
                self.log("signedInPassword", [("user", user)]);
                Some(Outcome::Password)
            }
            SignedIn::Agent => {
                self.log("signedInAgent", [("user", user)]);
                Some(Outcome::Agent)
            }
            SignedIn::Answers { .. } => {
                self.log("answered", [("host", host.label.clone())]);
                None
            }
            SignedIn::Nothing => {
                self.log("signedIn", [("user", user)]);
                None
            }
        };
        self.done(hop, StepKind::SignIn, outcome);
    }

    /// The server asks a question while signing in to this hop. When it
    /// took a key first (`key`) and wants more, answering is a step of its
    /// own; otherwise answering is how the host signs in and the step stays
    /// as it is.
    fn question(&self, hop: usize, key: Option<String>) {
        let mut state = self.lock();
        let Some(key) = key else {
            drop(state);
            self.log("question", [("host", self.host_of(hop))]);
            return;
        };
        if state
            .steps
            .iter()
            .any(|s| s.hop == hop && s.kind == StepKind::Question)
        {
            return;
        }
        let Some(at) = state
            .steps
            .iter()
            .position(|s| s.hop == hop && s.kind == StepKind::SignIn)
        else {
            return;
        };
        let ms = state.since.take().map(elapsed_ms);
        let mut asking = state.steps[at].clone();
        let sign_in = &mut state.steps[at];
        sign_in.state = StepState::Done;
        sign_in.ms = ms;
        sign_in.outcome = Some(Outcome::KeyThenQuestion { name: key });
        let host = asking.host.clone();
        asking.kind = StepKind::Question;
        asking.state = StepState::Running;
        state.steps.insert(at + 1, asking);
        state.since = Some(Instant::now());
        self.send_steps(&state);
        drop(state);
        self.log("question", [("host", host)]);
    }

    fn host_of(&self, hop: usize) -> String {
        self.lock()
            .steps
            .iter()
            .find(|s| s.hop == hop)
            .map(|s| s.host.clone())
            .unwrap_or_default()
    }

    fn send_steps(&self, state: &State) {
        self.send(ProgressEvent::Steps {
            steps: state.steps.clone(),
        });
    }

    /// Passes an event on as it is: how quickly an open connection answers.
    pub fn report(&self, event: ProgressEvent) {
        self.send(event);
    }

    fn send(&self, event: ProgressEvent) {
        (self.sink)(event);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn step(kind: StepKind, hop: usize, host: &Host, via: Option<String>, target: bool) -> Step {
    Step {
        kind,
        host: host.label.clone(),
        address: host.address.clone(),
        port: host.port,
        user: host.username.clone(),
        via,
        target,
        state: StepState::Pending,
        ms: None,
        outcome: None,
        error: None,
        hop,
    }
}

fn find(steps: &mut [Step], hop: usize, kind: StepKind) -> Option<&mut Step> {
    steps.iter_mut().find(|s| s.hop == hop && s.kind == kind)
}

fn elapsed_ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default()
}

/// The questions of one hop, passed on to the real [`Interaction`] and
/// noted on the way: they say how far the connection got.
pub(crate) struct Watched {
    pub inner: Arc<dyn Interaction>,
    pub progress: Arc<Progress>,
    pub hop: usize,
}

#[async_trait]
impl Interaction for Watched {
    async fn confirm_host_key(&self, request: HostKeyRequest) -> HostKeyDecision {
        self.progress.log(
            "hostKeyNew",
            [
                ("algorithm", request.algorithm.clone()),
                ("fingerprint", request.fingerprint.clone()),
            ],
        );
        // A cancelled attempt withdraws the question: its sheet closes.
        let decision = tokio::select! {
            decision = self.inner.confirm_host_key(request.clone()) => decision,
            () = self.progress.cancelled() => HostKeyDecision::Reject,
        };
        self.progress
            .lock()
            .asked_key
            .insert(self.hop, (request, decision));
        decision
    }

    async fn host_key_changed(&self, request: HostKeyChangedRequest) -> HostKeyChangedDecision {
        self.progress.log(
            "hostKeyChanged",
            [
                ("algorithm", request.algorithm.clone()),
                ("saved", request.saved_fingerprint.clone()),
                ("fingerprint", request.offered_fingerprint.clone()),
            ],
        );
        // A cancelled attempt withdraws the question: its sheet closes, and
        // the saved key stays.
        let decision = tokio::select! {
            decision = self.inner.host_key_changed(request.clone()) => decision,
            () = self.progress.cancelled() => HostKeyChangedDecision::Disconnect,
        };
        if decision == HostKeyChangedDecision::Replace {
            self.progress.lock().replaced_key.insert(self.hop, request);
        }
        decision
    }

    async fn prompt(&self, prompt: AuthPrompt) -> Option<PromptReply> {
        if matches!(
            prompt.kind,
            AuthPromptKind::Server | AuthPromptKind::ServerAgain
        ) {
            self.progress.question(self.hop, prompt.after_key.clone());
        }
        tokio::select! {
            reply = self.inner.prompt(prompt) => reply,
            () = self.progress.cancelled() => None,
        }
    }

    fn prompt_closed(&self, question: Id) {
        self.inner.prompt_closed(question);
    }
}

/// The attempts under way, by the id the app gave each, so that one can be
/// cancelled while its command is still running. A cancel may overtake the
/// attempt it names (both are sent at once): it is kept until the attempt
/// begins, and cancels it then.
#[derive(Default)]
pub struct Attempts {
    state: Mutex<AttemptsState>,
}

#[derive(Default)]
struct AttemptsState {
    running: HashMap<Uuid, Arc<Progress>>,
    /// Cancels that came first, newest last; only a few are kept.
    early: Vec<Uuid>,
}

/// How many early cancels are remembered: one for an attempt that already
/// ended is never claimed.
const EARLY_CANCELS: usize = 32;

impl Attempts {
    /// Registers an attempt until the returned guard is dropped.
    pub fn begin(self: &Arc<Self>, id: Uuid, progress: &Arc<Progress>) -> AttemptGuard {
        let mut state = self.lock();
        if let Some(at) = state.early.iter().position(|early| *early == id) {
            state.early.remove(at);
            progress.cancel();
        }
        state.running.insert(id, progress.clone());
        AttemptGuard {
            attempts: self.clone(),
            id,
        }
    }

    /// Cancels the attempt with this id, now or as soon as it begins.
    pub fn cancel(&self, id: Uuid) {
        let mut state = self.lock();
        match state.running.get(&id) {
            Some(progress) => progress.cancel(),
            None => {
                state.early.push(id);
                if state.early.len() > EARLY_CANCELS {
                    state.early.remove(0);
                }
            }
        }
    }

    /// How many attempts are under way.
    pub fn running(&self) -> usize {
        self.lock().running.len()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, AttemptsState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Keeps an attempt in [`Attempts`] while it runs.
pub struct AttemptGuard {
    attempts: Arc<Attempts>,
    id: Uuid,
}

impl Drop for AttemptGuard {
    fn drop(&mut self) {
        self.attempts.lock().running.remove(&self.id);
    }
}

/// The socket or jump channel of an attempt, which fails once the attempt
/// is cancelled. The handshake runs in a task of the SSH library that only
/// stops when its stream does; this is what stops it.
/// Once the connection is up it stops watching and is a plain stream.
pub(crate) struct Cancellable<S> {
    inner: S,
    /// Whether the attempt was cancelled, until that is decided.
    settled: Option<Pin<Box<dyn Future<Output = bool> + Send>>>,
    gone: bool,
}

impl<S> Cancellable<S> {
    pub(crate) fn new(inner: S, progress: Arc<Progress>) -> Self {
        Self {
            inner,
            settled: Some(Box::pin(async move { progress.settled().await })),
            gone: false,
        }
    }

    /// Whether the attempt was cancelled, noting the waker to call when it is.
    fn cancelled(&mut self, cx: &mut Context<'_>) -> bool {
        if let Some(settled) = self.settled.as_mut()
            && let Poll::Ready(cancelled) = settled.as_mut().poll(cx)
        {
            self.gone = cancelled;
            self.settled = None;
        }
        self.gone
    }

    #[cfg(test)]
    fn watching(&self) -> bool {
        self.settled.is_some()
    }
}

fn aborted() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::ConnectionAborted, "cancelled")
}

impl<S: AsyncRead + Unpin> AsyncRead for Cancellable<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        if self.cancelled(cx) {
            return Poll::Ready(Err(aborted()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Cancellable<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        if self.cancelled(cx) {
            return Poll::Ready(Err(aborted()));
        }
        Pin::new(&mut self.inner).poll_write(cx, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        if self.cancelled(cx) {
            return Poll::Ready(Err(aborted()));
        }
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Pings the server every `every` for as long as it answers, and reports the
/// round trip; while a ping goes unanswered past [`NO_REPLY_AFTER`], reports
/// how long, every second. `ping` resolves to false once the connection is
/// gone, and then this returns.
pub async fn watch_latency<F, Fut>(ping: F, every: Duration, report: impl Fn(ProgressEvent))
where
    F: Fn() -> Fut,
    Fut: Future<Output = bool>,
{
    loop {
        let started = tokio::time::Instant::now();
        let mut answer = pin!(ping());
        let mut ticks = tokio::time::interval_at(started + NO_REPLY_AFTER, Duration::from_secs(1));
        let answered = loop {
            tokio::select! {
                answered = &mut answer => break answered,
                _ = ticks.tick() => report(ProgressEvent::NoReply {
                    seconds: started.elapsed().as_secs(),
                }),
            }
        };
        if !answered {
            return;
        }
        let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        report(ProgressEvent::Latency { ms });
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::model::Id;

    fn host(label: &str, address: &str, user: &str) -> Host {
        Host {
            id: Id::new_v4(),
            label: label.into(),
            address: address.into(),
            port: 22,
            username: user.into(),
            password: None,
            key_id: None,
            group_id: None,
            jump_host_id: None,
            tags: vec![],
            color: None,
            agent_access: false,
            forward_agent: false,
            agent_socket: None,
            containers_sudo: false,
            shell_integration: true,
            journal: false,
            monitor_off: false,
            transport: Default::default(),
            persistent_session: Default::default(),
            last_connected_at: None,
            updated_at: 0,
        }
    }

    /// A progress that keeps every event it sends.
    fn recorded(last: StepKind) -> (Arc<Progress>, Arc<Mutex<Vec<ProgressEvent>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let progress = Progress::new(
            last,
            Arc::new(move |event| sink.lock().unwrap().push(event)),
        );
        (progress, events)
    }

    fn logged(events: &Mutex<Vec<ProgressEvent>>) -> Vec<String> {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                ProgressEvent::Log { line } => Some(line.code.clone()),
                _ => None,
            })
            .collect()
    }

    fn summary(progress: &Progress) -> Vec<(StepKind, &'static str, StepState)> {
        progress
            .steps()
            .into_iter()
            .map(|s| {
                let host = if s.host == "bastion" {
                    "bastion"
                } else {
                    "web-01"
                };
                (s.kind, host, s.state)
            })
            .collect()
    }

    #[test]
    fn a_direct_connection_has_four_steps_and_a_jump_adds_three() {
        let (progress, _) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        let kinds: Vec<_> = progress.steps().iter().map(|s| s.kind).collect();
        assert_eq!(
            kinds,
            [
                StepKind::Reach,
                StepKind::HostKey,
                StepKind::SignIn,
                StepKind::Shell
            ]
        );
        assert!(progress.steps().iter().all(|s| s.target && s.via.is_none()));

        let (progress, _) = recorded(StepKind::Files);
        progress.plan(&[
            host("bastion", "203.0.113.10", "ops"),
            host("web-01", "10.0.4.21", "deploy"),
        ]);
        let steps = progress.steps();
        assert_eq!(steps.len(), 7);
        assert_eq!(steps[3].kind, StepKind::Reach);
        assert_eq!(steps[3].host, "web-01");
        assert_eq!(steps[3].via.as_deref(), Some("bastion"));
        assert!(!steps[0].target && steps[3].target);
        assert_eq!(steps[6].kind, StepKind::Files);
        assert!(steps.iter().all(|s| s.state == StepState::Pending));
    }

    #[test]
    fn a_failure_marks_the_running_step_once_and_logs_why() {
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[
            host("bastion", "203.0.113.10", "ops"),
            host("web-01", "10.0.4.21", "deploy"),
        ]);
        progress.begin(0, StepKind::Reach);
        progress.done(0, StepKind::Reach, None);
        progress.begin(0, StepKind::HostKey);
        progress.done(0, StepKind::HostKey, Some(Outcome::Matched));
        progress.begin(0, StepKind::SignIn);
        progress.done(0, StepKind::SignIn, None);
        progress.begin(1, StepKind::Reach);

        let timeout = Error::Timeout("deploy@10.0.4.21:22".into());
        progress.fail(&timeout);
        // Whoever asked for the connection reports the same error again.
        progress.fail(&Error::Cancelled);

        let steps = progress.steps();
        assert_eq!(steps[3].state, StepState::Failed);
        assert_eq!(steps[3].error.as_ref().unwrap().code, "timeout");
        assert!(steps[3].ms.is_some());
        assert_eq!(steps[2].state, StepState::Done);
        assert!(steps[2].ms.is_some());
        assert!(steps[4..].iter().all(|s| s.state == StepState::Pending));
        assert_eq!(logged(&events), ["failed"]);
    }

    #[test]
    fn a_failure_before_any_step_began_lands_on_the_first() {
        let (progress, _) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        progress.fail(&Error::Cancelled);
        assert_eq!(progress.steps()[0].state, StepState::Failed);

        // With no steps at all (the host could not be found) only the log says it.
        let (progress, events) = recorded(StepKind::Shell);
        progress.fail(&Error::NotFound("host"));
        assert!(progress.steps().is_empty());
        assert_eq!(logged(&events), ["failed"]);
    }

    #[test]
    fn finishing_completes_the_last_step() {
        let (progress, events) = recorded(StepKind::Files);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        progress.begin(0, StepKind::Files);
        progress.finish();
        let last = progress.steps().pop().unwrap();
        assert_eq!((last.kind, last.state), (StepKind::Files, StepState::Done));
        assert_eq!(logged(&events), ["ready"]);
    }

    struct Answers {
        decision: HostKeyDecision,
        asked: AtomicUsize,
    }

    #[async_trait]
    impl Interaction for Answers {
        async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
            self.asked.fetch_add(1, Ordering::SeqCst);
            self.decision
        }
        async fn host_key_changed(&self, _: HostKeyChangedRequest) -> HostKeyChangedDecision {
            self.asked.fetch_add(1, Ordering::SeqCst);
            if self.decision == HostKeyDecision::Trust {
                HostKeyChangedDecision::Replace
            } else {
                HostKeyChangedDecision::Disconnect
            }
        }
        async fn prompt(&self, _: AuthPrompt) -> Option<PromptReply> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            Some(PromptReply::default())
        }
    }

    fn watched(progress: &Arc<Progress>, decision: HostKeyDecision) -> Watched {
        Watched {
            inner: Arc::new(Answers {
                decision,
                asked: AtomicUsize::new(0),
            }),
            progress: progress.clone(),
            hop: 0,
        }
    }

    fn changed() -> HostKeyChangedRequest {
        HostKeyChangedRequest {
            host: "198.51.100.31".into(),
            port: 22,
            label: "staging-db".into(),
            algorithm: "ssh-ed25519".into(),
            known_host_id: Id::new_v4(),
            saved_fingerprint: "SHA256:u7Hk".into(),
            saved_at: 0,
            offered_fingerprint: "SHA256:Wd4s".into(),
        }
    }

    fn request() -> HostKeyRequest {
        HostKeyRequest {
            host: "192.0.2.61".into(),
            port: 2222,
            algorithm: "ssh-ed25519".into(),
            fingerprint: "SHA256:Jq8R".into(),
            known_with_other_key: false,
        }
    }

    fn prompt(kind: AuthPromptKind, after_key: Option<&str>) -> AuthPrompt {
        AuthPrompt {
            question: Id::new_v4(),
            target: "ops@203.0.113.10".into(),
            host: "bastion".into(),
            user: "ops".into(),
            kind,
            tries_left: None,
            after_key: after_key.map(String::from),
            title: String::new(),
            instructions: String::new(),
            fields: vec![],
            can_remember: false,
            key_name: None,
            key_file: None,
        }
    }

    fn known(fingerprint: &str) -> KnownHost {
        KnownHost {
            id: Id::new_v4(),
            host: "10.0.4.21".into(),
            port: 22,
            algorithm: "ssh-ed25519".into(),
            fingerprint: fingerprint.into(),
            public_key: String::new(),
            added_at: 0,
            last_checked_at: None,
            matched: 0,
            changed_at: None,
            replaced_at: None,
        }
    }

    #[tokio::test]
    async fn the_host_key_step_says_whether_the_key_was_known_or_trusted() {
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        progress.begin(0, StepKind::HostKey);
        progress.host_key_passed(0, &[known("SHA256:pT4c")]);
        assert_eq!(progress.steps()[1].outcome, Some(Outcome::Matched));
        assert_eq!(logged(&events), ["hostKeyMatches"]);

        // Two saved keys: which one matched is not known, so none is named.
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        progress.host_key_passed(0, &[known("SHA256:a"), known("SHA256:b")]);
        assert_eq!(logged(&events), ["hostKeyMatchesKnown"]);

        for (decision, outcome, code) in [
            (HostKeyDecision::Trust, Outcome::Trusted, "hostKeyTrusted"),
            (HostKeyDecision::Once, Outcome::TrustedOnce, "hostKeyOnce"),
        ] {
            let (progress, events) = recorded(StepKind::Shell);
            progress.plan(&[host("backup", "192.0.2.61", "root")]);
            let questions = watched(&progress, decision);
            assert_eq!(questions.confirm_host_key(request()).await, decision);
            progress.host_key_passed(0, &[]);
            assert_eq!(progress.steps()[1].outcome, Some(outcome));
            assert_eq!(logged(&events), ["hostKeyNew", code]);
        }
    }

    #[tokio::test]
    async fn a_changed_host_key_is_logged_and_a_replaced_one_says_so() {
        // Replaced: the step is done and says how.
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[host("staging-db", "198.51.100.31", "deploy")]);
        progress.begin(0, StepKind::HostKey);
        let questions = watched(&progress, HostKeyDecision::Trust);
        assert_eq!(
            questions.host_key_changed(changed()).await,
            HostKeyChangedDecision::Replace
        );
        progress.host_key_passed(0, &[known("SHA256:u7Hk")]);
        assert_eq!(progress.steps()[1].outcome, Some(Outcome::Replaced));
        assert_eq!(logged(&events), ["hostKeyChanged", "hostKeyReplaced"]);

        // Disconnect: the step fails with the error the handler gives.
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[host("staging-db", "198.51.100.31", "deploy")]);
        progress.begin(0, StepKind::HostKey);
        let questions = watched(&progress, HostKeyDecision::Reject);
        assert_eq!(
            questions.host_key_changed(changed()).await,
            HostKeyChangedDecision::Disconnect
        );
        progress.fail(&Error::HostKeyChanged {
            host: "198.51.100.31".into(),
            port: 22,
            expected: "SHA256:u7Hk".into(),
            actual: "SHA256:Wd4s".into(),
        });
        let step = &progress.steps()[1];
        assert_eq!(step.state, StepState::Failed);
        assert_eq!(step.error.as_ref().unwrap().code, "hostKeyChanged");
        assert_eq!(logged(&events), ["hostKeyChanged", "failed"]);
    }

    #[test]
    fn signing_in_names_the_way_in() {
        let web = host("web-01", "10.0.4.21", "deploy");
        let cases = [
            (
                SignedIn::Key {
                    name: "deploy-ed25519".into(),
                },
                Some(Outcome::Key {
                    name: "deploy-ed25519".into(),
                }),
                "signedInKey",
            ),
            (
                SignedIn::SavedPassword,
                Some(Outcome::Password),
                "signedInPassword",
            ),
            (
                SignedIn::Password,
                Some(Outcome::Password),
                "signedInPassword",
            ),
            (SignedIn::Agent, Some(Outcome::Agent), "signedInAgent"),
            (SignedIn::Answers { after_key: None }, None, "answered"),
            (SignedIn::Nothing, None, "signedIn"),
        ];
        for (how, outcome, code) in cases {
            let (progress, events) = recorded(StepKind::Shell);
            progress.plan(std::slice::from_ref(&web));
            progress.begin(0, StepKind::SignIn);
            progress.signed_in(0, &web, &how);
            let sign_in = &progress.steps()[2];
            assert_eq!(sign_in.state, StepState::Done);
            assert_eq!(sign_in.outcome, outcome, "{code}");
            assert_eq!(logged(&events), [code]);
        }
    }

    #[tokio::test]
    async fn a_question_from_the_server_becomes_a_step_of_its_own() {
        let bastion = host("bastion", "203.0.113.10", "ops");
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(std::slice::from_ref(&bastion));
        progress.begin(0, StepKind::SignIn);
        let questions = watched(&progress, HostKeyDecision::Reject);
        questions
            .prompt(prompt(AuthPromptKind::Server, Some("ops-ed25519")))
            .await;
        // A second round of questions is the same step.
        questions
            .prompt(prompt(AuthPromptKind::Server, Some("ops-ed25519")))
            .await;

        let steps = progress.steps();
        assert_eq!(steps.len(), 5);
        assert_eq!(steps[2].state, StepState::Done);
        assert_eq!(
            steps[2].outcome,
            Some(Outcome::KeyThenQuestion {
                name: "ops-ed25519".into()
            })
        );
        assert_eq!(
            (steps[3].kind, steps[3].state),
            (StepKind::Question, StepState::Running)
        );

        progress.signed_in(
            0,
            &bastion,
            &SignedIn::Answers {
                after_key: Some("ops-ed25519".into()),
            },
        );
        assert_eq!(progress.steps()[3].state, StepState::Done);
        assert_eq!(progress.steps()[2].state, StepState::Done);
        assert_eq!(logged(&events), ["question", "answered"]);

        // Without a key taken first, the question is how the host signs in.
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(std::slice::from_ref(&bastion));
        progress.begin(0, StepKind::SignIn);
        watched(&progress, HostKeyDecision::Reject)
            .prompt(prompt(AuthPromptKind::Server, None))
            .await;
        assert_eq!(progress.steps().len(), 4);
        assert_eq!(progress.steps()[2].state, StepState::Running);
        progress.signed_in(0, &bastion, &SignedIn::Answers { after_key: None });
        assert_eq!(progress.steps()[2].state, StepState::Done);
        assert_eq!(progress.steps()[2].outcome, None);
        assert_eq!(logged(&events), ["question", "answered"]);
    }

    #[test]
    fn steps_go_to_the_sink_whole_and_in_camel_case() {
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[
            host("bastion", "203.0.113.10", "ops"),
            host("web-01", "10.0.4.21", "deploy"),
        ]);
        assert_eq!(
            summary(&progress)[3],
            (StepKind::Reach, "web-01", StepState::Pending)
        );
        let first = events.lock().unwrap()[0].clone();
        let json = serde_json::to_value(&first).unwrap();
        assert_eq!(json["type"], "steps");
        assert_eq!(json["steps"][3]["kind"], "reach");
        assert_eq!(json["steps"][3]["via"], "bastion");
        assert_eq!(json["steps"][1]["kind"], "hostKey");
        assert!(json["steps"][0].get("hop").is_none());

        let outcome = serde_json::to_value(Outcome::Key { name: "k".into() }).unwrap();
        assert_eq!(outcome, serde_json::json!({ "kind": "key", "name": "k" }));
        let event = serde_json::to_value(ProgressEvent::NoReply { seconds: 4 }).unwrap();
        assert_eq!(
            event,
            serde_json::json!({ "type": "noReply", "seconds": 4 })
        );
    }

    #[tokio::test]
    async fn cancelling_ends_the_attempt_at_once_and_only_before_it_is_up() {
        let (progress, events) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        progress.begin(0, StepKind::Reach);
        let canceller = progress.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            canceller.cancel();
        });
        let started = Instant::now();
        let result: crate::Result<()> = progress.watch(std::future::pending()).await;
        assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
        assert!(started.elapsed() < Duration::from_secs(1));
        let step = &progress.steps()[0];
        assert_eq!(step.state, StepState::Failed);
        assert_eq!(step.error.as_ref().unwrap().code, "cancelled");
        assert_eq!(logged(&events), ["failed"]);

        // Once the connection is up, a late cancel changes nothing.
        let (progress, _) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        assert_eq!(progress.watch(async { Ok(7) }).await.unwrap(), 7);
        progress.cancel();
        assert!(!progress.is_cancelled());
        assert_eq!(progress.steps()[3].state, StepState::Done);
    }

    #[tokio::test]
    async fn a_cancel_at_the_last_moment_wins_and_what_came_up_is_closed() {
        let (progress, _) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        let canceller = progress.clone();
        let mut discarded = None;
        // The attempt comes up and is cancelled in the same moment.
        let result = progress
            .watch_or(
                async move {
                    canceller.cancel();
                    Ok(5)
                },
                |value| discarded = Some(value),
            )
            .await;
        assert!(matches!(result, Err(Error::Cancelled)), "{result:?}");
        assert_eq!(discarded, Some(5));
        assert!(progress.steps().iter().all(|s| s.state != StepState::Done));
    }

    #[tokio::test]
    async fn once_up_the_stream_stops_watching_for_a_cancel() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (progress, _) = recorded(StepKind::Shell);
        progress.plan(&[host("web-01", "10.0.4.21", "deploy")]);
        let (ours, mut theirs) = tokio::io::duplex(64);
        let mut stream = Cancellable::new(ours, progress.clone());
        assert!(progress.watch(async { Ok(()) }).await.is_ok());
        progress.cancel();
        theirs.write_all(b"ok").await.unwrap();
        let mut buf = [0; 2];
        stream.read_exact(&mut buf).await.unwrap();
        assert!(!stream.watching());
        assert_eq!(&buf, b"ok");
    }

    #[tokio::test]
    async fn a_cancel_may_come_before_the_attempt_it_names() {
        let attempts = Arc::new(Attempts::default());
        let (early, _) = recorded(StepKind::Shell);
        let id = Uuid::new_v4();
        attempts.cancel(id);
        let guard = attempts.begin(id, &early);
        assert!(early.is_cancelled());
        assert_eq!(attempts.running(), 1);
        drop(guard);
        assert_eq!(attempts.running(), 0);

        let (late, _) = recorded(StepKind::Shell);
        let other = Uuid::new_v4();
        let _guard = attempts.begin(other, &late);
        assert!(!late.is_cancelled());
        attempts.cancel(other);
        assert!(late.is_cancelled());

        // Cancels nobody claims are not kept for ever.
        for _ in 0..100 {
            attempts.cancel(Uuid::new_v4());
        }
        assert!(attempts.lock().early.len() <= EARLY_CANCELS);
    }

    /// Asks, then waits for ever; notes when the wait is given up.
    struct Stalls {
        withdrawn: Arc<AtomicUsize>,
    }

    struct Withdrawn(Arc<AtomicUsize>);
    impl Drop for Withdrawn {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[async_trait]
    impl Interaction for Stalls {
        async fn confirm_host_key(&self, _: HostKeyRequest) -> HostKeyDecision {
            let _withdrawn = Withdrawn(self.withdrawn.clone());
            std::future::pending().await
        }
        async fn host_key_changed(&self, _: HostKeyChangedRequest) -> HostKeyChangedDecision {
            let _withdrawn = Withdrawn(self.withdrawn.clone());
            std::future::pending().await
        }
        async fn prompt(&self, _: AuthPrompt) -> Option<PromptReply> {
            let _withdrawn = Withdrawn(self.withdrawn.clone());
            std::future::pending().await
        }
    }

    #[tokio::test]
    async fn cancelling_withdraws_the_question_waiting_for_an_answer() {
        let (progress, _) = recorded(StepKind::Shell);
        progress.plan(&[host("backup", "192.0.2.61", "root")]);
        let withdrawn = Arc::new(AtomicUsize::new(0));
        let questions = Arc::new(Watched {
            inner: Arc::new(Stalls {
                withdrawn: withdrawn.clone(),
            }),
            progress: progress.clone(),
            hop: 0,
        });
        let asking = {
            let questions = questions.clone();
            tokio::spawn(async move { questions.confirm_host_key(request()).await })
        };
        let password = {
            let questions = questions.clone();
            tokio::spawn(async move {
                questions
                    .prompt(prompt(AuthPromptKind::Password, None))
                    .await
            })
        };
        let changed_key = {
            let questions = questions.clone();
            tokio::spawn(async move { questions.host_key_changed(changed()).await })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        progress.cancel();
        assert_eq!(asking.await.unwrap(), HostKeyDecision::Reject);
        assert!(password.await.unwrap().is_none());
        assert_eq!(
            changed_key.await.unwrap(),
            HostKeyChangedDecision::Disconnect
        );
        assert_eq!(withdrawn.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn a_cancelled_attempt_cuts_its_stream() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (progress, _) = recorded(StepKind::Shell);
        let (ours, mut theirs) = tokio::io::duplex(64);
        let mut stream = Cancellable::new(ours, progress.clone());
        theirs.write_all(b"SSH-2.0").await.unwrap();
        let mut buf = [0; 7];
        stream.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"SSH-2.0");

        // A read waiting on a silent peer ends when the attempt is cancelled.
        let reading = tokio::spawn(async move {
            let mut buf = [0; 1];
            let result = stream.read(&mut buf).await;
            (result, stream)
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        progress.cancel();
        let (result, mut stream) = reading.await.unwrap();
        assert_eq!(
            result.unwrap_err().kind(),
            std::io::ErrorKind::ConnectionAborted
        );
        assert!(stream.write_all(b"x").await.is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn latency_is_the_round_trip_and_silence_is_counted_in_seconds() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let pings = Arc::new(AtomicUsize::new(0));
        let sink = events.clone();
        let count = pings.clone();
        watch_latency(
            move || {
                let n = count.fetch_add(1, Ordering::SeqCst);
                async move {
                    match n {
                        // Answered after 24 ms.
                        0 => {
                            tokio::time::sleep(Duration::from_millis(24)).await;
                            true
                        }
                        // Answered after five and a half seconds of silence.
                        1 => {
                            tokio::time::sleep(Duration::from_millis(5500)).await;
                            true
                        }
                        // The connection is gone.
                        _ => false,
                    }
                }
            },
            Duration::from_secs(5),
            move |event| sink.lock().unwrap().push(event),
        )
        .await;

        assert_eq!(pings.load(Ordering::SeqCst), 3);
        assert_eq!(
            *events.lock().unwrap(),
            [
                ProgressEvent::Latency { ms: 24 },
                ProgressEvent::NoReply { seconds: 3 },
                ProgressEvent::NoReply { seconds: 4 },
                ProgressEvent::NoReply { seconds: 5 },
                ProgressEvent::Latency { ms: 5500 },
            ]
        );
    }
}
