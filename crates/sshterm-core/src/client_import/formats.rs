use std::collections::BTreeMap;
use std::io::Cursor;
use std::path::Path;

use serde_json::Value;

use super::*;

pub(super) fn read(location: &Location) -> Result<Batch> {
    let source = location.source;
    let Some(path) = &location.path else {
        return match source {
            Source::Putty => putty_registry(),
            _ => Err(invalid()),
        };
    };
    if matches!(source, Source::SecureCrt) && path.is_dir() {
        return secure_directory(path);
    }
    let bytes = read_file(path, MAX_BYTES)?;
    if bytes.is_empty() {
        return Ok(Batch::default());
    }
    match source {
        Source::RoyalTsx => royal(&bytes),
        Source::ITerm2 => iterm(&bytes),
        other => {
            let text = decode(&bytes)?;
            Ok(match other {
                Source::Putty => putty_export(&text)?,
                Source::MobaXterm => moba(&text),
                Source::SecureCrt if text.trim_start().starts_with('<') => secure_xml(&text)?,
                Source::SecureCrt => secure_ini(&text, file_stem(path)),
                Source::Termius => termius(&text)?,
                _ => unreachable!(),
            })
        }
    }
}

fn decode(bytes: &[u8]) -> Result<String> {
    for (bom, convert) in [
        ([0xff, 0xfe], u16::from_le_bytes as fn([u8; 2]) -> u16),
        ([0xfe, 0xff], u16::from_be_bytes),
    ] {
        if let Some(data) = bytes.strip_prefix(&bom) {
            if data.len() % 2 != 0 {
                return Err(invalid());
            }
            let words: Vec<_> = data
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(convert)
                .collect();
            return String::from_utf16(&words).map_err(|_| invalid());
        }
    }
    String::from_utf8(
        bytes
            .strip_prefix(b"\xef\xbb\xbf")
            .unwrap_or(bytes)
            .to_vec(),
    )
    .map_err(|_| invalid())
}

fn file_stem(path: &Path) -> &str {
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
}

fn port(text: &str) -> u16 {
    if text.is_empty() {
        22
    } else {
        text.parse().unwrap_or(0)
    }
}

fn key_file(text: &str) -> Option<KeySource> {
    let text = text.trim();
    (!text.is_empty()).then(|| KeySource::File(text.to_string()))
}

fn add_script(batch: &mut Batch, name: &str, script: &str) {
    if !script.trim().is_empty() {
        batch.snippets.push(Macro {
            name: name.to_string(),
            script: script.to_string(),
        });
    }
}

fn target_parts(value: &str) -> (&str, &str, u16) {
    let (user, address) = value.rsplit_once('@').unwrap_or(("", value));
    let (host, p) = if let Some((host, p)) = address.rsplit_once("]:") {
        (host, port(p))
    } else if address.matches(':').count() == 1 {
        address
            .rsplit_once(':')
            .map_or((address, 22), |(host, p)| (host, port(p)))
    } else {
        (address, 22)
    };
    (user, host.trim_matches(['[', ']']), p)
}

fn add_jump_chain(batch: &mut Batch, host: &mut Session, jumps: &str) {
    let mut previous = String::new();
    for target in jumps.split(',').filter(|s| !s.is_empty()) {
        let (user, address, port) = target_parts(target);
        let reference = format!("\0{}", batch.hosts.len());
        batch.hosts.push(Session {
            name: address.to_string(),
            address: address.to_string(),
            user: user.to_string(),
            port,
            reference: reference.clone(),
            group: host.group.clone(),
            jump: previous,
            ..Session::default()
        });
        previous = reference;
    }
    host.jump = previous;
}

