//! Read a local SSH client's data without opening sessions or modifying its files.

mod formats;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};
use crate::model::{ForwardKind, HostView, PortForward, Snippet};
use crate::vault::Vault;

const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_ROWS: usize = 5_000;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Termius,
    Putty,
    MobaXterm,
    SecureCrt,
    RoyalTsx,
    #[serde(rename = "iTerm2")]
    ITerm2,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub source: Source,
    pub path: Option<PathBuf>,
}

#[derive(Default, Serialize)]
pub(crate) struct Batch {
    pub hosts: Vec<Session>,
    pub snippets: Vec<Macro>,
    pub skipped: usize,
}

#[derive(Default, Serialize)]
pub(crate) struct Session {
    pub name: String,
    pub address: String,
    pub user: String,
    pub port: u16,
    pub group: String,
    pub reference: String,
    pub jump: String,
    pub key: Option<KeySource>,
    pub forwards: Vec<Forward>,
    pub tags: Vec<String>,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub(crate) enum KeySource {
    File(String),
    Inline(String),
}

#[derive(Serialize)]
pub(crate) struct Macro {
    pub name: String,
    pub script: String,
}

#[derive(Serialize)]
pub(crate) struct Forward {
    pub kind: ForwardKind,
    pub bind: String,
    pub port: u16,
    pub target: String,
    pub target_port: u16,
}

type Endpoint = (String, u16, String);

pub(crate) fn endpoint(address: &str, port: u16, user: &str) -> Endpoint {
    (address.to_ascii_lowercase(), port, user.to_string())
}

impl Session {
    pub fn endpoint(&self) -> Endpoint {
        endpoint(&self.address, self.port, &self.user)
    }

    fn accepts(&self) -> bool {
        !self.address.is_empty()
            && !self.address.starts_with('-')
            && !self
                .address
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
            && !self.user.chars().any(char::is_control)
            && self.port > 0
    }

