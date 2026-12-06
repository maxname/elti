use std::time::Duration;

use reqwest::header::{ACCEPT_LANGUAGE, CONTENT_TYPE, HeaderMap, HeaderValue, IF_MATCH};
use sshterm_core::team::{Device, Kind, SNAPSHOT_LIMIT, Snapshot, Summary};
use sshterm_core::vault::{Vault, crypto};
use uuid::Uuid;

use super::*;

const TEAM_METADATA_LIMIT: usize = 128 * 1024;

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
pub enum Operation {
    List {
        cursor: Option<Uuid>,
    },
    Create {
        name: String,
        key: Uuid,
    },
    Invite {
        workspace: Uuid,
        email: String,
        role: String,
        key: Uuid,
        language: String,
    },
    Invitations {
        workspace: Uuid,
    },
    CancelInvite {
        workspace: Uuid,
        invitation: Uuid,
    },
    Accept {
        token: String,
    },
    Members {
        workspace: Uuid,
    },
    RemoveMember {
        workspace: Uuid,
        member: Uuid,
    },
    Audit {
        workspace: Uuid,
        cursor: Option<String>,
    },
    Devices {
        workspace: Uuid,
    },
    Approve {
        workspace: Uuid,
        recipient: Uuid,
        fingerprint: String,
    },
    Pull {
        workspace: Uuid,
    },
    Share {
        workspace: Uuid,
        kind: Kind,
        id: Uuid,
    },
    RemoveRecord {
        workspace: Uuid,
        id: Uuid,
    },
    Rotate {
        workspace: Uuid,
    },
}

#[derive(Deserialize)]
struct DeviceId {
    device_id: Uuid,
}

#[derive(Deserialize)]
struct Challenge {
    challenge: String,
}

#[derive(Deserialize)]
struct Head {
    key_epoch: u64,
    revision: Option<Revision>,
}

#[derive(Deserialize)]
struct Revision {
    id: Uuid,
    epoch: u64,
    readable: bool,
}

#[derive(Deserialize)]
struct Envelope {
    wrapped_key: String,
}

#[derive(Deserialize, Serialize)]
struct DeviceInfo {
    id: Uuid,
    public_key: String,
    signing_public_key: String,
    email: String,
    approved: u8,
}

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
}

impl Account {
    async fn team_request(
        &mut self,
        app: &AppHandle,
        request: reqwest::RequestBuilder,
    ) -> Result<reqwest::Response> {
        let token = match self.access.clone() {
            Some(token) => token,
            None => self.rotate(app).await?,
        };
        let retry = request
            .try_clone()
            .ok_or_else(|| error("accountUnavailable"))?;
        let response = Self::send(request.bearer_auth(token)).await;
        if matches!(&response, Err(e) if e.describe().code == "accountSignInRequired") {
            let token = self.rotate(app).await?;
            Self::send(retry.bearer_auth(token)).await
        } else {
            response
        }
    }

    async fn team_json(
        &mut self,
        app: &AppHandle,
        method: Method,
        path: &str,
        body: Option<Value>,
        headers: HeaderMap,
    ) -> Result<Value> {
        let mut request = self
            .client()?
            .request(method, format!("{API}/v1{path}"))
            .headers(headers);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = self.team_request(app, request).await?;
        if response.status() == StatusCode::NO_CONTENT {
            Ok(Value::Null)
        } else {
            read_bounded(response, TEAM_METADATA_LIMIT).await
        }
    }

    async fn bind_team_device(&mut self, app: &AppHandle) -> Result<()> {
        if self.team_device.is_some() {
            return Ok(());
        }
        let store = storage(app, "elti-sandbox-team-device")?;
        let seed = match store.load_secret().map_err(|_| error("accountStorage"))? {
            Some(bytes) => bytes
                .as_slice()
                .try_into()
                .map_err(|_| error("accountStorage"))?,
            None => {
                let seed = crypto::generate_key();
                store
                    .store_secret(&seed)
                    .map_err(|_| error("accountStorage"))?;
                seed
            }
        };
        let profile = read::<Profile>(
            self.authenticated(app, Method::GET, "/account", None)
                .await?,
        )
        .await?;
        let mut scoped = Sha256::new();
        scoped.update(b"elti-team-account-device-v1");
        scoped.update(seed);
        scoped.update(profile.id.as_bytes());
        let key = Device::from_seed(&scoped.finalize().into());
        let (public, signing) = key.public_keys();
        let data = json!({ "public_key": public, "signing_public_key": signing });
        let result = self
            .authenticated(app, Method::POST, "/devices", Some(data))
            .await?;
        let id = read::<DeviceId>(result).await?.device_id;
        let path = format!("/devices/{id}/binding");
        let result = self.authenticated(app, Method::POST, &path, None).await?;
        let challenge = read::<Challenge>(result).await?.challenge;
        let body = json!({ "signature": key.sign_binding(id, &challenge) });
        self.authenticated(app, Method::PUT, &path, Some(body))
            .await?;
        self.team_device = Some((id, key));
        Ok(())
    }