/// Split on colons outside IPv6 brackets. Local sockets are left out.
fn forward(kind: ForwardKind, listen: &str, dest: &str) -> Option<Forward> {
    let (bind, listen_port) = listen.rsplit_once(':').unwrap_or(("", listen));
    let (target, target_port) = if kind == ForwardKind::Dynamic {
        ("", 0)
    } else {
        let (host, port) = dest.rsplit_once(':')?;
        let port = port.parse().ok().filter(|n| *n > 0)?;
        if host.is_empty() {
            return None;
        }
        (host.trim_matches(['[', ']']), port)
    };
    Some(Forward {
        kind,
        bind: if bind.is_empty() {
            "127.0.0.1"
        } else {
            bind.trim_matches(['[', ']'])
        }
        .to_string(),
        port: listen_port.parse().ok().filter(|n| *n > 0)?,
        target: target.to_string(),
        target_port,
    })
}

type Fields = BTreeMap<String, String>;

fn field<'a>(fields: &'a Fields, key: &str) -> &'a str {
    fields.get(key).map_or("", String::as_str)
}

const PUTTY_REG: &str = r"Software\SimonTatham\PuTTY\Sessions";

fn percent_decode(text: &str) -> String {
    let mut bytes = Vec::new();
    let mut input = text.as_bytes().iter().copied().peekable();
    while let Some(c) = input.next() {
        if c == b'%' {
            let mut probe = input.clone();
            if let (Some(a), Some(b)) = (probe.next(), probe.next())
                && let (Some(a), Some(b)) = ((a as char).to_digit(16), (b as char).to_digit(16))
            {
                bytes.push((a * 16 + b) as u8);
                input = probe;
                continue;
            }
        }
        bytes.push(c);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn putty_session(batch: &mut Batch, name: &str, fields: &Fields) {
    let get = |key| field(fields, key);
    let name = percent_decode(name);
    if name == "Default Settings" {
        return;
    }
    if get("Protocol") != "ssh" {
        batch.skipped += 1;
        return;
    }
    let (user, address, _) = target_parts(get("HostName"));
    let mut session = Session {
        name: name.clone(),
        address: address.to_string(),
        port: port(get("PortNumber")),
        user: if get("UserName").is_empty() {
            user
        } else {
            get("UserName")
        }
        .to_string(),
        key: key_file(get("PublicKeyFile")),
        ..Session::default()
    };
    // SSH proxy types in PuTTY's ProxyMethod enum.
    if get("ProxyMethod") == "6" && !get("ProxyHost").is_empty() {
        batch.hosts.push(Session {
            name: get("ProxyHost").to_string(),
            address: get("ProxyHost").to_string(),
            port: port(get("ProxyPort")),
            user: get("ProxyUsername").to_string(),
            reference: format!("\0{}", batch.hosts.len()),
            ..Session::default()
        });
        session.jump = batch.hosts.last().unwrap().reference.clone();
    }
    for (listen, dest) in get("PortForwardings")
        .split(',')
        .filter_map(|s| s.split_once('='))
    {
        let (kind, listen) = match (listen.as_bytes().first(), dest) {
            (Some(b'L'), "D") | (Some(b'D'), _) => (ForwardKind::Dynamic, &listen[1..]),
            (Some(b'L'), _) => (ForwardKind::Local, &listen[1..]),
            (Some(b'R'), _) => (ForwardKind::Remote, &listen[1..]),
            _ => continue,
        };
        session.forwards.extend(forward(kind, listen, dest));
    }
    add_script(batch, &name, get("RemoteCommand"));
    batch.hosts.push(session);
}

fn putty_export(text: &str) -> Result<Batch> {
    let prefix = format!(r"[HKEY_CURRENT_USER\{PUTTY_REG}\").to_ascii_lowercase();
    let mut batch = Batch::default();
    let mut name = None;
    let mut fields = Fields::new();
    if !text.starts_with("Windows Registry Editor") && !text.starts_with("REGEDIT4") {
        return Err(invalid());
    }
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            if let Some(name) = name {
                putty_session(&mut batch, name, &fields);
            }
            fields.clear();
            name = line
                .to_ascii_lowercase()
                .starts_with(&prefix)
                .then(|| line[prefix.len()..].strip_suffix(']'))
                .flatten();
        } else if name.is_some()
            && let Some((key, value)) = line.split_once('=')
        {
            if let Some(value) = value
                .strip_prefix("dword:")
                .and_then(|s| u32::from_str_radix(s, 16).ok())
            {
                fields.insert(key.trim_matches('"').to_string(), value.to_string());
            } else if let Some(value) = value.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
                fields.insert(
                    key.trim_matches('"').to_string(),
                    value.replace("\\\"", "\"").replace("\\\\", "\\"),
                );
            }
        }
    }
    if let Some(name) = name {
        putty_session(&mut batch, name, &fields);
    }
    Ok(batch)
}

