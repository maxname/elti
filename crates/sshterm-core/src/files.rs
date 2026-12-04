//! Directory listings, shared by the local and the remote side of the file
//! manager so that the UI can treat both panes alike.

use std::collections::HashMap;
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
    /// Makes a file whose name has letters with case and an accented letter,
    /// looks it up written the other ways, and removes it: for a folder whose
    /// own names cannot show the rules. `None` if it cannot be done.
    fn write_probe(&self) -> Option<NameRules>;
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

    fn write_probe(&self) -> Option<NameRules> {
        let name = probe_name();
        let path = self.dir.join(&name);
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .ok()?;
        let rules = rules_of_probe(&name, |other| self.finds(other));
        if let Err(e) = std::fs::remove_file(&path) {
            log::warn!("cannot remove {}: {e}", path.display());
        }
        Some(rules)
    }
}

/// How the names of probe files start.
const PROBE_PREFIX: &str = ".elti-names-";

/// A name no one else uses, with letters that have case and an "é" in NFC.
fn probe_name() -> String {
    format!("{PROBE_PREFIX}{}-\u{e9}", uuid::Uuid::new_v4().simple())
}

/// The rules a folder shows for a name of its own: whether the name found in
/// its other case, and in its other normal form.
fn rules_of_probe(name: &str, finds: impl Fn(&str) -> bool) -> NameRules {
    NameRules {
        ignores_case: other_case(name).is_some_and(|other| finds(&other)),
        ignores_normalization: other_form(name).is_some_and(|other| finds(&other)),
    }
}

/// How many names of a folder are looked up for each rule, at most.
const PROBES: usize = 5;

/// Works out how `folder` compares names from what is in it: a name it
/// holds is looked up written another way (other case, other normal form),
/// and if that finds something it does not list, the folder took the two
/// as one. Nothing is written. A lookup that finds something proves the
/// rule; one that does not may only have hit a name the disk folds its own
/// way, so a few names are tried. A rule that nothing in the folder can
/// show is left off: no name there could clash by it.
pub(crate) fn detect_rules(folder: &impl Names) -> NameRules {
    let (case, form) = evidence(folder);
    NameRules {
        ignores_case: case.unwrap_or(false),
        ignores_normalization: form.unwrap_or(false),
    }
}

/// What the names of `folder` show of each rule (case, normal form):
/// `None` for a rule none of them can show.
fn evidence(folder: &impl Names) -> (Option<bool>, Option<bool>) {
    let names = folder.names();
    let listed = |name: &str| names.iter().any(|n| n == name);
    let shows = |variant: fn(&str) -> Option<String>| {
        let probes: Vec<String> = names
            .iter()
            .filter_map(|name| variant(name))
            .filter(|other| !listed(other))
            .take(PROBES)
            .collect();
        (!probes.is_empty()).then(|| probes.iter().any(|other| folder.finds(other)))
    };
    (shows(other_case), shows(other_form))
}

/// The rules of `folder`, settled even where its names cannot show them:
/// then a file of its own is made there and looked up for a moment. That
/// is needed when what comes in could clash with itself (README and Readme
/// in one download) and the folder is empty, say. A rule that still cannot
/// be found out is left off.
pub(crate) fn settle_rules(folder: &impl Names) -> NameRules {
    let (case, form) = evidence(folder);
    let probed = if case.is_some() && form.is_some() {
        None
    } else {
        folder.write_probe()
    };
    NameRules {
        ignores_case: case.or(probed.map(|p| p.ignores_case)).unwrap_or(false),
        ignores_normalization: form
            .or(probed.map(|p| p.ignores_normalization))
            .unwrap_or(false),
    }
}

/// The rules the local folder `dir` compares names by, settled with a
/// moment's file of its own where its names cannot show them.
pub fn local_rules(dir: &Path) -> Result<NameRules> {
    let mut names: Vec<String> = std::fs::read_dir(dir)?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    // A probe left by a run that stopped half way is cleared, and not taken
    // as one of the folder's own names.
    names.retain(|name| {
        if !name.starts_with(PROBE_PREFIX) {
            return true;
        }
        if let Err(e) = std::fs::remove_file(dir.join(name)) {
            log::debug!("cannot remove an old probe {name}: {e}");
        }
        false
    });
    Ok(settle_rules(&LocalFolder { dir, names }))
}

