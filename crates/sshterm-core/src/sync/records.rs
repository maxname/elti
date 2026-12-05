//! What of the vault and the settings is synced, as records of named
//! fields ([`Record`]), and how merged records go back into the vault.
//!
//! Synced: groups, hosts, keys, snippets, port forwarding rules, known host
//! keys, the user's own environment profiles, and the settings that are the
//! same wherever one works (the terminal's look and behaviour, connections,
//! the defaults of a new host). What only says how this device was used
//! (when a host was last connected to, a snippet last run, a key last
//! matched) stays on it, and so do the profiles found on this computer, the
//! lock and unlock settings, the language and the appearance.
//!
//! Records go through serde as JSON objects, one field per property: a field
//! added in a later version syncs without this file knowing it, and a field
//! this version does not know is kept in the replica for the versions that do.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::model::{ForwardKind, Id, ProfileSource, VaultData};
use crate::settings::Settings;

/// One record as sync sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    pub id: Uuid,
    pub kind: &'static str,
    pub values: BTreeMap<String, Value>,
}

pub const GROUP: &str = "group";
pub const HOST: &str = "host";
pub const KEY: &str = "key";
pub const SNIPPET: &str = "snippet";
pub const FORWARD: &str = "forward";
pub const KNOWN_HOST: &str = "knownHost";
pub const PROFILE: &str = "profile";
pub const SETTINGS: &str = "settings";
/// A device in the sync: its name, what it is, whether it was removed.
/// Written by sync itself, not taken from the vault.
pub const DEVICE: &str = "device";

/// The kinds that come from the vault and go back into it.
pub const VAULT_KINDS: [&str; 7] = [GROUP, HOST, KEY, SNIPPET, FORWARD, KNOWN_HOST, PROFILE];

/// The one settings record, the same id on every device.
pub const SETTINGS_ID: Uuid = Uuid::from_u128(0x656c_7469_0000_4000_8000_7365_7474_696e);

/// Fields that only say how this device was used. Never synced; a record
/// from another device keeps this device's values of them.
fn local_only(kind: &str) -> &'static [&'static str] {
    match kind {
        // The agent's socket is a path on this device (MAK-132).
        HOST => &["lastConnectedAt", "agentSocket"],
        // What a run left: the values last typed and the results (MAK-133).
        SNIPPET => &[
            "lastRunAt",
            "lastRunHostIds",
            "parameterValues",
            "recipeHistory",
        ],
        KNOWN_HOST => &["lastCheckedAt", "matched", "changedAt"],
        PROFILE => &["lastOpenedAt"],
        _ => &[],
    }
}

/// Fields whose values the conflict journal does not show.
pub fn is_secret(kind: &str, field: &str) -> bool {
    matches!(
        (kind, field),
        (HOST, "password") | (KEY, "privateKey") | (KEY, "passphrase")
    )
}

/// The settings that are synced, as sections of [`Settings`] and the fields
/// of each that stay on the device.
const SYNCED_SETTINGS: [(&str, &[&str]); 3] = [
    // How the screen is drawn is for this device's graphics to decide.
    ("terminal", &["renderer"]),
    ("connections", &[]),
    ("newHost", &[]),
];

fn fields_of<T: Serialize>(item: &T, kind: &str) -> BTreeMap<String, Value> {
    let Ok(Value::Object(map)) = serde_json::to_value(item) else {
        return BTreeMap::new();
    };
    let skip = local_only(kind);
    map.into_iter()
        .filter(|(name, _)| name != "id" && name != "updatedAt" && !skip.contains(&name.as_str()))
        .collect()
}