#[cfg(windows)]
fn putty_registry() -> Result<Batch> {
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};
    let root = match RegKey::predef(HKEY_CURRENT_USER).open_subkey(PUTTY_REG) {
        Ok(root) => root,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Batch::default()),
        Err(e) => return Err(e.into()),
    };
    let mut batch = Batch::default();
    for name in root.enum_keys().take(MAX_ROWS + 1) {
        let name = name?;
        let session = root.open_subkey(&name)?;
        let mut fields = Fields::new();
        for field in [
            "Protocol",
            "HostName",
            "UserName",
            "PublicKeyFile",
            "ProxyHost",
            "ProxyUsername",
            "PortForwardings",
            "RemoteCommand",
        ] {
            if let Ok(value) = session.get_value::<String, _>(field) {
                fields.insert(field.to_string(), value);
            }
        }
        for field in ["PortNumber", "ProxyMethod", "ProxyPort"] {
            if let Ok(value) = session.get_value::<u32, _>(field) {
                fields.insert(field.to_string(), value.to_string());
            }
        }
        putty_session(&mut batch, &name, &fields);
    }
    Ok(batch)
}

#[cfg(not(windows))]
fn putty_registry() -> Result<Batch> {
    Err(Error::coded(
        "clientImportRegistry",
        "the PuTTY registry is only available on Windows",
        [],
    ))
}

fn moba(text: &str) -> Batch {
    let mut batch = Batch::default();
    let mut bookmarks = true; // Single-session .moba files have no section.
    let mut group = "";
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            bookmarks = line.starts_with("[Bookmarks");
            group = "";
        }
        let Some((name, data)) = line.split_once('=') else {
            continue;
        };
        if !bookmarks {
            continue;
        }
        if name == "SubRep" {
            group = data;
            continue;
        }
        let Some(settings) = data.split('#').nth(2) else {
            continue;
        };
        let fields: Vec<_> = settings.split('%').collect();
        let get = |index: usize| fields.get(index).copied().unwrap_or_default();
        if get(0) != "0" {
            batch.skipped += 1;
            continue;
        }
        let mut host = Session {
            name: name.to_string(),
            address: get(1).to_string(),
            port: port(get(2)),
            user: get(3).replace("<default>", ""),
            group: group.replace('\\', "/"),
            key: key_file(&get(14).replace("_CurrentDrive_", "C")),
            ..Session::default()
        };
        let mut gateway_ports = get(9).split("__PIPE__");
        let mut gateway_users = get(10).split("__PIPE__");
        let mut gateway_keys = get(15).split("__PIPE__");
        for gateway in get(8).split("__PIPE__").filter(|s| !s.is_empty()) {
            let reference = format!("\0{}", batch.hosts.len());
            batch.hosts.push(Session {
                name: gateway.to_string(),
                address: gateway.to_string(),
                port: port(gateway_ports.next().unwrap_or_default()),
                user: gateway_users.next().unwrap_or_default().to_string(),
                key: key_file(
                    &gateway_keys
                        .next()
                        .unwrap_or_default()
                        .replace("_CurrentDrive_", "C"),
                ),
                reference: reference.clone(),
                jump: host.jump,
                group: host.group.clone(),
                ..Session::default()
            });
            host.jump = reference;
        }
        add_script(&mut batch, &host.name, &get(7).replace("__PTVIRG__", ";"));
        batch.hosts.push(host);
    }
    batch
}

