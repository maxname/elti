//! Provider requests never follow redirects or provider-supplied pagination URLs.
use crate::AppState;
use reqwest::{Client, Url};
use serde_json::Value;
use sshterm_core::{
    discovery::{
        Candidate, Preview, Provider, Source, SourceView, invalid, providers, unavailable,
    },
    error::{Described, Result},
    model::Id,
    vault::Vault,
};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::State;
use tokio::io::AsyncReadExt;
const MAX: usize = 4 * 1024 * 1024;
type Cmd<T> = std::result::Result<T, Described>;
fn vault<'a>(state: &'a State<'_, AppState>) -> Cmd<&'a Vault> {
    Ok(&state.core.as_ref().map_err(Clone::clone)?.vault)
}
#[tauri::command]
pub fn sources(state: State<'_, AppState>) -> Cmd<Vec<SourceView>> {
    vault(&state)?.discovery_sources().map_err(|e| e.describe())
}
#[tauri::command]
pub fn source_save(state: State<'_, AppState>, source: Source) -> Cmd<()> {
    vault(&state)?
        .save_discovery_source(source)
        .map_err(|e| e.describe())
}
#[tauri::command]
pub fn source_forget(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    vault(&state)?
        .forget_discovery_source(id)
        .map_err(|e| e.describe())
}
#[tauri::command]
pub fn source_periodic(state: State<'_, AppState>, id: Id, on: bool) -> Cmd<()> {
    vault(&state)?
        .set_discovery_periodic(id, on)
        .map_err(|e| e.describe())
}
async fn cli(program: &str, args: &[&str]) -> Result<Vec<u8>> {
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("AWS_PAGER", "")
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| unavailable())?;
    let mut out = vec![];
    child
        .stdout
        .take()
        .ok_or_else(unavailable)?
        .take((MAX + 1) as u64)
        .read_to_end(&mut out)
        .await
        .map_err(|_| unavailable())?;
    if out.len() > MAX || !child.wait().await.map_err(|_| unavailable())?.success() {
        return Err(unavailable());
    }
    Ok(out)
}
#[tauri::command]
pub async fn aws_profiles() -> Cmd<Vec<String>> {
    let data = tokio::time::timeout(
        Duration::from_secs(15),
        cli("aws", &["configure", "list-profiles"]),
    )
    .await
    .map_err(|_| unavailable().describe())?
    .map_err(|e| e.describe())?;
    Ok(String::from_utf8_lossy(&data)
        .lines()
        .map(str::to_owned)
        .collect())
}
async fn get(client: &Client, url: Url, auth: &str) -> Result<Value> {
    let mut response = client
        .get(url)
        .header("Authorization", auth)
        .send()
        .await
        .map_err(|_| unavailable())?
        .error_for_status()
        .map_err(|_| unavailable())?;
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if bytes.len() + chunk.len() > MAX {
            return Err(invalid());
        }
        bytes.extend(chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid())
}
async fn cloud(s: &Source, client: &Client) -> Result<Vec<Candidate>> {
    let mut all = vec![];
    let hetzner = s.provider == Provider::Hetzner;
    for page in 1..=100 {
        let base = if hetzner {
            "https://api.hetzner.cloud/v1/servers"
        } else {
            "https://api.digitalocean.com/v2/droplets"
        };
        let url = Url::parse_with_params(
            base,
            &[("page", page.to_string()), ("per_page", "50".into())],
        )
        .map_err(|_| invalid())?;
        let data = get(client, url, &format!("Bearer {}", s.token)).await?;
        let rows = if hetzner {
            providers::hetzner(&data, s)?
        } else {
            providers::digital_ocean(&data, s)?
        };
        all.extend(rows);
        let more = if hetzner {
            !data["meta"]["pagination"]["next_page"].is_null()
        } else {
            !data["links"]["pages"]["next"].is_null()
        };
        if !more {
            return Ok(all);
        }
    }
    Err(invalid())
}
async fn proxmox(s: &Source, client: &Client) -> Result<Vec<Candidate>> {
    let url = Url::parse(&s.location).map_err(|_| invalid())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err(invalid());
    }
    let auth = format!("PVEAPIToken={}", s.token);
    let resources = get(
        client,
        url.join("/api2/json/cluster/resources?type=vm")
            .map_err(|_| invalid())?,
        &auth,
    )
    .await?;
    let mut out = vec![];
    for vm in resources["data"].as_array().ok_or_else(invalid)? {
        let kind = vm["type"].as_str().unwrap_or("");
        if !matches!(kind, "qemu" | "lxc") || vm["status"] != "running" {
            continue;
        }
        let node = vm["node"].as_str().ok_or_else(invalid)?;
        let id = vm["vmid"].as_u64().ok_or_else(invalid)?;
        let mut endpoint = url.join("/api2/json").map_err(|_| invalid())?;
        let lxc = kind == "lxc";
        {
            let mut seg = endpoint.path_segments_mut().map_err(|_| invalid())?;
            seg.extend(["nodes", node, kind, &id.to_string()]);
            if lxc {
                seg.push("interfaces");
            } else {
                seg.extend(["agent", "network-get-interfaces"]);
            }
        }
        let data = get(client, endpoint, &auth).await?;
        if let Some(address) = providers::guest_address(&data, lxc)? {
            out.push(Candidate {
                key: format!("{kind}:{id}"),
                name: vm["name"].as_str().unwrap_or(node).into(),
                address,
                port: 22,
                username: s.username.clone(),
                group: node.into(),
                tags: vec![kind.into()],
            });
        }
    }
    Ok(out)
}
async fn fetch(s: &Source) -> Result<Vec<Candidate>> {
    match s.provider {
        Provider::Aws => {
            let mut out = vec![];
            for region in s.location.split(',').map(str::trim) {
                if region.is_empty()
                    || !region
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || region.starts_with('-')
                {
                    return Err(invalid());
                }
                let bytes = cli(
                    "aws",
                    &[
                        "ec2",
                        "describe-instances",
                        "--profile",
                        &s.profile,
                        "--region",
                        region,
                        "--output",
                        "json",
                    ],
                )
                .await?;
                out.extend(providers::aws(
                    &serde_json::from_slice(&bytes).map_err(|_| invalid())?,
                    region,
                    s,
                )?);
            }
            Ok(out)
        }
        Provider::Tailscale => providers::tailscale(
            &serde_json::from_slice(&cli("tailscale", &["status", "--json"]).await?)
                .map_err(|_| invalid())?,
            s,
        ),
        Provider::Ansible => {
            let path = Path::new(&s.location);
            if !path.is_absolute() || !path.is_file() {
                return Err(invalid());
            }
            let mut text = String::new();
            tokio::fs::File::open(path)
                .await?
                .take((MAX + 1) as u64)
                .read_to_string(&mut text)
                .await?;
            if text.len() > MAX {
                return Err(invalid());
            }
            sshterm_core::discovery::inventory::parse(
                &text,
                matches!(
                    path.extension().and_then(|x| x.to_str()),
                    Some("yaml" | "yml")
                ),
                s,
            )
        }
        _ => {
            let client = Client::builder()
                .timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| unavailable())?;
            if s.provider == Provider::Proxmox {
                proxmox(s, &client).await
            } else {
                cloud(s, &client).await
            }
        }
    }
}
struct Cached {
    nonce: Id,
    hosts: Vec<Candidate>,
    vanished: HashSet<Id>,
}
fn cache() -> &'static Mutex<HashMap<Id, Cached>> {
    static CACHE: OnceLock<Mutex<HashMap<Id, Cached>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
