//! The Git branch a folder on this computer is on, for the name of a local
//! terminal tab: read from the repository's `HEAD` file, never by running
//! `git`. A plain repository (`.git/`), a linked worktree or a submodule
//! (`.git` is a file saying `gitdir: …`) and a detached `HEAD` are told.
//!
//! The tab asks again at every prompt and every few seconds, so answers are
//! kept per folder: where the repository is takes a walk up the folders
//! once, and its `HEAD` is read again only when the file changed.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use serde::Serialize;

/// Where a repository's `HEAD` points.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHead {
    /// The branch (`main`, `feature/login`), or the first seven characters
    /// of the commit when `HEAD` is detached.
    pub name: String,
    /// `HEAD` names a commit rather than a branch.
    pub detached: bool,
}

/// How many characters of a commit stand for a detached `HEAD`, as `git log --oneline` shows it.
const SHORT_COMMIT: usize = 7;

/// The `HEAD` of the repository `dir` is in, if it is in one.
pub fn head_of(dir: &Path) -> Option<GitHead> {
    let head = head_file(dir)?;
    read_head(&head)
}

/// The same, remembered per folder: the walk up is made once for a folder,
/// and `HEAD` read again only when it changed since.
pub fn head_cached(dir: &Path) -> Option<GitHead> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Known>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let mut known = cache.lock().unwrap_or_else(|e| e.into_inner());
    if known.len() > 256 {
        known.clear();
    }
    let entry = known.entry(dir.to_path_buf()).or_insert_with(|| Known {
        head: head_file(dir),
        stamp: None,
        answer: None,
    });
    // A repository made, or removed, in a folder seen before.
    let Some(head) = entry.head.clone().filter(|head| head.is_file()) else {
        entry.head = head_file(dir);
        entry.stamp = None;
        entry.answer = None;
        let head = entry.head.clone()?;
        entry.stamp = stamp(&head);
        entry.answer = read_head(&head);
        return entry.answer.clone();
    };
    let now = stamp(&head);
    if now.is_none() || now != entry.stamp {
        entry.stamp = now;
        entry.answer = read_head(&head);
    }
    entry.answer.clone()
}

struct Known {
    head: Option<PathBuf>,
    /// When `HEAD` was last written, and how long it was, when it was read.
    stamp: Option<(SystemTime, u64)>,
    answer: Option<GitHead>,
}

fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// The `HEAD` file of the repository `dir` is in: `.git/HEAD` in it or a
/// folder above, or, where `.git` is a file (a worktree, a submodule), the
/// `HEAD` in the folder it names.
fn head_file(dir: &Path) -> Option<PathBuf> {
    for folder in dir.ancestors() {
        let dot_git = folder.join(".git");
        let Ok(meta) = fs::metadata(&dot_git) else {
            continue;
        };
        if meta.is_dir() {
            let head = dot_git.join("HEAD");
            return head.is_file().then_some(head);
        }
        if meta.is_file() {
            let text = fs::read_to_string(&dot_git).ok()?;
            let target = text
                .lines()
                .find_map(|line| line.strip_prefix("gitdir:"))?
                .trim();
            let target = Path::new(target);
            let git_dir = if target.is_absolute() {
                target.to_path_buf()
            } else {
                folder.join(target)
            };
            let head = git_dir.join("HEAD");
            return head.is_file().then_some(head);
        }
    }
    None
}

fn read_head(head: &Path) -> Option<GitHead> {
    let text = fs::read_to_string(head).ok()?;
    parse_head(&text)
}

