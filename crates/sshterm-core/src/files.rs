//! Directory listings, shared by the local and the remote side of the file
//! manager so that the UI can treat both panes alike.

use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use crate::error::Result;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    Dir,
    File,
    /// A symbolic link whose target could not be resolved.
    Symlink,
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    /// For a symbolic link, the kind of what it points to.
    pub kind: FileKind,
    pub is_link: bool,
    pub size: u64,
    /// Seconds since the Unix epoch.
    pub modified: Option<i64>,
    /// Unix permission bits, where the platform has them.
    pub permissions: Option<u32>,
}

/// Directories first, then by name, ignoring case.
pub(crate) fn sort(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        (a.kind != FileKind::Dir)
            .cmp(&(b.kind != FileKind::Dir))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// Lists a directory on this machine.
pub fn list_local(dir: &Path) -> Result<Vec<FileEntry>> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let is_link = entry.file_type().map(|t| t.is_symlink()).unwrap_or(false);
        // `metadata` follows links; a dangling link has none.
        let metadata = std::fs::metadata(&path).ok();
        let kind = match &metadata {
            Some(m) if m.is_dir() => FileKind::Dir,
            Some(m) if m.is_file() => FileKind::File,
            Some(_) => FileKind::Other,
            None => FileKind::Symlink,
        };
        entries.push(FileEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: path.to_string_lossy().into_owned(),
            kind,
            is_link,
            size: metadata.as_ref().map(|m| m.len()).unwrap_or(0),
            modified: metadata
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64),
            permissions: metadata.as_ref().and_then(permissions),
        });
    }
    sort(&mut entries);
    Ok(entries)
}

#[cfg(unix)]
fn permissions(metadata: &std::fs::Metadata) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    Some(metadata.permissions().mode() & 0o7777)
}

#[cfg(not(unix))]
fn permissions(_: &std::fs::Metadata) -> Option<u32> {
    None
}

// ---- names a folder takes as the same ---------------------------------------

/// How a folder compares names: whether "README" finds "Readme" (default
/// APFS, NTFS), and whether a name written in NFD finds the same name in
/// NFC (APFS, HFS+). Found out by asking the file system, not by the OS.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameRules {
    pub ignores_case: bool,
    pub ignores_normalization: bool,
}

impl NameRules {
    /// What two names have in common when the folder takes them as one.
    pub fn key(self, name: &str) -> String {
        let name: String = if self.ignores_normalization {
            name.nfc().collect()
        } else {
            name.to_owned()
        };
        if self.ignores_case {
            name.to_lowercase()
        } else {
            name
        }
    }
}

/// A folder as far as telling names apart goes: what it lists, and whether
/// a name finds something there. The tests stand in a folder that folds
/// names, which a Linux file system does not.
pub(crate) trait Names {
    fn names(&self) -> Vec<String>;
    /// Whether looking `name` up finds something (as `lstat` does).
    fn finds(&self, name: &str) -> bool;
}

/// A folder on this machine.
struct LocalFolder<'a> {
    dir: &'a Path,
    names: Vec<String>,
}

impl Names for LocalFolder<'_> {
    fn names(&self) -> Vec<String> {
        self.names.clone()
    }

    fn finds(&self, name: &str) -> bool {
        std::fs::symlink_metadata(self.dir.join(name)).is_ok()
    }
}

/// Works out how `folder` compares names from what is in it: a name it
/// holds is looked up written another way (other case, other normal form),
/// and if that finds something it does not list, the folder took the two
/// as one. Nothing is written. A rule that nothing in the folder can show
/// is left off: no name there could clash by it.
pub(crate) fn detect_rules(folder: &impl Names) -> NameRules {
    let names = folder.names();
    let listed = |name: &str| names.iter().any(|n| n == name);
    let shows = |variant: fn(&str) -> String| {
        names
            .iter()
            .map(|name| variant(name))
            .find(|other| !listed(other))
            .is_some_and(|other| folder.finds(&other))
    };
    NameRules {
        ignores_case: shows(other_case),
        ignores_normalization: shows(other_form),
    }
}

/// The name with its case turned: upper case, or lower if it is all upper.
/// The name itself when it has no letters with case.
fn other_case(name: &str) -> String {
    let upper = name.to_uppercase();
    if upper != name {
        upper
    } else {
        name.to_lowercase()
    }
}

/// The name in the other normal form: NFD if it is in NFC, NFC otherwise.
fn other_form(name: &str) -> String {
    let composed: String = name.nfc().collect();
    if composed == name {
        name.nfd().collect()
    } else {
        composed
    }
}

/// For each of `incoming`, what in `folder` it would land on: the entry of
/// the same name, or of a name the folder takes as the same.
pub(crate) fn clashes_in<'a>(
    rules: NameRules,
    existing: &'a [FileEntry],
    incoming: &[String],
) -> Vec<Option<&'a FileEntry>> {
    incoming
        .iter()
        .map(|name| {
            existing.iter().find(|e| e.name == *name).or_else(|| {
                let key = rules.key(name);
                existing.iter().find(|e| rules.key(&e.name) == key)
            })
        })
        .collect()
}

