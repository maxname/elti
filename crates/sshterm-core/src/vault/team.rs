use std::collections::{BTreeMap, HashSet};
use std::sync::MutexGuard;
use std::time::{Duration, Instant};

use super::Vault;
use crate::error::{Error, Result};
use crate::model::{Id, VaultData};

const ACCESS_WINDOW: Duration = Duration::from_secs(60);
pub(super) type Workspaces = BTreeMap<Id, (Instant, VaultData)>;

impl Vault {
    fn teams(&self) -> MutexGuard<'_, Workspaces> {
        self.teams.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn mount_team(&self, workspace: Id, records: VaultData) -> Result<()> {
        let local = self.data();
        self.ensure_unlocked()?;
        let mut mounted = self.teams();
        let other_ids = ids(&local)
            .chain(
                mounted
                    .iter()
                    .filter(|(id, _)| **id != workspace)
                    .flat_map(|(_, (_, data))| ids(data)),
            )
            .collect::<HashSet<_>>();
        if ids(&records).any(|id| other_ids.contains(&id)) {
            return Err(Error::coded(
                "teamSnapshotInvalid",
                "team record IDs overlap another vault",
                [],
            ));
        }
        if let Some((_, old)) = mounted.insert(workspace, (Instant::now(), records)) {
            for key in old.keys {
                self.unlocked.forget(key.id);
            }
        }
        Ok(())
    }

    pub(super) fn team_data<T>(&self, read: impl Fn(&VaultData) -> Option<T>) -> Option<T> {
        let mut mounted = self.teams();
        mounted.retain(|_, (seen, data)| {
            if seen.elapsed() < ACCESS_WINDOW {
                return true;
            }
            for key in &data.keys {
                self.unlocked.forget(key.id);
            }
            false
        });
        mounted.values().find_map(|(_, data)| read(data))
    }

    pub fn unmount_team(&self, workspace: Id) {
        if let Some((_, data)) = self.teams().remove(&workspace) {
            for key in data.keys {
                self.unlocked.forget(key.id);
            }
        }
    }

    pub fn clear_teams(&self) {
        let mut mounted = self.teams();
        for (_, data) in mounted.values() {
            for key in &data.keys {
                self.unlocked.forget(key.id);
            }
        }
        mounted.clear();
    }
}

fn ids(data: &VaultData) -> impl Iterator<Item = Id> {
    data.hosts
        .iter()
        .map(|record| record.id)
        .chain(data.keys.iter().map(|record| record.id))
        .chain(data.snippets.iter().map(|record| record.id))
}
