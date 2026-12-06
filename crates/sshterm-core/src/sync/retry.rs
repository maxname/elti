//! Trying a request to a storage again, a little later each time: a server
//! that is busy (503, 429), a gateway that timed out, a connection that
//! dropped. What a server refused for good (a password it does not take, a
//! file a write found changed) is not tried again.

use std::future::Future;
use std::time::Duration;

/// How often and how far apart.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Backoff {
    /// Tries in all, the first one included.
    pub tries: u32,
    pub first: Duration,
    pub most: Duration,
}

/// For the storages of sync: five tries over about eight seconds at most.
pub(crate) const BACKOFF: Backoff = Backoff {
    tries: 5,
    first: Duration::from_millis(250),
    most: Duration::from_secs(4),
};

/// What one try came to.
pub(crate) enum Try<T, E> {
    Done(T),
    /// Worth another go, after the server's `Retry-After` when it gave one.
    Again(E, Option<Duration>),
    /// Not worth another go.
    Fail(E),
}

impl Backoff {
    /// The wait before try `n + 1` (`n` from 1): twice the one before, at
    /// most [`Backoff::most`], a server's own wish taken where it is not
    /// longer than that; then between half of it and all of it, so that
    /// devices that failed together do not come back together.
    pub fn wait(&self, n: u32, asked: Option<Duration>) -> Duration {
        let doubled = self
            .first
            .saturating_mul(1u32.checked_shl(n.saturating_sub(1)).unwrap_or(u32::MAX))
            .min(self.most);
        let base = asked.map_or(doubled, |asked| asked.min(self.most));
        let half = base / 2;
        half + half.mul_f64(rand::random::<f64>())
    }
}

/// Runs `attempt` until it is done, fails for good, or the tries run out;
/// then the last error.
pub(crate) async fn retry<T, E, F, Fut>(backoff: Backoff, mut attempt: F) -> Result<T, E>
where
    F: FnMut(u32) -> Fut,
    Fut: Future<Output = Try<T, E>>,
{
    let mut n = 1;
    loop {
        match attempt(n).await {
            Try::Done(value) => return Ok(value),
            Try::Fail(error) => return Err(error),
            Try::Again(error, asked) => {
                if n >= backoff.tries {
                    return Err(error);
                }
                tokio::time::sleep(backoff.wait(n, asked)).await;
                n += 1;
            }
        }
    }
}

/// The seconds of a `Retry-After` header (the date form is rare and taken
/// as no wish at all).
pub(crate) fn retry_after(value: Option<&str>) -> Option<Duration> {
    value?.trim().parse::<u64>().ok().map(Duration::from_secs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    #[test]
    fn each_wait_is_longer_up_to_the_most_and_jittered() {
        for _ in 0..50 {
            for (n, full) in [
                (1, 250),
                (2, 500),
                (3, 1000),
                (4, 2000),
                (5, 4000),
                (9, 4000),
            ] {
                let wait = BACKOFF.wait(n, None).as_millis() as u64;
                assert!(wait >= full / 2 && wait <= full, "try {n}: {wait} ms");
            }
            // A server's wish is taken, but never longer than the most.
            let asked = BACKOFF.wait(1, Some(Duration::from_secs(2))).as_millis();
            assert!((1000..=2000).contains(&asked));
            let capped = BACKOFF.wait(1, Some(Duration::from_secs(600))).as_millis();
            assert!(capped <= 4000);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_busy_server_is_tried_again_and_a_refusal_is_not() {
        let tries = AtomicU32::new(0);
        let got: Result<u32, &str> = retry(BACKOFF, |n| {
            tries.fetch_add(1, Ordering::SeqCst);
            async move {
                if n < 3 {
                    Try::Again("busy", None)
                } else {
                    Try::Done(n)
                }
            }
        })
        .await;
        assert_eq!(got, Ok(3));
        assert_eq!(tries.load(Ordering::SeqCst), 3);

        tries.store(0, Ordering::SeqCst);
        let refused: Result<(), &str> = retry(BACKOFF, |_| {
            tries.fetch_add(1, Ordering::SeqCst);
            async { Try::Fail("denied") }
        })
        .await;
        assert_eq!(refused, Err("denied"));
        assert_eq!(tries.load(Ordering::SeqCst), 1);

        tries.store(0, Ordering::SeqCst);
        let gave_up: Result<(), &str> = retry(BACKOFF, |_| {
            tries.fetch_add(1, Ordering::SeqCst);
            async { Try::Again("still busy", Some(Duration::from_secs(1))) }
        })
        .await;
        assert_eq!(gave_up, Err("still busy"));
        assert_eq!(tries.load(Ordering::SeqCst), BACKOFF.tries);
    }

    #[test]
    fn retry_after_takes_seconds() {
        assert_eq!(retry_after(Some(" 3 ")), Some(Duration::from_secs(3)));
        assert_eq!(retry_after(Some("Wed, 21 Oct 2015 07:28:00 GMT")), None);
        assert_eq!(retry_after(None), None);
    }
}
