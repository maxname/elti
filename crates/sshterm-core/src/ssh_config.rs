//! Importing hosts from an OpenSSH client configuration (`~/.ssh/config`).
//!
//! Understands what a host list needs: `Host`, `HostName`, `User`, `Port`,
//! `IdentityFile` and `ProxyJump`, including defaults from wildcard sections.
//! `Match` blocks and `Include` are skipped.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{Described, Error, Result};
use crate::model::{GroupInput, HostInput, Id, KeyImport, SecretChange};
use crate::vault::Vault;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ConfigHost {
    pub alias: String,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
}

struct Section {
    patterns: Vec<String>,
    options: Vec<(String, String)>,
}

/// Returns one entry per concrete alias (patterns such as `*.example.com`
/// only contribute defaults).
pub fn parse(text: &str) -> Vec<ConfigHost> {
    let mut sections: Vec<Section> = Vec::new();
    // Options before the first `Host` line apply to every host.
    let mut current = Some(Section {
        patterns: vec!["*".into()],
        options: Vec::new(),
    });

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (keyword, value) = split_option(line);
        match keyword.to_ascii_lowercase().as_str() {
            "host" => {
                sections.extend(current.take());
                current = Some(Section {
                    patterns: value.split_whitespace().map(unquote).collect(),
                    options: Vec::new(),
                });
            }
            "match" => sections.extend(current.take()),
            keyword => {
                if let Some(section) = current.as_mut() {
                    section.options.push((keyword.to_string(), unquote(value)));
                }
            }
        }
    }
    sections.extend(current);

    let mut hosts: Vec<ConfigHost> = Vec::new();
    let aliases = sections
        .iter()
        .flat_map(|s| s.patterns.iter())
        .filter(|p| !p.contains(['*', '?', '!']));
    for alias in aliases {
        if hosts.iter().any(|h| &h.alias == alias) {
            continue;
        }
        let mut host = ConfigHost {
            alias: alias.clone(),
            ..Default::default()
        };
        // As in OpenSSH, the first value found for an option wins.
        for (keyword, value) in sections
            .iter()
            .filter(|s| section_matches(&s.patterns, alias))
            .flat_map(|s| s.options.iter())
        {
            match keyword.as_str() {
                "hostname" => set_once(&mut host.hostname, value),
                "user" => set_once(&mut host.user, value),
                "identityfile" => set_once(&mut host.identity_file, value),
                "proxyjump" if !value.eq_ignore_ascii_case("none") => {
                    set_once(&mut host.proxy_jump, value)
                }
                "port" if host.port.is_none() => host.port = value.parse().ok(),
                _ => {}
            }
        }
        hosts.push(host);
    }
    hosts
}

fn set_once(slot: &mut Option<String>, value: &str) {
    if slot.is_none() {
        *slot = Some(value.to_string());
    }
}

/// `Keyword value`, `Keyword=value` and `Keyword = value` are all allowed.
fn split_option(line: &str) -> (&str, &str) {
    let end = line
        .find(|c: char| c.is_whitespace() || c == '=')
        .unwrap_or(line.len());
    let (keyword, rest) = line.split_at(end);
    let value = rest.trim_start().strip_prefix('=').unwrap_or(rest).trim();
    (keyword, value)
}

fn unquote(value: &str) -> String {
    value.trim().trim_matches('"').to_string()
}

fn section_matches(patterns: &[String], alias: &str) -> bool {
    let mut matched = false;
    for pattern in patterns {
        match pattern.strip_prefix('!') {
            Some(negated) if glob(negated, alias) => return false,
            Some(_) => {}
            None => matched |= glob(pattern, alias),
        }
    }
    matched
}

