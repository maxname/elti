//! Local grants authorize the existing agent interfaces for one saved host.
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::model::Id;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub id: Id,
    pub issued_at: i64,
    pub expires_at: i64,
    pub recording_folder: Option<PathBuf>,
}

impl Grant {
    pub fn valid_at(&self, now: i64) -> bool {
        (self.issued_at..self.expires_at).contains(&now)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Granted,
    Revoked,
    Expired,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub at: i64,
    pub host_id: Id,
    pub grant_id: Id,
    pub action: Action,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    pub grant: Option<Grant>,
    pub events: Vec<Event>,
}