fn secure_session(batch: &mut Batch, name: &str, group: &str, fields: &Fields) {
    let get = |key| field(fields, key);
    if matches!(name, "Default" | "__FolderData__") || get("Hostname").is_empty() {
        return;
    }
    if get("Protocol Name") != "SSH2" {
        batch.skipped += 1;
        return;
    }
    let session = Session {
        name: name.to_string(),
        address: get("Hostname").to_string(),
        user: get("Username").to_string(),
        port: port(get("[SSH2] Port")),
        group: group.to_string(),
        reference: if group.is_empty() {
            name.to_string()
        } else {
            format!("{group}/{name}")
        },
        key: key_file(get("Identity Filename V2")),
        jump: get("Dependent Session").replace('\\', "/"),
        ..Session::default()
    };
    add_script(batch, name, get("Remote Command"));
    batch.hosts.push(session);
}

fn secure_fields(text: &str) -> Fields {
    text.lines()
        .filter_map(|line| {
            let (ty, rest) = line.trim_start().split_once(":\"")?;
            let (name, value) = rest.split_once("\"=")?;
            let value = match ty {
                "S" => value.to_string(),
                "D" => u32::from_str_radix(value.trim(), 16).ok()?.to_string(),
                _ => return None,
            };
            Some((name.to_string(), value))
        })
        .collect()
}

fn secure_ini(text: &str, name: &str) -> Batch {
    let mut batch = Batch::default();
    secure_session(&mut batch, name, "", &secure_fields(text));
    batch
}

fn secure_directory(path: &Path) -> Result<Batch> {
    let mut pending = vec![path.to_path_buf()];
    let mut batch = Batch::default();
    let mut remaining = MAX_BYTES;
    let mut count = 0;
    while let Some(dir) = pending.pop() {
        let mut entries = fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            count += 1;
            if count > MAX_ROWS {
                return Err(too_large());
            }
            let ty = entry.file_type()?;
            let file = entry.path();
            if ty.is_dir() {
                pending.push(file);
            } else if ty.is_file()
                && file
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("ini"))
            {
                let bytes = read_file(&file, remaining)?;
                remaining -= bytes.len();
                let group = file
                    .parent()
                    .and_then(|p| p.strip_prefix(path).ok())
                    .unwrap_or(Path::new(""));
                secure_session(
                    &mut batch,
                    file_stem(&file),
                    &group.to_string_lossy().replace('\\', "/"),
                    &secure_fields(&decode(&bytes)?),
                );
            }
        }
    }
    Ok(batch)
}

fn secure_xml(text: &str) -> Result<Batch> {
    let document = roxmltree::Document::parse(text).map_err(|_| invalid())?;
    let mut batch = Batch::default();
    for node in document.descendants().filter(|n| n.has_tag_name("key")) {
        let mut path: Vec<_> = node
            .ancestors()
            .filter(|n| n.has_tag_name("key"))
            .filter_map(|n| n.attribute("name"))
            .collect();
        let Some(root) = path
            .iter()
            .position(|name| name.eq_ignore_ascii_case("Sessions"))
        else {
            continue;
        };
        if root == 0 {
            continue;
        }
        path.truncate(root);
        let Some(name) = path.first().copied() else {
            continue;
        };
        let group = path[1..]
            .iter()
            .rev()
            .copied()
            .collect::<Vec<_>>()
            .join("/");
        let fields = node
            .children()
            .filter(|n| n.has_tag_name("string") || n.has_tag_name("dword"))
            .filter_map(|n| {
                let value = n.text().unwrap_or_default();
                let value = if n.has_tag_name("dword") {
                    u32::from_str_radix(value.trim().trim_start_matches("0x"), 16)
                        .ok()?
                        .to_string()
                } else {
                    value.to_string()
                };
                Some((n.attribute("name")?.to_string(), value))
            })
            .collect();
        secure_session(&mut batch, name, &group, &fields);
    }
    Ok(batch)
}

