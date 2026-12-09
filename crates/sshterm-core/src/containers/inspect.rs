//! A container from what `inspect` says of it: the Engine API's
//! `GET /containers/{id}/json`, `docker inspect` and `podman inspect` all
//! give the same shape, with small differences this reads past.

use serde_json::Value;

use super::{Compose, Container, ContainerState};

/// A container from one object of `inspect`; `None` when it has no ID.
pub fn from_inspect(value: &Value) -> Option<Container> {
    let text = |v: &Value| v.as_str().unwrap_or_default().trim().to_owned();
    let id = text(&value["Id"]);
    if id.is_empty() {
        return None;
    }
    let config = &value["Config"];
    let state = &value["State"];
    let labels = &config["Labels"];
    let label = |name: &str| {
        labels[name]
            .as_str()
            .map(str::to_owned)
            .filter(|v| !v.is_empty())
    };
    let compose = match (
        label("com.docker.compose.project"),
        label("com.docker.compose.service"),
    ) {
        (Some(project), Some(service)) => Some(Compose {
            project,
            service,
            number: label("com.docker.compose.container-number")
                .and_then(|n| n.parse().ok())
                .unwrap_or(1),
        }),
        _ => None,
    };
    // Podman names the image as pulled in ImageName; Config.Image is how it
    // was asked for, which Docker keeps.
    let image = [&config["Image"], &value["ImageName"]]
        .into_iter()
        .map(text)
        .find(|i| !i.is_empty() && !i.starts_with("sha256:"))
        .unwrap_or_else(|| text(&value["Image"]));
    let status = state["Status"].as_str().unwrap_or_default();
    let mut container_state = ContainerState::parse(status);
    if state["Restarting"].as_bool() == Some(true) {
        container_state = ContainerState::Restarting;
    }
    let exit_code = state["ExitCode"].as_i64();
    Some(Container {
        name: text(&value["Name"]).trim_start_matches('/').to_owned(),
        id,
        image,
        state: container_state,
        exit_code: (!matches!(
            container_state,
            ContainerState::Running | ContainerState::Created
        ))
        .then_some(exit_code)
        .flatten(),
        oom_killed: state["OOMKilled"].as_bool().unwrap_or(false),
        restarts: value["RestartCount"].as_u64().unwrap_or(0) as u32,
        started_at: state["StartedAt"].as_str().and_then(parse_time),
        finished_at: state["FinishedAt"].as_str().and_then(parse_time),
        ports: ports(&value["NetworkSettings"]["Ports"]),
        compose,
        user: text(&config["User"]),
        workdir: text(&config["WorkingDir"]),
        has_bash: None,
        addresses: Vec::new(),
        lock: None,
        by_id: false,
        vm: None,
    })
}

/// `{"3000/tcp": [{"HostIp": "0.0.0.0", "HostPort": "3000"}, …], "6379/tcp": null}`
/// → `["3000→3000", "6379"]`, by the container's port.
fn ports(map: &Value) -> Vec<String> {
    let Some(map) = map.as_object() else {
        return Vec::new();
    };
    let mut ports: Vec<(u32, String, String)> = map
        .iter()
        .map(|(inside, bound)| {
            let (number, protocol) = inside.split_once('/').unwrap_or((inside, "tcp"));
            let mut published: Vec<String> = bound
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|b| b["HostPort"].as_str().filter(|p| !p.is_empty()))
                .map(str::to_owned)
                .collect();
            published.dedup();
            let shown_inside = if protocol == "tcp" {
                number.to_owned()
            } else {
                format!("{number}/{protocol}")
            };
            let shown = if published.is_empty() {
                shown_inside
            } else {
                format!("{}→{shown_inside}", published.join(","))
            };
            (
                number.parse().unwrap_or(u32::MAX),
                protocol.to_owned(),
                shown,
            )
        })
        .collect();
    ports.sort();
    ports.into_iter().map(|(_, _, shown)| shown).collect()
}

/// An RFC 3339 time (`2026-12-04T09:02:11.123456789Z`,
/// `2026-12-04T10:02:11+01:00`) in milliseconds since the Unix epoch.
/// `None` for the zero time engines give for "never" (`0001-01-01T00:00:00Z`)
/// and for what is not one.
pub fn parse_time(text: &str) -> Option<i64> {
    let text = text.trim();
    let bytes = text.as_bytes();
    if bytes.len() < 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !matches!(bytes[10], b'T' | b't' | b' ')
    {
        return None;
    }
    let number = |from: usize, len: usize| -> Option<i64> {
        let part = text.get(from..from + len)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    let (year, month, day) = (number(0, 4)?, number(5, 2)?, number(8, 2)?);
    let (hour, minute, second) = (number(11, 2)?, number(14, 2)?, number(17, 2)?);
    if year < 1970
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let mut at = 19;
    let mut millis = 0i64;
    if bytes.get(at) == Some(&b'.') {
        at += 1;
        let start = at;
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        let digits = &text[start..at];
        let first3: String = digits.chars().chain("000".chars()).take(3).collect();
        millis = first3.parse().ok()?;
    }
    let offset_minutes = match bytes.get(at)? {
        b'Z' | b'z' if at + 1 == bytes.len() => 0,
        sign @ (b'+' | b'-') if at + 6 == bytes.len() && bytes[at + 3] == b':' => {
            let minutes = number(at + 1, 2)? * 60 + number(at + 4, 2)?;
            if *sign == b'+' { minutes } else { -minutes }
        }
        _ => return None,
    };
    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_minutes * 60;
    Some(seconds * 1000 + millis)
}

/// Days since 1970-01-01 of a date in the proleptic Gregorian calendar.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_era = year - era * 400;
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let of_era_days = of_era * 365 + of_era / 4 - of_era / 100 + of_year;
    era * 146_097 + of_era_days - 719_468
}