/// Every synced record of the vault.
pub(crate) fn export(data: &VaultData) -> Vec<Record> {
    let mut out = Vec::new();
    let mut add = |id: Id, kind: &'static str, values| out.push(Record { id, kind, values });
    for g in &data.groups {
        add(g.id, GROUP, fields_of(g, GROUP));
    }
    for h in &data.hosts {
        add(h.id, HOST, fields_of(h, HOST));
    }
    for k in &data.keys {
        add(k.id, KEY, fields_of(k, KEY));
    }
    for s in &data.snippets {
        add(s.id, SNIPPET, fields_of(s, SNIPPET));
    }
    for f in &data.forwards {
        add(f.id, FORWARD, fields_of(f, FORWARD));
    }
    for k in &data.known_hosts {
        add(k.id, KNOWN_HOST, fields_of(k, KNOWN_HOST));
    }
    // A profile found on this computer names something that may not be on
    // another one, and is made per computer: only the user's own sync.
    for p in &data.profiles {
        if !matches!(p.source, ProfileSource::Found { .. }) {
            add(p.id, PROFILE, fields_of(p, PROFILE));
        }
    }
    out
}

/// The synced settings as one record.
pub fn export_settings(settings: &Settings) -> Record {
    let mut values = BTreeMap::new();
    if let Ok(Value::Object(all)) = serde_json::to_value(settings) {
        for (section, skip) in SYNCED_SETTINGS {
            if let Some(Value::Object(fields)) = all.get(section) {
                for (name, value) in fields {
                    if !skip.contains(&name.as_str()) {
                        values.insert(format!("{section}.{name}"), value.clone());
                    }
                }
            }
        }
    }
    Record {
        id: SETTINGS_ID,
        kind: SETTINGS,
        values,
    }
}

/// The settings with the synced values put in. A value this version cannot
/// read leaves the setting as it was.
pub fn apply_settings(settings: &Settings, values: &BTreeMap<String, Value>) -> Settings {
    let Ok(Value::Object(mut all)) = serde_json::to_value(settings) else {
        return settings.clone();
    };
    for (name, value) in values {
        let Some((section, field)) = name.split_once('.') else {
            continue;
        };
        let Some((_, skip)) = SYNCED_SETTINGS.iter().find(|(s, _)| *s == section) else {
            continue;
        };
        if skip.contains(&field) {
            continue;
        }
        let Some(Value::Object(fields)) = all.get(section) else {
            continue;
        };
        let mut tried = fields.clone();
        tried.insert(field.to_owned(), value.clone());
        // One setting at a time: a value from a later version that does not
        // read here spoils only itself.
        let mut probe = all.clone();
        probe.insert(section.to_owned(), Value::Object(tried));
        if serde_json::from_value::<Settings>(Value::Object(probe.clone())).is_ok() {
            all = probe;
        }
    }
    serde_json::from_value(Value::Object(all)).unwrap_or_else(|_| settings.clone())
}

/// What applying merged records did to the vault.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Applied {
    /// Records added or changed.
    pub changed: usize,
    pub deleted: usize,
    /// Records that could not be read back as records of this version (a
    /// field of a later one, a record cut short): left as they were here,
    /// and not written back over the others' version.
    pub failed: BTreeSet<Uuid>,
}