    fn bound(&self) -> Result<&(Uuid, Device)> {
        self.team_device
            .as_ref()
            .ok_or_else(|| error("teamDeviceUnavailable"))
    }

    async fn head(&mut self, app: &AppHandle, workspace: Uuid) -> Result<Head> {
        self.bind_team_device(app).await?;
        read(
            self.authenticated(
                app,
                Method::GET,
                &format!("/workspaces/{workspace}/sync/head"),
                None,
            )
            .await?,
        )
        .await
    }

    async fn envelope(&mut self, app: &AppHandle, workspace: Uuid, epoch: u64) -> Result<Envelope> {
        let id = self.bound()?.0;
        read(
            self.authenticated(
                app,
                Method::GET,
                &format!("/workspaces/{workspace}/sync/key-envelopes/{id}?epoch={epoch}"),
                None,
            )
            .await?,
        )
        .await
    }

    async fn snapshot(
        &mut self,
        app: &AppHandle,
        workspace: Uuid,
        head: &Head,
    ) -> Result<Snapshot> {
        let Some(revision) = &head.revision else {
            return Ok(Snapshot::default());
        };
        if !revision.readable {
            return Err(error("teamKeyRequired"));
        }
        let envelope = self.envelope(app, workspace, revision.epoch).await?;
        let path = format!("/workspaces/{workspace}/sync/revisions/{}", revision.id);
        let request = self
            .client()?
            .get(format!("{API}/v1{path}"))
            .timeout(Duration::from_secs(60));
        let mut response = self.team_request(app, request).await?;
        if response
            .content_length()
            .is_some_and(|size| size > SNAPSHOT_LIMIT as u64)
        {
            return Err(error("teamSnapshotTooLarge"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| error("accountOffline"))?
        {
            if bytes.len() + chunk.len() > SNAPSHOT_LIMIT {
                return Err(error("teamSnapshotTooLarge"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let (device, key) = self.bound()?;
        let key = key.unwrap(workspace, revision.epoch, *device, &envelope.wrapped_key)?;
        Snapshot::open(workspace, revision.id, revision.epoch, &key, &bytes)
    }

    async fn publish(
        &mut self,
        app: &AppHandle,
        vault: &Vault,
        workspace: Uuid,
        change: Mutation,
    ) -> Result<Summary> {
        let head = self.head(app, workspace).await?;
        let mut snapshot = self.snapshot(app, workspace, &head).await?;
        let changed = match change {
            Mutation::Share(kind, id) => {
                let profile = read::<Profile>(
                    self.authenticated(app, Method::GET, "/account", None)
                        .await?,
                )
                .await?;
                let actor =
                    Uuid::parse_str(&profile.id).map_err(|_| error("accountUnavailable"))?;
                snapshot.share(workspace, actor, vault, kind, id)?
            }
            Mutation::Remove(id) => snapshot.remove(id)?,
            Mutation::Rotate => false,
        };
        let rotation = head
            .revision
            .as_ref()
            .is_none_or(|revision| revision.epoch < head.key_epoch);
        if changed || rotation {
            let epoch = head.key_epoch;
            let (own, device) = self.bound()?;
            let wrapped = if rotation {
                Device::wrap(
                    &device.public_keys().0,
                    workspace,
                    epoch,
                    *own,
                    &crypto::generate_key(),
                )?
            } else {
                self.envelope(app, workspace, epoch).await?.wrapped_key
            };
            let (own, device) = self.bound()?;
            let key = device.unwrap(workspace, epoch, *own, &wrapped)?;
            let revision = Uuid::new_v4();
            let bytes = snapshot.seal(workspace, revision, epoch, &key)?;
            let base = head
                .revision
                .as_ref()
                .map_or_else(|| "0".into(), |revision| revision.id.to_string());
            vault.ensure_unlocked()?;
            let mut request = self
                .client()?
                .put(format!("{API}/v1/workspaces/{workspace}/sync/head"))
                .timeout(Duration::from_secs(60))
                .header(CONTENT_TYPE, "application/octet-stream")
                .header(IF_MATCH, format!("\"{base}\""))
                .header("Elti-Revision-Id", revision.to_string())
                .header("Idempotency-Key", revision.to_string())
                .header("Elti-Key-Epoch", epoch)
                .body(bytes);
            if rotation {
                request = request.header("Elti-Key-Envelope", wrapped);
            }
            self.team_request(app, request).await?;
        }
        snapshot.mount(vault, workspace)
    }
}

enum Mutation {
    Share(Kind, Uuid),
    Remove(Uuid),
    Rotate,
}

fn vault(app: &AppHandle) -> Result<std::sync::Arc<Vault>> {
    app.state::<crate::AppState>()
        .core
        .as_ref()
        .map(|core| core.vault.clone())
        .map_err(|_| error("accountUnavailable"))
}

#[tauri::command]
pub async fn team_request(
    app: AppHandle,
    state: State<'_, AccountState>,
    action: Operation,
) -> Command<Value> {
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    operation(&app, &mut account, action)
        .await
        .map_err(|e| e.describe())
}

async fn operation(app: &AppHandle, account: &mut Account, action: Operation) -> Result<Value> {
    let mut headers = HeaderMap::new();
    let (method, path, body) = match action {
        Operation::List { cursor } => (
            Method::GET,
            cursor.map_or("/workspaces".into(), |id| {
                format!("/workspaces?cursor={id}")
            }),
            None,
        ),
        Operation::Create { name, key } => {
            idempotency(&mut headers, key)?;
            (
                Method::POST,
                "/workspaces".into(),
                Some(json!({ "name": name })),
            )
        }
        Operation::Invite {
            workspace,
            email,
            role,
            key,
            language,
        } => {
            idempotency(&mut headers, key)?;
            headers.insert(
                ACCEPT_LANGUAGE,
                HeaderValue::from_str(&language).map_err(|_| error("accountInput"))?,
            );
            (
                Method::POST,
                format!("/workspaces/{workspace}/invitations"),
                Some(json!({ "email": email, "role": role })),
            )
        }
        Operation::Invitations { workspace } => (
            Method::GET,
            format!("/workspaces/{workspace}/invitations"),
            None,
        ),
        Operation::CancelInvite {
            workspace,
            invitation,
        } => (
            Method::DELETE,
            format!("/workspaces/{workspace}/invitations/{invitation}"),
            None,
        ),
        Operation::Accept { token } => (
            Method::POST,
            "/invitations/accept".into(),
            Some(json!({ "token": token })),
        ),
        Operation::Members { workspace } => (
            Method::GET,
            format!("/workspaces/{workspace}/members"),
            None,
        ),
        Operation::RemoveMember { workspace, member } => (
            Method::DELETE,
            format!("/workspaces/{workspace}/members/{member}"),
            None,
        ),
        Operation::Audit { workspace, cursor } => {
            let query = cursor.map_or(String::new(), |value| {
                let query = Url::parse_with_params("https://unused.invalid", [("cursor", value)]);
                query
                    .ok()
                    .and_then(|url| url.query().map(|query| format!("?{query}")))
                    .unwrap_or_default()
            });
            (
                Method::GET,
                format!("/workspaces/{workspace}/audit{query}"),
                None,
            )
        }
        Operation::Devices { workspace } => {
            account.bind_team_device(app).await?;
            let path = format!("/workspaces/{workspace}/sync/devices");
            let page: Page<DeviceInfo> = read_bounded(
                account.authenticated(app, Method::GET, &path, None).await?,
                TEAM_METADATA_LIMIT,
            )
            .await?;
            let (own, device) = account.bound()?;
            let (wrapping, signing) = device.public_keys();
            let items = page.items.iter().map(|device| json!({
                "id": device.id, "email": device.email, "approved": device.approved == 1,
                "fingerprint": Device::fingerprint(&device.public_key, &device.signing_public_key),
            })).collect::<Vec<_>>();
            return Ok(
                json!({ "items": items, "own": own, "fingerprint": Device::fingerprint(&wrapping, &signing) }),
            );
        }
        Operation::Approve {
            workspace,
            recipient,
            fingerprint,
        } => {
            let vault = vault(app)?;
            vault.ensure_unlocked()?;
            let head = account.head(app, workspace).await?;
            let path = format!("/workspaces/{workspace}/sync/devices");
            let page: Page<DeviceInfo> = read_bounded(
                account.authenticated(app, Method::GET, &path, None).await?,
                TEAM_METADATA_LIMIT,
            )
            .await?;
            let target = page
                .items
                .iter()
                .find(|info| info.id == recipient)
                .ok_or_else(|| error("teamDeviceUnavailable"))?;
            if Device::fingerprint(&target.public_key, &target.signing_public_key)
                != fingerprint.trim()
            {
                return Err(error("teamFingerprintMismatch"));
            }
            let epoch = head.key_epoch;
            let envelope = account.envelope(app, workspace, epoch).await?;
            let (own, device) = account.bound()?;
            let key = device.unwrap(workspace, epoch, *own, &envelope.wrapped_key)?;
            vault.ensure_unlocked()?;
            let wrapped = Device::wrap(&target.public_key, workspace, epoch, recipient, &key)?;
            (
                Method::PUT,
                format!("/workspaces/{workspace}/sync/key-envelopes/{recipient}"),
                Some(json!({ "epoch": epoch, "wrapped_key": wrapped })),
            )
        }
        Operation::Pull { workspace } => {
            let vault = vault(app)?;
            vault.ensure_unlocked()?;
            let result = async {
                let head = account.head(app, workspace).await?;
                let snapshot = account.snapshot(app, workspace, &head).await?;
                let summary = snapshot.mount(&vault, workspace)?;
                Ok(json!({ "summary": summary, "rotation_required": head.revision.is_some_and(|revision| revision.epoch < head.key_epoch) }))
            }.await;
            if result.is_err() {
                vault.unmount_team(workspace);
            }
            return result;
        }
        Operation::Share {
            workspace,
            kind,
            id,
        } => return publish(app, account, workspace, Mutation::Share(kind, id)).await,
        Operation::RemoveRecord { workspace, id } => {
            return publish(app, account, workspace, Mutation::Remove(id)).await;
        }
        Operation::Rotate { workspace } => {
            return publish(app, account, workspace, Mutation::Rotate).await;
        }
    };
    account.team_json(app, method, &path, body, headers).await
}

async fn publish(
    app: &AppHandle,
    account: &mut Account,
    workspace: Uuid,
    change: Mutation,
) -> Result<Value> {
    let vault = vault(app)?;
    vault.ensure_unlocked()?;
    Ok(serde_json::to_value(
        account.publish(app, &vault, workspace, change).await?,
    )?)
}

fn idempotency(headers: &mut HeaderMap, key: Uuid) -> Result<()> {
    headers.insert(
        "Idempotency-Key",
        HeaderValue::from_str(&key.to_string()).map_err(|_| error("accountInput"))?,
    );
    Ok(())
}

#[tauri::command]
pub async fn team_oauth(
    app: AppHandle,
    state: State<'_, AccountState>,
    workspace: Uuid,
    link: bool,
) -> Command<()> {
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    let verifier = BASE64URL_NOPAD.encode(&rand::random::<[u8; 32]>());
    let challenge = BASE64URL_NOPAD.encode(&Sha256::digest(verifier.as_bytes()));
    let body = Some(json!({ "workspace_id": workspace, "challenge": challenge, "link": link }));
    let response = if link {
        account
            .authenticated(&app, Method::POST, "/auth/team/attempts", body)
            .await
    } else {
        account
            .call(Method::POST, "/auth/team/attempts", body, None, "en")
            .await
    }
    .map_err(|e| e.describe())?;
    let attempt: BrowserAttempt = read(response).await.map_err(|e| e.describe())?;
    let valid = Url::parse(&attempt.authorization_uri)
        .ok()
        .is_some_and(|url| {
            url.scheme() == "https"
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
        });
    if !valid {
        return Err(error("teamSsoUnavailable").describe());
    }
    app.opener()
        .open_url(attempt.authorization_uri, None::<&str>)
        .map_err(|_| error("teamSsoUnavailable").describe())?;
    account.attempt = Some(Attempt {
        id: attempt.attempt_id,
        verifier,
        team: Some(link),
    });
    Ok(())
}