/// Shell-style match with `*` and `?`.
fn glob(pattern: &str, text: &str) -> bool {
    fn step(pattern: &[char], text: &[char]) -> bool {
        match pattern.split_first() {
            None => text.is_empty(),
            Some(('*', rest)) => (0..=text.len()).any(|skip| step(rest, &text[skip..])),
            Some(('?', rest)) => !text.is_empty() && step(rest, &text[1..]),
            Some((c, rest)) => text.first() == Some(c) && step(rest, &text[1..]),
        }
    }
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    step(&pattern, &text)
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub imported: usize,
    /// Aliases that were left alone because a host with that label exists.
    pub skipped: usize,
    pub keys: usize,
    /// Things worth telling the user, e.g. keys that need a passphrase.
    pub notes: Vec<Described>,
}

/// Why an entry of the config file is or is not offered for import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CandidateState {
    /// A host to import; ticked to begin with.
    Ready,
    /// Most likely a Git remote rather than a server to log in to: offered,
    /// not ticked.
    GitRemote,
    /// The vault has a host by that name already; it is left alone.
    Exists,
    /// A pattern such as `*.internal`: it lends options to hosts, it is not one.
    Pattern,
}

/// One entry of the config file, as the import would take it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub alias: String,
    /// `user@address`, with `:port` when it is not 22; empty for a pattern.
    pub target: String,
    /// The `ProxyJump` value as written.
    pub jump: Option<String>,
    /// File name of the `IdentityFile`, when there is one.
    pub key_file: Option<String>,
    pub state: CandidateState,
}

/// What to take from the file.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportChoice {
    /// The aliases to import; the rest are left out.
    pub aliases: Vec<String>,
    /// Whether identity files are copied into the vault as keys. Without
    /// them the hosts sign in with the SSH agent or a password.
    pub copy_keys: bool,
    /// A group for the new hosts, by name; it is made if there is none.
    #[serde(default)]
    pub group: Option<String>,
}

/// Lists what a config file holds, and what importing it would do with
/// each entry. Nothing is written.
pub fn preview(
    vault: &Vault,
    config: &Path,
    home: &Path,
    default_user: &str,
) -> Result<Vec<ImportCandidate>> {
    let text = std::fs::read_to_string(config)?;
    let labels: HashSet<String> = vault
        .snapshot()
        .hosts
        .iter()
        .map(|h| h.label.to_lowercase())
        .collect();

    let mut candidates: Vec<ImportCandidate> = parse(&text)
        .iter()
        .map(|host| ImportCandidate {
            alias: host.alias.clone(),
            target: target_of(host, default_user),
            jump: host.proxy_jump.clone(),
            key_file: host.identity_file.as_deref().and_then(|file| {
                expand(file, home)
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
            }),
            state: if labels.contains(&host.alias.to_lowercase()) {
                CandidateState::Exists
            } else if looks_like_git_remote(host) {
                CandidateState::GitRemote
            } else {
                CandidateState::Ready
            },
        })
        .collect();
    candidates.extend(patterns(&text).into_iter().map(|alias| ImportCandidate {
        alias,
        target: String::new(),
        jump: None,
        key_file: None,
        state: CandidateState::Pattern,
    }));
    Ok(candidates)
}

/// Adds every host of a config file to the vault. Identity files are
/// imported as keys when they can be read without a passphrase.
pub fn import(
    vault: &Vault,
    config: &Path,
    home: &Path,
    default_user: &str,
) -> Result<ImportReport> {
    let aliases = parse(&std::fs::read_to_string(config)?)
        .into_iter()
        .map(|host| host.alias)
        .collect();
    let choice = ImportChoice {
        aliases,
        copy_keys: true,
        group: None,
    };
    import_chosen(vault, config, home, default_user, &choice)
}

