//! Account credentials and the last verified license stay in the native shell.
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use data_encoding::BASE64URL_NOPAD;
use reqwest::{Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sshterm_core::entitlements::{Capability, License, Pin, Verifier};
use sshterm_core::error::{Described, Error, Result};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

#[cfg(elti_account)]
pub(crate) mod team;

const API: &str = "https://api-staging.elti.sh";
const AUDIENCE: &str = "elti-sandbox";
const MAX_RESPONSE: usize = 32 * 1024;
type Command<T> = std::result::Result<T, Described>;

fn error(code: &'static str) -> Error {
    Error::coded(code, code, [])
}

/// Whether this build has the account at all: only one built with
/// `ELTI_ACCOUNT=1` (see build.rs). Without it Settings has no Account pane,
/// nothing is refreshed after launch, and every account command refuses, so
/// nothing reaches the account service.
pub const ENABLED: bool = cfg!(elti_account);

fn available() -> Result<()> {
    if ENABLED {
        Ok(())
    } else {
        Err(error("accountUnavailable"))
    }
}

fn time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn keys() -> Vec<Pin<'static>> {
    [
        (
            option_env!("ELTI_SANDBOX_ENTITLEMENT_KID"),
            option_env!("ELTI_SANDBOX_ENTITLEMENT_PUBLIC_KEY"),
        ),
        (
            option_env!("ELTI_SANDBOX_ENTITLEMENT_NEXT_KID"),
            option_env!("ELTI_SANDBOX_ENTITLEMENT_NEXT_PUBLIC_KEY"),
        ),
    ]
    .into_iter()
    .filter_map(|(id, key)| {
        let key = BASE64URL_NOPAD
            .decode(key?.as_bytes())
            .ok()?
            .try_into()
            .ok()?;
        Some(Pin { id: id?, key })
    })
    .collect()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn storage(_app: &AppHandle, name: &str) -> Result<sshterm_core::vault::keystore::OsKeyStore> {
    use sshterm_core::vault::keystore::{APP_IDENTIFIER, OsKeyStore};
    let slot = if cfg!(debug_assertions) {
        format!("{name}-dev")
    } else {
        name.to_owned()
    };
    Ok(OsKeyStore::new(APP_IDENTIFIER, slot))
}

#[cfg(target_os = "ios")]
fn storage(
    _app: &AppHandle,
    name: &str,
) -> Result<sshterm_core::vault::keystore::KeychainKeyStore> {
    use sshterm_core::vault::keystore::{KeychainKeyStore, MOBILE_IDENTIFIER};
    Ok(KeychainKeyStore::new(MOBILE_IDENTIFIER, name))
}

#[cfg(target_os = "android")]
fn storage(
    app: &AppHandle,
    name: &str,
) -> Result<sshterm_core::vault::keystore::SealedKeyStore<crate::mobile::android::KeystoreSealer>> {
    use crate::mobile::android::KeystoreSealer;
    use sshterm_core::vault::keystore::SealedKeyStore;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| error("accountStorage"))?;
    Ok(SealedKeyStore::new(
        dir.join(format!("{name}.sealed")),
        KeystoreSealer,
    ))
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Billing {
    Free,
    Pending,
    Active,
    Suspended,
}

#[derive(Clone, Deserialize, Serialize)]
struct Profile {
    id: String,
    email: String,
    billing_status: Billing,
}

#[derive(Deserialize, Serialize)]
struct Saved {
    refresh: String,
    profile: Option<Profile>,
    token: Option<String>,
    #[serde(default)]
    trusted_time: u64,
}

#[derive(Deserialize)]
struct Credentials {
    access_token: String,
    refresh_token: String,
}

struct Attempt {
    id: String,
    verifier: String,
    team: Option<bool>,
}

#[derive(Default)]
struct Account {
    loaded: bool,
    saved: Option<Saved>,
    access: Option<String>,
    attempt: Option<Attempt>,
    client: Option<Client>,
    #[cfg(elti_account)]
    team_device: Option<(uuid::Uuid, sshterm_core::team::Device)>,
}

#[derive(Default)]
pub struct AccountState(Mutex<Account>, AtomicU64);

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Connection {
    Online,
    Offline,
    LicenseUnavailable,
    Clock,
}

#[derive(Serialize)]
pub struct Status {
    profile: Option<Profile>,
    signed_in: bool,
    connection: Connection,
    grants: Vec<Capability>,
    refresh_due: bool,
}

impl Account {
    fn load(&mut self, app: &AppHandle) -> Result<()> {
        if self.loaded {
            return Ok(());
        }
        let bytes = storage(app, "elti-sandbox-account")?
            .load_secret()
            .map_err(|_| error("accountStorage"))?;
        self.saved = bytes
            .map(|value| serde_json::from_slice(&value))
            .transpose()
            .map_err(|_| error("accountStorage"))?;
        self.loaded = true;
        Ok(())
    }

    fn keep(&self, app: &AppHandle) -> Result<()> {
        let storage = storage(app, "elti-sandbox-account")?;
        if let Some(saved) = &self.saved {
            let bytes = serde_json::to_vec(saved).map_err(|_| error("accountStorage"))?;
            storage
                .store_secret(&bytes)
                .map_err(|_| error("accountStorage"))
        } else {
            storage.delete_secret().map_err(|_| error("accountStorage"))
        }
    }

    fn clear_team(&mut self, app: &AppHandle) {
        #[cfg(elti_account)]
        {
            self.team_device = None;
        }
        if let Some(state) = app.try_state::<crate::AppState>()
            && let Ok(core) = &state.core
        {
            core.vault.clear_teams();
        }
    }

    fn clear(&mut self, app: &AppHandle) -> Result<()> {
        self.clear_team(app);
        self.access = None;
        self.saved = None;
        self.attempt = None;
        self.keep(app)
    }

    fn set_credentials(&mut self, app: &AppHandle, tokens: Credentials) -> Result<()> {
        self.clear_team(app);
        self.saved = Some(Saved {
            refresh: tokens.refresh_token,
            profile: None,
            token: None,
            trusted_time: 0,
        });
        self.access = Some(tokens.access_token);
        self.attempt = None;
        self.keep(app)
    }

    fn client(&mut self) -> Result<&Client> {
        if self.client.is_none() {
            self.client = Some(
                http_client(Duration::from_secs(8), false)
                    .map_err(|_| error("accountUnavailable"))?,
            );
        }
        self.client
            .as_ref()
            .ok_or_else(|| error("accountUnavailable"))
    }

    async fn call(
        &mut self,
        method: Method,
        path: &str,
        data: Option<Value>,
        access: Option<&str>,
        language: &str,
    ) -> Result<reqwest::Response> {
        let mut req = self
            .client()?
            .request(method, format!("{API}/v1{path}"))
            .header("Accept-Language", language);
        if let Some(body) = data {
            req = req.json(&body);
        }
        if let Some(token) = access {
            req = req.bearer_auth(token);
        }
        Self::send(req).await
    }

    async fn send(req: reqwest::RequestBuilder) -> Result<reqwest::Response> {
        let response = req.send().await.map_err(|_| error("accountOffline"))?;
        match response.status() {
            status if status.is_success() => Ok(response),
            status => {
                let body = read::<ApiRefusal>(response).await.ok();
                Err(error(
                    match (status, body.as_ref().map(|body| body.error.code.as_str())) {
                        (_, Some("team_invite_invalid")) => "teamInviteInvalid",
                        (_, Some("team_invite_unavailable")) => "teamInviteUnavailable",
                        (_, Some("team_invite_sending")) => "teamInviteSending",
                        (_, Some("team_entitlement_required")) => "teamEntitlementRequired",
                        (_, Some("team_forbidden")) => "teamForbidden",
                        (_, Some("team_workspace_missing")) => "teamWorkspaceMissing",
                        (_, Some("reauth_required")) => "teamReauthRequired",
                        (_, Some("team_key_required")) => "teamKeyRequired",
                        (_, Some("team_revision_changed")) => "teamRevisionChanged",
                        (_, Some("team_device_unavailable")) => "teamDeviceUnavailable",
                        (_, Some("team_sso_failed")) => "teamSsoFailed",
                        (_, Some("team_sso_unavailable")) => "teamSsoUnavailable",
                        (status, _) if status.is_server_error() => "accountOffline",
                        (_, Some("invalid_code")) => "accountInvalidCode",
                        (_, Some("expired_challenge")) => "accountExpiredCode",
                        (_, Some("invalid_input")) => "accountInput",
                        (_, Some("oauth_cancelled")) => "accountCancelled",
                        (_, Some("oauth_attempt_expired")) => "accountAttemptExpired",
                        (_, Some("identity_link_required")) => "accountLinkRequired",
                        (_, Some("email_verification_required")) => "accountVerificationRequired",
                        (_, Some("billing_customer_missing")) => "accountPortalUnavailable",
                        (StatusCode::TOO_MANY_REQUESTS, _) => "accountRateLimited",
                        (StatusCode::UNAUTHORIZED, _) => "accountSignInRequired",
                        _ => "accountUnavailable",
                    },
                ))
            }
        }
    }

    async fn rotate(&mut self, app: &AppHandle) -> Result<String> {
        let saved = self
            .saved
            .as_ref()
            .ok_or_else(|| error("accountSignInRequired"))?;
        let data = json!({ "refresh_token": saved.refresh });
        let response = self
            .call(Method::POST, "/auth/refresh", Some(data), None, "en")
            .await;
        let response = match response {
            Ok(response) => response,
            Err(refusal) if refusal.describe().code == "accountSignInRequired" => {
                self.clear(app)?;
                return Err(refusal);
            }
            Err(other) => return Err(other),
        };
        let tokens: Credentials = read(response).await?;
        if let Some(saved) = &mut self.saved {
            saved.refresh = tokens.refresh_token;
        }
        self.access = Some(tokens.access_token.clone());
        self.keep(app)?;
        Ok(tokens.access_token)
    }

    async fn authenticated(
        &mut self,
        app: &AppHandle,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<reqwest::Response> {
        let token = match self.access.clone() {
            Some(token) => token,
            None => self.rotate(app).await?,
        };
        let response = self
            .call(method.clone(), path, body.clone(), Some(&token), "en")
            .await;
        if matches!(&response, Err(e) if e.describe().code == "accountSignInRequired") {
            let rotated = self.rotate(app).await?;
            self.call(method, path, body, Some(&rotated), "en").await
        } else {
            response
        }
    }

    fn status(&mut self, app: &AppHandle, mut connection: Connection) -> Result<Status> {
        let mut grants = Vec::new();
        let mut refresh_due = self
            .saved
            .as_ref()
            .is_some_and(|saved| saved.token.is_none());
        if let Some(saved) = &mut self.saved
            && let Some(profile) = &saved.profile
            && let Some(token) = &saved.token
        {
            match verify(token, &profile.id, saved.trusted_time) {
                Ok(license) => {
                    grants = license.capabilities();
                    refresh_due = license.refresh_due();
                    if saved.trusted_time != license.checked_at() {
                        saved.trusted_time = license.checked_at();
                        self.keep(app)?;
                    }
                }
                Err(reason) => {
                    connection = if reason.describe().code == "accountClock" {
                        Connection::Clock
                    } else {
                        Connection::LicenseUnavailable
                    };
                    refresh_due = true;
                    // Keep the high-water mark when an expired token has
                    // already been observed. A fresh online license resets it.
                    let observed = time();
                    if observed > saved.trusted_time {
                        saved.trusted_time = observed;
                        self.keep(app)?;
                    }
                }
            }
        }
        Ok(Status {
            profile: self.saved.as_ref().and_then(|saved| saved.profile.clone()),
            signed_in: self.saved.is_some(),
            connection,
            grants,
            refresh_due,
        })
    }

    async fn refresh(&mut self, app: &AppHandle) -> Result<Status> {
        if self.saved.is_none() {
            return self.status(app, Connection::Online);
        }
        let profile = self.authenticated(app, Method::GET, "/account", None).await;
        let profile: Profile = match profile {
            Ok(response) => read(response).await?,
            Err(e) if e.describe().code == "accountOffline" => {
                return self.status(app, Connection::Offline);
            }
            Err(e) if e.describe().code == "accountSignInRequired" => {
                if self.saved.is_some() {
                    self.clear(app)?;
                }
                return self.status(app, Connection::Online);
            }
            Err(other) => return Err(other),
        };
        if let Some(saved) = &mut self.saved {
            if saved
                .profile
                .as_ref()
                .is_some_and(|previous| previous.id != profile.id)
            {
                saved.trusted_time = 0;
                saved.token = None;
            }
            if !matches!(profile.billing_status, Billing::Active) {
                saved.token = None;
            }
            saved.profile = Some(profile.clone());
        }
        self.keep(app)?;

        let response = self
            .authenticated(app, Method::GET, "/entitlements", None)
            .await;
        let license: TokenReply = match response {
            Ok(response) => read(response).await?,
            Err(e) if e.describe().code == "accountOffline" => {
                return self.status(app, Connection::Offline);
            }
            Err(e) if e.describe().code == "accountSignInRequired" => {
                if self.saved.is_some() {
                    self.clear(app)?;
                }
                return self.status(app, Connection::Online);
            }
            Err(other) => return Err(other),
        };
        // A newly fetched token is verified against the account and local
        // clock. A verified online response supersedes earlier grants.
        let mut connection = Connection::Online;
        if let Some(saved) = &mut self.saved {
            if let Ok(verified) = verify_online(&license.token, &profile.id) {
                saved.token = Some(license.token);
                saved.trusted_time = verified.checked_at();
            } else {
                saved.token = None;
                connection = Connection::LicenseUnavailable;
            }
        }
        self.keep(app)?;
        self.status(app, connection)
    }
}

pub(crate) fn http_client(timeout: Duration, loopback: bool) -> reqwest::Result<Client> {
    let builder = Client::builder()
        .https_only(!loopback)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);
    let builder = if loopback {
        builder.no_proxy()
    } else {
        builder
    };
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(
        webpki_root_certs::TLS_SERVER_ROOT_CERTS
            .iter()
            .map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()))
            .collect::<reqwest::Result<Vec<_>>>()?,
    );
    builder.build()
}