fn json(bytes: &[u8]) -> Result<Value> {
    serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| invalid())
}

fn string<'a>(object: &'a Value, names: &[&str]) -> &'a str {
    names
        .iter()
        .find_map(|name| object.get(name)?.as_str())
        .unwrap_or_default()
}

fn number(object: &Value, names: &[&str], default: u16) -> u16 {
    let Some(value) = names
        .iter()
        .find_map(|name| object.get(name).filter(|v| !v.is_null()))
    else {
        return default;
    };
    value
        .as_u64()
        .and_then(|n| n.try_into().ok())
        .or_else(|| value.as_str().and_then(|s| s.parse().ok()))
        .unwrap_or(0)
}

fn list<'a>(object: &'a Value, names: &[&str]) -> &'a [Value] {
    names
        .iter()
        .find_map(|name| object.get(name)?.as_array())
        .map_or(&[], Vec::as_slice)
}

fn termius(text: &str) -> Result<Batch> {
    let mut batch = Batch::default();
    if text.trim_start().starts_with(['{', '[']) {
        let doc = json(text.as_bytes())?;
        let rows = doc
            .as_array()
            .or_else(|| doc.get("hosts")?.as_array())
            .ok_or_else(invalid)?;
        for row in rows {
            let protocol = string(row, &["protocol"]);
            if !protocol.is_empty() && !protocol.eq_ignore_ascii_case("ssh") {
                batch.skipped += 1;
                continue;
            }
            let private_key = string(row, &["privateKey", "private_key"]);
            let key = if private_key.is_empty() {
                key_file(string(row, &["identity_file", "identityFile"]))
            } else {
                Some(KeySource::Inline(private_key.to_string()))
            };
            let mut session = Session {
                name: string(row, &["label", "name"]).to_string(),
                address: string(row, &["address", "hostname"]).to_string(),
                user: string(row, &["username", "user"]).to_string(),
                port: number(row, &["port"], 22),
                group: string(row, &["group", "groupPath"]).to_string(),
                reference: string(row, &["alias", "id"]).to_string(),
                key,
                tags: list(row, &["tags"])
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
                ..Session::default()
            };
            session.jump = string(row, &["jumpHost"]).to_string();
            for rule in list(row, &["forwards"]) {
                let kind = match string(rule, &["type", "kind"])
                    .to_ascii_lowercase()
                    .as_str()
                {
                    "local" => ForwardKind::Local,
                    "remote" => ForwardKind::Remote,
                    "dynamic" => ForwardKind::Dynamic,
                    _ => continue,
                };
                session.forwards.extend(forward(
                    kind,
                    &format!(
                        "{}:{}",
                        string(rule, &["bound_address", "bindAddress"]),
                        number(rule, &["local_port", "bindPort"], 0)
                    ),
                    &format!(
                        "{}:{}",
                        string(rule, &["target_host", "destHost"]),
                        number(rule, &["target_port", "destPort"], 0)
                    ),
                ));
            }
            batch.hosts.push(session);
        }
        for item in list(&doc, &["snippets"]) {
            add_script(
                &mut batch,
                string(item, &["name", "label"]),
                string(item, &["script", "command"]),
            );
        }
    } else {
        let mut reader = csv::ReaderBuilder::new()
            .flexible(true)
            .trim(csv::Trim::All)
            .from_reader(text.as_bytes());
        let headers: Vec<_> = reader
            .headers()
            .map_err(|_| invalid())?
            .iter()
            .map(str::to_ascii_lowercase)
            .collect();
        if !headers
            .iter()
            .any(|name| matches!(name.as_str(), "hostname" | "address" | "host"))
        {
            return Err(invalid());
        }
        for record in reader.records() {
            let record = record.map_err(|_| invalid())?;
            let get = |names: &[&str]| {
                headers
                    .iter()
                    .position(|name| names.contains(&name.as_str()))
                    .and_then(|i| record.get(i))
                    .unwrap_or_default()
            };
            let protocol = get(&["protocol"]);
            if !protocol.is_empty() && !protocol.eq_ignore_ascii_case("ssh") {
                batch.skipped += 1;
                continue;
            }
            batch.hosts.push(Session {
                name: get(&["label", "name"]).to_string(),
                address: get(&["hostname", "address", "host"]).to_string(),
                user: get(&["username", "user"]).to_string(),
                port: port(get(&["port"])),
                group: get(&["groups", "group"]).to_string(),
                key: key_file(get(&["identityfile", "identity_file"])),
                tags: get(&["tags"])
                    .split(',')
                    .map(str::trim)
                    .filter(|tag| !tag.is_empty())
                    .map(str::to_string)
                    .collect(),
                ..Session::default()
            });
        }
    }
    Ok(batch)
}

