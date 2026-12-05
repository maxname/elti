use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::{StatusCode, Url};
use serde::Serialize;
use serde_json::json;
use sshterm_core::Core;
use sshterm_core::ai::{
    self, Action, Config, ConfigInput, ConfigView, Provider, StreamPart, refusal,
};
use sshterm_core::error::{Described, Result};
use sshterm_core::model::Id;
use tauri::{AppHandle, State, ipc::Channel};
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::{AppState, account};

type Command<T> = std::result::Result<T, Described>;
const MAX_PENDING: usize = 16;

#[derive(Clone, PartialEq, Eq)]
struct Target {
    url: String,
    model: String,
    provider: Provider,
}

fn target(config: &Config) -> Result<Target> {
    let model = config.model.trim();
    let (url, default) = match config.provider {
        Provider::Anthropic => (
            "https://api.anthropic.com/v1/messages".into(),
            ai::DEFAULT_ANTHROPIC,
        ),
        Provider::Openai => (
            "https://api.openai.com/v1/chat/completions".into(),
            ai::DEFAULT_OPENAI,
        ),
        Provider::Local => (local_endpoint(&config.endpoint)?, ""),
        Provider::Hosted => (
            "https://api-staging.elti.sh/v1/ai/requests".into(),
            ai::HOSTED_MODEL,
        ),
    };
    let model = if model.is_empty() || config.provider == Provider::Hosted {
        default
    } else {
        model
    };
    if model.is_empty() || model.chars().any(char::is_control) {
        return Err(refusal("aiConfig"));
    }
    if matches!(config.provider, Provider::Openai | Provider::Anthropic) && config.key().is_none() {
        return Err(refusal("aiConfig"));
    }
    Ok(Target {
        url,
        model: model.to_owned(),
        provider: config.provider,
    })
}

fn local_endpoint(input: &str) -> Result<String> {
    let mut url = Url::parse(if input.trim().is_empty() {
        "http://127.0.0.1:11434/v1"
    } else {
        input.trim()
    })
    .map_err(|_| refusal("aiEndpoint"))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(refusal("aiEndpoint"));
    }
    match url.host_str() {
        Some("localhost") => url
            .set_host(Some("127.0.0.1"))
            .map_err(|_| refusal("aiEndpoint"))?,
        Some("127.0.0.1" | "[::1]") => {}
        _ => return Err(refusal("aiEndpoint")),
    }
    let base = url.path().trim_end_matches('/');
    let path = if base.ends_with("/chat/completions") {
        base.to_owned()
    } else if base.is_empty() {
        "/v1/chat/completions".to_owned()
    } else {
        format!("{base}/chat/completions")
    };
    url.set_path(&path);
    Ok(url.into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    config: ConfigView,
    allowed: bool,
    hosted_available: bool,
}

#[derive(Serialize)]
pub struct Preview {
    id: Uuid,
    text: String,
    destination: String,
    model: String,
}

struct Draft {
    preview: Preview,
    target: Target,
    host: Option<Id>,
    created: Instant,
}