    pub fn reference(&self) -> &str {
        if self.reference.is_empty() {
            &self.name
        } else {
            &self.reference
        }
    }
}

impl Forward {
    pub fn matches(&self, saved: &PortForward) -> bool {
        self.kind == saved.kind
            && self.bind == saved.bind_address
            && self.port == saved.bind_port
            && self.target.eq_ignore_ascii_case(&saved.dest_host)
            && self.target_port == saved.dest_port
    }
}

impl Macro {
    pub fn matches(&self, saved: &Snippet) -> bool {
        self.script.trim() == saved.script.trim()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub revision: String,
    hosts: Vec<Row>,
    snippets: Vec<SnippetRow>,
    skipped: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    name: String,
    address: String,
    user: String,
    port: u16,
    group: String,
    jump: String,
    jump_index: Option<usize>,
    key: Option<String>,
    forwards: usize,
    duplicate: bool,
}

#[derive(Serialize)]
struct SnippetRow {
    name: String,
    duplicate: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub(crate) revision: String,
    pub(crate) hosts: Vec<usize>,
    pub(crate) snippets: Vec<usize>,
    pub(crate) copy_keys: bool,
    pub(crate) passphrases: BTreeMap<usize, String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub imported: usize,
    pub keys: usize,
    pub snippets: usize,
    pub forwards: usize,
    pub skipped: usize,
}

pub fn preview(vault: &Vault, location: &Location, user: &str, home: &Path) -> Result<Preview> {
    vault.ensure_unlocked()?;
    let batch = load(location, user, home)?;
    let saved = vault.snapshot();
    let mut existing: HashSet<_> = saved.hosts.iter().map(view_endpoint).collect();
    let mut scripts: HashSet<_> = saved.snippets.iter().map(|s| s.script.trim()).collect();
    let first = first_host_rows(&batch.hosts);
    let mut references: HashMap<&str, Option<&Session>> = HashMap::new();
    for host in &batch.hosts {
        references
            .entry(host.reference())
            .and_modify(|previous| {
                if previous.is_some_and(|earlier| earlier.endpoint() != host.endpoint()) {
                    *previous = None;
                }
            })
            .or_insert(Some(host));
    }
    let saved_endpoints = existing.clone();
    let hosts = batch
        .hosts
        .iter()
        .map(|host| Row {
            name: host.name.clone(),
            address: host.address.clone(),
            user: host.user.clone(),
            port: host.port,
            group: host.group.clone(),
            jump: references
                .get(host.jump.as_str())
                .copied()
                .flatten()
                .map_or_else(|| host.jump.clone(), |jump| jump.name.clone()),
            jump_index: references
                .get(host.jump.as_str())
                .copied()
                .flatten()
                .map(Session::endpoint)
                .filter(|endpoint| !saved_endpoints.contains(endpoint))
                .and_then(|endpoint| first.get(&endpoint).copied()),
            key: host.key.as_ref().map(|key| key.label(host)),
            forwards: host.forwards.len(),
            duplicate: !existing.insert(host.endpoint()),
        })
        .collect();
    let snippets = batch
        .snippets
        .iter()
        .map(|s| SnippetRow {
            name: s.name.clone(),
            duplicate: !scripts.insert(s.script.trim()),
        })
        .collect();
    Ok(Preview {
        revision: revision(&batch)?,
        hosts,
        snippets,
        skipped: batch.skipped,
    })
}

fn first_host_rows(hosts: &[Session]) -> HashMap<Endpoint, usize> {
    let mut first = HashMap::new();
    for (index, host) in hosts.iter().enumerate() {
        first.entry(host.endpoint()).or_insert(index);
    }
    first
}

impl Batch {
    /// Equal inline keys and references to the same resolved file share the
    /// first row's ID. This ID can be passed over IPC without exposing keys.
    pub(crate) fn key_rows(&self) -> BTreeMap<&KeySource, usize> {
        let mut keys = BTreeMap::new();
        for (index, host) in self.hosts.iter().enumerate() {
            if let Some(key) = &host.key {
                keys.entry(key).or_insert(index);
            }
        }
        keys
    }
}

pub(crate) fn view_endpoint(host: &HostView) -> Endpoint {
    endpoint(&host.address, host.port, &host.username)
}

pub fn apply(
    vault: &Vault,
    location: &Location,
    user: &str,
    home: &Path,
    choice: Choice,
) -> Result<Report> {
    let batch = load(location, user, home)?;
    if revision(&batch)? != choice.revision {
        return Err(Error::coded(
            "clientImportChanged",
            "the import source changed",
            [],
        ));
    }
    vault.apply_client_import(batch, choice)
}

fn revision(batch: &Batch) -> Result<String> {
    Ok(data_encoding::HEXLOWER.encode(&Sha256::digest(serde_json::to_vec(batch)?)))
}

fn load(location: &Location, user: &str, home: &Path) -> Result<Batch> {
    let mut batch = formats::read(location)?;
    if batch.hosts.len() + batch.snippets.len() > MAX_ROWS {
        return Err(too_large());
    }
    batch.hosts.retain_mut(|host| {
        host.address = host
            .address
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_string();
        host.user = host.user.trim().to_string();
        if host.user.is_empty() {
            host.user = user.to_string();
        }
        if host.name.trim().is_empty() {
            host.name = host.address.clone();
        }
        let accepted = host.accepts();
        batch.skipped += usize::from(!accepted);
        accepted
    });
    let source = location.path.as_deref();
    let base = source.map(|path| {
        if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        }
    });
    let mut paths = HashMap::new();
    for host in &mut batch.hosts {
        if let Some(KeySource::File(path)) = &mut host.key {
            *path = paths
                .entry(path.clone())
                .or_insert_with(|| resolve_key_path(path, base, home))
                .clone();
        }
    }
    batch.snippets.retain(|s| !s.script.trim().is_empty());
    Ok(batch)
}

pub(crate) fn invalid() -> Error {
    Error::coded(
        "clientImportFormat",
        "the file does not match the selected source",
        [],
    )
}

fn too_large() -> Error {
    Error::coded(
        "clientImportLimit",
        "the import exceeds the size or entry limit",
        [],
    )
}

fn read_file(path: &Path, max: usize) -> Result<Vec<u8>> {
    if !fs::metadata(path)?.is_file() {
        return Err(invalid());
    }
    read_limited(File::open(path)?, max)
}

fn read_limited(reader: impl Read, max: usize) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    reader.take(max as u64 + 1).read_to_end(&mut out)?;
    if out.len() > max {
        return Err(too_large());
    }
    Ok(out)
}

