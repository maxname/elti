//! asciinema v2: private, independently playable segments. A session never
//! rotates or removes files belonging to another session.
use crate::{
    error::{Error, Result},
    model::Id,
    terminal::TerminalSize,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Instant,
};
const CAP: usize = 8 * 1024 * 1024;
const KEEP: usize = 4;
fn invalid() -> Error {
    Error::coded(
        "castInvalid",
        "invalid or oversized asciinema recording",
        [],
    )
}
#[derive(Serialize, Deserialize)]
pub struct Header {
    version: u8,
    width: u16,
    height: u16,
}
#[derive(Serialize)]
pub struct Playback {
    header: Header,
    events: Vec<(f64, String, String)>,
}
fn validate(path: &Path) -> Result<()> {
    if path.extension().and_then(|s| s.to_str()) != Some("cast") {
        return Err(invalid());
    }
    Ok(())
}
pub fn read(path: &Path) -> Result<Playback> {
    parse(&contents(path)?)
}
fn contents(path: &Path) -> Result<String> {
    validate(path)?;
    if !path.metadata()?.is_file() {
        return Err(invalid());
    }
    let f = File::open(path)?;
    if !f.metadata()?.is_file() {
        return Err(invalid());
    }
    let mut text = String::new();
    f.take((CAP + 1) as u64).read_to_string(&mut text)?;
    if text.len() > CAP {
        return Err(invalid());
    }
    Ok(text)
}
fn parse(text: &str) -> Result<Playback> {
    let mut lines = text.lines();
    let header: Header =
        serde_json::from_str(lines.next().ok_or_else(invalid)?).map_err(|_| invalid())?;
    if header.version != 2
        || !(1..=1000).contains(&header.width)
        || !(1..=500).contains(&header.height)
    {
        return Err(invalid());
    }
    let mut events = Vec::new();
    let mut last = 0.;
    // A recording still being written may end in a line not yet whole.
    let whole = text.ends_with('\n');
    let mut lines = lines.peekable();
    while let Some(line) = lines.next() {
        let parsed: std::result::Result<(f64, String, String), _> = serde_json::from_str(line);
        let (at, kind, data) = match parsed {
            Ok(event) => event,
            Err(_) if !whole && lines.peek().is_none() => break,
            Err(_) => return Err(invalid()),
        };
        if !at.is_finite() || at < last || at > 31536000. || events.len() >= 200000 {
            return Err(invalid());
        }
        last = at;
        if kind == "o" || kind == "r" {
            events.push((at, kind, data));
        }
    }
    Ok(Playback { header, events })
}
pub fn export(from: &Path, to: &Path) -> Result<()> {
    validate(to)?;
    let text = contents(from)?;
    parse(&text)?;
    private_file(to)?.write_all(text.as_bytes())?;
    Ok(())
}
fn private_file(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok(options.open(path)?)
}
pub struct Writer {
    folder: PathBuf,
    prefix: String,
    seq: u64,
    paths: VecDeque<PathBuf>,
    file: File,
    size: TerminalSize,
    used: usize,
    since: Instant,
    cap: usize,
    input: bool,
    events: usize,
    partial: Vec<u8>,
}
impl Writer {
    pub fn new(folder: &Path, size: TerminalSize, input: bool) -> Result<Self> {
        if !folder.is_absolute() || !folder.is_dir() {
            return Err(Error::coded(
                "castFolder",
                "choose an existing recording folder",
                [],
            ));
        }
        let prefix = format!("elti-{}-{}", crate::model::now_ms(), Id::new_v4());
        let path = folder.join(format!("{prefix}-0001.cast"));
        let file = private_file(&path)?;
        let mut w = Self {
            folder: folder.into(),
            prefix,
            seq: 1,
            paths: VecDeque::from([path]),
            file,
            size,
            used: 0,
            since: Instant::now(),
            cap: CAP,
            input,
            events: 0,
            partial: Vec::new(),
        };
        w.header()?;
        Ok(w)
    }
    fn header(&mut self) -> Result<()> {
        let h = Header {
            version: 2,
            width: self.size.cols,
            height: self.size.rows,
        };
        let line = serde_json::to_string(&h)?;
        writeln!(self.file, "{line}")?;
        self.events = 0;
        self.used = line.len() + 1;
        self.since = Instant::now();
        Ok(())
    }
    fn event(&mut self, kind: &str, data: &str) -> Result<()> {
        let mut line = serde_json::to_string(&(self.since.elapsed().as_secs_f64(), kind, data))?;
        if self.used + line.len() + 1 > self.cap || self.events >= 200000 {
            self.seq += 1;
            let path = self
                .folder
                .join(format!("{}-{:04}.cast", self.prefix, self.seq));
            self.file = private_file(&path)?;
            self.paths.push_back(path);
            self.header()?;
            if self.paths.len() > KEEP {
                std::fs::remove_file(self.paths.pop_front().unwrap())?;
            }
            line = serde_json::to_string(&(0., kind, data))?;
        }
        // One write for the whole line: a reader never sees half of it
        // but at the very end.
        line.push('\n');
        self.file.write_all(line.as_bytes())?;
        self.events += 1;
        self.used += line.len();
        Ok(())
    }
    pub fn output(&mut self, bytes: &[u8]) -> Result<()> {
        for chunk in bytes.chunks(16384) {
            let mut data = std::mem::take(&mut self.partial);
            data.extend_from_slice(chunk);
            let end = match std::str::from_utf8(&data) {
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                _ => data.len(),
            };
            self.partial.extend_from_slice(&data[end..]);
            if end > 0 {
                self.event("o", &String::from_utf8_lossy(&data[..end]))?;
            }
        }
        Ok(())
    }
    pub fn resize(&mut self, size: TerminalSize) -> Result<()> {
        self.size = size;
        self.event("r", &format!("{}x{}", size.cols, size.rows))
    }
    /// The file being written now and how far into it, in seconds: a
    /// moment the journal can point at.
    pub fn moment(&self) -> crate::journal::CastMoment {
        crate::journal::CastMoment {
            path: self
                .paths
                .back()
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
            at: self.since.elapsed().as_secs_f64(),
        }
    }
    /// Where this recording's command journal goes: beside its files, by
    /// the same name.
    pub fn journal_path(&self) -> PathBuf {
        self.folder
            .join(format!("{}{}", self.prefix, crate::journal::SUFFIX))
    }
    pub fn wants_input(&self) -> bool {
        self.input
    }
    pub fn input(&mut self, echo: Option<bool>, bytes: &[u8]) -> Result<()> {
        if self.input && echo == Some(true) {
            self.event("i", &String::from_utf8_lossy(bytes))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip_masks_input_and_decodes_split_utf8() {
        let path = std::env::temp_dir().join(Id::new_v4().to_string());
        std::fs::create_dir(&path).unwrap();
        let mut w = Writer::new(&path, TerminalSize { cols: 80, rows: 24 }, true).unwrap();
        w.output(&[0xe2, 0x82]).unwrap();
        w.output(&[0xac]).unwrap();
        w.input(Some(false), b"password").unwrap();
        w.input(None, b"unknown").unwrap();
        w.input(Some(true), b"a").unwrap();
        w.input = false;
        w.input(Some(true), b"disabled").unwrap();
        let cast = w.paths[0].clone();
        drop(w);
        let text = std::fs::read_to_string(&cast).unwrap();
        assert!(text.contains("\"i\",\"a\""));
        for omitted in ["password", "unknown", "disabled"] {
            assert!(!text.contains(omitted));
        }
        let parsed = read(&cast).unwrap();
        assert_eq!(parsed.events.len(), 1);
        assert_eq!(parsed.events[0].2, "€");
        let copy = path.join("copy.cast");
        export(&cast, &copy).unwrap();
        assert_eq!(std::fs::read_to_string(copy).unwrap(), text);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn rotates_only_its_own_segments_with_valid_headers() {
        let path = std::env::temp_dir().join(Id::new_v4().to_string());
        std::fs::create_dir(&path).unwrap();
        let mut w = Writer::new(&path, TerminalSize { cols: 80, rows: 24 }, false).unwrap();
        w.cap = 170;
        let first = w.paths[0].clone();
        for _ in 0..12 {
            w.output(&[b'a'; 70]).unwrap();
        }
        assert!(!first.exists());
        assert_eq!(w.paths.len(), KEEP);
        for p in &w.paths {
            assert!(p.metadata().unwrap().len() <= 170);
            assert_eq!(read(p).unwrap().header.version, 2);
        }
        drop(w);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn refuses_invalid_cast() {
        assert!(parse("{}\n").is_err());
        assert!(parse("{\"version\":2,\"width\":80,\"height\":24}\n[-1,\"o\",\"x\"]").is_err());
    }
}