#[derive(Default)]
struct Requests {
    pending: HashMap<Uuid, Draft>,
    active: HashMap<Uuid, oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct AssistantState(Mutex<Requests>);

impl AssistantState {
    fn requests(&self) -> std::sync::MutexGuard<'_, Requests> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn core(state: &AppState) -> Command<Arc<Core>> {
    state.core.clone()
}

#[tauri::command]
pub async fn ai_status(
    app: AppHandle,
    state: State<'_, AppState>,
    account_state: State<'_, account::AccountState>,
    host: Option<Id>,
) -> Command<Status> {
    let core = core(&state)?;
    let config = core.vault.ai_config().map_err(|e| e.describe())?.view();
    let allowed = core.vault.ai_allowed(host).map_err(|e| e.describe())?;
    let hosted_available = account::ai_available(&app, &account_state).await;
    Ok(Status {
        config,
        allowed,
        hosted_available,
    })
}

#[tauri::command]
pub fn ai_settings(state: State<'_, AppState>, input: ConfigInput) -> Command<ConfigView> {
    if input.provider == Provider::Local {
        local_endpoint(&input.endpoint).map_err(|e| e.describe())?;
    }
    if input.provider == Provider::Hosted && option_env!("ELTI_HOSTED_AI") != Some("true") {
        return Err(refusal("aiHosted").describe());
    }
    core(&state)?
        .vault
        .save_ai_config(input)
        .map_err(|e| e.describe())
}

#[tauri::command]
pub fn ai_host(state: State<'_, AppState>, host: Id, allowed: bool) -> Command<()> {
    core(&state)?
        .vault
        .set_host_ai(host, allowed)
        .map_err(|e| e.describe())
}

#[tauri::command]
pub async fn ai_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    requests: State<'_, AssistantState>,
    account_state: State<'_, account::AccountState>,
    host: Option<Id>,
    action: Action,
    input: String,
) -> Command<Preview> {
    let core = core(&state)?;
    let config = core.vault.ai_config().map_err(|e| e.describe())?;
    let target = target(&config).map_err(|e| e.describe())?;
    if target.provider == Provider::Hosted && !account::ai_available(&app, &account_state).await {
        return Err(refusal("aiHosted").describe());
    }
    let text = core
        .vault
        .ai_prompt(host, action, &input)
        .map_err(|e| e.describe())?;
    let mut requests = requests.requests();
    requests
        .pending
        .retain(|_, draft| draft.created.elapsed() < Duration::from_secs(300));
    if requests.pending.len() >= MAX_PENDING {
        return Err(refusal("aiBusy").describe());
    }
    let id = Uuid::new_v4();
    let preview = Preview {
        id,
        text,
        destination: target.url.clone(),
        model: target.model.clone(),
    };
    let response = Preview {
        id,
        text: preview.text.clone(),
        destination: preview.destination.clone(),
        model: preview.model.clone(),
    };
    requests.pending.insert(
        id,
        Draft {
            preview,
            target,
            host,
            created: Instant::now(),
        },
    );
    Ok(response)
}

#[tauri::command]
pub fn ai_cancel(requests: State<'_, AssistantState>, id: Uuid) {
    let mut requests = requests.requests();
    requests.pending.remove(&id);
    if let Some(cancel) = requests.active.remove(&id) {
        let _ = cancel.send(());
    }
}

#[tauri::command]
pub async fn ai_send(
    app: AppHandle,
    state: State<'_, AppState>,
    requests: State<'_, AssistantState>,
    account_state: State<'_, account::AccountState>,
    id: Uuid,
    output: Channel<String>,
) -> Command<()> {
    let core = core(&state)?;
    let (draft, cancel) = {
        let mut requests = requests.requests();
        if requests.active.len() >= 3 {
            return Err(refusal("aiBusy").describe());
        }
        let draft = requests
            .pending
            .remove(&id)
            .filter(|draft| draft.created.elapsed() < Duration::from_secs(300))
            .ok_or_else(|| refusal("aiPreviewExpired").describe())?;
        let (sender, receiver) = oneshot::channel();
        requests.active.insert(id, sender);
        (draft, receiver)
    };
    let result = tokio::select! {
        _ = cancel => Ok(()),
        result = stream(&app, &account_state, &core, draft, output) => result
    };
    requests.requests().active.remove(&id);
    result.map_err(|e| e.describe())
}

async fn stream(
    app: &AppHandle,
    account_state: &account::AccountState,
    core: &Core,
    draft: Draft,
    output: Channel<String>,
) -> Result<()> {
    if !core.vault.ai_allowed(draft.host)? {
        return Err(refusal("aiHostOff"));
    }
    let config = core.vault.ai_config()?;
    if target(&config)? != draft.target {
        return Err(refusal("aiPreviewExpired"));
    }
    let provider = config.provider;
    let response =
        if provider == Provider::Hosted {
            account::ai_proxy(app, account_state, &draft.preview.id.to_string(), json!({
            "model": draft.target.model, "input": draft.preview.text, "max_output_tokens": 1024,
        })).await?
        } else {
            direct(&config, &draft).await?
        };
    read_stream(response, provider, |text| {
        if !core.vault.ai_allowed(draft.host)? {
            return Err(refusal("aiHostOff"));
        }
        output.send(text).map_err(|_| refusal("aiCancelled"))
    })
    .await
}

