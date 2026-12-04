//! Locking the vault: what state it is in, how that is told to the other
//! processes that read the vault, and when the app should lock it by itself.
//!
//! A locked vault forgets its contents in memory; nothing is re-encrypted,
//! since the file always is. The owner writes a marker file beside the vault
//! while it is locked, and a reader (the `elti` command line and its MCP
//! server) refuses to work while the marker is there. The marker outlives the
//! app: a vault locked when Elti quits is still locked when it starts, and
//! `elti` stays refused until the user unlocks it in Elti.
//!
//! The lock keeps the vault from the screen and from agents; it does not keep
//! it from someone who can already read the user's files and key store.

use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

use crate::model::now_ms;
use crate::settings::VaultSettings;

/// Beside the vault file while the vault is locked.
pub(crate) const LOCK_MARKER: &str = "vault.locked";

/// What last locked or unlocked the vault.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LockEvent {
    /// Unlocked: the app opened it, unlocked as it was left.
    Opened,
    /// Unlocked with Touch ID.
    TouchId,
    /// Unlocked with a password: the account's, or the vault's own.
    Password,
    /// Locked by the user (Lock Now, the menu, the shortcut).
    Manual,
    /// Locked because the computer went to sleep or its screen locked.
    Sleep,
    /// Locked after the set time without use.
    Idle,
}

/// Whether the vault is locked, since when, and why.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockStatus {
    pub locked: bool,
    /// Milliseconds since the Unix epoch.
    pub since: i64,
    pub how: LockEvent,
}

impl LockStatus {
    pub(crate) fn unlocked(how: LockEvent) -> Self {
        Self {
            locked: false,
            since: now_ms(),
            how,
        }
    }

    pub(crate) fn locked(how: LockEvent) -> Self {
        Self {
            locked: true,
            since: now_ms(),
            how,
        }
    }
}

/// The state the marker in `dir` tells of: `None` when there is no marker. A
/// marker that cannot be read still means locked: when in doubt, refuse.
pub(crate) fn read_marker(marker: &Path) -> Option<LockStatus> {
    match std::fs::read(marker) {
        Ok(bytes) => Some(
            serde_json::from_slice::<LockStatus>(&bytes)
                .ok()
                .filter(|status| status.locked)
                .unwrap_or_else(|| LockStatus::locked(LockEvent::Manual)),
        ),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            log::warn!("{} could not be read: {e}", marker.display());
            Some(LockStatus::locked(LockEvent::Manual))
        }
    }
}

/// A sleep shows as wall-clock time that passed while the monotonic clock
/// stood still: macOS and Linux stop it while the machine sleeps. A gap this
/// long is not a busy moment or a clock adjustment.
const SLEEP_GAP: Duration = Duration::from_secs(30);

/// Decides when the app should lock the vault by itself: after the set time
/// without use, or after the machine slept. The app feeds it uses and asks
/// it every few seconds; it does nothing on its own, so it can be tested
/// with made-up clocks.
#[derive(Debug, Clone)]
pub struct AutoLock {
    /// Time without use so far, sleep included.
    idle: Duration,
    last_mono: Instant,
    last_wall: SystemTime,
}

impl AutoLock {
    pub fn new(now: Instant, wall: SystemTime) -> Self {
        Self {
            idle: Duration::ZERO,
            last_mono: now,
            last_wall: wall,
        }
    }

    /// Someone used the app (a key, a click) or unlocked the vault.
    pub fn used(&mut self) {
        self.idle = Duration::ZERO;
    }

    /// How long nobody has used the app.
    pub fn idle(&self) -> Duration {
        self.idle
    }