impl KeySource {
    pub fn label(&self, host: &Session) -> String {
        match self {
            Self::File(path) => path.clone(),
            Self::Inline(_) => host.name.clone(),
        }
    }

    pub fn read(&self) -> Result<String> {
        match self {
            Self::Inline(text) => Ok(text.clone()),
            Self::File(path) => {
                let path = Path::new(path);
                if !local_key_path(path) {
                    return Err(invalid());
                }
                let bytes = read_file(path, 256 * 1024)?;
                String::from_utf8(bytes).map_err(|_| invalid())
            }
        }
    }
}

fn resolve_key_path(raw: &str, base: Option<&Path>, home: &Path) -> String {
    let path = if let Some(subpath) = raw.strip_prefix("~/") {
        home.join(subpath)
    } else if Path::new(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        base.unwrap_or(home).join(raw)
    };
    if local_key_path(&path)
        && let Ok(resolved) = fs::canonicalize(&path)
    {
        return resolved.to_string_lossy().into_owned();
    }
    if let Some(base) = base
        && let Some(name) = raw
            .rsplit(['/', '\\'])
            .next()
            .filter(|name| !name.is_empty())
    {
        let fallback = base.join(name);
        if local_key_path(&fallback)
            && fallback.is_file()
            && let Ok(resolved) = fs::canonicalize(fallback)
        {
            return resolved.to_string_lossy().into_owned();
        }
    }
    path.to_string_lossy().into_owned()
}

// A path in an export must not trigger an SMB request just by appearing in
// the preview. The user can put the local copy beside the export instead.
#[cfg(windows)]
fn local_key_path(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    match path.components().next() {
        Some(Component::Prefix(prefix)) => {
            matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        }
        _ => true,
    }
}

