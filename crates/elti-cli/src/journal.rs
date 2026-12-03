//! A record of what was done to hosts through this binary, so the user can
//! see afterwards what an agent ran and where.
//!
//! One JSON object per line, appended to a file next to the vault and
//! readable by the owner only. Commands and paths are recorded; the contents
//! of files never are.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

const FILE: &str = "agent-log.jsonl";

/// Which front end an entry came through.
#[derive(Debug, Clone, Copy)]
pub enum Via {
    Cli,
    Mcp,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Entry {
    /// UTC, RFC 3339.
    pub at: String,
    /// `cli` or `mcp`.
    pub via: String,
    pub tool: String,
    /// The host as the caller named it.
    pub host: String,
    /// The command, the path, or the name of the port forwarding rule.
    pub detail: String,
    pub outcome: String,
    pub ms: u64,
}

pub struct Journal {
    path: PathBuf,
    via: Via,
    /// Keeps the lines of concurrent calls from interleaving.
    writing: Mutex<()>,
}

impl Journal {
    pub fn new(data_dir: &Path, via: Via) -> Self {
        Self {
            path: data_dir.join(FILE),
            via,
            writing: Mutex::new(()),
        }
    }

    pub fn path(data_dir: &Path) -> PathBuf {
        data_dir.join(FILE)
    }

    /// Appends an entry. A journal that cannot be written is reported on
    /// standard error but does not undo what was already done on the host.
    pub fn record(&self, tool: &str, host: &str, detail: &str, outcome: &str, took: Duration) {
        let entry = Entry {
            at: humantime::format_rfc3339_seconds(SystemTime::now()).to_string(),
            via: match self.via {
                Via::Cli => "cli".into(),
                Via::Mcp => "mcp".into(),
            },
            tool: tool.into(),
            host: host.into(),
            detail: detail.into(),
            outcome: outcome.into(),
            ms: took.as_millis() as u64,
        };
        if let Err(e) = self.append(&entry) {
            log::warn!("could not write {}: {e}", self.path.display());
        }
    }

    fn append(&self, entry: &Entry) -> std::io::Result<()> {
        let mut line = serde_json::to_vec(entry)?;
        line.push(b'\n');

        let mut options = std::fs::OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let _guard = self.writing.lock().unwrap_or_else(|e| e.into_inner());
        // One write per line: appends from several processes stay whole.
        options.open(&self.path)?.write_all(&line)
    }
}

/// The last `count` entries, oldest first. Lines that are not entries (a
/// half-written last line after a crash) are skipped.
pub fn tail(data_dir: &Path, count: usize) -> std::io::Result<Vec<Entry>> {
    let text = match std::fs::read_to_string(Journal::path(data_dir)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut entries: Vec<Entry> = text
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str(line).ok())
        .take(count)
        .collect();
    entries.reverse();
    Ok(entries)
}