/// What in the local folder `dir` each of `incoming` would land on, by the
/// rules that folder compares names by.
pub fn local_clashes(dir: &Path, incoming: &[String]) -> Result<Vec<Option<FileEntry>>> {
    let existing = list_local(dir)?;
    let folder = LocalFolder {
        dir,
        names: existing.iter().map(|e| e.name.clone()).collect(),
    };
    let rules = detect_rules(&folder);
    Ok(clashes_in(rules, &existing, incoming)
        .into_iter()
        .map(|found| found.cloned())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder that folds names the way APFS or NTFS does, which no file
    /// system on a Linux runner does.
    struct Folding {
        names: Vec<String>,
        rules: NameRules,
    }

    impl Folding {
        fn new(names: &[&str], ignores_case: bool, ignores_normalization: bool) -> Self {
            Self {
                names: names.iter().map(|n| n.to_string()).collect(),
                rules: NameRules {
                    ignores_case,
                    ignores_normalization,
                },
            }
        }
    }

    impl Names for Folding {
        fn names(&self) -> Vec<String> {
            self.names.clone()
        }

        fn finds(&self, name: &str) -> bool {
            let key = self.rules.key(name);
            self.names.iter().any(|n| self.rules.key(n) == key)
        }
    }

    fn entry(name: &str) -> FileEntry {
        FileEntry {
            name: name.into(),
            path: format!("/here/{name}"),
            kind: FileKind::File,
            is_link: false,
            size: 1,
            modified: None,
            permissions: None,
        }
    }

    const CAFE_NFC: &str = "Caf\u{e9}.txt";
    const CAFE_NFD: &str = "Cafe\u{301}.txt";

    #[test]
    fn finds_out_each_rule_from_what_the_folder_holds() {
        let names = ["Readme", CAFE_NFC, "notes"];
        for case in [false, true] {
            for form in [false, true] {
                let rules = detect_rules(&Folding::new(&names, case, form));
                assert_eq!(
                    rules,
                    NameRules {
                        ignores_case: case,
                        ignores_normalization: form,
                    },
                    "case {case}, form {form}"
                );
            }
        }
    }

    #[test]
    fn a_rule_nothing_in_the_folder_shows_is_left_off() {
        // No letters with case, nothing that decomposes: nothing could clash by either.
        let rules = detect_rules(&Folding::new(&["2026", "--"], true, true));
        assert_eq!(rules, NameRules::default());
        assert_eq!(
            detect_rules(&Folding::new(&[], true, true)),
            NameRules::default()
        );
    }

    #[test]
    fn two_names_listed_apart_prove_nothing_and_another_is_tried() {
        // "a" and "A" both listed: the folder tells case apart, whatever "b" says.
        let both = Folding::new(&["a", "A"], false, false);
        assert!(!detect_rules(&both).ignores_case);
        // The first name with a free variant is the one asked about.
        let folding = Folding::new(&["x", "X", "Readme"], true, false);
        assert!(detect_rules(&folding).ignores_case);
    }

    #[test]
    fn a_download_lands_on_the_name_the_folder_takes_as_the_same() {
        let existing = [entry("Readme"), entry(CAFE_NFD), entry("notes.txt")];
        let incoming = [
            "README".to_string(),
            CAFE_NFC.to_string(),
            "notes.txt".into(),
            "new".into(),
        ];
        let names = |rules| {
            clashes_in(rules, &existing, &incoming)
                .into_iter()
                .map(|e| e.map(|e| e.name.clone()))
                .collect::<Vec<_>>()
        };

        // A case-sensitive, normalisation-sensitive folder (ext4): only the same name.
        assert_eq!(
            names(NameRules::default()),
            [None, None, Some("notes.txt".into()), None]
        );
        // Default APFS: both.
        let apfs = NameRules {
            ignores_case: true,
            ignores_normalization: true,
        };
        assert_eq!(
            names(apfs),
            [
                Some("Readme".into()),
                Some(CAFE_NFD.into()),
                Some("notes.txt".into()),
                None
            ]
        );
        // NTFS folds case but keeps the forms apart.
        let ntfs = NameRules {
            ignores_case: true,
            ignores_normalization: false,
        };
        assert_eq!(names(ntfs)[..2], [Some("Readme".into()), None]);
    }

    #[test]
    fn the_same_name_wins_over_one_that_only_folds_to_it() {
        let existing = [entry("readme"), entry("README")];
        let rules = NameRules {
            ignores_case: true,
            ignores_normalization: false,
        };
        let found = clashes_in(rules, &existing, &["README".into()]);
        assert_eq!(found[0].map(|e| e.name.as_str()), Some("README"));
    }

    #[test]
    fn a_folder_here_is_asked_and_not_assumed() {
        let dir = std::env::temp_dir().join(format!("elti-names-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Readme"), b"x").unwrap();
        std::fs::write(dir.join(CAFE_NFD), b"x").unwrap();
        let folder = LocalFolder {
            dir: &dir,
            names: vec!["Readme".into(), CAFE_NFD.into()],
        };
        // Whatever this machine's file system does, the probe says the same as a lookup.
        let rules = detect_rules(&folder);
        assert_eq!(rules.ignores_case, dir.join("README").exists());
        assert_eq!(rules.ignores_normalization, dir.join(CAFE_NFC).exists());

        let found =
            local_clashes(&dir, &["README".into(), "Readme".into(), "other".into()]).unwrap();
        assert_eq!(found[0].is_some(), rules.ignores_case);
        assert_eq!(found[1].as_ref().map(|e| e.name.as_str()), Some("Readme"));
        assert!(found[2].is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
