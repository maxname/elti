//! Team snapshots reuse personal sync's record encoding and authenticated encryption.
use std::collections::{BTreeMap, HashSet};

use data_encoding::BASE64URL_NOPAD;
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::error::{Error, Result};
use crate::model::{HostView, Id, VaultData, now_ms};
use crate::sync::{keys, records};
use crate::vault::{Vault, crypto};

pub const SNAPSHOT_LIMIT: usize = 16 * 1024 * 1024;

fn invalid() -> Error {
    Error::coded("teamSnapshotInvalid", "invalid team snapshot", [])
}

fn unavailable() -> Error {
    Error::coded("teamRecordUnavailable", "record cannot be shared", [])
}

/// Derive separate signing and wrapping secrets from an OS-protected random seed.
pub struct Device {
    wrapping: keys::KeyPair,
    signing: SigningKey,
}

impl Device {
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        let derive = |label: &[u8]| {
            let mut hash = Sha256::new();
            hash.update(label);
            hash.update(seed);
            hash.finalize().into()
        };
        Self {
            wrapping: keys::KeyPair::from_secret(derive(b"elti-team-wrap-v1")),
            signing: SigningKey::from_bytes(&derive(b"elti-team-sign-v1")),
        }
    }

    pub fn public_keys(&self) -> (String, String) {
        (
            BASE64URL_NOPAD.encode(&self.wrapping.public),
            BASE64URL_NOPAD.encode(self.signing.verifying_key().as_bytes()),
        )
    }

    pub fn sign_binding(&self, device: Uuid, challenge: &str) -> String {
        BASE64URL_NOPAD.encode(
            &self
                .signing
                .sign(format!("elti-team-device-v1:{device}:{challenge}").as_bytes())
                .to_bytes(),
        )
    }

    pub fn wrap(
        recipient: &str,
        workspace: Uuid,
        epoch: u64,
        device: Uuid,
        key: &crypto::MasterKey,
    ) -> Result<String> {
        let public = BASE64URL_NOPAD
            .decode(recipient.as_bytes())
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())?;
        let context = format!("elti-team-envelope-v1:{workspace}:{epoch}:{device}");
        Ok(BASE64URL_NOPAD.encode(&keys::seal_to(&public, context.as_bytes(), key)?))
    }

    pub fn unwrap(
        &self,
        workspace: Uuid,
        epoch: u64,
        device: Uuid,
        wrapped: &str,
    ) -> Result<Zeroizing<crypto::MasterKey>> {
        let context = format!("elti-team-envelope-v1:{workspace}:{epoch}:{device}");
        let bytes = BASE64URL_NOPAD
            .decode(wrapped.as_bytes())
            .map_err(|_| invalid())?;
        let plain = keys::open_from(&self.wrapping, context.as_bytes(), &bytes)?;
        Ok(Zeroizing::new(keys::content_key(&plain)?))
    }

    pub fn fingerprint(wrapping: &str, signing: &str) -> String {
        let mut hash = Sha256::new();
        hash.update(b"elti-team-device-fingerprint-v1:");
        hash.update(wrapping.as_bytes());
        hash.update(b":");
        hash.update(signing.as_bytes());
        BASE64URL_NOPAD.encode(&hash.finalize())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Host,
    Key,
    Snippet,
}