/// A key two names share whenever any disk could take them as one: NFC and
/// lower case. Never too few clashes, perhaps too many: for a first look.
pub fn fold_fully(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

/// The name with its case turned: upper case, or lower if it is all upper.
/// `None` when it has no letters with case, or when turning it changes
/// more than case ("straße" → "STRASSE", "ﬁ" → "FI", "İ" → "i̇"): disks that
/// fold case do not take such pairs as one, so they prove nothing.
fn other_case(name: &str) -> Option<String> {
    let upper = name.to_uppercase();
    let other = if upper != name {
        upper
    } else {
        name.to_lowercase()
    };
    let same_letters = other.chars().count() == name.chars().count()
        && other.to_lowercase() == name.to_lowercase();
    (other != name && same_letters).then_some(other)
}

/// The name in the other normal form: NFD if it is in NFC, NFC otherwise.
/// `None` when both forms are the same.
fn other_form(name: &str) -> Option<String> {
    let composed: String = name.nfc().collect();
    let other: String = if composed == name {
        name.nfd().collect()
    } else {
        composed
    };
    (other != name).then_some(other)
}

/// For each of `incoming`, what in `folder` it would land on: the entry of
/// the same name, or of a name the folder takes as the same.
pub(crate) fn clashes_in<'a>(
    rules: NameRules,
    existing: &'a [FileEntry],
    incoming: &[String],
) -> Vec<Option<&'a FileEntry>> {
    let exact: HashMap<&str, &FileEntry> = existing.iter().map(|e| (e.name.as_str(), e)).collect();
    let mut folded: HashMap<String, &FileEntry> = HashMap::new();
    for entry in existing {
        folded.entry(rules.key(&entry.name)).or_insert(entry);
    }
    incoming
        .iter()
        .map(|name| {
            exact
                .get(name.as_str())
                .or_else(|| folded.get(&rules.key(name)))
                .copied()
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

        fn write_probe(&self) -> Option<NameRules> {
            // As a file system would: the probe's name is there, then gone.
            let name = probe_name();
            let with = Folding {
                names: [self.names.clone(), vec![name.clone()]].concat(),
                rules: self.rules,
            };
            Some(rules_of_probe(&name, |other| with.finds(other)))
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
    fn an_empty_folder_is_settled_with_a_file_of_its_own() {
        for case in [false, true] {
            for form in [false, true] {
                let empty = Folding::new(&[], case, form);
                assert_eq!(
                    detect_rules(&empty),
                    NameRules::default(),
                    "nothing shows before writing"
                );
                assert_eq!(
                    settle_rules(&empty),
                    NameRules {
                        ignores_case: case,
                        ignores_normalization: form,
                    },
                    "case {case}, form {form}"
                );
            }
        }
        // What the names show is not asked again: a folder that shows both is not written to.
        struct NoWrites(Folding);
        impl Names for NoWrites {
            fn names(&self) -> Vec<String> {
                self.0.names()
            }
            fn finds(&self, name: &str) -> bool {
                self.0.finds(name)
            }
            fn write_probe(&self) -> Option<NameRules> {
                panic!("wrote to a folder whose names said enough")
            }
        }
        let shown = NoWrites(Folding::new(&["Readme", CAFE_NFC], true, false));
        assert_eq!(
            settle_rules(&shown),
            NameRules {
                ignores_case: true,
                ignores_normalization: false,
            }
        );
    }

    #[test]
    fn a_folder_here_settles_its_rules_and_leaves_nothing_behind() {
        let dir = std::env::temp_dir().join(format!("elti-probe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let rules = local_rules(&dir).unwrap();
        assert_eq!(rules.ignores_case, {
            std::fs::write(dir.join("Probe"), b"").unwrap();
            let folds = dir.join("PROBE").exists();
            std::fs::remove_file(dir.join("Probe")).unwrap();
            folds
        });
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            0,
            "the probe is gone"
        );

        // One left by a run that stopped half way goes the next time.
        std::fs::write(dir.join(probe_name()), b"").unwrap();
        local_rules(&dir).unwrap();
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            0,
            "the old probe is gone"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn folding_fully_meets_every_rule() {
        assert_eq!(fold_fully("README"), fold_fully("Readme"));
        assert_eq!(fold_fully(CAFE_NFC), fold_fully(CAFE_NFD));
        assert_ne!(fold_fully("a"), fold_fully("b"));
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
    fn a_name_whose_case_turns_into_other_letters_proves_nothing() {
        assert_eq!(other_case("straße"), None);
        assert_eq!(other_case("\u{fb01}le"), None);
        assert_eq!(other_case("\u{130}"), None);
        assert_eq!(other_case("2026"), None);
        assert_eq!(other_case("Readme").as_deref(), Some("README"));
        assert_eq!(other_case("README").as_deref(), Some("readme"));
        assert_eq!(other_form("plain"), None);

        // A disk that folds case the way APFS does: "STRASSE" is not "straße" to it,
        // so a probe of that name would say no; the next name says yes.
        struct Apfs(Vec<String>);
        impl Names for Apfs {
            fn names(&self) -> Vec<String> {
                self.0.clone()
            }
            fn write_probe(&self) -> Option<NameRules> {
                None
            }
            fn finds(&self, name: &str) -> bool {
                // Simple case folding, one letter for one: no "ß" to "ss".
                let fold = |n: &str| n.chars().flat_map(char::to_lowercase).collect::<String>();
                self.0
                    .iter()
                    .any(|n| n.chars().count() == name.chars().count() && fold(n) == fold(name))
            }
        }
        let folder = Apfs(vec!["straße".into(), "\u{fb01}le".into(), "Readme".into()]);
        assert!(detect_rules(&folder).ignores_case);
    }

    #[test]
    fn several_names_are_tried_and_one_that_finds_is_enough() {
        // The first names are looked up and found wanting by a quirk; a later one shows the rule.
        struct Quirky(Vec<String>);
        impl Names for Quirky {
            fn names(&self) -> Vec<String> {
                self.0.clone()
            }
            fn finds(&self, name: &str) -> bool {
                name == "README"
            }
            fn write_probe(&self) -> Option<NameRules> {
                None
            }
        }
        let folder = Quirky(vec!["Alpha".into(), "Beta".into(), "Readme".into()]);
        assert!(detect_rules(&folder).ignores_case);
        // Past the limit nothing more is asked.
        let far = Quirky(vec![
            "A1".into(),
            "B1".into(),
            "C1".into(),
            "D1".into(),
            "E1".into(),
            "Readme".into(),
        ]);
        assert!(!detect_rules(&far).ignores_case);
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