fn royal(bytes: &[u8]) -> Result<Batch> {
    if !bytes.starts_with(b"PK\x03\x04") {
        return royal_document(bytes);
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    if archive.len() > MAX_ROWS {
        return Err(too_large());
    }
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|_| invalid())?;
        let name = entry.name().map_err(|_| invalid())?;
        let extension = Path::new(name.as_ref())
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if entry.is_file()
            && matches!(
                extension.to_ascii_lowercase().as_str(),
                "json" | "rjson" | "rts" | "rtsx" | "xml"
            )
        {
            return royal_document(&read_limited(entry, MAX_BYTES)?);
        }
    }
    Err(invalid())
}

fn royal_document(bytes: &[u8]) -> Result<Batch> {
    let text = decode(bytes)?;
    if text.trim_start().starts_with('<') {
        return royal_xml(&text);
    }
    let doc = json(text.as_bytes())?;
    let rows = doc
        .get("Objects")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?;
    let mut batch = Batch::default();
    royal_objects(&mut batch, rows, "", list(&doc, &["Objects"]));
    Ok(batch)
}

fn royal_objects(batch: &mut Batch, rows: &[Value], group: &str, siblings: &[Value]) {
    for row in rows {
        let kind = string(row, &["Type"]);
        let name = string(row, &["Name"]);
        let props = row.get("Properties").unwrap_or(&Value::Null);
        let get = |names: &[&str]| {
            let value = string(row, names);
            if value.is_empty() {
                string(props, names)
            } else {
                value
            }
        };
        match kind {
            "Folder" => {
                let path = if group.is_empty() {
                    name.to_string()
                } else {
                    format!("{group}/{name}")
                };
                royal_objects(batch, list(row, &["Objects", "Children"]), &path, siblings);
            }
            "TerminalConnection" | "RoyalSSHConnection"
                if !matches!(
                    get(&["TerminalConnectionType"]),
                    "Telnet" | "Serial" | "Local"
                ) =>
            {
                let credential = row.get("Credential").unwrap_or(&Value::Null);
                let reference = string(credential, &["Name"]);
                let credential = siblings
                    .iter()
                    .find(|r| {
                        string(r, &["Type"]) == "Credential" && string(r, &["Name"]) == reference
                    })
                    .unwrap_or(credential);
                let address = get(&["ComputerName", "Host", "Address"]);
                let (embedded_user, address, default_port) = target_parts(address);
                let user = [
                    get(&["Username", "UserName"]),
                    string(credential, &["Username", "UserName"]),
                    embedded_user,
                ]
                .into_iter()
                .find(|s| !s.is_empty())
                .unwrap_or_default();
                let keys = ["Port", "PortNumber"];
                batch.hosts.push(Session {
                    name: name.to_string(),
                    address: address.to_string(),
                    user: user.to_string(),
                    port: number(row, &keys, number(props, &keys, default_port)),
                    group: group.to_string(),
                    reference: get(&["Id", "ID"]).to_string(),
                    key: key_file(get(&["PrivateKeyFile", "IdentityFile"])),
                    jump: get(&["JumpHost", "SshGatewayId"]).to_string(),
                    ..Session::default()
                });
                add_script(batch, name, get(&["InitialCommand", "RemoteCommand"]));
            }
            "CommandTask" | "KeySequenceTask" => {
                add_script(batch, name, get(&["Command", "KeySequence"]))
            }
            "Credential" => {}
            _ => batch.skipped += 1,
        }
    }
}