/// Adds the hosts the user picked from a config file to the vault.
pub fn import_chosen(
    vault: &Vault,
    config: &Path,
    home: &Path,
    default_user: &str,
    choice: &ImportChoice,
) -> Result<ImportReport> {
    let parsed = parse(&std::fs::read_to_string(config)?);
    let mut report = ImportReport::default();
    let wanted: HashSet<&str> = choice.aliases.iter().map(String::as_str).collect();

    let snapshot = vault.snapshot();
    let mut by_label: HashMap<String, Id> = snapshot
        .hosts
        .iter()
        .map(|h| (h.label.to_lowercase(), h.id))
        .collect();
    let known_keys = snapshot.keys.len();
    let mut imported: Vec<(Id, &ConfigHost)> = Vec::new();
    let mut group_id: Option<Id> = None;

    for entry in parsed.iter().filter(|h| wanted.contains(h.alias.as_str())) {
        if by_label.contains_key(&entry.alias.to_lowercase()) {
            report.skipped += 1;
            continue;
        }
        // The group is made only once there is a host to put in it.
        if group_id.is_none()
            && let Some(name) = choice
                .group
                .as_deref()
                .map(str::trim)
                .filter(|n| !n.is_empty())
        {
            let existing = snapshot
                .groups
                .iter()
                .find(|g| g.name.eq_ignore_ascii_case(name))
                .map(|g| g.id);
            group_id = Some(match existing {
                Some(id) => id,
                None => {
                    vault
                        .save_group(GroupInput {
                            id: None,
                            name: name.to_string(),
                        })?
                        .id
                }
            });
        }
        let key_id = entry
            .identity_file
            .as_deref()
            .filter(|_| choice.copy_keys)
            .and_then(|file| import_identity(vault, &expand(file, home), &mut report));
        let view = vault.save_host(HostInput {
            id: None,
            label: entry.alias.clone(),
            address: address_of(entry),
            port: entry.port.unwrap_or(22),
            username: entry
                .user
                .clone()
                .unwrap_or_else(|| default_user.to_string()),
            password: SecretChange::Keep,
            key_id,
            group_id,
            jump_host_id: None,
            tags: Vec::new(),
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
            shell_integration: None,
            journal: None,
            monitor_off: None,
            transport: None,
            persistent_session: None,
        })?;
        by_label.insert(entry.alias.to_lowercase(), view.id);
        imported.push((view.id, entry));
        report.imported += 1;
    }

    // Jump hosts are linked in a second pass: they may come later in the file.
    for (id, entry) in imported {
        let Some(jump) = entry.proxy_jump.as_deref() else {
            continue;
        };
        let Some(host) = vault.host(id) else { continue };
        match jump_alias(jump).and_then(|alias| by_label.get(&alias.to_lowercase())) {
            Some(jump_id) if *jump_id != id => {
                vault.save_host(HostInput {
                    id: Some(id),
                    label: host.label,
                    address: host.address,
                    port: host.port,
                    username: host.username,
                    password: SecretChange::Keep,
                    key_id: host.key_id,
                    group_id: host.group_id,
                    jump_host_id: Some(*jump_id),
                    tags: host.tags,
                    color: host.color,
                    agent_access: host.agent_access,
                    forward_agent: None,
                    agent_socket: None,
                    containers_sudo: None,
                    shell_integration: None,
                    journal: None,
                    monitor_off: None,
                    transport: None,
                persistent_session: None,
                })?;
            }
            _ => report.notes.push(
                Error::coded(
                    "importJumpNotSet",
                    format!(
                        "{}: ProxyJump \"{jump}\" is not a single host in the vault and was not set",
                        entry.alias
                    ),
                    [("alias", entry.alias.clone()), ("jump", jump.to_string())],
                )
                .describe(),
            ),
        }
    }

    report.keys = vault.snapshot().keys.len() - known_keys;
    Ok(report)
}

/// The address a host is reached at: `HostName`, with `%h` standing for the
/// alias as OpenSSH reads it, or the alias itself.
fn address_of(host: &ConfigHost) -> String {
    match host.hostname.as_deref() {
        Some(name) => name.replace("%h", &host.alias).replace("%%", "%"),
        None => host.alias.clone(),
    }
}

fn target_of(host: &ConfigHost, default_user: &str) -> String {
    let user = host.user.as_deref().unwrap_or(default_user);
    match host.port {
        Some(port) if port != 22 => format!("{user}@{}:{port}", address_of(host)),
        _ => format!("{user}@{}", address_of(host)),
    }
}