pub(crate) async fn ai_available(app: &AppHandle, state: &AccountState) -> bool {
    // Hosted AI goes through the account: none without it (ELTI_ACCOUNT).
    if !ENABLED || option_env!("ELTI_HOSTED_AI") != Some("true") {
        return false;
    }
    let mut account = state.0.lock().await;
    if account.load(app).is_err() {
        return false;
    }
    account.saved.as_ref().is_some_and(|saved| {
        saved
            .profile
            .as_ref()
            .zip(saved.token.as_deref())
            .is_some_and(|(profile, token)| {
                verify(token, &profile.id, saved.trusted_time)
                    .is_ok_and(|license| license.capabilities().contains(&Capability::AiProxy))
            })
    })
}

pub(crate) async fn ai_proxy(
    app: &AppHandle,
    state: &AccountState,
    request: &str,
    body: Value,
) -> Result<reqwest::Response> {
    if !ai_available(app, state).await {
        return Err(sshterm_core::ai::refusal("aiHosted"));
    }
    let mut account = state.0.lock().await;
    let token = match account.access.clone() {
        Some(token) => token,
        None => account.rotate(app).await?,
    };
    let client = http_client(Duration::from_secs(120), false)
        .map_err(|_| sshterm_core::ai::refusal("aiNetwork"))?;
    let send = |token: String| {
        client
            .post(format!("{API}/v1/ai/requests"))
            .bearer_auth(token)
            .header("Idempotency-Key", request)
            .json(&body)
            .send()
    };
    let mut response = send(token)
        .await
        .map_err(|_| sshterm_core::ai::refusal("aiNetwork"))?;
    if response.status() == StatusCode::UNAUTHORIZED {
        response = send(account.rotate(app).await?)
            .await
            .map_err(|_| sshterm_core::ai::refusal("aiNetwork"))?;
    }
    Ok(response)
}