fn royal_xml(text: &str) -> Result<Batch> {
    let doc = roxmltree::Document::parse(text).map_err(|_| invalid())?;
    if !doc.root_element().has_tag_name("RoyalDocument") {
        return Err(invalid());
    }
    let rows = doc
        .root_element()
        .children()
        .filter(roxmltree::Node::is_element);
    fn get<'a>(row: roxmltree::Node<'a, '_>, name: &str) -> &'a str {
        row.children()
            .find(|child| child.has_tag_name(name))
            .and_then(|child| child.text())
            .unwrap_or_default()
    }
    let folders: BTreeMap<_, _> = rows
        .clone()
        .filter(|row| row.has_tag_name("RoyalFolder"))
        .map(|row| (get(row, "ID"), (get(row, "Name"), get(row, "ParentID"))))
        .collect();
    let mut batch = Batch::default();
    for row in rows {
        let name = get(row, "Name");
        match row.tag_name().name() {
            "RoyalSSHConnection" => {
                let mut parent = get(row, "ParentID");
                let mut groups = Vec::new();
                let mut seen = HashSet::new();
                while let Some((group, next)) = folders.get(parent) {
                    if !seen.insert(parent) {
                        return Err(invalid());
                    }
                    groups.push(*group);
                    parent = next;
                }
                groups.reverse();
                let address = ["URI", "ComputerName", "Host"]
                    .into_iter()
                    .map(|name| get(row, name))
                    .find(|text| !text.is_empty())
                    .unwrap_or_default();
                let (embedded_user, address, default_port) =
                    target_parts(address.strip_prefix("ssh://").unwrap_or(address));
                let user = get(row, "CredentialUsername");
                let explicit_port = get(row, "Port");
                batch.hosts.push(Session {
                    name: name.to_string(),
                    address: address.to_string(),
                    group: groups.join("/"),
                    port: if explicit_port.is_empty() {
                        default_port
                    } else {
                        port(explicit_port)
                    },
                    user: if user.is_empty() { embedded_user } else { user }.to_string(),
                    key: key_file(get(row, "PrivateKeyFile")),
                    reference: get(row, "ID").to_string(),
                    jump: get(row, "JumpHostID").to_string(),
                    ..Session::default()
                });
                add_script(&mut batch, name, get(row, "InitialCommand"));
            }
            "RoyalCommandTask" => add_script(&mut batch, name, get(row, "Command")),
            "RoyalKeySequenceTask" => add_script(&mut batch, name, get(row, "KeySequence")),
            "RoyalFolder" | "RoyalCredential" => {}
            _ => batch.skipped += 1,
        }
    }
    Ok(batch)
}

fn iterm(bytes: &[u8]) -> Result<Batch> {
    let doc = if bytes.starts_with(b"bplist")
        || bytes.iter().copied().find(|b| !b.is_ascii_whitespace()) == Some(b'<')
    {
        plist::from_bytes(bytes).map_err(|_| invalid())?
    } else {
        json(bytes)?
    };
    let mut batch = Batch::default();
    if let Some(rows) = doc.as_array().or_else(|| {
        ["Profiles", "New Bookmarks"]
            .iter()
            .find_map(|key| doc.get(key)?.as_array())
    }) {
        for row in rows {
            iterm_profile(&mut batch, row);
        }
    } else if doc.get("Name").is_some() {
        iterm_profile(&mut batch, &doc);
    } else {
        return Err(invalid());
    }
    Ok(batch)
}