/// A host one pushes to with Git rather than logs in to.
fn looks_like_git_remote(host: &ConfigHost) -> bool {
    const FORGES: [&str; 5] = [
        "github.com",
        "gitlab.com",
        "bitbucket.org",
        "codeberg.org",
        "ssh.dev.azure.com",
    ];
    let address = address_of(host).to_lowercase();
    host.user.as_deref() == Some("git")
        || FORGES
            .iter()
            .any(|forge| address == *forge || address.ends_with(&format!(".{forge}")))
}

/// `Host` patterns that stand for many hosts (`*.internal`), apart from the
/// catch-all `*` and negations.
fn patterns(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for line in text.lines() {
        let (keyword, value) = split_option(line.trim());
        if !keyword.eq_ignore_ascii_case("host") {
            continue;
        }
        for pattern in value.split_whitespace().map(unquote) {
            if pattern != "*"
                && !pattern.starts_with('!')
                && pattern.contains(['*', '?'])
                && !found.contains(&pattern)
            {
                found.push(pattern);
            }
        }
    }
    found
}

/// "path: reason", with the reason in its own words.
fn at_path(path: &Path, error: &Error) -> Described {
    let path = path.display().to_string();
    Error::coded(
        "atPath",
        format!("{path}: {error}"),
        [("path", path), ("reason", error.to_string())],
    )
    .because(error)
    .describe()
}

fn import_identity(vault: &Vault, path: &Path, report: &mut ImportReport) -> Option<Id> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let private_key = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) => {
            report.notes.push(at_path(path, &e.into()));
            return None;
        }
    };
    match vault.import_key(KeyImport {
        name,
        private_key,
        passphrase: None,
        save_passphrase: true,
        file: None,
    }) {
        Ok(key) => Some(key.id),
        Err(e) => {
            report.notes.push(at_path(path, &e));
            None
        }
    }
}

fn expand(file: &str, home: &Path) -> PathBuf {
    let home_text = home.to_string_lossy();
    let file = file
        .replace("%d", &home_text)
        .replace("${HOME}", &home_text)
        .replace("$HOME", &home_text);
    match file.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => PathBuf::from(file),
    }
}