#[cfg(not(windows))]
fn local_key_path(_: &Path) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::keystore::MemoryKeyStore;

    fn fixture(filename: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/client_import")
            .join(filename)
    }

    #[test]
    fn reads_ssh_profiles_from_each_source() {
        for (source, filename, group, key, forwards, snippets, jump) in [
            (Source::Termius, "termius.csv", "Prod/DB", true, 0, 0, false),
            (Source::Termius, "termius.json", "Prod/DB", true, 1, 1, true),
            (Source::Putty, "putty.reg", "", true, 3, 1, false),
            (
                Source::MobaXterm,
                "MobaXterm.ini",
                "Prod/DB",
                true,
                0,
                1,
                true,
            ),
            (
                Source::SecureCrt,
                "securecrt.xml",
                "Prod",
                true,
                0,
                0,
                false,
            ),
            (Source::SecureCrt, "Sessions", "Prod", true, 0, 0, false),
            (
                Source::SecureCrt,
                "Sessions/Prod/Database.ini",
                "",
                true,
                0,
                0,
                false,
            ),
            (Source::RoyalTsx, "royal.rtsz", "Prod", false, 0, 1, false),
            (Source::RoyalTsx, "royal.rjson", "Prod", false, 0, 1, false),
            (Source::RoyalTsx, "royal.rtsx", "Prod", false, 0, 0, false),
            (Source::ITerm2, "iterm.json", "Prod", true, 2, 1, true),
            (Source::ITerm2, "iterm.plist", "", false, 0, 0, false),
        ] {
            let location = Location {
                source,
                path: Some(fixture(filename)),
            };
            let batch = load(&location, "local", &fixture(""))
                .unwrap_or_else(|e| panic!("{filename}: {e}"));
            let host = batch
                .hosts
                .iter()
                .find(|h| h.address == "db.example.test")
                .unwrap_or_else(|| panic!("{filename}: missing SSH host"));
            assert_eq!(host.port, 2200, "{filename}");
            assert_eq!(host.user, "deploy", "{filename}");
            assert_eq!(host.group, group, "{filename}");
            assert_eq!(host.key.is_some(), key, "{filename}");
            assert_eq!(host.forwards.len(), forwards, "{filename}");
            assert_eq!(batch.snippets.len(), snippets, "{filename}");
            assert_eq!(!host.jump.is_empty(), jump, "{filename}");
        }
    }

    #[test]
    fn previews_the_resolved_export_key_and_shares_its_row_id() {
        let home = fixture("");
        let batch = load(
            &Location {
                source: Source::Termius,
                path: Some(fixture("key-paths.json")),
            },
            "local",
            &home,
        )
        .unwrap();
        let paths: Vec<_> = batch
            .hosts
            .iter()
            .map(|host| host.key.as_ref().unwrap().label(host))
            .collect();
        let resolved = fs::canonicalize(fixture("fixture.ppk")).unwrap();
        assert_eq!(
            paths,
            [resolved.to_string_lossy(), resolved.to_string_lossy()]
        );
        assert_eq!(batch.key_rows().len(), 1);
    }

    #[test]
    fn validates_selection_and_imports_once() {
        let dir = std::env::temp_dir().join(format!("elti-client-import-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let vault = Vault::open(&dir, &MemoryKeyStore::default()).unwrap();
        let path = dir.join("source.json");
        let bytes = fs::read(fixture("iterm.json")).unwrap();
        fs::write(&path, &bytes).unwrap();
        let location = Location {
            source: Source::ITerm2,
            path: Some(path.clone()),
        };
        let found = preview(&vault, &location, "local", &dir).unwrap();
        assert_eq!(found.hosts[1].jump, "edge.example.test");
        assert_eq!(found.hosts[1].jump_index, Some(0));
        let choice = |hosts| Choice {
            revision: found.revision.clone(),
            hosts,
            snippets: vec![0],
            copy_keys: false,
            passphrases: BTreeMap::new(),
        };
        assert_eq!(
            apply(&vault, &location, "local", &dir, choice(vec![1]))
                .unwrap_err()
                .describe()
                .code,
            "clientImportJump"
        );
        assert!(vault.snapshot().hosts.is_empty());
        fs::write(&path, b"[]").unwrap();
        assert_eq!(
            apply(&vault, &location, "local", &dir, choice(vec![0, 1]))
                .unwrap_err()
                .describe()
                .code,
            "clientImportChanged"
        );
        fs::write(&path, &bytes).unwrap();
        let report = apply(&vault, &location, "local", &dir, choice(vec![0, 1])).unwrap();
        assert_eq!(
            (report.imported, report.forwards, report.snippets),
            (2, 2, 1)
        );
        let snapshot = vault.snapshot();
        assert_eq!(snapshot.hosts[1].jump_host_id, Some(snapshot.hosts[0].id));
        assert!(snapshot.snippets[0].ask_before_running);
        assert!(snapshot.forwards.iter().all(|f| !f.start_on_launch));
        assert!(
            preview(&vault, &location, "local", &dir)
                .unwrap()
                .hosts
                .iter()
                .all(|host| host.duplicate)
        );
        assert_eq!(
            apply(&vault, &location, "local", &dir, choice(vec![0, 1]))
                .unwrap()
                .imported,
            0
        );
        assert_eq!(vault.snapshot().forwards.len(), 2);
        assert_eq!(fs::read(path).unwrap(), bytes);
        fs::remove_dir_all(dir).unwrap();
    }
}
