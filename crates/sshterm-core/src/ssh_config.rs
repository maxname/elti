//! Importing hosts from an OpenSSH client configuration (`~/.ssh/config`).
//!
//! Understands what a host list needs: `Host`, `HostName`, `User`, `Port`,
//! `IdentityFile` and `ProxyJump`, including defaults from wildcard sections.
//! `Match` blocks and `Include` are skipped.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::Result;
use crate::model::{HostInput, Id, KeyImport, SecretChange};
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
                "port" => {
                    if host.port.is_none() {
                        host.port = value.parse().ok();
                    }
                }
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
    pub notes: Vec<String>,
}

/// Adds the hosts of a config file to the vault. Identity files are imported
/// as keys when they can be read without a passphrase.
pub fn import(
    vault: &Vault,
    config: &Path,
    home: &Path,
    default_user: &str,
) -> Result<ImportReport> {
    let parsed = parse(&std::fs::read_to_string(config)?);
    let mut report = ImportReport::default();

    let snapshot = vault.snapshot();
    let mut by_label: HashMap<String, Id> = snapshot
        .hosts
        .iter()
        .map(|h| (h.label.to_lowercase(), h.id))
        .collect();
    let known_keys = snapshot.keys.len();
    let mut imported: Vec<(Id, &ConfigHost)> = Vec::new();

    for entry in &parsed {
        if by_label.contains_key(&entry.alias.to_lowercase()) {
            report.skipped += 1;
            continue;
        }
        let key_id = entry
            .identity_file
            .as_deref()
            .and_then(|file| import_identity(vault, &expand(file, home), &mut report));
        let view = vault.save_host(HostInput {
            id: None,
            label: entry.alias.clone(),
            address: entry
                .hostname
                .clone()
                .unwrap_or_else(|| entry.alias.clone()),
            port: entry.port.unwrap_or(22),
            username: entry
                .user
                .clone()
                .unwrap_or_else(|| default_user.to_string()),
            password: SecretChange::Keep,
            key_id,
            group_id: None,
            jump_host_id: None,
            tags: Vec::new(),
            color: None,
            agent_access: false,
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
                })?;
            }
            _ => report.notes.push(format!(
                "{}: ProxyJump \"{jump}\" is not a single known host and was not set",
                entry.alias
            )),
        }
    }

    report.keys = vault.snapshot().keys.len() - known_keys;
    Ok(report)
}

fn import_identity(vault: &Vault, path: &Path, report: &mut ImportReport) -> Option<Id> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let private_key = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) => {
            report.notes.push(format!("{}: {e}", path.display()));
            return None;
        }
    };
    match vault.import_key(KeyImport {
        name,
        private_key,
        passphrase: None,
    }) {
        Ok(key) => Some(key.id),
        Err(e) => {
            report.notes.push(format!("{}: {e}", path.display()));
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
    fn jump_aliases() {
        assert_eq!(jump_alias("bastion"), Some("bastion"));
        assert_eq!(jump_alias("admin@bastion"), Some("bastion"));
        assert_eq!(jump_alias("a,b"), None);
        assert_eq!(jump_alias("bastion:2222"), None);
    }
}