#[derive(serde::Serialize)]
pub struct Batch {
    nonce: Id,
    preview: Preview,
}
#[tauri::command]
pub async fn source_preview(state: State<'_, AppState>, id: Id) -> Cmd<Batch> {
    let vault = vault(&state)?;
    let source = vault.discovery_source(id).map_err(|e| e.describe())?;
    let hosts = tokio::time::timeout(Duration::from_secs(90), fetch(&source))
        .await
        .map_err(|_| unavailable().describe())?
        .map_err(|e| e.describe())?;
    let preview = vault
        .preview_discovery(id, hosts.clone())
        .map_err(|e| e.describe())?;
    let nonce = Id::new_v4();
    cache().lock().unwrap().insert(
        id,
        Cached {
            nonce,
            hosts,
            vanished: preview.vanished.iter().map(|v| v.0).collect(),
        },
    );
    Ok(Batch { nonce, preview })
}
#[tauri::command(async)]
pub fn source_apply(
    state: State<'_, AppState>,
    id: Id,
    nonce: Id,
    selected: Vec<String>,
    remove: Vec<Id>,
) -> Cmd<()> {
    let batch = {
        let mut map = cache().lock().unwrap();
        if map.get(&id).is_none_or(|c| c.nonce != nonce) {
            return Err(invalid().describe());
        }
        map.remove(&id).unwrap()
    };
    let vault = vault(&state)?;
    if remove.iter().any(|id| !batch.vanished.contains(id)) {
        return Err(invalid().describe());
    }
    let keys: HashSet<_> = selected.into_iter().collect();
    vault
        .apply_discovery(
            id,
            batch
                .hosts
                .into_iter()
                .filter(|h| keys.contains(&h.key))
                .collect(),
        )
        .map_err(|e| e.describe())?;
    for host in remove {
        vault.delete_host(host).map_err(|e| e.describe())?;
    }
    Ok(())
}