fn iterm_profile(batch: &mut Batch, row: &Value) {
    let cmd = if string(row, &["Custom Command"]) == "No" {
        ""
    } else {
        string(row, &["Command"])
    };
    let cmd = if cmd.is_empty() {
        string(row, &["Initial Text"])
    } else {
        cmd
    };
    if let Some((mut host, jumps, remote)) = ssh_command(cmd) {
        host.name = string(row, &["Name"]).to_string();
        host.tags = list(row, &["Tags"])
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        host.group = host.tags.first().cloned().unwrap_or_default();
        add_jump_chain(batch, &mut host, &jumps);
        add_script(batch, &host.name, &remote);
        batch.hosts.push(host);
    } else {
        batch.skipped += 1;
    }
}

fn ssh_command(command: &str) -> Option<(Session, String, String)> {
    // Import literal commands only, without interpreting shell syntax.
    if command
        .trim()
        .contains(['\n', '\r', '|', '&', ';', '<', '>', '`', '$'])
    {
        return None;
    }
    let words = shlex::split(command)?;
    let mut args = words.iter().map(String::as_str);
    if !matches!(args.next()?, "ssh" | "/usr/bin/ssh") {
        return None;
    }
    let mut host = Session::default();
    let mut jump = "";
    let mut target = None;
    while let Some(token) = args.next() {
        if token == "--" {
            target = args.next();
            break;
        }
        let Some(option) = token.strip_prefix('-') else {
            target = Some(token);
            break;
        };
        if !option.is_empty() && option.chars().all(|c| "46qvtnNTC".contains(c)) {
            continue;
        }
        let flag = option.get(..1)?;
        let value = option
            .get(1..)
            .filter(|s| !s.is_empty())
            .or_else(|| args.next())?;
        let (flag, value) = if flag == "o" {
            let (name, value) = value
                .split_once('=')
                .or_else(|| value.split_once(char::is_whitespace))?;
            let flag = match name.trim().to_ascii_lowercase().as_str() {
                "port" => "p",
                "user" => "l",
                "hostname" => "hostname",
                "identityfile" => "i",
                "proxyjump" => "J",
                "localforward" => "L",
                "remoteforward" => "R",
                "dynamicforward" => "D",
                _ => return None,
            };
            (flag, value.trim())
        } else {
            (flag, value)
        };
        match flag {
            "hostname" => host.address = value.to_string(),
            "p" => host.port = value.parse().ok().filter(|n| *n != 0)?,
            "l" => host.user = value.to_string(),
            "i" => host.key = key_file(value),
            "J" => jump = value,
            "L" | "R" => {
                let kind = if flag == "L" {
                    ForwardKind::Local
                } else {
                    ForwardKind::Remote
                };
                if let Some((listen, dest)) = value.split_once(char::is_whitespace) {
                    host.forwards.push(forward(kind, listen, dest.trim())?);
                    continue;
                }
                let (prefix, target_port) = value.rsplit_once(':')?;
                let (listen, target_address) = if prefix.ends_with(']') {
                    let i = prefix.rfind('[')?;
                    (prefix[..i].strip_suffix(':')?, &prefix[i..])
                } else {
                    prefix.rsplit_once(':')?
                };
                host.forwards.push(forward(
                    kind,
                    listen,
                    &format!("{target_address}:{target_port}"),
                )?);
            }
            "D" => host
                .forwards
                .push(forward(ForwardKind::Dynamic, value, "")?),
            _ => return None,
        }
    }
    let target = target?;
    let (user, address, port) = target_parts(target.strip_prefix("ssh://").unwrap_or(target));
    if host.address.is_empty() {
        host.address = address.to_string();
    }
    if host.user.is_empty() {
        host.user = user.to_string();
    }
    if host.port == 0 {
        host.port = port;
    }
    let remote = args.collect::<Vec<_>>().join(" ");
    Some((
        host,
        if jump == "none" { "" } else { jump }.to_string(),
        remote,
    ))
}
