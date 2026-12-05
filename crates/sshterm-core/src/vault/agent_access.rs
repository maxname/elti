use std::path::PathBuf;

use super::Vault;
use crate::{
    agent_access::{Access, Action, Event, Grant},
    error::{Error, Result},
    model::{Id, VaultData, now_ms},
    transport::Transport,
};

const HISTORY: usize = 256;

fn audit(data: &mut VaultData, host_id: Id, grant: &Grant, action: Action, at: i64) {
    if data.agent_access_events.len() >= HISTORY {
        let discard = data.agent_access_events.len() - HISTORY + 1;
        data.agent_access_events.drain(..discard);
    }
    data.agent_access_events.push(Event {
        at,
        host_id,
        grant_id: grant.id,
        action,
    });
}

pub(super) fn end_grant(data: &mut VaultData, host: Id, now: i64) {
    if let Some(grant) = data.agent_grants.remove(&host) {
        let (action, at) = if grant.expires_at <= now {
            (Action::Expired, grant.expires_at)
        } else {
            (Action::Revoked, now)
        };
        audit(data, host, &grant, action, at);
    }
}

impl Vault {
    pub fn agent_access(&self, host: Id) -> Result<Access> {
        let data = self.data();
        self.ensure_unlocked()?;
        if !data.hosts.iter().any(|entry| entry.id == host) {
            return Err(Error::NotFound("host"));
        }
        let now = now_ms();
        let mut events: Vec<_> = data
            .agent_access_events
            .iter()
            .rev()
            .filter(|event| event.host_id == host)
            .cloned()
            .collect();
        let grant = data.agent_grants.get(&host);
        // Expiry is effective even if every Elti process was closed at the deadline.
        if let Some(grant) = grant.filter(|grant| grant.expires_at <= now) {
            events.insert(
                0,
                Event {
                    at: grant.expires_at,
                    host_id: host,
                    grant_id: grant.id,
                    action: Action::Expired,
                },
            );
        }
        Ok(Access {
            grant: grant.filter(|grant| grant.valid_at(now)).cloned(),
            events,
        })
    }

    pub fn grant_agent_access(
        &self,
        host: Id,
        minutes: u32,
        recording_folder: Option<PathBuf>,
    ) -> Result<Access> {
        if !(1..=1440).contains(&minutes) {
            return Err(Error::coded(
                "agentAccessDuration",
                "choose a duration from one minute to one day",
                [],
            ));
        }
        if recording_folder
            .as_ref()
            .is_some_and(|path| !path.is_absolute() || !path.is_dir())
        {
            return Err(Error::coded(
                "castFolder",
                "choose an existing recording folder",
                [],
            ));
        }
        self.mutate(|data| {
            let saved = data
                .hosts
                .iter_mut()
                .find(|entry| entry.id == host)
                .ok_or(Error::NotFound("host"))?;
            if saved.transport != Transport::Ssh {
                return Err(Error::coded(
                    "agentAccessSsh",
                    "temporary access requires an SSH host",
                    [],
                ));
            }
            let now = now_ms();
            saved.agent_access = false;
            end_grant(data, host, now);
            let grant = Grant {
                id: Id::new_v4(),
                issued_at: now,
                expires_at: now + i64::from(minutes) * 60_000,
                recording_folder,
            };
            audit(data, host, &grant, Action::Granted, now);
            data.agent_grants.insert(host, grant);
            Ok(())
        })?;
        self.agent_access(host)
    }

    pub fn revoke_agent_access(&self, host: Id) -> Result<Access> {
        self.mutate(|data| {
            if !data.hosts.iter().any(|entry| entry.id == host) {
                return Err(Error::NotFound("host"));
            }
            end_grant(data, host, now_ms());
            Ok(())
        })?;
        self.agent_access(host)
    }
}