/// What a `HEAD` file says: `ref: refs/heads/main`, or a commit.
pub fn parse_head(text: &str) -> Option<GitHead> {
    let text = text.trim();
    if let Some(reference) = text.strip_prefix("ref:") {
        let reference = reference.trim();
        let name = reference
            .strip_prefix("refs/heads/")
            .unwrap_or(reference)
            .to_owned();
        return (!name.is_empty()).then_some(GitHead {
            name,
            detached: false,
        });
    }
    let commit = text.lines().next()?.trim();
    (commit.len() >= SHORT_COMMIT && commit.chars().all(|c| c.is_ascii_hexdigit())).then(|| {
        GitHead {
            name: commit[..SHORT_COMMIT].to_owned(),
            detached: true,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("elti-git-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn branch(name: &str) -> Option<GitHead> {
        Some(GitHead {
            name: name.into(),
            detached: false,
        })
    }

    #[test]
    fn head_files_are_read() {
        assert_eq!(parse_head("ref: refs/heads/main\n"), branch("main"));
        assert_eq!(
            parse_head("ref: refs/heads/feature/login"),
            branch("feature/login")
        );
        assert_eq!(
            parse_head("4b825dc642cb6eb9a060e54bf8d69288fbee4904\n"),
            Some(GitHead {
                name: "4b825dc".into(),
                detached: true
            })
        );
        assert_eq!(parse_head(""), None);
        assert_eq!(parse_head("ref: "), None);
        assert_eq!(parse_head("not a head"), None);
    }

    #[test]
    fn a_plain_repository_from_a_folder_inside_it() {
        let repo = temp("plain");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let deep = repo.join("src/routes");
        fs::create_dir_all(&deep).unwrap();
        assert_eq!(head_of(&repo), branch("main"));
        assert_eq!(head_of(&deep), branch("main"));
        assert_eq!(head_of(&std::env::temp_dir().join("elti-no-such")), None);
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn a_worktree_and_a_submodule_name_their_own_head() {
        let repo = temp("worktree");
        let git = repo.join("main/.git");
        fs::create_dir_all(git.join("worktrees/hotfix")).unwrap();
        fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(
            git.join("worktrees/hotfix/HEAD"),
            "ref: refs/heads/hotfix-12\n",
        )
        .unwrap();
        // A linked worktree, with the absolute path git writes.
        let tree = repo.join("hotfix");
        fs::create_dir_all(tree.join("lib")).unwrap();
        fs::write(
            tree.join(".git"),
            format!("gitdir: {}\n", git.join("worktrees/hotfix").display()),
        )
        .unwrap();
        assert_eq!(head_of(&tree.join("lib")), branch("hotfix-12"));
        // A submodule, with the relative path git writes for those.
        fs::create_dir_all(git.join("modules/vendor")).unwrap();
        fs::write(
            git.join("modules/vendor/HEAD"),
            "0123456789abcdef0123456789abcdef01234567\n",
        )
        .unwrap();
        let module = repo.join("main/vendor");
        fs::create_dir_all(&module).unwrap();
        fs::write(module.join(".git"), "gitdir: ../.git/modules/vendor\n").unwrap();
        assert_eq!(
            head_of(&module),
            Some(GitHead {
                name: "0123456".into(),
                detached: true
            })
        );
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn the_cache_sees_a_checkout_and_a_new_repository() {
        let repo = temp("cache");
        assert_eq!(head_cached(&repo), None);
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        assert_eq!(
            head_cached(&repo),
            branch("main"),
            "a repository made since"
        );
        // A checkout rewrites HEAD; the length alone tells it here, whatever
        // the clock's resolution.
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/release-2\n").unwrap();
        assert_eq!(head_cached(&repo), branch("release-2"));
        fs::remove_dir_all(repo.join(".git")).unwrap();
        assert_eq!(head_cached(&repo), None, "a repository removed");
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn a_real_repository_made_by_git() {
        let Ok(out) = std::process::Command::new("git").arg("--version").output() else {
            return;
        };
        if !out.status.success() {
            return;
        }
        let repo = temp("real");
        let git = |args: &[&str]| {
            let status = std::process::Command::new("git")
                .args([
                    "-c",
                    "user.name=t",
                    "-c",
                    "user.email=t@t",
                    "-c",
                    "init.defaultBranch=trunk",
                ])
                .args(args)
                .current_dir(&repo)
                .output()
                .unwrap();
            assert!(status.status.success(), "git {args:?}: {status:?}");
            String::from_utf8_lossy(&status.stdout).trim().to_owned()
        };
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "one"]);
        assert_eq!(head_of(&repo), branch("trunk"));
        let side = repo.with_extension("side");
        git(&[
            "worktree",
            "add",
            "-q",
            "-b",
            "side",
            &side.display().to_string(),
        ]);
        assert_eq!(head_of(&side), branch("side"));
        let commit = git(&["rev-parse", "HEAD"]);
        git(&["checkout", "-q", "--detach"]);
        assert_eq!(
            head_of(&repo),
            Some(GitHead {
                name: commit[..7].to_owned(),
                detached: true
            })
        );
        let _ = fs::remove_dir_all(&side);
        fs::remove_dir_all(repo).unwrap();
    }
}