async fn direct(config: &Config, draft: &Draft) -> Result<reqwest::Response> {
    let client = account::http_client(Duration::from_secs(120), config.provider == Provider::Local)
        .map_err(|_| refusal("aiNetwork"))?;
    let mut request = client.post(&draft.target.url);
    let mut body = json!({
        "model": draft.target.model, "stream": true,
        "messages": [{ "role": "user", "content": draft.preview.text }],
    });
    if config.provider == Provider::Anthropic {
        request = request
            .header("anthropic-version", "2023-06-01")
            .header("x-api-key", config.key().unwrap_or_default());
        body["max_tokens"] = json!(1024);
    } else {
        if let Some(key) = config.key() {
            request = request.bearer_auth(key);
        }
        if config.provider == Provider::Local {
            body["max_tokens"] = json!(1024);
        } else {
            body["max_completion_tokens"] = json!(2048);
            body["store"] = json!(false);
            if draft.target.model == ai::DEFAULT_OPENAI {
                body["reasoning_effort"] = json!("low");
            }
        }
    }
    request
        .json(&body)
        .send()
        .await
        .map_err(|_| refusal("aiNetwork"))
}

async fn read_stream(
    mut response: reqwest::Response,
    provider: Provider,
    mut output: impl FnMut(String) -> Result<()>,
) -> Result<()> {
    match response.status() {
        StatusCode::UNAUTHORIZED => return Err(refusal("aiCredentials")),
        StatusCode::FORBIDDEN if provider == Provider::Hosted => return Err(refusal("aiHosted")),
        StatusCode::FORBIDDEN => return Err(refusal("aiCredentials")),
        StatusCode::TOO_MANY_REQUESTS => return Err(refusal("aiRate")),
        status if !status.is_success() => return Err(refusal("aiProvider")),
        _ => {}
    }
    let mut events = ai::Events::default();
    let mut bytes = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| refusal("aiNetwork"))? {
        for event in events.push(&chunk)? {
            match ai::stream_part(provider, event)? {
                StreamPart::Text(text) => {
                    bytes += text.len();
                    if bytes > ai::MAX_OUTPUT {
                        return Err(refusal("aiResponse"));
                    }
                    output(text)?;
                }
                StreamPart::Done if bytes > 0 => return Ok(()),
                StreamPart::Done => return Err(refusal("aiResponse")),
                StreamPart::Ignore => {}
            }
        }
    }
    Err(refusal("aiInterrupted"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn uses_the_confirmed_text_and_streams_from_a_fake_loopback_provider() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let provider = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.windows(13).any(|window| window == b"approved text") {
                let mut part = [0; 2048];
                let size = socket.read(&mut part).await.unwrap();
                assert!(size > 0);
                request.extend_from_slice(&part[..size]);
            }
            assert!(String::from_utf8_lossy(&request).starts_with("POST /v1/chat/completions "));
            let answer =
                "data: {\"choices\":[{\"delta\":{\"content\":\"A\"}}]}\n\ndata: [DONE]\n\n";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                answer.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        });
        let mut config = Config::default();
        config.provider = Provider::Local;
        config.model = "fake".into();
        config.endpoint = endpoint;
        let target = target(&config).unwrap();
        let draft = Draft {
            preview: Preview {
                id: Uuid::new_v4(),
                text: "approved text".into(),
                destination: target.url.clone(),
                model: target.model.clone(),
            },
            target,
            host: None,
            created: Instant::now(),
        };
        let response = direct(&config, &draft).await.unwrap();
        let mut chunks = Vec::new();
        read_stream(response, Provider::Local, |text| {
            chunks.push(text);
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(chunks, ["A"]);
        provider.await.unwrap();
    }

    #[test]
    fn compatible_endpoints_are_loopback_and_cannot_carry_credentials() {
        assert_eq!(
            local_endpoint("http://localhost:1234/v1").unwrap(),
            "http://127.0.0.1:1234/v1/chat/completions"
        );
        for url in [
            "https://example.test/v1",
            "http://a:b@127.0.0.1/v1",
            "http://127.0.0.1/?token=x",
            "file:///tmp/server",
        ] {
            assert!(local_endpoint(url).is_err());
        }
    }
}
