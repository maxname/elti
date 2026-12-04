//! Keys unlocked with a passphrase the vault does not keep, held in memory
//! for as long as the user asked: until Elti quits, or until the vault locks,
//! whichever comes first. Nothing of it is ever written anywhere.
//!
//! Also who is asking for a key's passphrase right now: several sign-ins with
//! the same locked key (a snippet run on many hosts, a jump host and its
//! target) ask once. The first one asks; the others wait for its answer and
//! use the key it unlocks, even when it is not kept.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use russh::keys::PrivateKey;
use tokio::sync::watch;

use crate::error::Message;
use crate::model::Id;

/// How asking for a key's passphrase ended, as the sign-ins that waited for
/// it take it.
#[derive(Clone)]
pub(crate) enum Outcome {
    Unlocked(Arc<PrivateKey>),
    /// The user would rather not: every sign-in waiting for the key stops.
    Cancelled,
    /// The key could not be used (its file holds another key, …).
    Failed(Message),
}

/// What a sign-in that needs a key's passphrase does.
pub(crate) enum Unlocking<'a> {
    /// The key is kept unlocked already.
    Unlocked(Arc<PrivateKey>),
    /// Nobody is asking: this sign-in asks, and tells the others with
    /// [`Flight::finish`].
    Ask(Flight<'a>),
    /// Another sign-in is asking: wait for its answer with [`wait`].
    Wait(watch::Receiver<Option<Outcome>>),
}

/// The one sign-in asking for a key's passphrase. Dropped without
/// [`Self::finish`] (its connection went away), the sign-ins waiting on it
/// are told nobody answered, and one of them asks in its place.
pub(crate) struct Flight<'a> {
    keys: &'a UnlockedKeys,
    id: Id,
    /// Tells this flight apart from a later one for the same key.
    serial: u64,
    answer: watch::Sender<Option<Outcome>>,
}

impl Flight<'_> {
    pub(crate) fn finish(self, outcome: Outcome) {
        // Sent while the flight is still listed: a sign-in that joins now
        // finds the answer waiting.
        self.answer.send_replace(Some(outcome));
    }
}

impl Drop for Flight<'_> {
    fn drop(&mut self) {
        let mut flights = self.keys.flights();
        if flights
            .get(&self.id)
            .is_some_and(|(serial, _)| *serial == self.serial)
        {
            flights.remove(&self.id);
        }
    }
}

/// The answer of the sign-in asking; `None` when it went away unanswered.
pub(crate) async fn wait(mut answer: watch::Receiver<Option<Outcome>>) -> Option<Outcome> {
    answer
        .wait_for(Option::is_some)
        .await
        .ok()
        .and_then(|outcome| outcome.clone())
}

type Flights = HashMap<Id, (u64, watch::Receiver<Option<Outcome>>)>;

#[derive(Default)]
pub(crate) struct UnlockedKeys {
    keys: Mutex<HashMap<Id, Arc<PrivateKey>>>,
    flights: Mutex<(Flights, u64)>,
}

impl UnlockedKeys {
    fn keys(&self) -> MutexGuard<'_, HashMap<Id, Arc<PrivateKey>>> {
        self.keys.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn flights(&self) -> FlightsGuard<'_> {
        FlightsGuard(self.flights.lock().unwrap_or_else(|e| e.into_inner()))
    }

    pub fn get(&self, id: Id) -> Option<Arc<PrivateKey>> {
        self.keys().get(&id).cloned()
    }

    pub fn keep(&self, id: Id, key: Arc<PrivateKey>) {
        self.keys().insert(id, key);
    }

    pub fn forget(&self, id: Id) {
        self.keys().remove(&id);
    }

    pub fn forget_all(&self) {
        self.keys().clear();
    }

    /// Asks, waits for the one asking, or finds the key kept unlocked. The
    /// kept keys are looked at with the flights held: a flight that ends
    /// keeps its key before it is unlisted, so none is missed in between.
    /// `kept`: whether kept keys may be used (not while the vault is locked).
    pub fn unlocking(&self, id: Id, kept: bool) -> Unlocking<'_> {
        let mut flights = self.flights();
        if let Some((_, answer)) = flights.get(&id) {
            return Unlocking::Wait(answer.clone());
        }
        if kept && let Some(key) = self.get(id) {
            return Unlocking::Unlocked(key);
        }
        let serial = flights.next_serial();
        let (answer, waiting) = watch::channel(None);
        flights.insert(id, (serial, waiting));
        Unlocking::Ask(Flight {
            keys: self,
            id,
            serial,
            answer,
        })
    }
}

struct FlightsGuard<'a>(MutexGuard<'a, (Flights, u64)>);

impl FlightsGuard<'_> {
    fn get(&self, id: &Id) -> Option<&(u64, watch::Receiver<Option<Outcome>>)> {
        self.0.0.get(id)
    }

    fn insert(&mut self, id: Id, flight: (u64, watch::Receiver<Option<Outcome>>)) {
        self.0.0.insert(id, flight);
    }

    fn remove(&mut self, id: &Id) {
        self.0.0.remove(id);
    }

    fn next_serial(&mut self) -> u64 {
        self.0.1 += 1;
        self.0.1
    }
}