    /// Whether to lock now, and why. The app asks every few seconds and
    /// ignores the answer while the vault is locked already.
    pub fn check(
        &mut self,
        now: Instant,
        wall: SystemTime,
        settings: &VaultSettings,
    ) -> Option<LockEvent> {
        let mono = now.saturating_duration_since(self.last_mono);
        // A clock set back passes no time; one set forward passes at most
        // what the monotonic clock says, unless the gap is a sleep.
        let walled = wall.duration_since(self.last_wall).unwrap_or_default();
        self.last_mono = now;
        self.last_wall = wall;

        let slept = walled > mono + SLEEP_GAP;
        self.idle += if slept { walled } else { mono };

        if slept && settings.lock_on_sleep {
            return Some(LockEvent::Sleep);
        }
        let limit = Duration::from_secs(u64::from(settings.idle_minutes) * 60);
        if settings.lock_when_idle && self.idle >= limit {
            return Some(LockEvent::Idle);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(sleep: bool, idle: bool, minutes: u32) -> VaultSettings {
        VaultSettings {
            lock_on_sleep: sleep,
            lock_when_idle: idle,
            idle_minutes: minutes,
            ..VaultSettings::default()
        }
    }

    const TICK: Duration = Duration::from_secs(5);

    /// Runs the watch through `ticks` checks, each `TICK` apart on both clocks.
    fn run(
        watch: &mut AutoLock,
        clock: &mut (Instant, SystemTime),
        ticks: u32,
        s: &VaultSettings,
    ) -> Option<LockEvent> {
        let mut out = None;
        for _ in 0..ticks {
            clock.0 += TICK;
            clock.1 += TICK;
            out = out.or(watch.check(clock.0, clock.1, s));
        }
        out
    }

    #[test]
    fn locks_after_the_time_without_use_and_not_before() {
        let start = (Instant::now(), SystemTime::now());
        let mut clock = start;
        let mut watch = AutoLock::new(start.0, start.1);
        let s = settings(true, true, 1);
        // 55 seconds: not yet.
        assert_eq!(run(&mut watch, &mut clock, 11, &s), None);
        // A key press starts the count again.
        watch.used();
        assert_eq!(run(&mut watch, &mut clock, 11, &s), None);
        assert_eq!(run(&mut watch, &mut clock, 1, &s), Some(LockEvent::Idle));
        assert_eq!(watch.idle(), Duration::from_secs(60));

        // Turned off, it never locks.
        let mut watch = AutoLock::new(clock.0, clock.1);
        assert_eq!(
            run(&mut watch, &mut clock, 200, &settings(true, false, 1)),
            None
        );
    }

    #[test]
    fn a_sleep_locks_and_counts_as_time_without_use() {
        let start = (Instant::now(), SystemTime::now());
        let mut watch = AutoLock::new(start.0, start.1);
        // Ten minutes of wall-clock time pass while the monotonic clock
        // moves five seconds: the machine slept.
        let (mono, wall) = (start.0 + TICK, start.1 + Duration::from_secs(600));
        assert_eq!(
            watch.check(mono, wall, &settings(true, true, 15)),
            Some(LockEvent::Sleep)
        );
        assert_eq!(watch.idle(), Duration::from_secs(600));

        // Not locking on sleep, a long enough sleep still is time without use.
        let mut watch = AutoLock::new(start.0, start.1);
        let wall = start.1 + Duration::from_secs(16 * 60);
        assert_eq!(
            watch.check(mono, wall, &settings(false, true, 15)),
            Some(LockEvent::Idle)
        );
        let mut watch = AutoLock::new(start.0, start.1);
        assert_eq!(watch.check(mono, wall, &settings(false, false, 15)), None);
    }

    #[test]
    fn clock_changes_are_not_sleeps() {
        let start = (Instant::now(), SystemTime::now());
        let mut watch = AutoLock::new(start.0, start.1);
        let s = settings(true, true, 15);
        // Set back an hour: no time passes, nothing happens.
        let back = start.1 - Duration::from_secs(3600);
        assert_eq!(watch.check(start.0 + TICK, back, &s), None);
        assert_eq!(watch.idle(), TICK);
        // Nudged forward a few seconds (NTP): not a sleep.
        let nudged = back + TICK + Duration::from_secs(10);
        assert_eq!(watch.check(start.0 + TICK * 2, nudged, &s), None);
    }

    #[test]
    fn a_marker_that_cannot_be_read_still_means_locked() {
        let dir = std::env::temp_dir().join(format!("elti-marker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join(LOCK_MARKER);
        assert_eq!(read_marker(&marker), None);

        let status = LockStatus::locked(LockEvent::Idle);
        std::fs::write(&marker, serde_json::to_vec(&status).unwrap()).unwrap();
        assert_eq!(read_marker(&marker), Some(status));

        std::fs::write(&marker, b"garbage").unwrap();
        let read = read_marker(&marker).unwrap();
        assert!(read.locked);
        assert_eq!(read.how, LockEvent::Manual);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
