//! Keys unlocked with a passphrase the vault does not keep, held in memory
//! for as long as the user asked: until Elti quits, or until the vault locks,
//! whichever comes first. Nothing of it is ever written anywhere.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use russh::keys::PrivateKey;

use crate::model::Id;

#[derive(Default)]
pub(crate) struct UnlockedKeys(Mutex<HashMap<Id, Arc<PrivateKey>>>);

impl UnlockedKeys {
    fn keys(&self) -> MutexGuard<'_, HashMap<Id, Arc<PrivateKey>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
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
}