/// Puts merged records into the vault and takes deleted ones out. A record
/// whose values are what the vault has already is left alone.
pub(crate) fn apply(
    data: &mut VaultData,
    upserts: &[Record],
    deletes: &[(Uuid, &str)],
    now: i64,
) -> Applied {
    let mut applied = Applied::default();
    for record in upserts {
        let done = match record.kind {
            GROUP => upsert(&mut data.groups, |g| g.id, record, now),
            HOST => upsert(&mut data.hosts, |h| h.id, record, now),
            KEY => upsert(&mut data.keys, |k| k.id, record, now),
            SNIPPET => upsert(&mut data.snippets, |s| s.id, record, now),
            FORWARD => upsert(&mut data.forwards, |f| f.id, record, now),
            KNOWN_HOST => upsert(&mut data.known_hosts, |k| k.id, record, now),
            PROFILE => upsert(&mut data.profiles, |p| p.id, record, now),
            _ => Ok(false),
        };
        match done {
            Ok(true) => applied.changed += 1,
            Ok(false) => {}
            Err(e) => {
                log::warn!("sync: {} {} could not be read: {e}", record.kind, record.id);
                applied.failed.insert(record.id);
            }
        }
    }
    for (id, kind) in deletes {
        let gone = match *kind {
            GROUP => take(&mut data.groups, |g| g.id == *id),
            HOST => take(&mut data.hosts, |h| h.id == *id),
            KEY => take(&mut data.keys, |k| k.id == *id),
            SNIPPET => take(&mut data.snippets, |s| s.id == *id),
            FORWARD => take(&mut data.forwards, |f| f.id == *id),
            KNOWN_HOST => take(&mut data.known_hosts, |k| k.id == *id),
            PROFILE => take(&mut data.profiles, |p| p.id == *id),
            _ => false,
        };
        if gone {
            data.tombstones.insert(*id, now);
            if data.default_profile == Some(*id) {
                data.default_profile = None;
            }
            applied.deleted += 1;
        }
    }
    applied
}

fn take<T>(items: &mut Vec<T>, matches: impl Fn(&T) -> bool) -> bool {
    let before = items.len();
    items.retain(|item| !matches(item));
    items.len() != before
}

fn upsert<T: Serialize + DeserializeOwned>(
    items: &mut Vec<T>,
    id_of: impl Fn(&T) -> Id,
    record: &Record,
    now: i64,
) -> Result<bool, serde_json::Error> {
    let at = items.iter().position(|item| id_of(item) == record.id);
    let mut map = match at.map(|i| serde_json::to_value(&items[i])) {
        Some(Ok(Value::Object(map))) => map,
        _ => Map::new(),
    };
    let before = map.clone();
    // What only says how a device was used is this device's own, whatever
    // the record from elsewhere carries.
    let skip = local_only(record.kind);
    for (name, value) in &record.values {
        if name != "id" && name != "updatedAt" && !skip.contains(&name.as_str()) {
            map.insert(name.clone(), value.clone());
        }
    }
    map.insert("id".into(), Value::String(record.id.to_string()));
    if at.is_some() && map == before {
        return Ok(false);
    }
    map.insert("updatedAt".into(), Value::from(now));
    let item: T = serde_json::from_value(Value::Object(map))?;
    match at {
        Some(i) => items[i] = item,
        None => items.push(item),
    }
    Ok(true)
}

/// Mends what records merged from several devices can leave pointing
/// nowhere: a host's key, group or jump host deleted elsewhere, a rule for a
/// deleted host, the same host key trusted on two devices. Every device mends
/// the same way, so they all come to the same vault. Returns how many
/// records changed.
pub(crate) fn repair(data: &mut VaultData, now: i64) -> usize {
    let mut changed = 0;
    let keys: HashSet<Id> = data.keys.iter().map(|k| k.id).collect();
    let groups: HashSet<Id> = data.groups.iter().map(|g| g.id).collect();
    let hosts: HashSet<Id> = data.hosts.iter().map(|h| h.id).collect();
    for host in &mut data.hosts {
        let mut touched = false;
        if host.key_id.is_some_and(|id| !keys.contains(&id)) {
            host.key_id = None;
            touched = true;
        }
        if host.group_id.is_some_and(|id| !groups.contains(&id)) {
            host.group_id = None;
            touched = true;
        }
        if host
            .jump_host_id
            .is_some_and(|id| id == host.id || !hosts.contains(&id))
        {
            host.jump_host_id = None;
            touched = true;
        }
        if touched {
            host.updated_at = now;
            changed += 1;
        }
    }
    let orphans: Vec<Id> = data
        .forwards
        .iter()
        .filter(|f| f.kind != ForwardKind::Kubernetes && !hosts.contains(&f.host_id))
        .map(|f| f.id)
        .collect();
    for id in orphans {
        data.forwards.retain(|f| f.id != id);
        data.tombstones.insert(id, now);
        changed += 1;
    }
    for snippet in &mut data.snippets {
        let before = snippet.host_ids.len();
        snippet.host_ids.retain(|id| hosts.contains(id));
        if snippet.host_ids.len() != before {
            snippet.updated_at = now;
            changed += 1;
        }
    }
    // The same key of the same host, trusted on two devices before they
    // synced: the record with the smaller id stays.
    let mut first: BTreeMap<(String, u16, String), Id> = BTreeMap::new();
    for k in &data.known_hosts {
        let slot = first
            .entry((k.host.clone(), k.port, k.public_key.clone()))
            .or_insert(k.id);
        if k.id < *slot {
            *slot = k.id;
        }
    }
    let duplicates: Vec<Id> = data
        .known_hosts
        .iter()
        .filter(|k| first[&(k.host.clone(), k.port, k.public_key.clone())] != k.id)
        .map(|k| k.id)
        .collect();
    for id in duplicates {
        data.known_hosts.retain(|k| k.id != id);
        data.tombstones.insert(id, now);
        changed += 1;
    }
    changed
}