fn verify(token: &str, account: &str, trusted: u64) -> Result<License> {
    let keys = keys();
    Verifier {
        issuer: API,
        audience: AUDIENCE,
        keys: &keys,
    }
    .verify(token, account, time(), trusted)
}

fn verify_online(token: &str, account: &str) -> Result<License> {
    let keys = keys();
    Verifier {
        issuer: API,
        audience: AUDIENCE,
        keys: &keys,
    }
    .verify_fresh(token, account, time())
}

#[derive(Deserialize)]
struct ApiRefusal {
    error: ApiCode,
}
#[derive(Deserialize)]
struct ApiCode {
    code: String,
}
#[derive(Deserialize)]
struct TokenReply {
    token: String,
}

async fn read<T: DeserializeOwned>(response: reqwest::Response) -> Result<T> {
    read_bounded(response, MAX_RESPONSE).await
}

async fn read_bounded<T: DeserializeOwned>(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<T> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(error("accountUnavailable"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| error("accountOffline"))?
    {
        if bytes.len() + chunk.len() > limit {
            return Err(error("accountUnavailable"));
        }
        bytes.extend(chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| error("accountUnavailable"))
}

#[derive(Deserialize, Serialize)]
pub struct Challenge {
    challenge_id: String,
    expires_in: u32,
    resend_after: u32,
}

#[derive(Deserialize)]
struct BrowserAttempt {
    attempt_id: String,
    authorization_uri: String,
}

fn external(url: &str, host: &str, path: Option<&str>) -> bool {
    Url::parse(url).ok().is_some_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some(host)
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && path.is_none_or(|path| url.path() == path)
    })
}

