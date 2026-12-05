//! A sample on an existing shell connection. Never dial a host for monitoring.
use std::time::Duration;

use serde::Serialize;

use crate::Core;
use crate::exec::{self, Stream};
use crate::model::Id;

const LIMIT: usize = 64 * 1024;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub load: Option<f64>,
    pub memory_percent: Option<u8>,
    pub uptime_seconds: Option<u64>,
    pub disk: Option<Disk>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Disk {
    pub mount: String,
    pub percent: u32,
}

impl Core {
    pub async fn monitor_host(&self, id: Id) -> Option<Sample> {
        if self.vault.is_locked() || self.vault.host(id)?.monitor_off {
            return None;
        }
        let client = self.terminals.connection(id)?;
        let mut output = Vec::new();
        let script = include_str!("monitor.sh").replace('\'', "'\\''");
        let command = format!("/bin/sh -c '{script}'");
        let run = exec::run(&client, &command, None, |stream, bytes| {
            if stream == Stream::Stdout {
                let count = bytes.len().min((LIMIT + 1).saturating_sub(output.len()));
                output.extend_from_slice(&bytes[..count]);
            }
        });
        let status = tokio::time::timeout(Duration::from_secs(6), run)
            .await
            .ok()?
            .ok()?;
        if status.exit_code != Some(0) || output.len() > LIMIT {
            return None;
        }
        parse(&String::from_utf8_lossy(&output))
    }
}

fn percent(total: u64, available: u64) -> Option<u8> {
    let used = total.checked_sub(available)?;
    (total > 0).then(|| ((used as f64 / total as f64) * 100.).round() as u8)
}
fn number(text: &str) -> Option<f64> {
    text.parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && *n >= 0.)
}
fn field(text: &str, name: &str) -> Option<u64> {
    text.lines()
        .find_map(|line| line.strip_prefix(name))?
        .split_whitespace()
        .next()?
        .trim_end_matches('.')
        .parse()
        .ok()
}
fn parse(text: &str) -> Option<Sample> {
    let (metrics, disks) = text.split_once("\nELTI_DISKS\n")?;
    let mut lines = metrics.lines();
    let mut sample = Sample::default();
    match lines.next()? {
        "Linux" => {
            sample.load = lines.next()?.split_whitespace().next().and_then(number);
            sample.uptime_seconds = lines
                .next()?
                .split_whitespace()
                .next()
                .and_then(number)
                .map(|n| n as u64);
            let available = field(metrics, "MemAvailable:").or_else(|| {
                field(metrics, "MemFree:")?
                    .checked_add(field(metrics, "Buffers:")?)?
                    .checked_add(field(metrics, "Cached:")?)
            });
            sample.memory_percent = field(metrics, "MemTotal:")
                .zip(available)
                .and_then(|(t, a)| percent(t, a));
        }
        "Darwin" => {
            sample.load = lines
                .next()?
                .trim_start_matches('{')
                .split_whitespace()
                .next()
                .and_then(number);
            let total = lines.next()?.trim().parse().ok();
            let boot = lines
                .next()?
                .split_once("sec = ")
                .and_then(|(_, v)| v.split(',').next()?.trim().parse::<u64>().ok());
            let now = lines.next()?.trim().parse::<u64>().ok();
            sample.uptime_seconds = now.zip(boot).and_then(|(n, b)| n.checked_sub(b));
            let pages = metrics
                .split_once("page size of ")
                .and_then(|(_, v)| v.split_whitespace().next()?.parse::<u64>().ok());
            let available = field(metrics, "Pages free:").and_then(|free| {
                free.checked_add(field(metrics, "Pages inactive:")?)?
                    .checked_mul(pages?)
            });
            sample.memory_percent = total.zip(available).and_then(|(t, a)| percent(t, a));
        }
        _ => return None,
    }
    // df -P has six fields, but the mount point may itself contain spaces.
    sample.disk = disks
        .lines()
        .filter_map(|line| {
            let mut fields = line.trim_start();
            let mut take = || {
                let (word, rest) = fields.split_once(char::is_whitespace)?;
                fields = rest.trim_start();
                Some(word)
            };
            let filesystem = take()?;
            if matches!(filesystem, "tmpfs" | "devtmpfs" | "devfs") {
                return None;
            }
            take()?;
            take()?;
            take()?;
            let percent = take()?.strip_suffix('%')?.parse().ok()?;
            (fields.starts_with('/')
                && fields.len() <= 4096
                && !fields.chars().any(char::is_control))
            .then(|| Disk {
                mount: fields.to_owned(),
                percent,
            })
        })
        .max_by_key(|disk| disk.percent);
    Some(sample)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_debian_proc_and_selects_the_fullest_local_disk() {
        let s = parse(include_str!("../tests/fixtures/monitor/debian.txt")).unwrap();
        assert_eq!(s.load, Some(0.06));
        assert_eq!(s.memory_percent, Some(70));
        assert_eq!(s.uptime_seconds, Some(86401));
        assert_eq!(
            s.disk,
            Some(Disk {
                mount: "/srv/media library".into(),
                percent: 95
            })
        );
    }
    #[test]
    fn reads_busybox_df_and_memory_without_available() {
        let s = parse(include_str!("../tests/fixtures/monitor/alpine.txt")).unwrap();
        assert_eq!(s.memory_percent, Some(40));
        assert_eq!(s.disk.unwrap().percent, 50);
    }
    #[test]
    fn reads_macos_vm_page_size_boot_time_and_apfs() {
        let s = parse(include_str!("../tests/fixtures/monitor/macos.txt")).unwrap();
        assert_eq!(s.load, Some(1.37));
        assert_eq!(s.memory_percent, Some(75));
        assert_eq!(s.uptime_seconds, Some(123456));
        assert_eq!(s.disk.unwrap().mount, "/System/Volumes/Data");
    }
    #[test]
    fn malformed_fields_are_unknown_not_zero() {
        assert!(parse("").is_none());
        let s =
            parse("Linux\nNaN\n-1\nMemTotal: 0 kB\nMemAvailable: 0 kB\nELTI_DISKS\ntrash").unwrap();
        assert!(
            s.load.is_none()
                && s.memory_percent.is_none()
                && s.uptime_seconds.is_none()
                && s.disk.is_none()
        );
    }
}