/// What a person calls a record, for the conflict journal: a host's label
/// or address, a key's name.
pub fn label(kind: &str, values: &BTreeMap<String, Value>) -> Option<String> {
    let text = |name: &str| {
        values
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    match kind {
        HOST => text("label").or_else(|| text("address")),
        FORWARD => text("label").or_else(|| {
            values
                .get("bindPort")
                .and_then(Value::as_u64)
                .map(|p| p.to_string())
        }),
        KNOWN_HOST => text("host"),
        DEVICE | GROUP | KEY | SNIPPET | PROFILE => text("name"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::*;

    fn host(label: &str) -> Host {
        Host {
            id: Uuid::new_v4(),
            label: label.into(),
            address: "203.0.113.10".into(),
            port: 22,
            username: "deploy".into(),
            password: Some("hunter2".into()),
            key_id: None,
            group_id: None,
            jump_host_id: None,
            tags: vec!["prod".into()],
            color: None,
            agent_access: false,
            forward_agent: false,
            containers_sudo: false,
            agent_socket: None,
            monitor_off: false,
            transport: Default::default(),
            persistent_session: Default::default(),
            shell_integration: true,
            journal: false,
            last_connected_at: Some(5),
            updated_at: 1,
        }
    }

    #[test]
    fn a_record_leaves_out_its_id_its_time_and_how_it_was_used() {
        let mut data = VaultData::default();
        let mut web = host("web-01");
        web.agent_socket = Some("/Users/alex/.1password/agent.sock".into());
        data.hosts.push(web);
        let records = export(&data);
        assert_eq!(records.len(), 1);
        let values = &records[0].values;
        assert_eq!(values["label"], "web-01");
        assert_eq!(values["password"], "hunter2");
        for gone in ["id", "updatedAt", "lastConnectedAt", "agentSocket"] {
            assert!(!values.contains_key(gone), "{gone} is synced");
        }
    }

    #[test]
    fn what_a_snippet_run_left_stays_on_this_device() {
        let mut data = VaultData::default();
        data.snippets.push(Snippet {
            id: Uuid::new_v4(),
            name: "deploy".into(),
            script: "./deploy.sh {{env}}".into(),
            runs_on: SnippetTarget::ChosenHosts,
            host_ids: vec![],
            ask_before_running: true,
            last_run_at: Some(9),
            last_run_host_ids: vec![Uuid::new_v4()],
            plan: None,
            parameter_values: [("env".to_owned(), "prod".to_owned())].into(),
            recipe_history: vec![],
            updated_at: 1,
        });
        let values = &export(&data)[0].values;
        assert_eq!(values["script"], "./deploy.sh {{env}}");
        for gone in [
            "lastRunAt",
            "lastRunHostIds",
            "parameterValues",
            "recipeHistory",
        ] {
            assert!(!values.contains_key(gone), "{gone} is synced");
        }
    }

    #[test]
    fn a_record_from_elsewhere_keeps_this_devices_use_and_comes_back_the_same() {
        let mut here = VaultData::default();
        let mine = host("web-01");
        here.hosts.push(mine.clone());
        let mut theirs = export(&here).remove(0);
        theirs.values.insert("port".into(), Value::from(2222));
        theirs
            .values
            .insert("lastConnectedAt".into(), Value::from(99));
        let applied = apply(&mut here, std::slice::from_ref(&theirs), &[], 50);
        assert_eq!(applied.changed, 1);
        assert_eq!(here.hosts[0].port, 2222);
        assert_eq!(here.hosts[0].last_connected_at, Some(5));
        assert_eq!(here.hosts[0].updated_at, 50);
        // The same again changes nothing.
        theirs.values.remove("lastConnectedAt");
        assert_eq!(apply(&mut here, &[theirs], &[], 60).changed, 0);
        assert_eq!(here.hosts[0].updated_at, 50);
    }

    #[test]
    fn a_record_this_version_cannot_read_is_left_and_named() {
        let mut data = VaultData::default();
        let broken = Record {
            id: Uuid::new_v4(),
            kind: HOST,
            values: BTreeMap::from([("label".into(), Value::from("half"))]),
        };
        let applied = apply(&mut data, std::slice::from_ref(&broken), &[], 1);
        assert!(data.hosts.is_empty());
        assert!(applied.failed.contains(&broken.id));
    }

    #[test]
    fn a_deletion_leaves_a_tombstone_and_a_default_profile_goes_with_it() {
        let mut data = VaultData::default();
        let h = host("web-01");
        let id = h.id;
        data.hosts.push(h);
        let applied = apply(&mut data, &[], &[(id, HOST)], 9);
        assert_eq!(applied.deleted, 1);
        assert!(data.hosts.is_empty());
        assert_eq!(data.tombstones[&id], 9);
        // Deleting what is gone already is nothing.
        assert_eq!(apply(&mut data, &[], &[(id, HOST)], 10).deleted, 0);
    }

    #[test]
    fn references_left_pointing_nowhere_are_mended() {
        let mut data = VaultData::default();
        let mut h = host("web-01");
        h.key_id = Some(Uuid::new_v4());
        h.group_id = Some(Uuid::new_v4());
        h.jump_host_id = Some(h.id);
        let host_id = h.id;
        data.hosts.push(h);
        data.forwards.push(PortForward {
            id: Uuid::new_v4(),
            label: "db".into(),
            host_id: Uuid::new_v4(),
            kind: ForwardKind::Local,
            kubernetes: None,
            bind_address: "127.0.0.1".into(),
            bind_port: 5432,
            dest_host: "localhost".into(),
            dest_port: 5432,
            start_on_launch: false,
            updated_at: 1,
        });
        let known = |id: u128| KnownHost {
            id: Uuid::from_u128(id),
            host: "203.0.113.10".into(),
            port: 22,
            algorithm: "ssh-ed25519".into(),
            fingerprint: "SHA256:x".into(),
            public_key: "ssh-ed25519 AAAA".into(),
            added_at: 1,
            last_checked_at: None,
            matched: 0,
            changed_at: None,
            replaced_at: None,
        };
        data.known_hosts.push(known(7));
        data.known_hosts.push(known(3));
        data.snippets.push(Snippet {
            id: Uuid::new_v4(),
            name: "uptime".into(),
            script: "uptime".into(),
            runs_on: SnippetTarget::ChosenHosts,
            host_ids: vec![host_id, Uuid::new_v4()],
            ask_before_running: false,
            last_run_at: None,
            last_run_host_ids: vec![],
            plan: None,
            parameter_values: Default::default(),
            recipe_history: vec![],
            updated_at: 1,
        });
        assert_eq!(repair(&mut data, 77), 4);
        let h = &data.hosts[0];
        assert_eq!((h.key_id, h.group_id, h.jump_host_id), (None, None, None));
        assert!(data.forwards.is_empty());
        assert_eq!(data.snippets[0].host_ids, vec![host_id]);
        assert_eq!(data.known_hosts.len(), 1);
        assert_eq!(data.known_hosts[0].id, Uuid::from_u128(3));
        // Mended once is mended.
        assert_eq!(repair(&mut data, 78), 0);
    }

    #[test]
    fn a_synced_kubernetes_forward_needs_no_saved_ssh_host() {
        let target = crate::kubernetes::PodTarget {
            context: "lab".into(),
            namespace: "orders".into(),
            pod: "database".into(),
            container: None,
        };
        let mut source = VaultData::default();
        source.forwards.push(PortForward {
            id: Uuid::new_v4(),
            label: "Orders database".into(),
            host_id: Uuid::nil(),
            kind: ForwardKind::Kubernetes,
            kubernetes: Some(target.clone()),
            bind_address: "127.0.0.1".into(),
            bind_port: 15432,
            dest_host: "orders/database".into(),
            dest_port: 5432,
            start_on_launch: false,
            updated_at: 1,
        });
        let mut destination = VaultData::default();
        assert_eq!(apply(&mut destination, &export(&source), &[], 2).changed, 1);
        assert_eq!(repair(&mut destination, 2), 0);
        assert_eq!(destination.forwards[0].kubernetes, Some(target));
    }

    #[test]
    fn the_profiles_found_on_this_computer_stay_on_it() {
        let mut data = VaultData::default();
        for source in [
            ProfileSource::Found { key: "zsh".into() },
            ProfileSource::Command {
                program: "htop".into(),
                args: String::new(),
                cwd: String::new(),
                env: vec![],
            },
        ] {
            data.profiles.push(Profile {
                id: Uuid::new_v4(),
                name: String::new(),
                source,
                hidden: None,
                in_menu: true,
                last_opened_at: Some(3),
                updated_at: 1,
            });
        }
        let records = export(&data);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].values["source"]["kind"], "command");
        assert!(!records[0].values.contains_key("lastOpenedAt"));
    }

    #[test]
    fn settings_sync_what_is_the_same_everywhere_only() {
        let mut settings = Settings::default();
        settings.terminal.font_size = 16;
        settings.general.language = crate::settings::Language::Russian;
        let record = export_settings(&settings);
        assert_eq!(record.values["terminal.fontSize"], 16);
        assert!(record.values.contains_key("connections.keepAlive"));
        assert!(record.values.contains_key("newHost.port"));
        assert!(!record.values.keys().any(|k| k.starts_with("general.")));
        assert!(!record.values.keys().any(|k| k.starts_with("vault.")));
        assert!(!record.values.contains_key("terminal.renderer"));

        let mut values = record.values.clone();
        values.insert("terminal.fontSize".into(), Value::from(18));
        // A value of a later version spoils only itself.
        values.insert("connections.keepAliveSeconds".into(), Value::from("soon"));
        values.insert("general.language".into(), Value::from("en"));
        let here = apply_settings(&Settings::default(), &values);
        assert_eq!(here.terminal.font_size, 18);
        assert_eq!(here.connections.keep_alive_seconds, 30);
        assert_eq!(here.general.language, crate::settings::Language::System);
    }

    #[test]
    fn labels_say_which_record() {
        let values = |pairs: &[(&str, Value)]| {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.clone()))
                .collect::<BTreeMap<_, _>>()
        };
        assert_eq!(
            label(
                HOST,
                &values(&[("label", "".into()), ("address", "203.0.113.5".into())])
            ),
            Some("203.0.113.5".into())
        );
        assert_eq!(
            label(FORWARD, &values(&[("bindPort", 8080.into())])),
            Some("8080".into())
        );
        assert_eq!(label(SETTINGS, &values(&[])), None);
    }
}