pub fn refresh_after_launch(app: AppHandle) {
    if !ENABLED {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AccountState>();
        let mut interval = tokio::time::interval(Duration::from_secs(300));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut launching = true;
        loop {
            interval.tick().await;
            let mut account = state.0.lock().await;
            if account.load(&app).is_err() {
                continue;
            }
            if account.saved.is_some()
                && (launching
                    || account
                        .status(&app, Connection::Online)
                        .is_ok_and(|status| status.refresh_due))
            {
                let _ = account.refresh(&app).await;
            }
            launching = false;
        }
    });
}

#[tauri::command]
pub async fn account_status(app: AppHandle, state: State<'_, AccountState>) -> Command<Status> {
    available().map_err(|e| e.describe())?;
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    account.refresh(&app).await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn account_email(
    state: State<'_, AccountState>,
    email: String,
    replaces: Option<String>,
    language: String,
) -> Command<Challenge> {
    available().map_err(|e| e.describe())?;
    let mut account = state.0.lock().await;
    let mut body = json!({ "email": email });
    if let Some(replaces) = replaces {
        body["replaces_challenge_id"] = json!(replaces);
    }
    let response = account
        .call(
            Method::POST,
            "/auth/email/challenges",
            Some(body),
            None,
            &language,
        )
        .await
        .map_err(|e| e.describe())?;
    read(response).await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn account_verify(
    app: AppHandle,
    state: State<'_, AccountState>,
    challenge: String,
    code: String,
) -> Command<Status> {
    available().map_err(|e| e.describe())?;
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    let response = account
        .call(
            Method::POST,
            "/auth/email/verify",
            Some(json!({ "challenge_id": challenge, "code": code })),
            None,
            "en",
        )
        .await
        .map_err(|e| e.describe())?;
    let tokens = read(response).await.map_err(|e| e.describe())?;
    account
        .set_credentials(&app, tokens)
        .map_err(|e| e.describe())?;
    account.refresh(&app).await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn account_oauth(
    app: AppHandle,
    state: State<'_, AccountState>,
    provider: String,
    link: bool,
) -> Command<()> {
    available().map_err(|e| e.describe())?;
    let (host, path) = match provider.as_str() {
        "apple" => ("appleid.apple.com", "/auth/authorize"),
        "google" => ("accounts.google.com", "/o/oauth2/v2/auth"),
        "github" => ("github.com", "/login/oauth/authorize"),
        _ => return Err(error("accountInput").describe()),
    };
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    let verifier = BASE64URL_NOPAD.encode(&rand::random::<[u8; 32]>());
    let challenge = BASE64URL_NOPAD.encode(&Sha256::digest(verifier.as_bytes()));
    let body = json!({ "provider": provider, "challenge": challenge, "link": link });
    let response = if link {
        account
            .authenticated(&app, Method::POST, "/auth/oauth/attempts", Some(body))
            .await
    } else {
        account
            .call(Method::POST, "/auth/oauth/attempts", Some(body), None, "en")
            .await
    }
    .map_err(|e| e.describe())?;
    let attempt: BrowserAttempt = read(response).await.map_err(|e| e.describe())?;
    if !external(&attempt.authorization_uri, host, Some(path)) {
        return Err(error("accountUnavailable").describe());
    }
    app.opener()
        .open_url(attempt.authorization_uri, None::<&str>)
        .map_err(|_| error("accountUnavailable").describe())?;
    account.attempt = Some(Attempt {
        id: attempt.attempt_id,
        verifier,
        team: None,
    });
    Ok(())
}

#[tauri::command]
pub async fn account_exchange(
    app: AppHandle,
    state: State<'_, AccountState>,
) -> Command<Option<Status>> {
    available().map_err(|e| e.describe())?;
    let mut account = state.0.lock().await;
    let cancellation = state.1.load(Ordering::Acquire);
    let attempt = account
        .attempt
        .as_ref()
        .ok_or_else(|| error("accountCancelled").describe())?;
    let body = json!({ "attempt_id": attempt.id, "verifier": attempt.verifier });
    let team = attempt.team;
    let response = if team == Some(true) {
        account
            .authenticated(&app, Method::POST, "/auth/team/exchange", Some(body))
            .await
    } else {
        let path = if team.is_some() {
            "/auth/team/exchange"
        } else {
            "/auth/oauth/exchange"
        };
        account
            .call(Method::POST, path, Some(body), None, "en")
            .await
    }
    .map_err(|e| e.describe())?;
    if state.1.load(Ordering::Acquire) != cancellation {
        return Err(error("accountCancelled").describe());
    }
    if response.status() == StatusCode::ACCEPTED {
        return Ok(None);
    }
    if team == Some(true) && response.status() == StatusCode::NO_CONTENT {
        account.attempt = None;
        return account
            .status(&app, Connection::Online)
            .map(Some)
            .map_err(|e| e.describe());
    }
    let tokens = read(response).await.map_err(|e| e.describe())?;
    account
        .set_credentials(&app, tokens)
        .map_err(|e| e.describe())?;
    Ok(Some(account.refresh(&app).await.map_err(|e| e.describe())?))
}

#[tauri::command]
pub async fn account_cancel(state: State<'_, AccountState>) -> Command<()> {
    available().map_err(|e| e.describe())?;
    state.1.fetch_add(1, Ordering::AcqRel);
    state.0.lock().await.attempt = None;
    Ok(())
}

#[tauri::command]
pub async fn account_logout(app: AppHandle, state: State<'_, AccountState>) -> Command<()> {
    available().map_err(|e| e.describe())?;
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    let saved = account.saved.as_ref().map(|saved| saved.refresh.clone());
    let access = account.access.clone();
    account.clear(&app).map_err(|e| e.describe())?;
    if let Some(access) = access {
        match account
            .call(Method::DELETE, "/auth/session", None, Some(&access), "en")
            .await
        {
            Err(refusal) if refusal.describe().code == "accountSignInRequired" => {}
            _ => return Ok(()),
        }
    }
    // A cached access token can have expired while the device was offline.
    // Use the refresh token once, without saving its replacement, to revoke
    // the same family when the service can be reached.
    if let Some(refresh) = saved
        && let Ok(response) = account
            .call(
                Method::POST,
                "/auth/refresh",
                Some(json!({ "refresh_token": refresh })),
                None,
                "en",
            )
            .await
        && let Ok(tokens) = read::<Credentials>(response).await
    {
        let _ = account
            .call(
                Method::DELETE,
                "/auth/session",
                None,
                Some(&tokens.access_token),
                "en",
            )
            .await;
    }
    Ok(())
}

fn billing_portal_url(url: &str) -> bool {
    url == "https://app.lava.top/ru/my-purchases"
        || [
            "sandbox-customer-portal.paddle.com",
            "customer-portal.paddle.com",
        ]
        .iter()
        .any(|host| external(url, host, None))
}

#[cfg(test)]
mod billing_portal_tests {
    use super::billing_portal_url;

    #[test]
    fn accepts_the_lava_purchases_page_and_paddle_sessions() {
        for url in [
            "https://app.lava.top/ru/my-purchases",
            "https://sandbox-customer-portal.paddle.com/session/test",
            "https://customer-portal.paddle.com/session/test",
        ] {
            assert!(billing_portal_url(url));
        }
        for url in [
            "http://app.lava.top/ru/my-purchases",
            "https://app.lava.top/ru/my-purchases?redirect=example",
            "https://app.lava.top/ru/other",
            "https://app.lava.top.invalid/ru/my-purchases",
        ] {
            assert!(!billing_portal_url(url));
        }
    }
}

#[tauri::command]
pub async fn account_portal(app: AppHandle, state: State<'_, AccountState>) -> Command<()> {
    available().map_err(|e| e.describe())?;
    let mut account = state.0.lock().await;
    account.load(&app).map_err(|e| e.describe())?;
    let response = account
        .authenticated(&app, Method::POST, "/billing/portal", Some(json!({})))
        .await
        .map_err(|e| e.describe())?;
    #[derive(Deserialize)]
    struct Portal {
        url: String,
    }
    let portal: Portal = read(response).await.map_err(|e| e.describe())?;
    if !billing_portal_url(&portal.url) {
        return Err(error("accountUnavailable").describe());
    }
    app.opener()
        .open_url(portal.url, None::<&str>)
        .map_err(|_| error("accountUnavailable").describe())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A build without `ELTI_ACCOUNT=1`, as every release build is, has no
    /// account: each command says the service is unavailable before it
    /// touches storage or the network.
    #[cfg(not(elti_account))]
    #[test]
    fn a_build_without_the_flag_has_no_account() {
        let refused = available().unwrap_err().describe();
        assert_eq!(refused.code, "accountUnavailable");
    }

    #[cfg(elti_account)]
    #[test]
    fn a_build_with_the_flag_has_the_account() {
        assert!(available().is_ok());
    }
}