/// The alias of a `ProxyJump` value if it names exactly one host by alias
/// (`bastion` or `user@bastion`). Chains and explicit ports are not mapped.
fn jump_alias(value: &str) -> Option<&str> {
    if value.contains(',') || value.contains("://") {
        return None;
    }
    let host = value.rsplit('@').next()?;
    (!host.contains(':')).then_some(host)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = r#"
# defaults for everything
User deploy

Host bastion
    HostName bastion.example.com
    Port 2222
    User admin

Host web db
    HostName=%h.internal
    ProxyJump bastion
    IdentityFile ~/.ssh/id_work

Host *.example.com !bastion
    Port 2200

Host *
    Port 22
    IdentityFile "~/.ssh/id_ed25519"
"#;

    #[test]
    fn parses_hosts_with_defaults() {
        let hosts = parse(CONFIG);
        assert_eq!(
            hosts.iter().map(|h| h.alias.as_str()).collect::<Vec<_>>(),
            ["bastion", "web", "db"]
        );

        let bastion = &hosts[0];
        assert_eq!(bastion.hostname.as_deref(), Some("bastion.example.com"));
        assert_eq!(bastion.port, Some(2222));
        // The top-level `User deploy` comes first in the file, so it wins.
        assert_eq!(bastion.user.as_deref(), Some("deploy"));
        assert_eq!(bastion.identity_file.as_deref(), Some("~/.ssh/id_ed25519"));

        let web = &hosts[1];
        assert_eq!(web.proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(web.identity_file.as_deref(), Some("~/.ssh/id_work"));
        assert_eq!(web.port, Some(22));
    }

    #[test]
    fn globs_and_negation() {
        assert!(glob("*.example.com", "a.example.com"));
        assert!(!glob("*.example.com", "example.com"));
        assert!(glob("web-?", "web-1"));
        assert!(!section_matches(
            &["*".into(), "!bastion".into()],
            "bastion"
        ));
        assert!(section_matches(&["*".into(), "!bastion".into()], "web"));
    }

    #[test]
    fn previews_and_imports_only_what_is_chosen() {
        use crate::vault::keystore::MemoryKeyStore;

        let dir = std::env::temp_dir().join(format!("sshterm-import-{}", Id::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let keystore = MemoryKeyStore::default();
        let vault = Vault::open(dir.join("vault"), &keystore).unwrap();
        // A host the vault has already.
        vault
            .save_host(HostInput {
                id: None,
                label: "db".into(),
                address: "db.internal".into(),
                port: 22,
                username: "deploy".into(),
                password: SecretChange::Keep,
                key_id: None,
                group_id: None,
                jump_host_id: None,
                tags: vec![],
                color: None,
                agent_access: false,
                forward_agent: None,
                agent_socket: None,
                containers_sudo: None,
                shell_integration: None,
                journal: None,
                monitor_off: None,
                transport: None,
                persistent_session: None,
            })
            .unwrap();
        let config = dir.join("config");
        std::fs::write(
            &config,
            "Host bastion\n  HostName 203.0.113.10\n  User ops\n\
             Host web db\n  HostName %h.internal\n  ProxyJump bastion\n  IdentityFile ~/.ssh/id_work\n\
             Host github.com\n  User git\n\
             Host *.internal !db\n  Port 2200\n",
        )
        .unwrap();

        let found = preview(&vault, &config, &dir, "me").unwrap();
        let states: Vec<(&str, CandidateState)> =
            found.iter().map(|c| (c.alias.as_str(), c.state)).collect();
        assert_eq!(
            states,
            [
                ("bastion", CandidateState::Ready),
                ("web", CandidateState::Ready),
                ("db", CandidateState::Exists),
                ("github.com", CandidateState::GitRemote),
                ("*.internal", CandidateState::Pattern),
            ]
        );
        // %h is the alias, as OpenSSH reads it. Patterns are matched against
        // the alias too, so `*.internal` lends web nothing.
        assert_eq!(found[1].target, "me@web.internal");
        assert_eq!(found[1].key_file.as_deref(), Some("id_work"));
        assert_eq!(found[1].jump.as_deref(), Some("bastion"));
        assert!(
            vault.snapshot().hosts.len() == 1,
            "a preview writes nothing"
        );

        let report = import_chosen(
            &vault,
            &config,
            &dir,
            "me",
            &ImportChoice {
                aliases: vec!["bastion".into(), "web".into(), "db".into()],
                copy_keys: false,
                group: Some("Imported".into()),
            },
        )
        .unwrap();
        assert_eq!((report.imported, report.skipped, report.keys), (2, 1, 0));

        let snapshot = vault.snapshot();
        let group = snapshot
            .groups
            .iter()
            .find(|g| g.name == "Imported")
            .unwrap();
        let web = snapshot.hosts.iter().find(|h| h.label == "web").unwrap();
        let bastion = snapshot
            .hosts
            .iter()
            .find(|h| h.label == "bastion")
            .unwrap();
        assert_eq!(web.address, "web.internal");
        assert_eq!(web.group_id, Some(group.id));
        assert_eq!(web.jump_host_id, Some(bastion.id));
        assert_eq!(web.key_id, None, "keys were not to be copied");
        assert!(!snapshot.hosts.iter().any(|h| h.label == "github.com"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn jump_aliases() {
        assert_eq!(jump_alias("bastion"), Some("bastion"));
        assert_eq!(jump_alias("admin@bastion"), Some("bastion"));
        assert_eq!(jump_alias("a,b"), None);
        assert_eq!(jump_alias("bastion:2222"), None);
    }
}