impl Kind {
    fn record(self) -> &'static str {
        match self {
            Self::Host => records::HOST,
            Self::Key => records::KEY,
            Self::Snippet => records::SNIPPET,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Shared {
    kind: Kind,
    values: BTreeMap<String, Value>,
    modified_by: Uuid,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Snapshot {
    records: BTreeMap<Id, Shared>,
}

#[derive(Serialize)]
pub struct Entry {
    pub id: Id,
    pub kind: Kind,
    pub name: String,
    pub modified_by: Uuid,
    pub script: Option<String>,
}

#[derive(Serialize)]
pub struct Summary {
    pub hosts: Vec<HostView>,
    pub entries: Vec<Entry>,
}

fn scoped(workspace: Uuid, original: Id) -> Id {
    let mut hash = Sha256::new();
    hash.update(b"elti-team-record-v1");
    hash.update(workspace.as_bytes());
    hash.update(original.as_bytes());
    let digest: [u8; 32] = hash.finalize().into();
    let mut id = [0; 16];
    id.copy_from_slice(&digest[..16]);
    id[6] = (id[6] & 15) | 128;
    id[8] = (id[8] & 63) | 128;
    Uuid::from_bytes(id)
}

impl Snapshot {
    pub fn seal(
        &self,
        workspace: Uuid,
        revision: Uuid,
        epoch: u64,
        key: &crypto::MasterKey,
    ) -> Result<Vec<u8>> {
        let context = format!("elti-team-snapshot-v1:{workspace}:{revision}:{epoch}");
        let plaintext = Zeroizing::new(serde_json::to_vec(self)?);
        if plaintext.len() > SNAPSHOT_LIMIT - 48 {
            return Err(Error::coded(
                "teamSnapshotTooLarge",
                "team snapshot is too large",
                [],
            ));
        }
        crypto::seal_sync(key, context.as_bytes(), &plaintext)
    }

    pub fn open(
        workspace: Uuid,
        revision: Uuid,
        epoch: u64,
        key: &crypto::MasterKey,
        blob: &[u8],
    ) -> Result<Self> {
        if blob.len() > SNAPSHOT_LIMIT {
            return Err(invalid());
        }
        let context = format!("elti-team-snapshot-v1:{workspace}:{revision}:{epoch}");
        let plaintext = Zeroizing::new(crypto::open_sync(key, context.as_bytes(), blob)?);
        serde_json::from_slice(&plaintext).map_err(|_| invalid())
    }

    /// Shares one explicitly selected local record. Links stay within this
    /// workspace, and never point at personal credentials on another device.
    pub fn share(
        &mut self,
        workspace: Uuid,
        actor: Uuid,
        vault: &Vault,
        kind: Kind,
        id: Id,
    ) -> Result<bool> {
        let mut record = vault
            .sync_read(|data| {
                records::export(data)
                    .into_iter()
                    .find(|r| r.id == id && r.kind == kind.record())
            })?
            .ok_or_else(unavailable)?;
        match kind {
            Kind::Key
                if ["file", "enclaveTag"]
                    .iter()
                    .any(|field| record.values.get(*field).is_some_and(|v| !v.is_null())) =>
            {
                return Err(unavailable());
            }
            Kind::Host => {
                if record
                    .values
                    .get("transport")
                    .and_then(|v| v.get("kind"))
                    .and_then(Value::as_str)
                    .is_some_and(|kind| kind != "ssh")
                {
                    return Err(unavailable());
                }
                for (field, kind) in [("keyId", Kind::Key), ("jumpHostId", Kind::Host)] {
                    if let Some(id) = record
                        .values
                        .get(field)
                        .and_then(|v| serde_json::from_value::<Id>(v.clone()).ok())
                    {
                        let linked = scoped(workspace, id);
                        if !self
                            .records
                            .get(&linked)
                            .is_some_and(|record| record.kind == kind)
                        {
                            return Err(Error::coded(
                                "teamShareDependency",
                                "share the linked record first",
                                [],
                            ));
                        }
                        record
                            .values
                            .insert(field.into(), Value::from(linked.to_string()));
                    }
                }
            }
            _ => {}
        }
        let shared_id = scoped(workspace, id);
        if self
            .records
            .get(&shared_id)
            .is_some_and(|shared| shared.kind == kind && shared.values == record.values)
        {
            return Ok(false);
        }
        self.records.insert(
            shared_id,
            Shared {
                kind,
                values: record.values,
                modified_by: actor,
            },
        );
        Ok(true)
    }

    pub fn remove(&mut self, id: Id) -> Result<bool> {
        let linked = self.records.iter().any(|(record_id, record)| {
            *record_id != id
                && record.kind == Kind::Host
                && ["keyId", "jumpHostId"].iter().any(|field| {
                    record
                        .values
                        .get(*field)
                        .and_then(Value::as_str)
                        .and_then(|value| Uuid::parse_str(value).ok())
                        == Some(id)
                })
        });
        if linked {
            return Err(Error::coded(
                "teamRecordInUse",
                "a shared host uses this record",
                [],
            ));
        }
        Ok(self.records.remove(&id).is_some())
    }

    pub fn mount(&self, vault: &Vault, workspace: Uuid) -> Result<Summary> {
        let mut data = VaultData::default();
        for (id, shared) in &self.records {
            let record = records::Record {
                id: *id,
                kind: shared.kind.record(),
                values: shared.values.clone(),
            };
            // Avoid reporting record contents in a parse error from a remote snapshot.
            let mut json = serde_json::Map::from_iter(record.values);
            json.insert("id".into(), Value::from(record.id.to_string()));
            json.insert("updatedAt".into(), Value::from(now_ms()));
            let json = Value::Object(json);
            match shared.kind {
                Kind::Host => data
                    .hosts
                    .push(serde_json::from_value(json).map_err(|_| invalid())?),
                Kind::Key => data
                    .keys
                    .push(serde_json::from_value(json).map_err(|_| invalid())?),
                Kind::Snippet => data
                    .snippets
                    .push(serde_json::from_value(json).map_err(|_| invalid())?),
            }
        }
        data.keys
            .retain(|key| key.file.is_none() && key.enclave_tag.is_none());
        let keys = data.keys.iter().map(|k| k.id).collect::<HashSet<_>>();
        data.hosts.retain_mut(|host| {
            host.group_id = None;
            host.agent_access = false;
            host.forward_agent = false;
            host.agent_socket = None;
            host.containers_sudo = false;
            host.journal = false;
            host.last_connected_at = None;
            matches!(host.transport, crate::transport::Transport::Ssh)
                && host.key_id.is_none_or(|id| keys.contains(&id))
        });
        let mut hosts = data
            .hosts
            .iter()
            .map(|host| host.id)
            .collect::<HashSet<_>>();
        loop {
            let previous = hosts.len();
            data.hosts
                .retain(|host| host.jump_host_id.is_none_or(|id| hosts.contains(&id)));
            if data.hosts.len() == previous {
                break;
            }
            hosts = data.hosts.iter().map(|host| host.id).collect();
        }
        let mut entries = Vec::new();
        for (id, shared) in &self.records {
            let field = if shared.kind == Kind::Host {
                "label"
            } else {
                "name"
            };
            let name = shared
                .values
                .get(field)
                .and_then(Value::as_str)
                .ok_or_else(invalid)?;
            entries.push(Entry {
                id: *id,
                kind: shared.kind,
                name: name.to_owned(),
                modified_by: shared.modified_by,
                script: shared
                    .values
                    .get("script")
                    .and_then(Value::as_str)
                    .filter(|_| shared.kind == Kind::Snippet)
                    .map(str::to_owned),
            });
        }
        let hosts = data.hosts.iter().map(HostView::from).collect();
        vault.mount_team(workspace, data)?;
        Ok(Summary { hosts, entries })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_intended_device_opens_the_envelope_and_context() {
        let recipient = Device::from_seed(&[1; 32]);
        let other = Device::from_seed(&[2; 32]);
        let workspace = Uuid::new_v4();
        let device = Uuid::new_v4();
        let key = [3; 32];
        let wrapped = Device::wrap(&recipient.public_keys().0, workspace, 2, device, &key).unwrap();
        assert_eq!(
            *recipient.unwrap(workspace, 2, device, &wrapped).unwrap(),
            key
        );
        assert!(recipient.unwrap(workspace, 1, device, &wrapped).is_err());
        assert!(other.unwrap(workspace, 2, device, &wrapped).is_err());
    }

    #[test]
    fn snapshots_authenticate_workspace_revision_and_epoch() {
        let workspace = Uuid::new_v4();
        let revision = Uuid::new_v4();
        let key = [4; 32];
        let bytes = Snapshot::default()
            .seal(workspace, revision, 2, &key)
            .unwrap();
        assert!(Snapshot::open(workspace, revision, 2, &key, &bytes).is_ok());
        assert!(Snapshot::open(Uuid::new_v4(), revision, 2, &key, &bytes).is_err());
        assert!(Snapshot::open(workspace, Uuid::new_v4(), 2, &key, &bytes).is_err());
        assert!(Snapshot::open(workspace, revision, 3, &key, &bytes).is_err());
    }
}
